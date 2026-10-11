import { describe, it, expect, jest } from '@jest/globals'
import { PreferredCueList, type PreferredCueEntry } from '../../../cues/registries/preferredCueRoll'

const everyGroup = (): boolean => true

const chorusList = (...shares: [string, number][]): PreferredCueList => {
  const list = new PreferredCueList()
  list.set(
    shares.map(
      ([groupId, percent]): PreferredCueEntry => ({ cueType: 'Chorus', groupId, percent }),
    ),
  )
  return list
}

describe('PreferredCueList', () => {
  it('returns the entry whose share the roll lands in', () => {
    const list = chorusList(['a', 30], ['b', 20])
    expect(list.roll('Chorus', everyGroup, () => 0)).toBe('a')
    expect(list.roll('Chorus', everyGroup, () => 0.299)).toBe('a')
    expect(list.roll('Chorus', everyGroup, () => 0.3)).toBe('b')
    expect(list.roll('Chorus', everyGroup, () => 0.499)).toBe('b')
  })

  it('leaves the rest of the range to the normal pick', () => {
    const list = chorusList(['a', 30], ['b', 20])
    expect(list.roll('Chorus', everyGroup, () => 0.5)).toBeNull()
    expect(list.roll('Chorus', everyGroup, () => 0.999)).toBeNull()
  })

  it('always wins at 100 and never at 0', () => {
    expect(chorusList(['a', 100]).roll('Chorus', everyGroup, () => 0.999)).toBe('a')
    expect(chorusList(['a', 0]).roll('Chorus', everyGroup, () => 0)).toBeNull()
  })

  it('gives a skipped entry share to the normal pick', () => {
    const list = chorusList(['off', 30], ['b', 20])
    const onlyB = (id: string): boolean => id === 'b'
    expect(list.roll('Chorus', onlyB, () => 0.1)).toBe('b')
    expect(list.roll('Chorus', onlyB, () => 0.2)).toBeNull()
  })

  it('does not roll when no entry can serve the cue', () => {
    const randomFn = jest.fn(() => 0)
    expect(chorusList(['a', 50]).roll('Chorus', () => false, randomFn)).toBeNull()
    expect(chorusList(['a', 50]).roll('Verse', everyGroup, randomFn)).toBeNull()
    expect(randomFn).not.toHaveBeenCalled()
  })

  it('rolls only the entries for the cue type, in list order', () => {
    const list = new PreferredCueList()
    list.set([
      { cueType: 'Chorus', groupId: 'a', percent: 10 },
      { cueType: 'Verse', groupId: 'b', percent: 20 },
      { cueType: 'Chorus', groupId: 'c', percent: 30 },
    ])
    expect(list.roll('Chorus', everyGroup, () => 0.05)).toBe('a')
    expect(list.roll('Chorus', everyGroup, () => 0.15)).toBe('c')
    expect(list.roll('Verse', everyGroup, () => 0.15)).toBe('b')
  })

  it('replaces every entry on set', () => {
    const list = chorusList(['a', 100])
    list.set([])
    expect(list.roll('Chorus', everyGroup, () => 0)).toBeNull()
  })
})
