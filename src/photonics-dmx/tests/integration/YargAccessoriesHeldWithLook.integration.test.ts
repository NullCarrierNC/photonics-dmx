/**
 * The strobe, star power and bonus accessory triggers through a real listener, cue handler and
 * accessory runtime, wired as the controllers wire them.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { YargNetworkListener } from '../../listeners/YARG/YargNetworkListener'
import { CueHandler } from '../../cueHandlers/CueHandler'
import type { CueRuntime } from '../../cueHandlers/CueRuntime'
import { AccessoryRuntime } from '../../controllers/AccessoryRuntime'
import { AccessoryOutputState } from '../../controllers/AccessoryOutputState'
import { ChainFanout } from '../../controllers/ChainFanout'
import { DmxLightManager } from '../../controllers/DmxLightManager'
import { MasterOutputState } from '../../controllers/MasterOutputState'
import type { SongEventCondition } from '../../controllers/sequencer/interfaces'
import { CueRegistry } from '../../cues/registries/CueRegistry'
import { CueStyle, type INetCue } from '../../cues/interfaces/INetCue'
import { CueType, defaultCueData, type CueData } from '../../cues/types/cueTypes'
import { FRAME_KEEPALIVE_MS } from '../../listeners/YARG/yargFrameDispatch'
import { buildSimRig } from '../../sim/simRig'
import { smokeMachine } from '../helpers/accessories'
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
  const cue: INetCue = { cueId: id, id, style, execute, onStop: jest.fn(), retire: jest.fn() }
  return { cue, execute }
}

/** A gameplay frame on the Verse look with nothing triggered, with any field overridden. */
function frame(fields: Partial<CueData> = {}): CueData {
  return {
    ...defaultCueData,
    trackMode: 'tracked',
    currentScene: 'Gameplay',
    pauseState: 'Unpaused',
    lightingCue: CueType.Verse,
    beat: 'Off',
    keyframe: 'Off',
    beatsPerMinute: 120,
    playerStarPower: [{ amount: 0, isActive: false }],
    starPowerActiveCount: 0,
    ...fields,
  }
}

/** The strobe on, a player's star power active and the bonus effect raised. */
const triggered: Partial<CueData> = {
  strobeState: 'Strobe_Fast',
  bonusEffect: true,
  playerStarPower: [{ amount: 255, isActive: true }],
  starPowerActiveCount: 1,
}

const FALLBACK_MS = 2000
let sequencer: FakeLightingController
let handler: ListenedCueHandler
let listener: YargNetworkListener
let accessories: AccessoryOutputState
let fallback: ReturnType<typeof fakeCue>

class ListenedCueHandler extends CueHandler implements CueRuntime {
  public handleSongEvent(condition: SongEventCondition): void {
    sequencer.handleSongEvent(condition)
  }
}

beforeEach(async () => {
  jest.useFakeTimers()
  jest.setSystemTime(0)
  fallback = fakeCue('Fallback', CueStyle.Primary)
  const resolved: Partial<Record<CueType, INetCue>> = {
    [CueType.StarPower]: fakeCue('StarPower', CueStyle.Secondary).cue,
    [CueType.Verse]: fakeCue('Verse', CueStyle.Primary).cue,
    [CueType.Fallback]: fallback.cue,
    [CueType.Strobe_Fast]: fakeCue('Strobe_Fast', CueStyle.Secondary).cue,
  }
  jest
    .spyOn(CueRegistry.getInstance(), 'getCueImplementation')
    .mockImplementation((cueType) => resolved[cueType] ?? null)
  jest.spyOn(CueRegistry.getInstance(), 'getRandomMotionCue').mockReturnValue(null)
  sequencer = fakeLightingController()
  accessories = new AccessoryOutputState()
  accessories.setAccessories([
    smokeMachine({ id: 'strobe', maxDurationMs: 60_000, triggers: [{ type: 'strobe' }] }),
    smokeMachine({ id: 'star', maxDurationMs: 60_000, triggers: [{ type: 'star-power' }] }),
    smokeMachine({ id: 'bonus', maxDurationMs: 60_000, triggers: [{ type: 'bonus-effect' }] }),
  ])
  const accessoryRuntime = new AccessoryRuntime({
    output: accessories,
    master: new MasterOutputState(),
    liveInputEnabled: () => true,
    inputsHeld: () => false,
    consoleHoldsWire: () => false,
    onStatesChanged: () => {},
  })
  const fanout = new ChainFanout()
  fanout.strobeState.on('change', (slot: unknown) => accessoryRuntime.strobeChanged(slot !== null))
  fanout.lookHeld.on('change', (held: boolean) => accessoryRuntime.lookHeldChanged(held))
  handler = new ListenedCueHandler(new DmxLightManager(buildSimRig(4, 4, 0)), sequencer, {
    strobeState: fanout.strobeState,
    starPowerShows: fanout.starPowerShows,
    lookHeld: fanout.lookHeld,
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

const firing = () => ({
  strobe: accessories.isFiring('strobe'),
  star: accessories.isFiring('star'),
  bonus: accessories.isFiring('bonus'),
})
const none = { strobe: false, star: false, bonus: false }
const all = { strobe: true, star: true, bonus: true }

describe('YARG accessories held back with the look', () => {
  it('holds the strobe, star power and bonus triggers back through a chart blackout and fires them as the look returns', () => {
    send(frame())
    send(frame({ lightingCue: CueType.Blackout_Fast }))
    send(frame({ lightingCue: CueType.Blackout_Fast, ...triggered }))
    expect(firing()).toEqual(none)

    send(frame({ ...triggered, bonusEffect: false }))
    send(frame(triggered))
    expect(firing()).toEqual(all)
  })

  it('holds them back while the Fallback plays and fires them as a look takes it back', () => {
    send(frame())
    for (let elapsed = 0; elapsed <= FALLBACK_MS + 600; elapsed += FRAME_KEEPALIVE_MS) {
      send(frame({ lightingCue: CueType.Blackout_Fast }))
    }
    expect(fallback.execute).toHaveBeenCalled()
    send(frame({ lightingCue: CueType.Blackout_Fast, ...triggered }))
    expect(firing()).toEqual(none)

    send(frame({ ...triggered, bonusEffect: false }))
    send(frame(triggered))
    expect(firing()).toEqual(all)
  })

  it('ends the bursts when a chart blackout takes the look', () => {
    send(frame())
    send(frame({ ...triggered, bonusEffect: false }))
    send(frame(triggered))
    expect(firing()).toEqual(all)

    send(frame({ lightingCue: CueType.Blackout_Fast, ...triggered }))
    expect(firing()).toEqual(none)
  })

  it('fires star power again as the look returns with it still active, and not the bonus it dropped', () => {
    send(frame())
    send(frame({ ...triggered, bonusEffect: false }))
    send(frame(triggered))
    send(frame({ lightingCue: CueType.Blackout_Fast, ...triggered }))
    expect(firing()).toEqual(none)

    send(frame(triggered))
    expect(firing()).toMatchObject({ star: true, bonus: false })
  })

  it('fires nothing as the cue handler shuts down during a chart blackout with star power active', () => {
    send(frame())
    send(frame({ lightingCue: CueType.Blackout_Fast, ...triggered }))

    handler.shutdown()

    expect(firing()).toEqual(none)
  })
})
