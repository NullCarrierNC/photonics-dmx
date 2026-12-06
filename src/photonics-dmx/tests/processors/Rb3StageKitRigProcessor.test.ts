/**
 * Rb3StageKitRigProcessor, covering the two pieces of per-rig state that outlive a single packet.
 *
 * The accumulated-colour flush runs inside a setTimeout callback that awaits sequencer.setState. If
 * that rejects, the rejection must be caught (not left unhandled) and the pending-updates entry
 * must still be cleared so the light isn't stuck pending forever.
 *
 * A strobe run owns a setInterval. A rig holds one run per type, so a repeated packet addresses the
 * run already going, a new type replaces the old one, and every stop path leaves the interval
 * cancelled.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { DmxLightManager } from '../../controllers/DmxLightManager'
import { ILightingController } from '../../controllers/sequencer/interfaces'
import { Rb3StageKitRigProcessor } from '../../processors/Rb3StageKitRigProcessor'
import { DEFAULT_STAGEKIT_CONFIG } from '../../listeners/RB3/StageKitTypes'
import { rgbLight, createMockLightingConfig } from '../helpers/testFixtures'
import { ConfigStrobeType, type RGBIO } from '../../types'
import { fakeLightingController } from '../helpers/fakeLightingController'
import { createRb3StreamHarness, type Rb3StreamHarness } from '../helpers/rb3StreamHarness'
import { Rb3RightChannel } from '../../listeners/RB3/rb3eTypes'
import { performance } from 'perf_hooks'

function makeFourLightManager(): DmxLightManager {
  return new DmxLightManager(
    createMockLightingConfig({
      numLights: 4,
      frontLights: [
        rgbLight({ id: 'f0', position: 0, fixtureId: 'f0' }),
        rgbLight({ id: 'f1', position: 1, fixtureId: 'f1' }),
        rgbLight({ id: 'f2', position: 2, fixtureId: 'f2' }),
        rgbLight({ id: 'f3', position: 3, fixtureId: 'f3' }),
      ],
      backLights: [],
      strobeLights: [],
    }),
  )
}

/** A rig whose first two front lights are also flagged as strobes, so strobes have targets. */
function makeStrobeLightManager(): DmxLightManager {
  const front = [
    rgbLight({ id: 'f0', position: 0, fixtureId: 'f0', isStrobeEnabled: true }),
    rgbLight({ id: 'f1', position: 1, fixtureId: 'f1', isStrobeEnabled: true }),
    rgbLight({ id: 'f2', position: 2, fixtureId: 'f2' }),
    rgbLight({ id: 'f3', position: 3, fixtureId: 'f3' }),
  ]
  return new DmxLightManager(
    createMockLightingConfig({
      numLights: 4,
      frontLights: front,
      backLights: [],
      strobeType: ConfigStrobeType.AllCapable,
      strobeLights: [front[0], front[1]],
    }),
  )
}

/**
 * Four plain front lights, a front light and a strobe-row light that each have a strobe channel,
 * and a strobe-row light that has none. All three strobe lights are in the strobe row.
 */
function makeMixedStrobeLightManager(): DmxLightManager {
  const withChannel = { ...rgbLight().channels, strobeChannel: 9 }
  const front = [
    rgbLight({
      id: 'f0',
      position: 0,
      fixtureId: 'f0',
      isStrobeEnabled: true,
      channels: withChannel,
    }),
    rgbLight({ id: 'f1', position: 1, fixtureId: 'f1' }),
    rgbLight({ id: 'f2', position: 2, fixtureId: 'f2' }),
    rgbLight({ id: 'f3', position: 3, fixtureId: 'f3' }),
  ]
  const plainStrobe = rgbLight({ id: 's0', position: 5, fixtureId: 's0', isStrobeEnabled: true })
  const channelStrobe = rgbLight({
    id: 's1',
    position: 6,
    fixtureId: 's1',
    isStrobeEnabled: true,
    channels: withChannel,
  })
  return new DmxLightManager(
    createMockLightingConfig({
      numLights: 6,
      frontLights: front,
      backLights: [],
      strobeType: ConfigStrobeType.AllCapable,
      strobeLights: [front[0], plainStrobe, channelStrobe],
    }),
  )
}

/** The strobe runs this rig currently holds. */
function runningStrobes(proc: Rb3StageKitRigProcessor): string[] {
  return [
    ...(
      proc as unknown as { activeStrobeEffects: Map<string, unknown> }
    ).activeStrobeEffects.keys(),
  ]
}

