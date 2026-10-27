import { describe, expect, it, jest } from '@jest/globals'
import { FrameDriver, type FrameState } from '../../sim/FrameDriver'
import type { CueHandler } from '../../cueHandlers/CueHandler'
import { CueType, DrumNoteType, type CueData } from '../../cues/types/cueTypes'
import { NO_STAR_POWER, type StarPowerPlayers } from '../../sim/starPowerFrame'

function driver(cue: CueType = CueType.Intro) {
  const calls: Array<{ cue: CueType; frame: CueData }> = []
  const order: string[] = []
  const handler = {
    handleCue: jest.fn(async (cueType: CueType, frame: CueData) => {
      calls.push({ cue: cueType, frame })
      order.push(cueType)
    }),
    handleBeat: jest.fn(() => order.push('beat')),
    handleMeasure: jest.fn(),
    handleKeyframeFirst: jest.fn(),
    handleKeyframeNext: jest.fn(),
    handleKeyframePrevious: jest.fn(),
    handleDrumNote: jest.fn(() => order.push('drum')),
    handleGuitarNote: jest.fn(),
    handleBassNote: jest.fn(),
    handleKeysNote: jest.fn(),
    handleVocalNote: jest.fn(),
  }
  let starPower: StarPowerPlayers = NO_STAR_POWER
  const state = (): FrameState => ({ cue, venue: 'Large', bpm: 120, vocalActive: false, starPower })
  const frames = new FrameDriver(handler as unknown as CueHandler, state, 'yarg-stagekit')
  const setStarPower = (players: StarPowerPlayers): void => {
    starPower = players
  }
  const starPowerFrames = (): CueData[] =>
    calls.filter((call) => call.cue === CueType.StarPower).map((call) => call.frame)
  return { frames, calls, order, setStarPower, starPowerFrames }
}

describe('FrameDriver star power', () => {
  it("carries each player's meter and the frame totals", async () => {
    const { frames, setStarPower, calls } = driver()
    setStarPower([false, true, false, true])

    await frames.dispatch()

    expect(calls[0].frame).toMatchObject({
      playerStarPower: [
        { amount: 0, isActive: false },
        { amount: 255, isActive: true },
        { amount: 0, isActive: false },
        { amount: 255, isActive: true },
      ],
      starPowerActiveCount: 2,
      starPowerMaxPercent: 100,
    })
  })

  it('dispatches star power while a player has it and on the frame after the last one ends', async () => {
    const { frames, setStarPower, starPowerFrames } = driver()

    await frames.dispatch()
    expect(starPowerFrames()).toHaveLength(0)

    setStarPower([true, false, false, false])
    await frames.dispatch()
    await frames.dispatch()
    setStarPower(NO_STAR_POWER)
    await frames.dispatch()
    await frames.dispatch()

    expect(starPowerFrames().map((frame) => frame.starPowerActiveCount)).toEqual([1, 1, 0])
  })

  it('dispatches star power after the cue and before the beat and notes', async () => {
    const { frames, setStarPower, order } = driver()
    setStarPower([true, false, false, false])

    await frames.dispatch({ beat: 'Strong', drumNotes: [DrumNoteType.RedDrum] })

    expect(order).toEqual([CueType.Intro, CueType.StarPower, 'beat', 'drum'])
  })

  it('dispatches the star power cue under test once a frame', async () => {
    const { frames, setStarPower, calls } = driver(CueType.StarPower)
    setStarPower([true, false, false, false])

    await frames.dispatch()
    await frames.dispatch()

    expect(calls.map((call) => call.cue)).toEqual([CueType.StarPower, CueType.StarPower])
  })
})
