import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { rgbMovingHeadLight } from '../helpers/testFixtures'
import { Sequencer } from '../../controllers/sequencer/Sequencer'
import { LightTransitionController } from '../../controllers/sequencer/LightTransitionController'
import { LightStateManager } from '../../controllers/sequencer/LightStateManager'
import { DmxLightManager } from '../../controllers/DmxLightManager'
import { DmxPublisher, type PublisherTiming } from '../../controllers/DmxPublisher'
import { OutputFaultHold } from '../../controllers/OutputFaultHold'
import { StrobeStateManager } from '../../controllers/StrobeStateManager'
import type { PublisherSenders } from '../../controllers/SenderManager'
import { getEffectSingleColor } from '../../effects/effectSingleColor'
import type { ClockSource } from '../../controllers/sequencer/Clock'
import type { ResolvedMotionPatternSetting } from '../../cues/node/compiler/ActionEffectFactory'
import { ConfigStrobeType, type DmxRig, type LightingConfiguration, type RGBIO } from '../../types'
import { OutputPacing } from '../../controllers/outputPacing'

const RED: RGBIO = { red: 255, green: 0, blue: 0, intensity: 255, opacity: 1, blendMode: 'replace' }
const TILT_CHANNEL = 6
const LAYER = 120

const sweep: ResolvedMotionPatternSetting = {
  pattern: 'linear-sweep',
  speedHz: 0.1,
  sizeDeg: 20,
  fanSpreadDeg: 0,
  panWaveform: 'sine',
  tiltWaveform: 'cosine',
  panAmplitudeDeg: 0,
  tiltAmplitudeDeg: 60,
  panPhaseOffsetDeg: 0,
  panFreqMultiplier: 1,
  tiltFreqMultiplier: 1,
  linearSweepAxis: 'vertical',
  gimbalCompensation: false,
  bearingDeg: 180,
  reverse: false,
}

/** Time moves in fine steps, and the ticks fire only every `tickMs`, as the app's clock does. */
class SteppedClock implements ClockSource {
  public now = 0
  private readonly callbacks = new Set<(deltaTime: number) => void>()
  private ticks = 0

  constructor(private readonly tickMs: number) {}

  getIntervalMs(): number {
    return this.tickMs
  }
  onTick(callback: (deltaTime: number) => void): void {
    this.callbacks.add(callback)
  }
  offTick(callback: (deltaTime: number) => void): void {
    this.callbacks.delete(callback)
  }
  start(): void {}
  stop(): void {}
  isActive(): boolean {
    return true
  }
  getCurrentTimeMs(): number {
    return this.now
  }
  getAbsoluteTimeMs(): number {
    return this.now
  }
  getTickCount(): number {
    return this.ticks
  }
  destroy(): void {
    this.callbacks.clear()
  }
  fire(): void {
    this.ticks++
    for (const callback of [...this.callbacks]) callback(this.tickMs)
  }
}

type TimerHandle = ReturnType<typeof setTimeout>

/** The publisher's timers, fired at their own due times on the stepped clock. */
class StepTimers implements PublisherTiming {
  private readonly timers = new Map<TimerHandle, { due: number; run: () => void }>()

  constructor(private readonly clock: SteppedClock) {}

  now(): number {
    return this.clock.now
  }
  setTimer(run: () => void, ms: number): TimerHandle {
    // A timer cleared at once is the handle, and runDue fires `run` on the stepped clock.
    const handle = setTimeout(() => {}, 0)
    clearTimeout(handle)
    this.timers.set(handle, { due: this.clock.now + ms, run })
    return handle
  }
  clearTimer(handle: TimerHandle): void {
    this.timers.delete(handle)
  }
  runDue(): void {
    for (;;) {
      let next: [TimerHandle, { due: number; run: () => void }] | undefined
      for (const entry of this.timers) {
        if (entry[1].due <= this.clock.now && (!next || entry[1].due < next[1].due)) next = entry
      }
      if (!next) return
      this.timers.delete(next[0])
      next[1].run()
    }
  }
}

const flushMicrotasks = async (): Promise<void> => {
  await Promise.resolve()
  await Promise.resolve()
}

type SwapRig = {
  sequencer: Sequencer
  lights: ReturnType<DmxLightManager['getLights']>
  /** Tilt of every buffer the sender got, with the time it went out. */
  sent: Array<{ ms: number; tilt: number | undefined }>
  advanceTo: (ms: number) => Promise<void>
  dispose: () => void
}

const STEP_MS = 0.25

/**
 * One moving head through the real sequencer, publisher and output governor, with the clock
 * ticking every `tickMs` and the publisher's timers firing between ticks.
 */
