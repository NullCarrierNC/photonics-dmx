import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'

import { YargNetworkListener } from '../../listeners/YARG/YargNetworkListener'
import { CueHandler } from '../../cueHandlers/CueHandler'
import { RigClaimState } from '../../cueHandlers/RigClaimState'
import { AccessoryRuntime } from '../../controllers/AccessoryRuntime'
import { AccessoryOutputState } from '../../controllers/AccessoryOutputState'
import { MasterOutputState } from '../../controllers/MasterOutputState'
import { smokeMachine } from '../helpers/accessories'
import type { CueRuntime } from '../../cueHandlers/CueRuntime'
import { CueRegistry } from '../../cues/registries/CueRegistry'
import { CueStyle, INetCue } from '../../cues/interfaces/INetCue'
import { CueData, CueType, defaultCueData } from '../../cues/types/cueTypes'
import { DmxLightManager } from '../../controllers/DmxLightManager'
import { StrobeStateManager } from '../../controllers/StrobeStateManager'
import type {
  ILightingController,
  SongEventCondition,
} from '../../controllers/sequencer/interfaces'
import { buildSimRig } from '../../sim/simRig'
import { FRAME_KEEPALIVE_MS } from '../../listeners/YARG/yargFrameDispatch'
import { DEFAULT_STROBE_WATCHDOG_MS } from '../../processors/strobeWatchdog'
import { evaluateEventCondition } from '../../cues/node/runtime/GraphExecutionPolicy'
import {
  fakeLightingController,
  type FakeLightingController,
} from '../helpers/fakeLightingController'

jest.mock('dgram', () => ({
  createSocket: jest.fn(() => ({
    bind: jest.fn((_port: number, callback: () => void) => callback()),
    close: jest.fn((callback?: () => void) => callback?.()),
    on: jest.fn(),
  })),
}))

function fakeCue(id: string, style: CueStyle) {
  const execute = jest.fn<INetCue['execute']>()
  const onStop = jest.fn<(sequencer: ILightingController) => void>()
  const cue: INetCue = { cueId: id, id, style, execute, onStop, retire: jest.fn() }
  return { cue, execute, onStop }
}

/** A gameplay Verse frame with each listed player's star power on or off. */
function frame(active: boolean[], overrides: Partial<CueData> = {}): CueData {
  return {
    ...defaultCueData,
    trackMode: 'tracked',
    currentScene: 'Gameplay',
    pauseState: 'Unpaused',
    lightingCue: CueType.Verse,
    beat: 'Off',
    keyframe: 'Off',
    playerStarPower: active.map((isActive) => ({ amount: isActive ? 255 : 0, isActive })),
    starPowerActiveCount: active.filter(Boolean).length,
    ...overrides,
  }
}

const FALLBACK_MS = 2000

let starPower: ReturnType<typeof fakeCue>
let verse: ReturnType<typeof fakeCue>
let fallback: ReturnType<typeof fakeCue>
let sequencer: FakeLightingController
let handler: ListenedCueHandler
let listener: YargNetworkListener
let accessories: AccessoryOutputState

/** The cue handler the listener drives, handing song events to its sequencer as a fan-out does. */
class ListenedCueHandler extends CueHandler implements CueRuntime {
  public handleSongEvent(condition: SongEventCondition): void {
    sequencer.handleSongEvent(condition)
  }
}

beforeEach(async () => {
  jest.useFakeTimers()
  jest.setSystemTime(0)
  starPower = fakeCue('StarPower', CueStyle.Secondary)
  verse = fakeCue('Verse', CueStyle.Primary)
  fallback = fakeCue('Fallback', CueStyle.Primary)
  const resolved: Partial<Record<CueType, INetCue>> = {
    [CueType.StarPower]: starPower.cue,
    [CueType.Verse]: verse.cue,
    [CueType.Fallback]: fallback.cue,
  }
  jest
    .spyOn(CueRegistry.getInstance(), 'getCueImplementation')
    .mockImplementation((cueType) => resolved[cueType] ?? null)
  jest.spyOn(CueRegistry.getInstance(), 'getRandomMotionCue').mockReturnValue(null)
  sequencer = fakeLightingController()
  accessories = new AccessoryOutputState()
  accessories.setAccessories([
    smokeMachine({ id: 'star', maxDurationMs: 60_000, triggers: [{ type: 'star-power' }] }),
  ])
  const accessoryRuntime = new AccessoryRuntime({
    output: accessories,
    master: new MasterOutputState(),
    liveInputEnabled: () => true,
    inputsHeld: () => false,
    consoleHoldsWire: () => false,
    onStatesChanged: () => {},
  })
  const lookHeld = new RigClaimState()
  lookHeld.on('change', (held: boolean) => accessoryRuntime.lookHeldChanged(held))
  handler = new ListenedCueHandler(new DmxLightManager(buildSimRig(4, 4, 0)), sequencer, {
    strobeState: new StrobeStateManager(),
    starPowerShows: new RigClaimState(),
    lookHeld,
  })
  handler.setMotionEnabled(false)
  listener = new YargNetworkListener(handler, {
    getFallbackCueTimeMs: () => FALLBACK_MS,
    onFrame: (data) => accessoryRuntime.observeCueFrame(data),
  })
  await listener.start()
})