function makeSequencerStub(setState: jest.Mock): ILightingController {
  return fakeLightingController({
    setState,
  })
}

describe('Rb3StageKitRigProcessor accumulated-colour flush', () => {
  beforeEach(() => {
    jest.useFakeTimers()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('swallows a throwing setState and clears the pending update', () => {
    const setState = jest.fn(() => {
      throw new Error('sequencer down')
    })
    const proc = new Rb3StageKitRigProcessor(
      'rig-1',
      makeFourLightManager(),
      makeSequencerStub(setState),
      DEFAULT_STAGEKIT_CONFIG,
    )

    proc.applyLightData([0, 1], 'red')
    // The flush is scheduled on a short accumulation timer.
    jest.advanceTimersByTime(50)

    expect(setState).toHaveBeenCalled()
    // The finally block cleared the pending entry so the light isn't wedged.
    const pending = (proc as unknown as { pendingUpdates: Map<number, unknown> }).pendingUpdates
    expect(pending.size).toBe(0)
  })
})

describe('Rb3StageKitRigProcessor strobe runs', () => {
  let setState: jest.Mock
  let proc: Rb3StageKitRigProcessor

  beforeEach(() => {
    jest.useFakeTimers()
    setState = jest.fn()
    proc = new Rb3StageKitRigProcessor(
      'rig-1',
      makeStrobeLightManager(),
      makeSequencerStub(setState),
      DEFAULT_STAGEKIT_CONFIG,
    )
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('holds one run when the same strobe type arrives again', () => {
    proc.applyStrobeEffect('fast')
    proc.applyStrobeEffect('fast')
    proc.applyStrobeEffect('fast')

    expect(runningStrobes(proc)).toEqual(['stagekit-strobe-rig-1-fast'])
  })

  it('keeps the requested rate when a packet repeats', () => {
    proc.applyStrobeEffect('fast')
    jest.advanceTimersByTime(240)
    setState.mockClear()
    jest.advanceTimersByTime(240)
    const alone = setState.mock.calls.length

    setState.mockClear()
    proc.applyStrobeEffect('fast')
    proc.applyStrobeEffect('fast')
    jest.advanceTimersByTime(240)

    expect(setState.mock.calls.length).toBe(alone)
  })

  it('replaces the run when the strobe type changes', () => {
    proc.applyStrobeEffect('slow')
    proc.applyStrobeEffect('fastest')

    expect(runningStrobes(proc)).toEqual(['stagekit-strobe-rig-1-fastest'])
  })

  it('leaves nothing running after the positions are cleared', () => {
    proc.applyStrobeEffect('medium')
    proc.clearStrobeEffects()

    expect(runningStrobes(proc)).toEqual([])
    setState.mockClear()
    jest.advanceTimersByTime(500)
    expect(setState).not.toHaveBeenCalled()
  })

  it('holds the white over a mid-flash colour and shows the colour once the flash ends', () => {
    const writesToF0 = (): Array<{ red: number; green: number; blue: number }> =>
      setState.mock.calls
        .filter(([lights]) => (lights as Array<{ id: string }>).some((l) => l.id === 'f0'))
        .map(([, color]) => color as { red: number; green: number; blue: number })

    proc.applyStrobeEffect('slow')
    jest.advanceTimersByTime(25)
    setState.mockClear()
    proc.applyLightData([0], 'red')
    jest.advanceTimersByTime(55)

    expect(writesToF0()).toEqual([])

    jest.advanceTimersByTime(55)

    const last = writesToF0().at(-1)
    expect(last?.red).toBeGreaterThan(0)
    expect(last?.green).toBe(0)
    expect(last?.blue).toBe(0)
  })

  it('reports the lights in the white half of each flash', () => {
    proc.applyStrobeEffect('slow')
    const strobed = (): number[] => proc.getActiveLightSummary().strobedLights

    expect(strobed()).toEqual([0, 1])
    jest.advanceTimersByTime(165)
    expect(strobed()).toEqual([])
    jest.advanceTimersByTime(110)
    expect(strobed()).toEqual([0, 1])
  })

  it('turns the first flash dark after one half', () => {
    proc.applyStrobeEffect('fastest')
    const strobed = (): number[] => proc.getActiveLightSummary().strobedLights

    jest.advanceTimersByTime(49)
    expect(strobed()).toEqual([0, 1])
    jest.advanceTimersByTime(2)
    expect(strobed()).toEqual([])
    jest.advanceTimersByTime(50)
    expect(strobed()).toEqual([0, 1])
  })

  it('keeps a first flash held inside it lit for the first flash, and leaves a later one', () => {
    const at44Hz = new Rb3StageKitRigProcessor(
      'rig-1',
      makeStrobeLightManager(),
      fakeLightingController({ setState, getOutputRateHz: () => 44 }),
      DEFAULT_STAGEKIT_CONFIG,
    )
    const strobed = (): number[] => at44Hz.getActiveLightSummary().strobedLights
    const firstFlashMs = at44Hz.firstFlashMs()
    expect(firstFlashMs).toBeGreaterThan(50)

    at44Hz.applyStrobeEffect('fastest')
    jest.advanceTimersByTime(4)
    at44Hz.holdFirstFlash()
    jest.advanceTimersByTime(firstFlashMs - 5)
    expect(strobed()).toEqual([0, 1])
    jest.advanceTimersByTime(2)
    expect(strobed()).toEqual([])

    jest.advanceTimersByTime(50)
    expect(strobed()).toEqual([0, 1])
    const litUntil = at44Hz.litUntil()
    at44Hz.holdFirstFlash()
    expect(at44Hz.litUntil()).toBe(litUntil)
  })

  it('flashes a strobe-row light, leaves a light whose strobe channel chops to it, and darkens the row when the strobe ends', () => {
    const mixed = new Rb3StageKitRigProcessor(
      'rig-1',
      makeMixedStrobeLightManager(),
      makeSequencerStub(setState),
      DEFAULT_STAGEKIT_CONFIG,
    )
    const litIds = (): string[][] =>
      setState.mock.calls.map(([lights]) => (lights as Array<{ id: string }>).map((l) => l.id))
    const levels = (id: string): number[] =>
      setState.mock.calls
        .filter(([lights]) => (lights as Array<{ id: string }>).some((l) => l.id === id))
        .map(([, color]) => (color as { intensity: number }).intensity)

    mixed.applyStrobeEffect('slow')
    jest.advanceTimersByTime(1000)

    expect(litIds().flat()).not.toContain('f0')
    expect(levels('s1')).toEqual([255])
    expect(new Set(levels('s0'))).toEqual(new Set([255, 0]))

    mixed.clearStrobeEffects()
    expect(levels('s0').at(-1)).toBe(0)
    expect(levels('s1').at(-1)).toBe(0)
    mixed.dispose()
  })

  it('leaves nothing running after dispose', () => {
    proc.applyStrobeEffect('fastest')
    proc.dispose()

    expect(runningStrobes(proc)).toEqual([])
    setState.mockClear()
    jest.advanceTimersByTime(500)
    expect(setState).not.toHaveBeenCalled()
  })
})

describe('Rb3StageKitRigProcessor strobe off from the console', () => {
  let h: Rb3StreamHarness | null = null

  afterEach(() => {
    h?.cleanup()
    h = null
  })

  const isWhite = (state: RGBIO | null | undefined): boolean =>
    !!state && state.red > 200 && state.green > 200 && state.blue > 200

  it.each([
    { ledByte: 0x00, half: 'lit', runMs: 325 },
    { ledByte: 0x00, half: 'dark', runMs: 375 },
    { ledByte: 0x02, half: 'lit', runMs: 325 },
    { ledByte: 0x02, half: 'dark', runMs: 375 },
  ])(
    'stops the flashing on a StrobeOff whose LED byte is $ledByte, sent in a $half half',
    async ({ ledByte, half, runMs }) => {
      h = createRb3StreamHarness()
      h.gameState('InGame')
      h.stageKit(0xff, Rb3RightChannel.BlueLeds)
      await h.step(100)
      h.stageKit(0x00, Rb3RightChannel.StrobeFastest)
      await h.step(runMs)
      expect(isWhite(h.lightState(0))).toBe(half === 'lit')
      const offAt = performance.now()
      h.stageKit(ledByte, Rb3RightChannel.StrobeOff)

      let flashes = 0
      let last: boolean | null = null
      let whiteUntilMs = 0
      await h.step(500, (nowMs) => {
        const white = isWhite(h?.lightState(0))
        if (last === false && white) flashes++
        if (white) whiteUntilMs = nowMs - offAt
        last = white
      })

      expect(flashes).toBe(0)
      expect(last).toBe(false)
      expect(whiteUntilMs).toBeLessThanOrEqual(50)
      expect(h.processor?.getStatus().hasActiveStrobeEffects).toBe(false)
    },
  )
})
