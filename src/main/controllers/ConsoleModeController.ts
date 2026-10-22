import { isDeepStrictEqual } from 'node:util'
import { ConfigurationManager } from '../../services/configuration/ConfigurationManager'
import {
  LightingConfiguration,
  DmxRig,
  DmxLight,
  DmxFixture,
  FixtureConfig,
  isMovingHead,
  clampMergeMovingHeadFixtureConfig,
  fixtureConfigFieldsOutOfRange,
  normalizeFixtureConfig,
} from '../../photonics-dmx/types'
import { createLogger } from '../../shared/logger'
import { ipcError, restartAfterSave, type IpcSavedResult } from '../ipc/ipcResult'
import type { IpcErrorResult, IpcSuccessResult, LifecyclePhase } from '../../shared/ipcTypes'
import { FAULT_HELD_MESSAGE, phaseRefusal, type ControllerLifecycle } from './ControllerLifecycle'
import type { ManualOutputRig } from '../../photonics-dmx/controllers/DmxPublisher'
import type { ConsoleState } from '../../shared/ipc/senderTypes'

const log = createLogger('ConsoleModeController')

type ListenerChannelSnapshot = { yarg: boolean; rb3: boolean }

type ConsoleListenerSnapshot = { yarg: boolean; rb3: boolean; audio: boolean }

/** The console page's answer when the controllers are between phases and cannot take the wire. */
const CONSOLE_UNAVAILABLE_MESSAGE =
  'The lighting controllers are restarting or shutting down. Try the console again in a moment.'

/** The answer an entry gets when a disable closed the console while the entry paused inputs. */
const CONSOLE_CLOSED_WHILE_OPENING_MESSAGE = 'The DMX console was closed while it opened.'

/** What an open console page shows when the fault response leaves console mode. */
const CONSOLE_LEFT_AFTER_FAULT_MESSAGE = `The DMX console closed. ${FAULT_HELD_MESSAGE}`

/**
 * Why a console entry that has brought the graph up cannot open in `phase`, or null when it can.
 * A graph that is up and `failed` holds an uncaught fault, which only a restart clears.
 */
function consoleEntryRefusal(phase: LifecyclePhase): string | null {
  const refusal = phaseRefusal(phase)
  if (!refusal) return null
  return refusal === 'failed' ? FAULT_HELD_MESSAGE : CONSOLE_UNAVAILABLE_MESSAGE
}

/** The lifecycle surface console entry and exit move the phase through. */
type ConsolePhaseLifecycle = Pick<
  ControllerLifecycle,
  'phase' | 'runQueuedOp' | 'faultMark' | 'settlePhase' | 'setPhase'
>

/**
 * Enter console mode as a queued lifecycle op once the graph is up, moving the phase to
 * `consoleMode` unless a fault arose while the console opened.
 */
export function enterConsoleMode(
  lifecycle: ConsolePhaseLifecycle,
  consoleMode: Pick<ConsoleModeController, 'enableConsoleMode' | 'trackEntry'>,
  rigId: string,
  init: () => Promise<void>,
): Promise<IpcSuccessResult | IpcErrorResult> {
  return consoleMode.trackEntry(() =>
    lifecycle.runQueuedOp(async () => {
      await init()
      const refusal = consoleEntryRefusal(lifecycle.phase)
      if (refusal) return { success: false as const, error: refusal }
      const faultMark = lifecycle.faultMark()
      const r = await consoleMode.enableConsoleMode(rigId)
      if (r.success) lifecycle.settlePhase('consoleMode', faultMark)
      return r
    }),
  )
}

/**
 * Settle the phase for a graph that has come up. An open console page still holds the wire, so
 * the phase is `consoleMode` and the new publisher takes a blank manual buffer.
 */
export function settleGraphUp(
  lifecycle: Pick<ControllerLifecycle, 'settlePhase'>,
  consoleMode: Pick<
    ConsoleModeController,
    'getConsoleRestore' | 'onControllersReinitializedWhileConsoleOpen'
  >,
  faultMark: number,
): void {
  const consoleOpen = consoleMode.getConsoleRestore() !== null
  lifecycle.settlePhase(consoleOpen ? 'consoleMode' : 'running', faultMark)
  consoleMode.onControllersReinitializedWhileConsoleOpen()
}

