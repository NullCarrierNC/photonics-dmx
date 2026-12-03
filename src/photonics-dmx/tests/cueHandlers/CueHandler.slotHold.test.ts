import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { CueHandler } from '../../cueHandlers/CueHandler'
import { CueRegistry } from '../../cues/registries/CueRegistry'
import { CueStyle, type INetCue } from '../../cues/interfaces/INetCue'
import type { ICueGroup } from '../../cues/interfaces/INetCueGroup'
import { CueType, defaultCueData, type CueData } from '../../cues/types/cueTypes'
import { DmxLightManager } from '../../controllers/DmxLightManager'
import { createMockLightingConfig } from '../helpers/testFixtures'
import {
  fakeLightingController,
  type FakeLightingController,
} from '../helpers/fakeLightingController'

function fakeCue(id: string) {
  return {
    cueId: id,
    id,
    style: CueStyle.Primary,
    execute: jest.fn<INetCue['execute']>(),
    onStop: jest.fn<NonNullable<INetCue['onStop']>>(),
    retire: jest.fn<INetCue['retire']>(),
  } satisfies INetCue
}

type FakeCue = ReturnType<typeof fakeCue>

function frame(cueType: CueType): CueData {
  return { ...defaultCueData, currentScene: 'Gameplay', trackMode: 'tracked', lightingCue: cueType }
}

/** Long past any strobe's first flash, so a Strobe_Off sent after it stops the strobe at once. */
const PAST_FIRST_FLASH_MS = 1000
const ROUNDS = 40

describe('slot holds across stops, window 0, four groups', () => {
  let registry: CueRegistry
  let strobes: FakeCue[]
  let verses: FakeCue[]
  let handler: CueHandler
  let now: number

  beforeEach(() => {
    registry = CueRegistry.create()
    strobes = []
    verses = []
    const groupIds = ['g1', 'g2', 'g3', 'g4']
    for (const id of groupIds) {
      const strobe = fakeCue(`${id}-strobe-fast`)
      const verse = fakeCue(`${id}-verse`)
      strobes.push(strobe)
      verses.push(verse)
      const group: ICueGroup = {
        id,
        name: id,
        cues: new Map<CueType, INetCue>([
          [CueType.Strobe_Fast, strobe],
          [CueType.Verse, verse],
        ]),
      }
      registry.registerGroup(group)
    }
    registry.setEnabledGroups(groupIds)
    registry.setActiveGroups(groupIds)
    registry.setStageKitPriority('random')
    registry.setCueConsistencyWindow(0)
    jest.spyOn(registry, 'getRandomMotionCue').mockReturnValue(null)
    let draw = 0
    jest.spyOn(Math, 'random').mockImplementation(() => ((draw++ * 7919) % 1000) / 1000)
    jest.useFakeTimers({ doNotFake: ['performance'] })
    now = 1
    jest.spyOn(globalThis.performance, 'now').mockImplementation(() => now)
    handler = new CueHandler(
      new DmxLightManager(createMockLightingConfig()),
      fakeLightingController(),
      {
        registry,
      },
    )
    handler.setMotionEnabled(false)
  })

  afterEach(() => {
    handler.shutdown()
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  const dispatch = async (cueType: CueType, afterMs: number): Promise<void> => {
    now += afterMs
    await handler.handleCue(cueType, frame(cueType))
  }

  const played = (cues: FakeCue[]): FakeCue[] => cues.filter((c) => c.execute.mock.calls.length > 0)

  it('picks the strobe afresh after each Strobe_Off lands', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      await dispatch(CueType.Strobe_Fast, PAST_FIRST_FLASH_MS)
      await dispatch(CueType.Strobe_Off, PAST_FIRST_FLASH_MS)
    }

    expect(played(strobes).length).toBeGreaterThan(1)
  })

  it('keeps the group of a strobe called back before its Strobe_Off lands', async () => {
    const runs: string[] = []
    for (const strobe of strobes) {
      strobe.execute.mockImplementation(async () => {
        runs.push(strobe.cueId)
      })
    }

    for (let round = 0; round < ROUNDS; round++) {
      await dispatch(CueType.Strobe_Fast, PAST_FIRST_FLASH_MS)
      await dispatch(CueType.Strobe_Off, 0)
      await dispatch(CueType.Strobe_Fast, 0)
      await dispatch(CueType.Strobe_Off, PAST_FIRST_FLASH_MS)
    }

    expect(runs).toHaveLength(ROUNDS * 2)
    expect(new Set(runs).size).toBeGreaterThan(1)
    for (let round = 0; round < ROUNDS; round++) {
      expect(runs[round * 2 + 1]).toBe(runs[round * 2])
    }
    const stops = strobes.reduce((total, strobe) => total + strobe.onStop.mock.calls.length, 0)
    expect(stops).toBe(ROUNDS)
  })

  it('keeps the primary cue type on its group across a chart blackout cue', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      await dispatch(CueType.Verse, PAST_FIRST_FLASH_MS)
      await dispatch(CueType.Blackout_Fast, PAST_FIRST_FLASH_MS)
    }

    expect(played(verses)).toHaveLength(1)
  })
})

