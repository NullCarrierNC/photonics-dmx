import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { YargNetworkListener } from '../../listeners/YARG/YargNetworkListener'
import type { CueRuntime } from '../../cueHandlers/CueRuntime'
import { AccessoryRuntime } from '../../controllers/AccessoryRuntime'
import { AccessoryOutputState } from '../../controllers/AccessoryOutputState'
import { MasterOutputState } from '../../controllers/MasterOutputState'
import { CueType, defaultCueData, type CueData } from '../../cues/types/cueTypes'
import { smokeMachine } from '../helpers/accessories'

jest.mock('dgram', () => ({
  createSocket: jest.fn(() => ({
    bind: jest.fn((_port: number, callback: () => void) => callback()),
    close: jest.fn((callback?: () => void) => callback?.()),
    on: jest.fn(),
  })),
}))

class StubCueRuntime implements CueRuntime {
  public notifySongStart = jest.fn()
  public notifySongEnd = jest.fn()
  public handleBeat = jest.fn()
  public handleMeasure = jest.fn()
  public handleKeyframeFirst = jest.fn()
  public handleKeyframeNext = jest.fn()
  public handleKeyframePrevious = jest.fn()
  public handleCue = jest.fn(async (_cueType: CueType, _parameters: CueData): Promise<void> => {})
  public handleDrumNote = jest.fn()
  public handleGuitarNote = jest.fn()
  public handleBassNote = jest.fn()
  public handleKeysNote = jest.fn()
  public handleVocalNote = jest.fn()
  public stopActiveStrobe = jest.fn()
  public stopStarPower = jest.fn()
  public resetSessionState = jest.fn()
  public handleSongEvent = jest.fn()
  public requestMotionRepick = jest.fn()
  public expireCueSelection = jest.fn()
}

const fogger = smokeMachine({ id: 'fog', maxDurationMs: 60_000 })

function cueHeld(cueType: CueType) {
  return smokeMachine({
    id: 'cue',
    maxDurationMs: 60_000,
    channels: [{ channel: 110, onValue: 255, offValue: 0 }],
    triggers: [{ type: 'cue-types', cueTypes: [cueType] }],
  })
}

const gameplay: CueData = {
  ...defaultCueData,
  trackMode: 'tracked',
  currentScene: 'Gameplay',
  pauseState: 'Unpaused',
  fogState: false,
  bonusEffect: false,
}

const menu: CueData = { ...gameplay, currentScene: 'Menu', lightingCue: CueType.Menu }

let listener: YargNetworkListener
let cueRuntime: StubCueRuntime

/** A real YARG listener feeding a real accessory runtime, wired as the controllers wire them. */
async function start(accessories: ReturnType<typeof smokeMachine>[]) {
  const output = new AccessoryOutputState()
  output.setAccessories(accessories)
  const runtime = new AccessoryRuntime({
    output,
    master: new MasterOutputState(),
    liveInputEnabled: () => true,
    inputsHeld: () => false,
    consoleHoldsWire: () => false,
    onStatesChanged: () => {},
  })
  cueRuntime = new StubCueRuntime()
  listener = new YargNetworkListener(cueRuntime, {
    getFallbackCueTimeMs: () => 20_000,
    onFrame: (frame) => runtime.observeCueFrame(frame),
    onQuiet: () => runtime.gameWentQuiet(),
  })
  await listener.start()
  return (id: string) => output.isFiring(id)
}

beforeEach(() => {
  jest.useFakeTimers()
})

afterEach(async () => {
  await listener.shutdown()
  jest.useRealTimers()
})