/** Leave console mode, returning the phase to `running` when the console held it. */
export async function leaveConsoleMode(
  lifecycle: ConsolePhaseLifecycle,
  consoleMode: Pick<ConsoleModeController, 'disableConsoleMode'>,
): Promise<{ success: true } | { success: false; error: string }> {
  const r = await consoleMode.disableConsoleMode()
  if (r.success && lifecycle.phase === 'consoleMode') {
    lifecycle.setPhase('running')
  }
  return r
}

export interface ConsoleModeControllerDeps {
  getConfig: () => ConfigurationManager
  ensureInitialized: () => Promise<void>
  getDmxPublisher: () => {
    setManualBuffer: (buffer: Record<number, number>, rig: ManualOutputRig) => void
    clearManualBuffer: () => void
    releaseManualBuffer: () => void
  } | null
  getListenerSnapshot: () => ListenerChannelSnapshot
  getIsAudioEnabled: () => boolean
  getLifecyclePhase: () => LifecyclePhase
  /** The three pauses run while console entry holds the lifecycle queue, so they must not queue. */
  pauseYarg: () => Promise<void>
  pauseRb3: () => Promise<void>
  pauseAudio: () => Promise<void>
  restartControllers: () => Promise<void>
  /** Tells every open page that main left console mode, and why. */
  announceConsoleLeft: (reason: string) => void
  /** Tells every open page when the console's state changes. */
  announceConsoleActive: (state: ConsoleState) => void
}

/**
 * DMX console: pauses network and audio listeners, then drives manual DMX and rig updates.
 * Listeners are not restarted when the console closes; the user re-enables them from the UI.
 */
export class ConsoleModeController {
  private consoleRestore: ConsoleListenerSnapshot | null = null
  /** The rig the console is open on, whose routing its output follows. */
  private consoleRig: DmxRig | null = null
  /** The console's latest buffer, which the publisher a restart builds takes up again. */
  private consoleBuffer: Record<number, number> = {}
  private onConsoleEnter: (() => void | Promise<void>) | null = null
  /** Entries asked for and not yet settled, those waiting on the lifecycle queue included. */
  private pendingEntries = 0
  private announced: ConsoleState = { active: false, rigId: null }
  /** Bumped by every disable, so an entry still pausing inputs sees one that landed meanwhile. */
  private disables = 0

  constructor(private readonly deps: ConsoleModeControllerDeps) {}

  public setOnConsoleEnter(callback: (() => void | Promise<void>) | null): void {
    this.onConsoleEnter = callback
  }

  public getConsoleRestore(): ConsoleListenerSnapshot | null {
    return this.consoleRestore
  }

  /** Whether the console is open or opening. */
  public isConsoleActive(): boolean {
    return this.pendingEntries > 0 || this.consoleRestore !== null
  }

  public consoleState(): ConsoleState {
    return { active: this.isConsoleActive(), rigId: this.consoleRig?.id ?? null }
  }

  /** Runs a console entry, which counts the console as opening from this call until it settles. */
  public async trackEntry<T>(entry: () => Promise<T>): Promise<T> {
    this.pendingEntries++
    this.announceStateChange()
    try {
      return await entry()
    } finally {
      this.pendingEntries--
      this.announceStateChange()
    }
  }

  private announceStateChange(): void {
    const state = this.consoleState()
    if (state.active === this.announced.active && state.rigId === this.announced.rigId) return
    this.announced = state
    this.deps.announceConsoleActive(state)
  }

  /**
   * A restart can follow a save of the console's rig, so its routing is read again. A rig deleted
   * meanwhile reaches no sender. The new publisher sends the console's latest buffer, including
   * one sent while the old publisher was torn down.
   */
  public onControllersReinitializedWhileConsoleOpen(): void {
    if (this.consoleRestore === null || this.consoleRig === null) {
      return
    }
    const rig = this.deps.getConfig().getDmxRig(this.consoleRig.id)
    this.consoleRig = rig ?? { ...this.consoleRig, outputs: [] }
    this.deps.getDmxPublisher()?.setManualBuffer(this.consoleBuffer, this.consoleRig)
  }

