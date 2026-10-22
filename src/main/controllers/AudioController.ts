import { ipcMain, type IpcMainEvent } from 'electron'
import type { LiveInput } from '../../shared/liveInput'
import { ConfigurationManager } from '../../services/configuration/ConfigurationManager'
import { DmxLightManager } from '../../photonics-dmx/controllers/DmxLightManager'
import { ILightingController } from '../../photonics-dmx/controllers/sequencer/interfaces'
import { AudioCueProcessor } from '../../photonics-dmx/processors/AudioCueProcessor'
import type { RuntimeBroadcaster } from '../../photonics-dmx/runtime/broadcaster'
import {
  AudioConfig,
  AudioGameModeConfig,
  AudioLightingData,
} from '../../photonics-dmx/listeners/Audio/AudioTypes'
import { AudioCueRegistry } from '../../photonics-dmx/cues/registries/AudioCueRegistry'
import { firstAudioLook, isStrobeStyleCue } from '../../photonics-dmx/processors/audioStrobeHelpers'
import { isStrobeStyle } from '../../photonics-dmx/cues/interfaces/IAudioCue'
import { AudioCueType, AudioMotionCueRef } from '../../photonics-dmx/cues/types/audioCueTypes'
import { RENDERER_RECEIVE, RENDERER_SEND } from '../../shared/ipcChannels'
import type { IpcErrorResult, IpcSuccessResult } from '../../shared/ipcTypes'
import { createLogger } from '../../shared/logger'
import { TeardownSteps } from '../../photonics-dmx/helpers/teardownSteps'
import { validateAudioLightingData } from '../ipc/audioLightingValidation'
import { isFromRenderer } from '../ipc/senderOrigin'
import type { RigChain } from './RigChain'
import { clearAndBlackOutChains } from './chainBlackout'
import { drivesNoRig, NO_ACTIVE_RIG_REFUSAL } from './noRigChain'
import type { ChainFanout } from './ChainFanout'
const log = createLogger('AudioController')

export interface AudioControllerDeps {
  getDmxLightManager: () => DmxLightManager | null
  getEffectsController: () => ILightingController | null
  getRigChains: () => RigChain[]
  getChainFanout: () => ChainFanout
  config: ConfigurationManager
  sendToAllWindows: (channel: string, ...args: unknown[]) => void
  runtimeBroadcaster: RuntimeBroadcaster
  /** The input that owns the rig, which each start and stop announcement carries. */
  getLiveInput: () => LiveInput | null
}

type AudioDataHandler = (event: Pick<IpcMainEvent, 'sender' | 'senderFrame'>, data: unknown) => void

const FROM_ANOTHER_PAGE = {
  ok: false,
  error: 'sent by a page other than the one capturing audio',
} as const

export class AudioController {
  private audioProcessor: AudioCueProcessor | null = null
  private isAudioEnabled = false
  private audioDataHandler: AudioDataHandler | null = null
  private broadcastAudioMirror: ((data: AudioLightingData) => void) | null = null
  /** Opens the main window, where capture runs, when there is none. Set by the window layer. */
  private openCaptureWindow: (() => void) | null = null
  /** The web contents id of the window capturing audio, the only one whose frames are taken. */
  private captureContentsId: (() => number | null) | null = null
  /** Throttle logs for invalid renderer audio frames (can arrive at high rate). */
  private invalidAudioFrameCount = 0
  private invalidAudioFrameLastLogMs = 0

  /** Enable and disable run one at a time, so a disable that arrives mid-enable tears it down. */
  private opChain: Promise<unknown> = Promise.resolve()

  constructor(private readonly deps: AudioControllerDeps) {}