function buildRig(tickMs: number, rateHz: number): SwapRig {
  const clock = new SteppedClock(tickMs)
  const nowSpy = jest.spyOn(performance, 'now').mockImplementation(() => clock.now)
  const light = rgbMovingHeadLight({ id: 'mh1', group: 'front', position: 1 })
  const config: LightingConfiguration = {
    numLights: 1,
    lightLayout: { id: 'front-back', label: 'Front and back' },
    strobeType: ConfigStrobeType.None,
    frontLights: [light],
    backLights: [],
    strobeLights: [],
  }
  const rig: DmxRig = { id: 'rig', name: 'rig', active: true, config }
  const lightStateManager = new LightStateManager()
  const sequencer = new Sequencer(
    new LightTransitionController(lightStateManager),
    clock,
    '',
    new OutputPacing(),
  )
  const timers = new StepTimers(clock)
  const sent: SwapRig['sent'] = []
  const senders: PublisherSenders = {
    send: (_wireId, universe) => {
      sent.push({ ms: clock.now, tilt: universe[TILT_CHANNEL] })
      return Promise.resolve(true)
    },
    sendIpc: () => {},
    getEnabledWireSenders: () => ['sacn'],
    isIpcEnabled: () => false,
  }
  const publisher = new DmxPublisher(senders, null, new StrobeStateManager(), {
    outputPacing: new OutputPacing(),
    faultHold: new OutputFaultHold(),
    outputRateHz: rateHz,
    timing: timers,
  })
  publisher.setRigChains([{ rigId: 'rig', lightStateManager }])
  publisher.updateActiveRigs([rig])

  let nextTick = tickMs
  const advanceTo = async (target: number): Promise<void> => {
    while (clock.now + 1e-9 < target) {
      clock.now = Math.min(target, clock.now + STEP_MS)
      if (clock.now + 1e-9 >= nextTick) {
        clock.now = nextTick
        clock.fire()
        nextTick += tickMs
        await flushMicrotasks()
      }
      timers.runDue()
      await flushMicrotasks()
    }
  }
  return {
    sequencer,
    lights: new DmxLightManager(config, 'rig', 'rig').getLights(['front'], 'all'),
    sent,
    advanceTo,
    dispose: () => {
      publisher.shutdown()
      sequencer.shutdown()
      nowSpy.mockRestore()
    },
  }
}

let active: SwapRig | null = null

afterEach(() => {
  active?.dispose()
  active = null
})

/**
 * Runs a pattern on a lit head, applies `swap` at `swapAtMs` between ticks, and returns the tilt of
 * each buffer sent from the swap on, with the tilt the head parks at when nothing aims it.
 */
async function sendsAfterSwap(
  tickMs: number,
  rateHz: number,
  swapAtMs: number,
  swap: (rig: SwapRig) => void,
): Promise<{ home: number | undefined; tilts: Array<number | undefined> }> {
  const rig = buildRig(tickMs, rateHz)
  active = rig
  rig.sequencer.setEffect(
    'look',
    getEffectSingleColor({ color: RED, duration: 0, lights: rig.lights }),
  )
  await rig.advanceTo(tickMs)
  const home = rig.sent[0]?.tilt
  rig.sequencer.addMotionPattern('old', sweep, rig.lights, LAYER, 0)
  await rig.advanceTo(swapAtMs)
  const cut = rig.sent.length
  swap(rig)
  await flushMicrotasks()
  await rig.advanceTo(swapAtMs + 80)
  const tilts = rig.sent.slice(cut).map((frame) => frame.tilt)
  rig.dispose()
  active = null
  return { home, tilts }
}

/** Swap moments half a millisecond apart across 70 ms, each off the tick boundaries. */
const SWAP_PHASES = Array.from({ length: 140 }, (_, k) => 200 + k * 0.5 + 0.1)

/** The swap moments at which a buffer carrying the home tilt went out. */
async function phasesSendingHome(
  tickMs: number,
  rateHz: number,
  swap: (rig: SwapRig) => void,
): Promise<number[]> {
  const homed: number[] = []
  for (const swapAtMs of SWAP_PHASES) {
    const { home, tilts } = await sendsAfterSwap(tickMs, rateHz, swapAtMs, swap)
    expect(home).toBeDefined()
    expect(tilts.length).toBeGreaterThan(0)
    if (tilts.includes(home)) homed.push(swapAtMs)
  }
  return homed
}

describe('motion pattern swaps on the wire', () => {
  it.each([
    [10, 44],
    [10, 30],
    [25, 44],
  ])(
    'a pattern replaced by another between %i ms ticks at %i Hz output never sends the head home',
    async (tickMs, rateHz) => {
      const homed = await phasesSendingHome(tickMs, rateHz, ({ sequencer, lights }) => {
        sequencer.removeMotionPattern('old')
        sequencer.addMotionPattern('new', { ...sweep, tiltAmplitudeDeg: 50 }, lights, LAYER, 0)
      })
      expect(homed).toEqual([])
    },
  )

  it('a pattern re-added under its name with new settings never sends the head home', async () => {
    const homed = await phasesSendingHome(10, 44, ({ sequencer, lights }) => {
      sequencer.addMotionPattern(
        'old',
        { ...sweep, speedHz: 0.2, tiltAmplitudeDeg: 50 },
        lights,
        LAYER,
        0,
      )
    })
    expect(homed).toEqual([])
  })
})
