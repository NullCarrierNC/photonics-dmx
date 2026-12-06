/**
 * MotionSelectionState: mode, per-song lock, disabled cues, enabled groups, default fallback.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import {
  MotionCueGroupView,
  MotionSelectionState,
} from '../../../cues/registries/MotionSelectionState'

type TCue = { id: string }

function groupWithCues(
  entries: [string, TCue][],
): MotionCueGroupView<TCue> & { motionCues: Map<string, TCue> } {
  return { motionCues: new Map(entries) }
}

describe('MotionSelectionState', () => {
  let state: MotionSelectionState<TCue>
  const groups = new Map<string, MotionCueGroupView<TCue>>()

  beforeEach(() => {
    state = new MotionSelectionState()
    groups.clear()
    groups.set(
      'g1',
      groupWithCues([
        ['c1', { id: 'c1' }],
        ['c2', { id: 'c2' }],
      ]),
    )
    groups.set('g2', groupWithCues([['d1', { id: 'd1' }]]))
    groups.set('default', groupWithCues([['def1', { id: 'def1' }]]))
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  const getGroup = (id: string) => groups.get(id)

  it("returns null when mode is 'none'", () => {
    state.setMotionSelectionMode('none')
    state.setEnabledMotionGroups(['g1'], () => true)
    expect(state.getRandomMotionCue(getGroup, null)).toBeNull()
  })

  it('clears once-per-song lock when setMotionSelectionMode is perCueChange or none', () => {
    state.setMotionSelectionMode('oncePerSong')
    state.setEnabledMotionGroups(['g1'], () => true)
    state.onMotionSongStart()
    jest.spyOn(Math, 'random').mockReturnValue(0)
    state.getRandomMotionCue(getGroup, null)
    state.setMotionSelectionMode('perCueChange')
    jest.spyOn(Math, 'random').mockReturnValue(0.99)
    const second = state.getRandomMotionCue(getGroup, null)
    expect(second?.id).toBe('c2')
  })

  it('oncePerSong: first pick after song start locks; further calls return same cue until song end', () => {
    state.setMotionSelectionMode('oncePerSong')
    state.setEnabledMotionGroups(['g1'], () => true)
    state.onMotionSongStart()
    jest.spyOn(Math, 'random').mockReturnValue(0)
    const first = state.getRandomMotionCue(getGroup, null)
    expect(first?.id).toBe('c1')
    jest.spyOn(Math, 'random').mockReturnValue(0.99)
    const locked = state.getRandomMotionCue(getGroup, null)
    expect(locked?.id).toBe('c1')
    state.onMotionSongEnd()
    jest.spyOn(Math, 'random').mockReturnValue(0.99)
    const afterEnd = state.getRandomMotionCue(getGroup, null)
    expect(afterEnd?.id).toBe('c2')
  })

  describe('mid-song switch to once per song', () => {
    const pick = (roll: number): string | undefined => {
      jest.spyOn(Math, 'random').mockReturnValue(roll)
      return state.getRandomMotionCue(getGroup, null)?.id
    }

    beforeEach(() => {
      state.setEnabledMotionGroups(['g1', 'g2'], () => true)
      state.onMotionSongStart()
    })

    it('locks the song on the motion cue playing at the switch', () => {
      expect(pick(0)).toBe('c1')
      state.notePlaying({ groupId: 'g1', cueId: 'c1' })
      state.setMotionSelectionMode('oncePerSong')

      expect(pick(0.99)).toBe('c1')
    })

    it('seeds the lock from the next pick when the song has rolled none', () => {
      state.setMotionSelectionMode('oncePerSong')

      expect(pick(0.99)).toBe('d1')
      expect(pick(0)).toBe('d1')
    })

    it('rolls the next song fresh after a mid-song lock', () => {
      pick(0)
      state.setMotionSelectionMode('oncePerSong')
      state.onMotionSongEnd()
      state.onMotionSongStart()

      expect(pick(0.99)).toBe('d1')
      expect(pick(0)).toBe('d1')
    })

    it('engages no lock for a switch between songs', () => {
      pick(0)
      state.onMotionSongEnd()
      state.setMotionSelectionMode('oncePerSong')

      expect(pick(0.99)).toBe('d1')
      expect(pick(0)).toBe('c1')
    })
  })

  it('clears lock when the locked cue becomes disabled', () => {
    state.setMotionSelectionMode('oncePerSong')
    state.setEnabledMotionGroups(['g1'], () => true)
    state.onMotionSongStart()
    jest.spyOn(Math, 'random').mockReturnValue(0)
    state.getRandomMotionCue(getGroup, null)
    state.setDisabledMotionCues({ g1: ['c1'] })
    jest.spyOn(Math, 'random').mockReturnValue(0)
    const next = state.getRandomMotionCue(getGroup, null)
    expect(next?.id).toBe('c2')
  })

  it('clears lock when enabled groups no longer include the locked group', () => {
    state.setMotionSelectionMode('oncePerSong')
    state.setEnabledMotionGroups(['g1', 'g2'], () => true)
    state.onMotionSongStart()
    jest.spyOn(Math, 'random').mockReturnValue(0)
    state.getRandomMotionCue(getGroup, null)
    state.setEnabledMotionGroups(['g2'], (id) => id === 'g1' || id === 'g2')
    jest.spyOn(Math, 'random').mockReturnValue(0)
    const next = state.getRandomMotionCue(getGroup, null)
    expect(next?.id).toBe('d1')
  })

  it('falls back to default group when no enabled groups have motion cues', () => {
    state.setEnabledMotionGroups([], () => true)
    jest.spyOn(Math, 'random').mockReturnValue(0)
    const picked = state.getRandomMotionCue(getGroup, 'default')
    expect(picked?.id).toBe('def1')
  })

  it('returns null when pool is empty and default cannot supply a cue', () => {
    state.setEnabledMotionGroups([], () => true)
    expect(state.getRandomMotionCue(getGroup, null)).toBeNull()
  })

  it('enables a group it registers again when the group was enabled as it went', () => {
    state.setEnabledMotionGroups(['g1', 'g2'], () => true)
    state.onUnregisterGroup('g2', 1)
    state.onRegisterGroup('g2', 1)
    expect(state.getEnabledMotionGroups()).toEqual(['g1', 'g2'])
  })

  it('leaves a group it registers again disabled when the group was disabled as it went', () => {
    state.setEnabledMotionGroups(['g1'], () => true)
    state.onUnregisterGroup('g2', 1)
    state.onUnregisterGroup('g1', 2)
    state.onRegisterGroup('g2', 1)
    expect(state.getEnabledMotionGroups()).toEqual([])
  })

  it('enables a group that registers again with motion programs when none is enabled', () => {
    state.onUnregisterGroup('g2', 0)
    state.onRegisterGroup('g2', 1)
    expect(state.getEnabledMotionGroups()).toEqual(['g2'])
  })

  it('keeps a rebuilt group off while no motion group is enabled', () => {
    state.setEnabledMotionGroups([], () => true)
    state.onReplaceGroup('g2', 1, 1)
    expect(state.getEnabledMotionGroups()).toEqual([])
  })

  it('holds the state of a rebuilt group that loses its motion programs until they return', () => {
    state.setEnabledMotionGroups(['g1'], () => true)
    state.onReplaceGroup('g2', 1, 0)
    state.onReplaceGroup('g1', 2, 0)
    expect(state.getEnabledMotionGroups()).toEqual([])

    state.onReplaceGroup('g1', 0, 2)
    state.onReplaceGroup('g2', 0, 1)
    expect(state.getEnabledMotionGroups()).toEqual(['g1'])
  })

  it('enables a rebuilt group that gains motion programs when none is enabled', () => {
    state.onReplaceGroup('g2', 0, 1)
    expect(state.getEnabledMotionGroups()).toEqual(['g2'])
  })

  it('registers a known group with the state the stored selection gives it', () => {
    state.holdStoredMotionGroups(['g2'], ['g1', 'g2'], () => false)
    state.onRegisterGroup('g1', 1)
    state.onRegisterGroup('g2', 1)
    expect(state.getEnabledMotionGroups()).toEqual(['g2'])
  })

  it('returns null when enabled groups have no motion maps and default is missing', () => {
    state.setEnabledMotionGroups(['g1'], () => true)
    groups.set('g1', { motionCues: new Map() })
    expect(state.getRandomMotionCue(getGroup, null)).toBeNull()
  })

  it('picks the motion group by weight, then a program within it', () => {
    state.setEnabledMotionGroups(['g1', 'g2'], () => true)
    state.setGroupWeights({ g1: 0, g2: 50 })
    jest.spyOn(Math, 'random').mockReturnValue(0)
    expect(state.getRandomMotionCue(getGroup, null)?.id).toBe('d1')
  })

  it('keeps the motion group weights through a reset', () => {
    state.setGroupWeights({ g1: 0 })
    state.reset()
    state.setEnabledMotionGroups(['g1', 'g2'], () => true)
    jest.spyOn(Math, 'random').mockReturnValue(0)
    expect(state.getRandomMotionCue(getGroup, null)?.id).toBe('d1')
  })
})