  private serialize<T>(op: () => Promise<T>): Promise<T> {
    const run = this.opChain.then(op, op)
    this.opChain = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  public setBroadcastAudioMirror(fn: ((data: AudioLightingData) => void) | null): void {
    this.broadcastAudioMirror = fn
  }

  public setOpenCaptureWindow(fn: (() => void) | null): void {
    this.openCaptureWindow = fn
  }

  public setCaptureContentsId(fn: (() => number | null) | null): void {
    this.captureContentsId = fn
  }

  /** Starts audio. A start refused for want of an active rig answers as a failure. */
  public async enableAudio(
    isInitialized: boolean,
    initAsync: () => Promise<void>,
  ): Promise<IpcSuccessResult | IpcErrorResult> {
    if (!isInitialized) {
      log.info('Initializing system before enabling Audio')
      await initAsync()
    }
    return this.enableAudioInternal()
  }

  public enableAudioInternal(): Promise<IpcSuccessResult | IpcErrorResult> {
    return this.serialize(() => this.startAudio())
  }

  private async startAudio(): Promise<IpcSuccessResult | IpcErrorResult> {
    if (this.isAudioEnabled) {
      log.info('Audio is already enabled')
      return { success: true }
    }
    if (drivesNoRig(this.deps.getRigChains())) {
      log.warn('Refusing to start audio: no rig is active')
      return { success: false, error: NO_ACTIVE_RIG_REFUSAL }
    }
    const audioConfig = this.deps.config.getAudioConfig()
    try {
      log.info('Enabling audio with Web Audio API...')
      const preferredCueType = this.deps.config.getPreference('activeAudioCueType')
      this.audioProcessor = new AudioCueProcessor(
        this.deps.getChainFanout(),
        this.deps.runtimeBroadcaster,
        audioConfig,
        preferredCueType,
        null,
        () => this.deps.config.getPreference('cueDomains').audioMotion.minimumHoldMs ?? 5000,
        () => this.deps.config.getPreference('cueDomains').audioMotion.probabilityPercent ?? 100,
      )
      this.audioProcessor.setOnStrobeStateChange((active) => {
        const strobeCueType = this.audioProcessor?.getEffectiveStrobeCueType() ?? null
        const strobeCue = strobeCueType
          ? AudioCueRegistry.getInstance().getCueImplementation(strobeCueType)
          : null
        this.deps.sendToAllWindows(RENDERER_RECEIVE.AUDIO_STROBE_STATE, {
          active,
          strobeCueLabel: strobeCueType ? strobeCue?.name ?? strobeCueType : null,
        })
      })
      this.audioProcessor.setOnGameModeCueChange((activeCueType) => {
        this.deps.sendToAllWindows(RENDERER_RECEIVE.AUDIO_GAME_MODE_CUE_CHANGE, {
          activeCueType,
        })
      })
      this.audioProcessor.setOnGameModeScheduleChange((info) => {
        this.deps.sendToAllWindows(RENDERER_RECEIVE.AUDIO_GAME_MODE_DEADLINE, info)
      })
      this.audioProcessor.setMotionEnabled(this.deps.config.getPreference('motionEnabled') ?? true)
      this.audioProcessor.setManualMotionRef(
        this.deps.config.getPreference('cueDomains').audioMotion.activeCueRef ?? null,
      )
      this.audioProcessor.start()
      const gameMode = this.deps.config.getAudioGameModeConfig()
      if (gameMode.enabled) {
        this.audioProcessor.enableGameMode(gameMode)
      } else if (!this.deps.config.isPreferencesHeld()) {
        // Remembered for the next start only, so failing to store it leaves audio running. An
        // automatic write, so it waits while prefs.json is held.
        await this.deps.config
          .setPreference('activeAudioCueType', this.audioProcessor.getManualPrimaryCueType())
          .catch((error: unknown) => log.error('Could not store the active audio cue type:', error))
      }
      if (this.audioDataHandler) {
        ipcMain.removeListener(RENDERER_SEND.AUDIO_DATA, this.audioDataHandler)
        this.audioDataHandler = null
      }
      this.audioDataHandler = (event, data) => {
        const fromCapture = event.sender.id === this.captureContentsId?.() && isFromRenderer(event)
        const validated = fromCapture ? validateAudioLightingData(data) : FROM_ANOTHER_PAGE
        if (!validated.ok) {
          this.invalidAudioFrameCount++
          const now = Date.now()
          if (now - this.invalidAudioFrameLastLogMs > 2000) {
            log.warn(
              `Invalid AUDIO_DATA frame (${this.invalidAudioFrameCount} since last log): ${validated.error}`,
            )
            this.invalidAudioFrameCount = 0
            this.invalidAudioFrameLastLogMs = now
          }
          return
        }
        const lightingData = validated.value
        if (this.audioProcessor && this.isAudioEnabled) {
          this.audioProcessor.processAudioData(lightingData)
        }
        this.broadcastAudioMirror?.(lightingData)
      }
      ipcMain.on(RENDERER_SEND.AUDIO_DATA, this.audioDataHandler)
      // The Audio Preview window can switch audio on with the main window closed. A main window
      // opened here misses the announcement below and picks the running audio up once it loads.
      this.openCaptureWindow?.()
      // Read again, since a save can land while the enable awaits.
      this.deps.sendToAllWindows(RENDERER_RECEIVE.AUDIO_ENABLE, this.deps.config.getAudioConfig())
      log.info('Sent audio:enable to renderer')
      this.isAudioEnabled = true
      this.deps.sendToAllWindows(RENDERER_RECEIVE.AUDIO_ENABLED_CHANGED, {
        enabled: true,
        liveInput: this.deps.getLiveInput(),
      })
      log.info('Audio enabled successfully')
      return { success: true }
    } catch (error) {
      log.error('Failed to enable audio:', error)
      this.releaseProcessor()
      this.isAudioEnabled = false
      throw error
    }
  }

  public disableAudio(): Promise<void> {
    return this.serialize(() => this.stopAudio())
  }

  /** Detach the frame listener and shut the processor down. */
  private releaseProcessor(): void {
    if (this.audioDataHandler) {
      ipcMain.removeListener(RENDERER_SEND.AUDIO_DATA, this.audioDataHandler)
      this.audioDataHandler = null
    }
    const processor = this.audioProcessor
    this.audioProcessor = null
    if (processor) {
      processor.setOnStrobeStateChange(null)
      processor.setOnGameModeCueChange(null)
      processor.setOnGameModeScheduleChange(null)
      processor.shutdown()
    }
  }

  private async stopAudio(): Promise<void> {
    if (!this.isAudioEnabled) {
      return
    }
    log.info('Disabling audio...')
    // Input, then cues, then output: the processor is stopped before the rig is cleared, so the
    // blackout is the last word on the lights. A cue that fails to stop still leaves the rig dark
    // and audio off, and its failure is thrown once the rest has run.
    const steps = new TeardownSteps(log)
    steps.run('shutting down the audio processor', () => this.releaseProcessor())
    await clearAndBlackOutChains(this.deps.getRigChains(), 'disabling Audio')
    this.deps.sendToAllWindows(RENDERER_RECEIVE.AUDIO_DISABLE, undefined)
    log.info('Sent audio:disable to renderer')
    this.isAudioEnabled = false
    this.deps.sendToAllWindows(RENDERER_RECEIVE.AUDIO_ENABLED_CHANGED, {
      enabled: false,
      liveInput: this.deps.getLiveInput(),
    })
    steps.rethrowFirst()
    log.info('Audio disabled successfully')
  }

  /**
   * Applies an already-persisted config to the running processor, after any enable or disable
   * under way. Persistence belongs to the caller: a write here races the caller's write and puts
   * the runtime-only `enabled` flag on disk.
   */
  public updateAudioConfig(config: AudioConfig): Promise<void> {
    return this.serialize(async () => {
      if (!this.isAudioEnabled || !this.audioProcessor) {
        return
      }
      this.audioProcessor.updateConfig(config)
      log.info('AudioCueProcessor configuration updated')
    })
  }

  public refreshAudioCueSelection(): void {
    if (this.audioProcessor) {
      this.audioProcessor.refreshCueSelection()
      // An automatic write, so it waits while prefs.json is held.
      const { config } = this.deps
      if (!config.getAudioGameModeConfig().enabled && !config.isPreferencesHeld()) {
        config
          .setPreference('activeAudioCueType', this.audioProcessor.getManualPrimaryCueType())
          .catch((err) => {
            log.error('Failed to persist active audio cue type:', err)
          })
      }
    }
  }

  public getAudioGameModeConfig(): AudioGameModeConfig {
    return this.deps.config.getAudioGameModeConfig()
  }

  public async setAudioGameModeConfig(config: AudioGameModeConfig): Promise<void> {
    await this.deps.config.setAudioGameModeConfig(config)
    // Applied after any enable or disable under way, which may have read the config before this.
    await this.serialize(async () => {
      const processor = this.audioProcessor
      if (!processor || !this.isAudioEnabled) {
        return
      }
      if (config.enabled) {
        if (processor.isGameModeEnabled()) {
          processor.updateGameModeConfig(config)
        } else {
          processor.enableGameMode(config)
        }
      } else if (processor.isGameModeEnabled()) {
        processor.disableGameMode()
      }
    })
  }

  public getActiveSecondaryCueType(): AudioCueType | null {
    if (this.audioProcessor) {
      return this.audioProcessor.getEffectiveSecondaryCueType()
    }
    return null
  }

  public getActiveStrobeCueType(): AudioCueType | null {
    if (this.audioProcessor) {
      return this.audioProcessor.getEffectiveStrobeCueType()
    }
    return null
  }

  public getActiveAudioCueType(): AudioCueType {
    if (this.audioProcessor) {
      return this.audioProcessor.getCurrentCueType()
    }
    const registry = AudioCueRegistry.getInstance()
    const saved = this.deps.config.getPreference('activeAudioCueType')
    if (saved && !isStrobeStyleCue(registry, saved)) {
      return saved
    }
    return firstAudioLook(registry)
  }

  public setActiveAudioCueType(cueType: AudioCueType): { success: boolean; error?: string } {
    const registry = AudioCueRegistry.getInstance()
    const available = registry.getAvailableCueTypes()
    if (!available.includes(cueType)) {
      return {
        success: false,
        error: `Cue ${cueType} is not available in enabled groups`,
      }
    }
    if (isStrobeStyleCue(registry, cueType)) {
      return {
        success: false,
        error: `Cue ${cueType} is a strobe cue, which plays only as the audio strobe`,
      }
    }
    this.deps.config.setPreference('activeAudioCueType', cueType).catch((err) => {
      log.error('Failed to persist active audio cue type:', err)
    })
    if (this.audioProcessor) {
      const applied = this.audioProcessor.setActiveCueType(cueType)
      if (!applied) {
        return {
          success: false,
          error: `Cue ${cueType} could not be activated`,
        }
      }
    }
    return { success: true }
  }

  /** The looks the audio cue picker offers, from the enabled groups or every group when none is. */
  public getAudioCueOptions(): Array<{
    id: AudioCueType
    label: string
    description: string
    groupId: string
    groupName: string
    groupDescription: string
  }> {
    const registry = AudioCueRegistry.getInstance()
    const enabledGroupIds = registry.getEnabledGroups()
    const targetGroups = enabledGroupIds.length > 0 ? enabledGroupIds : registry.getAllGroups()
    const cueMap = new Map<
      AudioCueType,
      {
        id: AudioCueType
        label: string
        description: string
        groupId: string
        groupName: string
        groupDescription: string
      }
    >()
    for (const groupId of targetGroups) {
      const group = registry.getGroup(groupId)
      if (!group) continue
      group.cues.forEach((cue) => {
        if (registry.isCueDisabled(groupId, cue.cueType) || isStrobeStyle(cue)) {
          return
        }
        cueMap.set(cue.cueType, {
          id: cue.cueType,
          label: cue.name,
          description: cue.description,
          groupId: group.id,
          groupName: group.name,
          groupDescription: group.description,
        })
      })
    }
    return Array.from(cueMap.values())
  }

  public getIsAudioEnabled(): boolean {
    return this.isAudioEnabled
  }

  public isAudioGameModeActive(): boolean {
    return this.audioProcessor?.isGameModeEnabled() ?? false
  }

  public setMotionEnabled(enabled: boolean): void {
    this.audioProcessor?.setMotionEnabled(enabled)
  }

  public setActiveAudioMotionCueRef(ref: AudioMotionCueRef | null): void {
    this.audioProcessor?.setManualMotionRef(ref)
  }
}