  /**
   * DMX Console: pause network and audio listeners and take over DMX output with a manual buffer.
   */
  public async enableConsoleMode(
    rigId: string,
  ): Promise<{ success: true } | { success: false; error: string }> {
    await this.deps.ensureInitialized()
    const rig = this.deps.getConfig().getDmxRig(rigId)
    if (!rig) {
      return { success: false, error: 'Rig not found' }
    }
    await this.onConsoleEnter?.()
    this.consoleRig = rig
    this.consoleBuffer = {}
    this.announceStateChange()
    if (this.consoleRestore !== null) {
      this.deps.getDmxPublisher()?.setManualBuffer({}, rig)
      return { success: true }
    }
    const s = this.deps.getListenerSnapshot()
    const restore = { yarg: s.yarg, rb3: s.rb3, audio: this.deps.getIsAudioEnabled() }
    this.consoleRestore = restore
    const disablesAtEntry = this.disables
    if (restore.yarg) {
      await this.deps.pauseYarg()
    }
    if (restore.rb3) {
      await this.deps.pauseRb3()
    }
    if (restore.audio) {
      await this.deps.pauseAudio()
    }
    // Entry is admitted only while the controllers run, so `failed` here means an uncaught fault
    // arose during it and the fault response has left the console. The entry stays closed, so the
    // wire keeps the fault's blackout.
    if (this.deps.getLifecyclePhase() === 'failed') {
      this.consoleRestore = null
      this.consoleRig = null
      return { success: false, error: FAULT_HELD_MESSAGE }
    }
    // A disable while the inputs paused closed this console, so the entry leaves the wire to cues.
    if (this.disables !== disablesAtEntry) {
      return { success: false, error: CONSOLE_CLOSED_WHILE_OPENING_MESSAGE }
    }
    this.deps.getDmxPublisher()?.setManualBuffer({}, rig)
    return { success: true }
  }

  /**
   * Clear manual console DMX. Paused listeners (YARG, RB3E, audio) stay off until the user turns them back on.
   */
  public async disableConsoleMode(): Promise<
    { success: true } | { success: false; error: string }
  > {
    // Released with or without console state to restore, so no manual buffer outlives a disable.
    this.deps.getDmxPublisher()?.clearManualBuffer()
    this.close()
    return { success: true }
  }

  /**
   * Leave console mode for the fault response, and tell the open console page why it closed. The
   * wire keeps the console frame until the fault's blackout.
   */
  public async leaveAfterFault(): Promise<void> {
    if (this.consoleRestore === null) return
    this.deps.getDmxPublisher()?.releaseManualBuffer()
    this.close()
    this.deps.announceConsoleLeft(CONSOLE_LEFT_AFTER_FAULT_MESSAGE)
  }

  private close(): void {
    this.disables++
    this.consoleRestore = null
    this.consoleRig = null
    this.consoleBuffer = {}
    this.announceStateChange()
  }

  /**
   * Drive the wire from the console with channels numbered for `rigId`.
   *
   * Gated on console mode being open, because `setManualBuffer` latches the publisher into manual
   * output and only `disableConsoleMode` lifts it. A message that arrives with the console closed
   * is logged and dropped, so cue output keeps running. A buffer for a rig other than the one the
   * console is open on is dropped the same way, as its channel numbers belong to that rig. Refused
   * too while the controllers are held failed, as the fault response has taken the wire dark.
   */
  public sendConsoleDmx(rigId: string, buffer: Record<number, number>): void {
    if (this.consoleRestore === null || this.consoleRig === null) {
      log.warn('Ignoring console DMX: console mode is not open')
      return
    }
    if (rigId !== this.consoleRig.id) {
      log.warn(`Ignoring console DMX for rig ${rigId}: the console is open on another rig`)
      return
    }
    if (this.deps.getLifecyclePhase() === 'failed') {
      log.warn('Ignoring console DMX: the lighting controllers are held failed')
      return
    }
    this.consoleBuffer = buffer
    this.deps.getDmxPublisher()?.setManualBuffer(buffer, this.consoleRig)
  }

