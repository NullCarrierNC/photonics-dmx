import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'

import { CueHandler } from '../../cueHandlers/CueHandler'
import { RigClaimState } from '../../cueHandlers/RigClaimState'
import { CueRegistry } from '../../cues/registries/CueRegistry'
import { CueStyle, INetCue } from '../../cues/interfaces/INetCue'
import { CueData, CueType, defaultCueData } from '../../cues/types/cueTypes'
import { DmxLightManager } from '../../controllers/DmxLightManager'
import { StrobeStateManager } from '../../controllers/StrobeStateManager'
import { evaluateEventCondition } from '../../cues/node/runtime/GraphExecutionPolicy'
import {
  fakeLightingController,
  type FakeLightingController,
} from '../helpers/fakeLightingController'

type FakeCue = INetCue & { execute: jest.Mock; onStop: jest.Mock }

function makeFakeCue(style: CueStyle, id: string): FakeCue {
  return {
    cueId: id,
    id,
    style,
    execute: jest.fn(),
    onStop: jest.fn(),
    onStopEveryRig: jest.fn(),
  } as unknown as FakeCue
}

/** The slot never reaches the light manager. */
const lightManager = {} as unknown as DmxLightManager

/** A gameplay frame with each listed player's star power on or off. */
function frame(...active: boolean[]): CueData {
  return {
    ...defaultCueData,
    currentScene: 'Gameplay',
    trackMode: 'tracked',
    lightingCue: CueType.Chorus,
    playerStarPower: active.map((isActive) => ({ amount: isActive ? 255 : 0, isActive })),
    starPowerActiveCount: active.filter(Boolean).length,
  }
}