describe('a strobe hold across two rigs whose Strobe_Off lands at different times', () => {
  let registry: CueRegistry
  let strobes: FakeCue[]
  let now: number
  let fastSequencer: FakeLightingController
  let slowSequencer: FakeLightingController
  let handlers: CueHandler[]

  beforeEach(() => {
    registry = CueRegistry.create()
    strobes = []
    const groupIds = ['g1', 'g2', 'g3', 'g4']
    for (const id of groupIds) {
      const strobe = fakeCue(`${id}-strobe-fast`)
      strobes.push(strobe)
      registry.registerGroup({ id, name: id, cues: new Map([[CueType.Strobe_Fast, strobe]]) })
    }
    registry.setEnabledGroups(groupIds)
    registry.setActiveGroups(groupIds)
    registry.setStageKitPriority('random')
    registry.setCueConsistencyWindow(0)
    jest.spyOn(registry, 'getRandomMotionCue').mockReturnValue(null)
    let draw = 0
    jest.spyOn(Math, 'random').mockImplementation(() => ((draw++ * 7919) % 1000) / 1000)
    jest.useFakeTimers({ doNotFake: ['performance'] })
    now = 1
    jest.spyOn(globalThis.performance, 'now').mockImplementation(() => now)
    fastSequencer = fakeLightingController()
    // Sends at 10 Hz, so its strobe's first flash, and the hold on its stop, last longer.
    slowSequencer = fakeLightingController({ getOutputRateHz: () => 10 })
    handlers = []
  })

  afterEach(() => {
    for (const handler of handlers) handler.shutdown()
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  const pass = (ms: number): void => {
    now += ms
    jest.advanceTimersByTime(ms)
  }

  /** Starts every rig's handler in turn and awaits them together, as the rig fan-out does. */
  const dispatch = async (cueType: CueType): Promise<void> => {
    const token = {}
    await Promise.allSettled(
      handlers.map((handler) => handler.handleCue(cueType, frame(cueType), token)),
    )
  }

  /** The strobe each rig last ran, keyed by the rig's sequencer. */
  const lastRun = (sequencer: FakeLightingController): string | undefined =>
    strobes
      .flatMap((strobe) =>
        strobe.execute.mock.invocationCallOrder
          .filter((_, i) => strobe.execute.mock.calls[i][1] === sequencer)
          .map((order) => ({ order, id: strobe.cueId })),
      )
      .sort((a, b) => a.order - b.order)
      .at(-1)?.id

  const stopsOn = (sequencer: FakeLightingController): number =>
    strobes.reduce(
      (total, strobe) => total + strobe.onStop.mock.calls.filter((c) => c[0] === sequencer).length,
      0,
    )

  it.each([
    ['the rig that stops first', false],
    ['the rig that stops last', true],
  ])('keeps both rigs on one strobe group when %s is dispatched first', async (_, slowFirst) => {
    const order = slowFirst ? [slowSequencer, fastSequencer] : [fastSequencer, slowSequencer]
    handlers = order.map(
      (sequencer) =>
        new CueHandler(new DmxLightManager(createMockLightingConfig()), sequencer, { registry }),
    )
    for (const handler of handlers) handler.setMotionEnabled(false)

    let repicked = 0
    for (let round = 0; round < ROUNDS; round++) {
      pass(PAST_FIRST_FLASH_MS)
      await dispatch(CueType.Strobe_Fast)
      const before = lastRun(fastSequencer)
      expect(lastRun(slowSequencer)).toBe(before)

      // Past the fast rig's first flash and inside the slow rig's.
      pass(100)
      const fastStops = stopsOn(fastSequencer)
      const slowStops = stopsOn(slowSequencer)
      await dispatch(CueType.Strobe_Off)
      expect(stopsOn(fastSequencer)).toBe(fastStops + 1)
      expect(stopsOn(slowSequencer)).toBe(slowStops)

      await dispatch(CueType.Strobe_Fast)
      const after = lastRun(fastSequencer)
      expect(lastRun(slowSequencer)).toBe(after)
      if (after !== before) repicked++

      // The slow rig's stop no longer lands, so its strobe runs on.
      const slowStopsAfter = stopsOn(slowSequencer)
      pass(PAST_FIRST_FLASH_MS)
      expect(stopsOn(slowSequencer)).toBe(slowStopsAfter)

      await dispatch(CueType.Strobe_Off)
      pass(PAST_FIRST_FLASH_MS)
    }

    expect(repicked).toBeGreaterThan(0)
  })
})