describe('YARG accessory triggers through the listener', () => {
  it('ends fog-held and cue-held bursts once the game goes quiet', async () => {
    const firing = await start([fogger, cueHeld(CueType.Frenzy)])

    listener.processCueData({ ...gameplay, fogState: true, lightingCue: CueType.Frenzy })
    expect([firing('fog'), firing('cue')]).toEqual([true, true])
    jest.advanceTimersByTime(2600)

    expect([firing('fog'), firing('cue')]).toEqual([false, false])
  })

  it('fires nothing when the Fallback look takes over after the game went quiet on fog', async () => {
    const firing = await start([fogger])

    listener.processCueData({ ...gameplay, fogState: true, lightingCue: CueType.Frenzy })
    jest.advanceTimersByTime(2600)
    const seen: boolean[] = []
    for (let elapsed = 0; elapsed < 20_000; elapsed += 100) {
      jest.advanceTimersByTime(100)
      seen.push(firing('fog'))
    }

    expect(cueRuntime.handleCue.mock.calls.map(([cue]) => cue)).toContain(CueType.Fallback)
    expect(seen).not.toContain(true)
  })

  it('keeps a fog-held burst through the Fallback look while YARG still streams', async () => {
    const firing = await start([fogger])
    const blackout = { ...gameplay, fogState: true, lightingCue: CueType.Blackout_Fast }

    listener.processCueData(blackout)
    const seen: boolean[] = []
    for (let elapsed = 0; elapsed < 21_000; elapsed += 100) {
      jest.advanceTimersByTime(100)
      listener.processCueData({ ...blackout })
      seen.push(firing('fog'))
    }

    expect(cueRuntime.handleCue.mock.calls.map(([cue]) => cue)).toContain(CueType.Fallback)
    expect(seen).not.toContain(false)
  })

  it('ends a cue-held burst when the Fallback look takes over a run of blackouts', async () => {
    const firing = await start([cueHeld(CueType.Blackout_Fast)])
    const blackout = { ...gameplay, lightingCue: CueType.Blackout_Fast }

    listener.processCueData(blackout)
    expect(firing('cue')).toBe(true)
    for (let elapsed = 0; elapsed < 21_000; elapsed += 100) {
      jest.advanceTimersByTime(100)
      listener.processCueData({ ...blackout })
    }

    expect(cueRuntime.handleCue.mock.calls.map(([cue]) => cue)).toContain(CueType.Fallback)
    expect(firing('cue')).toBe(false)
  })

  it('fires a cue trigger when the same chart cue takes the look back from the Fallback', async () => {
    const firing = await start([cueHeld(CueType.Frenzy)])
    const frenzy = { ...gameplay, lightingCue: CueType.Frenzy }

    listener.processCueData(frenzy)
    for (let elapsed = 0; elapsed < 21_000; elapsed += 100) {
      jest.advanceTimersByTime(100)
      listener.processCueData({ ...gameplay, lightingCue: CueType.Keyframe_Next })
    }
    const underFallback = firing('cue')
    listener.processCueData({ ...frenzy })

    const dispatched = cueRuntime.handleCue.mock.calls.map(([cue]) => cue)
    expect(dispatched.slice(dispatched.indexOf(CueType.Fallback))).toContain(CueType.Frenzy)
    expect([underFallback, firing('cue')]).toEqual([false, true])
  })

  it('fires nothing on a lone Gameplay datagram between Menu datagrams', async () => {
    const firing = await start([fogger, cueHeld(CueType.Frenzy)])

    listener.processCueData(menu)
    listener.processCueData({ ...gameplay, fogState: true, lightingCue: CueType.Frenzy })
    const onStray = [firing('fog'), firing('cue')]
    listener.processCueData({ ...menu })

    expect(onStray).toEqual([false, false])
    expect([firing('fog'), firing('cue')]).toEqual([false, false])
  })

  it('fires on the datagram that settles a move into Gameplay', async () => {
    const firing = await start([fogger, cueHeld(CueType.Frenzy)])
    const song = { ...gameplay, fogState: true, lightingCue: CueType.Frenzy }

    listener.processCueData(menu)
    listener.processCueData(song)
    expect([firing('fog'), firing('cue')]).toEqual([false, false])
    listener.processCueData({ ...song })

    expect([firing('fog'), firing('cue')]).toEqual([true, true])
  })
})