afterEach(async () => {
  await listener.shutdown()
  handler.shutdown()
  jest.useRealTimers()
  jest.restoreAllMocks()
})

/** Sends a frame a keepalive after the last, so the listener forwards it. */
function send(data: CueData): void {
  jest.advanceTimersByTime(FRAME_KEEPALIVE_MS + 1)
  listener.processCueData(data)
}

const STAR_POWER_EVENTS = ['star-power-1-on', 'star-power-1-off']

/** The star power events an event node in the Verse look fires on, on its latest run. */
function firedInVerse(): string[] {
  const data = verse.execute.mock.calls.at(-1)?.[0]
  return STAR_POWER_EVENTS.filter((event) => data && evaluateEventCondition('yarg', event, data))
}

const waited = (): SongEventCondition[] =>
  sequencer.handleSongEvent.mock.calls.map(([event]) => event)

describe('YARG star power through the listener and a real cue handler', () => {
  it('starts no star power run on frames with nobody active after silence stopped it', () => {
    send(frame([true]))
    send(frame([true]))
    jest.advanceTimersByTime(DEFAULT_STROBE_WATCHDOG_MS + 600)
    expect(starPower.onStop).toHaveBeenCalledTimes(1)
    starPower.execute.mockClear()

    send(frame([false]))
    send(frame([false]))
    send(frame([false]))

    expect(starPower.execute).not.toHaveBeenCalled()
  })

  it('starts no star power run when the Fallback ends on the frame star power ends', () => {
    send(frame([true]))
    send(frame([true]))
    const blackout = (): CueData => frame([true], { lightingCue: CueType.Blackout_Fast })
    for (let elapsed = 0; elapsed <= FALLBACK_MS + 600; elapsed += FRAME_KEEPALIVE_MS) {
      send(blackout())
    }
    starPower.execute.mockClear()

    send(frame([false]))
    send(frame([false]))

    expect(starPower.execute).not.toHaveBeenCalled()
  })

  it('fires an event node and a wait on a star power edge on the same frame', () => {
    send(frame([false]))
    const perFrame: Array<{ eventNode: string[]; wait: SongEventCondition[] }> = []
    for (const active of [true, true, true, false, false]) {
      verse.execute.mockClear()
      sequencer.handleSongEvent.mockClear()
      send(frame([active]))
      perFrame.push({ eventNode: firedInVerse(), wait: waited() })
    }

    expect(perFrame).toEqual([
      { eventNode: [], wait: [] },
      { eventNode: ['star-power-1-on'], wait: ['star-power-1-on'] },
      { eventNode: [], wait: [] },
      { eventNode: ['star-power-1-off'], wait: ['star-power-1-off'] },
      { eventNode: [], wait: [] },
    ])
  })

  it('gives an event node and a wait an on then an off for a one-frame star power', () => {
    send(frame([false]))
    send(frame([true]))
    verse.execute.mockClear()
    sequencer.handleSongEvent.mockClear()

    send(frame([false]))

    expect(firedInVerse()).toEqual(STAR_POWER_EVENTS)
    expect(waited()).toEqual(STAR_POWER_EVENTS)
  })

  it('fires the Star power accessory on the game star power when no StarPower cue resolves', () => {
    jest
      .spyOn(CueRegistry.getInstance(), 'getCueImplementation')
      .mockImplementation((cueType) => (cueType === CueType.Verse ? verse.cue : null))

    send(frame([false, true]))
    expect(starPower.execute).not.toHaveBeenCalled()
    expect(accessories.isFiring('star')).toBe(true)

    send(frame([false, false]))
    expect(accessories.isFiring('star')).toBe(false)
  })

  it('holds the Star power accessory back through a chart blackout and fires it as the look returns', () => {
    send(frame([true]))
    expect(accessories.isFiring('star')).toBe(true)

    send(frame([true], { lightingCue: CueType.Blackout_Fast }))
    send(frame([true], { lightingCue: CueType.Blackout_Fast }))
    expect(accessories.isFiring('star')).toBe(false)

    send(frame([true]))
    expect(accessories.isFiring('star')).toBe(true)
  })

  it('holds the Star power accessory back while the Fallback plays and fires it as the look returns', () => {
    send(frame([true]))
    const blackout = (): CueData => frame([true], { lightingCue: CueType.Blackout_Fast })
    for (let elapsed = 0; elapsed <= FALLBACK_MS + 600; elapsed += FRAME_KEEPALIVE_MS) {
      send(blackout())
    }
    expect(fallback.execute).toHaveBeenCalled()
    expect(accessories.isFiring('star')).toBe(false)

    send(frame([true]))
    expect(accessories.isFiring('star')).toBe(true)
  })
})