describe('CueHandler star power slot', () => {
  let registry: CueRegistry
  let sequencer: FakeLightingController
  let starPower: FakeCue
  let chorus: FakeCue
  let verse: FakeCue
  let strobe: FakeCue
  let resolved: Partial<Record<CueType, INetCue | null>>
  let handler: CueHandler
  /** Each answer the shared star power claim gave, in order. */
  let shown: boolean[]

  beforeEach(() => {
    registry = CueRegistry.getInstance()
    sequencer = fakeLightingController()
    starPower = makeFakeCue(CueStyle.Secondary, 'StarPower')
    chorus = makeFakeCue(CueStyle.Primary, 'Chorus')
    verse = makeFakeCue(CueStyle.Primary, 'Verse')
    strobe = makeFakeCue(CueStyle.Secondary, 'Strobe_Fast')
    resolved = {
      [CueType.StarPower]: starPower,
      [CueType.Chorus]: chorus,
      [CueType.Verse]: verse,
      [CueType.Strobe_Fast]: strobe,
    }
    jest
      .spyOn(registry, 'getCueImplementation')
      .mockImplementation((cueType) => resolved[cueType] ?? null)
    jest.spyOn(registry, 'getRandomMotionCue').mockReturnValue(null)
    const starPowerShows = new RigClaimState()
    shown = []
    starPowerShows.on('change', (answer: boolean) => shown.push(answer))
    handler = new CueHandler(lightManager, sequencer, {
      strobeState: new StrobeStateManager(),
      starPowerShows,
    })
    handler.setMotionEnabled(false)
  })

  afterEach(() => {
    handler.shutdown()
    jest.restoreAllMocks()
  })

  /** Dispatch one frame the way the listener does: the lighting cue, then star power. */
  async function play(data: CueData): Promise<void> {
    await handler.handleCue(CueType.Chorus, data)
    await handler.handleCue(CueType.StarPower, data)
  }

  /** The frame each execution of `cue` ran with. */
  const runsOf = (cue: FakeCue): CueData[] =>
    cue.execute.mock.calls.map((call) => call[0] as CueData)

  const STAR_POWER_EVENTS = [
    'star-power-1-on',
    'star-power-2-on',
    'star-power-1-off',
    'star-power-2-off',
  ]
  /** The star power events an event node on `data` fires on. */
  const fired = (data: CueData): string[] =>
    STAR_POWER_EVENTS.filter((event) => evaluateEventCondition('yarg', event, data))
  /** The star power events the sequencer's waits have had. */
  const waited = (): unknown[] => sequencer.handleSongEvent.mock.calls.map(([event]) => event)

  it('starts on the rising edge and runs again on each frame while a player is active', async () => {
    await play(frame(true))
    expect(starPower.execute).toHaveBeenCalledTimes(1)

    await play(frame(true))
    await play(frame(true))
    expect(starPower.execute).toHaveBeenCalledTimes(3)
    expect(starPower.onStop).not.toHaveBeenCalled()
  })

  it('runs the frame the last player ends on, then stays held idle', async () => {
    await play(frame(true))
    await play(frame(false))

    expect(starPower.execute).toHaveBeenCalledTimes(2)
    expect(runsOf(starPower)[1].playerStarPower?.[0].isActive).toBe(false)
    expect(starPower.onStop).not.toHaveBeenCalled()

    await play(frame(true))
    expect(starPower.execute).toHaveBeenCalledTimes(3)
    expect(starPower.onStop).not.toHaveBeenCalled()
  })

  it('stopStarPower stops the running cue, and the next frame starts it again', async () => {
    await play(frame(true))
    handler.stopStarPower()
    expect(starPower.onStop).toHaveBeenCalledTimes(1)

    handler.stopStarPower()
    expect(starPower.onStop).toHaveBeenCalledTimes(1)

    await play(frame(true))
    expect(starPower.execute).toHaveBeenCalledTimes(2)
  })

  it('stops the running cue when another implementation resolves', async () => {
    await play(frame(true))
    const other = makeFakeCue(CueStyle.Secondary, 'StarPower')
    resolved[CueType.StarPower] = other

    await play(frame(true))

    expect(starPower.onStop).toHaveBeenCalledTimes(1)
    expect(other.execute).toHaveBeenCalledTimes(1)
  })

  it('stops the running cue when no implementation resolves', async () => {
    await play(frame(true))
    resolved[CueType.StarPower] = null

    await play(frame(true))

    expect(starPower.onStop).toHaveBeenCalledTimes(1)
    expect(starPower.execute).toHaveBeenCalledTimes(1)
  })

  it('is swallowed while a chart blackout holds and leaves the hold in place', async () => {
    await play(frame(true))
    await handler.handleCue(CueType.Blackout_Fast, frame(true))
    expect(starPower.onStop).toHaveBeenCalledTimes(1)

    await handler.handleCue(CueType.StarPower, frame(true))
    await handler.handleCue(CueType.Strobe_Fast, { ...frame(true), strobeState: 'Strobe_Fast' })
    expect(starPower.execute).toHaveBeenCalledTimes(1)
    expect(strobe.execute).not.toHaveBeenCalled()

    await play(frame(true))
    expect(starPower.execute).toHaveBeenCalledTimes(2)
  })

  it('keeps running across a new primary cue', async () => {
    await play(frame(true))
    await handler.handleCue(CueType.Verse, { ...frame(true), lightingCue: CueType.Verse })
    await handler.handleCue(CueType.StarPower, frame(true))

    expect(chorus.onStop).toHaveBeenCalledTimes(1)
    expect(starPower.onStop).not.toHaveBeenCalled()
    expect(starPower.execute).toHaveBeenCalledTimes(2)
  })

  it('keeps running when the secondary overlay beside it is replaced or ends', async () => {
    const sweep = makeFakeCue(CueStyle.Secondary, 'Sweep')
    const searchlights = makeFakeCue(CueStyle.Secondary, 'Searchlights')
    resolved[CueType.Sweep] = sweep
    resolved[CueType.Searchlights] = searchlights
    await play(frame(true))
    await play(frame(true))
    await handler.handleCue(CueType.Sweep, frame(true))

    await handler.handleCue(CueType.Searchlights, frame(true))
    expect(sweep.onStop).toHaveBeenCalledTimes(1)
    resolved[CueType.Searchlights] = null
    await handler.handleCue(CueType.Searchlights, frame(true))
    expect(searchlights.onStop).toHaveBeenCalledTimes(1)

    expect(starPower.onStop).not.toHaveBeenCalled()
    sequencer.handleSongEvent.mockClear()
    await handler.handleCue(CueType.StarPower, frame(true, true))
    expect(sequencer.handleSongEvent.mock.calls).toEqual([['star-power-2-on']])
  })

  it('runs no motion selection and leaves the lighting cue history alone', async () => {
    const select = jest.spyOn(handler.getMotionCoordinator(), 'select')
    const clear = jest.spyOn(handler.getMotionCoordinator(), 'clear')
    await handler.handleCue(CueType.StarPower, frame(true))
    expect(select).not.toHaveBeenCalled()
    expect(clear).not.toHaveBeenCalled()

    await play(frame(true))
    await play(frame(true))
    expect(runsOf(chorus).at(-1)?.executionCount).toBe(2)
    expect(runsOf(starPower).at(-1)?.executionCount).toBe(2)
  })

  it('hands the overlay each frame its players events against the frame before', async () => {
    await play(frame(true, false))
    await play(frame(true, false))
    await play(frame(true, true))
    await play(frame(false, true))

    expect(runsOf(starPower).map(fired)).toEqual([
      [],
      ['star-power-1-on'],
      ['star-power-2-on'],
      ['star-power-1-off'],
    ])
  })

  it('starts a run without events and gives every active player an on event on the next frame', async () => {
    await play(frame(true, true))
    expect(waited()).toEqual([])
    expect(fired(runsOf(starPower)[0])).toEqual([])

    await play(frame(true, true))
    expect(waited()).toEqual(['star-power-1-on', 'star-power-2-on'])
    expect(fired(runsOf(starPower)[1])).toEqual(['star-power-1-on', 'star-power-2-on'])
  })

  it('gives the look, the overlay and the waits the same events on the same frame', async () => {
    const perFrame: Array<{ look: string[]; overlay: string[]; waits: unknown[] }> = []
    for (const players of [[true], [true], [false], [false]]) {
      chorus.execute.mockClear()
      starPower.execute.mockClear()
      sequencer.handleSongEvent.mockClear()
      await play(frame(...players))
      const overlay = runsOf(starPower)[0]
      perFrame.push({
        look: fired(runsOf(chorus)[0]),
        overlay: overlay ? fired(overlay) : [],
        waits: waited(),
      })
    }

    expect(perFrame).toEqual([
      { look: [], overlay: [], waits: [] },
      { look: ['star-power-1-on'], overlay: ['star-power-1-on'], waits: ['star-power-1-on'] },
      { look: ['star-power-1-off'], overlay: ['star-power-1-off'], waits: ['star-power-1-off'] },
      { look: [], overlay: [], waits: [] },
    ])
  })

  it('gives a one-frame star power an on then an off on the frame after it', async () => {
    await play(frame(false))
    await play(frame(true))
    await play(frame(false))

    const [lastChorus] = runsOf(chorus).slice(-1)
    expect(fired(lastChorus)).toEqual(['star-power-1-on', 'star-power-1-off'])
    expect(fired(runsOf(starPower).slice(-1)[0])).toEqual(['star-power-1-on', 'star-power-1-off'])
    expect(waited()).toEqual(['star-power-1-on', 'star-power-1-off'])
  })

  it('starts no run on a frame with no player active after a stop', async () => {
    await play(frame(true))
    await play(frame(true))
    handler.stopStarPower()
    starPower.execute.mockClear()

    await play(frame(false))
    await play(frame(false))

    expect(starPower.execute).not.toHaveBeenCalled()
    expect(waited().at(-1)).toBe('star-power-1-off')
  })

  it('leaves the events alone for a look whose frame reports no star power', async () => {
    await play(frame(true))
    await play(frame(true))
    sequencer.handleSongEvent.mockClear()
    chorus.execute.mockClear()

    await handler.handleCue(CueType.Chorus, {
      ...frame(),
      playerStarPower: undefined,
      starPowerActiveCount: undefined,
    })
    await play(frame(true))

    expect(runsOf(chorus).map(fired)).toEqual([[], []])
    expect(waited()).toEqual([])
  })

  it('holds the overlay back while the Fallback is the look', async () => {
    const fallback = { ...frame(true), lightingCue: CueType.Fallback }
    await handler.handleCue(CueType.Fallback, fallback)
    await handler.handleCue(CueType.StarPower, fallback)
    await handler.handleCue(CueType.StarPower, fallback)
    expect(starPower.execute).not.toHaveBeenCalled()

    await play(frame(true))
    expect(starPower.execute).toHaveBeenCalledTimes(1)
  })

  it('hands each player edge to the sequencer', async () => {
    await play(frame(true, false))
    await play(frame(true, false))
    expect(sequencer.handleSongEvent.mock.calls).toEqual([['star-power-1-on']])

    sequencer.handleSongEvent.mockClear()
    await play(frame(true, false))
    expect(sequencer.handleSongEvent).not.toHaveBeenCalled()

    await play(frame(false, true))
    expect(sequencer.handleSongEvent.mock.calls).toEqual([
      ['star-power-1-off'],
      ['star-power-2-on'],
    ])
  })

  it('hands the edges on after the cue has started its run', async () => {
    await play(frame(true))
    const order: string[] = []
    starPower.execute.mockImplementation(() => {
      order.push('execute')
      return Promise.resolve()
    })
    sequencer.handleSongEvent.mockImplementation((condition) => {
      order.push(condition)
    })

    await handler.handleCue(CueType.StarPower, frame(true))

    expect(order).toEqual(['execute', 'star-power-1-on'])
  })

  it('a run started again after a stop gets its on edges again', async () => {
    await play(frame(true))
    await play(frame(true))
    expect(sequencer.handleSongEvent.mock.calls).toEqual([['star-power-1-on']])

    sequencer.handleSongEvent.mockClear()
    handler.stopStarPower()
    await play(frame(true))
    expect(sequencer.handleSongEvent).not.toHaveBeenCalled()

    await play(frame(true))
    expect(sequencer.handleSongEvent.mock.calls).toEqual([['star-power-1-on']])
  })

  it('a new implementation starts without edges and gets them on its next frame', async () => {
    await play(frame(true))
    await play(frame(true))
    const other = makeFakeCue(CueStyle.Secondary, 'StarPower')
    resolved[CueType.StarPower] = other
    sequencer.handleSongEvent.mockClear()

    await play(frame(true))
    expect(sequencer.handleSongEvent).not.toHaveBeenCalled()

    await play(frame(true))
    expect(sequencer.handleSongEvent.mock.calls).toEqual([['star-power-1-on']])
  })

  it('a session reset stops the cue and clears its baseline', async () => {
    await play(frame(true))
    await play(frame(true))
    handler.resetSessionState()
    expect(starPower.onStop).toHaveBeenCalledTimes(1)

    sequencer.handleSongEvent.mockClear()
    await handler.handleCue(CueType.StarPower, frame(true))
    expect(sequencer.handleSongEvent).not.toHaveBeenCalled()
    await handler.handleCue(CueType.StarPower, frame(true))
    expect(sequencer.handleSongEvent.mock.calls).toEqual([['star-power-1-on']])
  })

  it.each<[string, (h: CueHandler) => void]>([
    ['stopActiveCue', (h) => h.stopActiveCue()],
    ['shutdown', (h) => h.shutdown()],
  ])('%s stops the cue', async (_name, stop) => {
    await play(frame(true))
    stop(handler)
    expect(starPower.onStop).toHaveBeenCalledTimes(1)
  })

  it('lets go of the shared claim on a shutdown whose look fails to stop', async () => {
    await play(frame(true))
    chorus.onStop.mockImplementationOnce(() => {
      throw new Error('stop failed')
    })

    expect(() => handler.shutdown()).not.toThrow()
    expect(starPower.onStop).toHaveBeenCalledTimes(1)
    expect(shown).toEqual([true, false])
  })

  it('stops the strobe and star power on a chart blackout whose look fails to stop', async () => {
    await play(frame(true))
    await handler.handleCue(CueType.Strobe_Fast, { ...frame(true), strobeState: 'Strobe_Fast' })
    chorus.onStop.mockImplementationOnce(() => {
      throw new Error('stop failed')
    })

    await expect(handler.handleCue(CueType.Blackout_Fast, frame(true))).resolves.toBeUndefined()
    expect(strobe.onStop).toHaveBeenCalledTimes(1)
    expect(starPower.onStop).toHaveBeenCalledTimes(1)
    expect(shown).toEqual([true, false])
  })
})