  public async setConsoleFixtureConfig(payload: {
    rigId: string
    lightId: string
    fixtureId: string
    config: Partial<FixtureConfig>
  }): Promise<IpcSavedResult | { success: false; error: string }> {
    const { rigId, lightId, fixtureId, config: patch } = payload
    const rig = this.deps.getConfig().getDmxRig(rigId)
    if (!rig) {
      return { success: false, error: 'Rig not found' }
    }
    const light = this.findLightInRig(rig, lightId)
    if (!light) {
      return { success: false, error: 'Light not found in rig' }
    }
    if (!isMovingHead(light)) {
      return { success: false, error: 'Light is not a moving head fixture' }
    }
    if (light.fixtureId !== fixtureId) {
      return { success: false, error: 'Fixture id does not match this light' }
    }
    // Both the rig and its fixture template are checked before either is written, so a refusal
    // leaves neither half changed. A template write that fails puts the rig and template back.
    const fixture = this.deps
      .getConfig()
      .getUserLights()
      .find((f) => f.id === fixtureId)
    if (!fixture) {
      return { success: false, error: 'Light template not found' }
    }
    if (!isMovingHead(fixture)) {
      return { success: false, error: 'Fixture template is not a moving head' }
    }

    const baseConfig = normalizeFixtureConfig(light.config)
    const outOfRange = new Set([
      ...fixtureConfigFieldsOutOfRange(baseConfig, patch),
      ...fixtureConfigFieldsOutOfRange(normalizeFixtureConfig(fixture.config), patch),
    ])
    if (outOfRange.size > 0) {
      return { success: false, error: `Out of range: ${[...outOfRange].join(', ')}` }
    }
    const newConfig = clampMergeMovingHeadFixtureConfig(baseConfig, patch)
    const updatedLight: DmxLight = { ...light, config: newConfig }
    const newRigConfig = this.replaceLightInRigConfig(rig.config, lightId, updatedLight)
    const config = this.deps.getConfig()
    await config.saveDmxRig({ ...rig, config: newRigConfig })

    try {
      await config.updateUserLight(fixtureId, (stored) => ({
        ...stored,
        config: clampMergeMovingHeadFixtureConfig(normalizeFixtureConfig(stored.config), patch),
      }))
    } catch (error) {
      const failed = ipcError(error)
      const kept = await this.restoreFixtureEdit(config, rig, fixtureId, fixture)
      if (!kept.rig && !kept.template) {
        return failed
      }
      // Part of the edit stayed on disk, and the running graph has to follow what is there.
      await restartAfterSave(() => this.deps.restartControllers())
      return { success: false, error: `${failed.error}. ${keptEditMessage(kept)}` }
    }

    return restartAfterSave(() => this.deps.restartControllers())
  }

  /**
   * Puts the template and then the rig back as they were before an edit, trying the rig whatever
   * the template write does. A template the failed edit never wrote is left alone. Answers which
   * halves still hold the edit.
   */
  private async restoreFixtureEdit(
    config: ConfigurationManager,
    rig: DmxRig,
    fixtureId: string,
    fixture: DmxFixture,
  ): Promise<KeptFixtureEdit> {
    if (!storedTemplateMatches(config, fixtureId, fixture)) {
      try {
        await config.updateUserLight(fixtureId, () => fixture)
      } catch (error) {
        log.error('Could not put the fixture template back after a failed edit:', error)
      }
    }
    let rigKept = false
    try {
      await config.saveDmxRig(rig)
    } catch (error) {
      log.error('Could not put the rig back after a failed fixture edit:', error)
      rigKept = true
    }
    return { rig: rigKept, template: !storedTemplateMatches(config, fixtureId, fixture) }
  }

  private findLightInRig(rig: DmxRig, lightId: string): DmxLight | null {
    const all = [...rig.config.frontLights, ...rig.config.backLights, ...rig.config.strobeLights]
    const found = all.find((l) => l.id === lightId)
    return found ?? null
  }

  private replaceLightInRigConfig(
    config: LightingConfiguration,
    lightId: string,
    replacement: DmxLight,
  ): LightingConfiguration {
    return {
      ...config,
      frontLights: config.frontLights.map((l) => (l.id === lightId ? replacement : l)),
      backLights: config.backLights.map((l) => (l.id === lightId ? replacement : l)),
      strobeLights: config.strobeLights.map((l) => (l.id === lightId ? replacement : l)),
    }
  }
}

/** Which halves of a failed console fixture edit are still on disk after the put back. */
type KeptFixtureEdit = { rig: boolean; template: boolean }

function keptEditMessage(kept: KeptFixtureEdit): string {
  if (kept.rig && kept.template) {
    return 'The rig and fixture template changes could not be undone and are still saved.'
  }
  return kept.rig
    ? 'The rig change could not be undone and is still saved.'
    : 'The fixture template change could not be undone and is still saved.'
}

/** True when the stored template is the snapshot, or is gone and so holds nothing of an edit. */
function storedTemplateMatches(
  config: ConfigurationManager,
  fixtureId: string,
  snapshot: DmxFixture,
): boolean {
  const stored = config.getUserLights().find((f) => f.id === fixtureId)
  return stored === undefined || isDeepStrictEqual(stored, snapshot)
}