describe('CueHandler star power group pick', () => {
  let registry: CueRegistry
  let handler: CueHandler
  let random: jest.SpiedFunction<typeof Math.random>
  const cues = { A: makeFakeCue(CueStyle.Secondary, 'A'), B: makeFakeCue(CueStyle.Secondary, 'B') }

  beforeEach(() => {
    registry = CueRegistry.create()
    for (const id of ['A', 'B'] as const) {
      registry.registerGroup({ id, name: id, cues: new Map([[CueType.StarPower, cues[id]]]) })
    }
    registry.setActiveGroups(['A', 'B'])
    registry.setCueConsistencyWindow(0)
    jest.spyOn(registry, 'getRandomMotionCue').mockReturnValue(null)
    // 0 rolls the first active group, 0.99 the last.
    random = jest.spyOn(Math, 'random').mockReturnValue(0)
    handler = new CueHandler(lightManager, fakeLightingController(), {
      registry,
      strobeState: new StrobeStateManager(),
    })
    handler.setMotionEnabled(false)
  })

  afterEach(() => {
    handler.shutdown()
    jest.restoreAllMocks()
  })

  /** The group whose star power cue ran on the last dispatch. */
  async function dispatchedGroup(): Promise<string> {
    cues.A.execute.mockClear()
    cues.B.execute.mockClear()
    await handler.handleCue(CueType.StarPower, frame(true))
    return cues.A.execute.mock.calls.length > 0 ? 'A' : 'B'
  }

  it.each<[string, (h: CueHandler) => void]>([
    ['stopStarPower', (h) => h.stopStarPower()],
    ['resetSessionState', (h) => h.resetSessionState()],
  ])('keeps its group while the slot runs and rolls again after %s', async (_name, stop) => {
    expect(await dispatchedGroup()).toBe('A')
    random.mockReturnValue(0.99)
    expect(await dispatchedGroup()).toBe('A')

    stop(handler)

    expect(await dispatchedGroup()).toBe('B')
  })
})
