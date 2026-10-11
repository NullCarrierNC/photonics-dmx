import { describe, it, expect } from '@jest/globals'
import { keptPreferredCueEntries } from '../preferredCueList'

describe('keptPreferredCueEntries', () => {
  it('keeps well formed entries in order', () => {
    const list = [
      { cueType: 'Chorus', groupId: 'a', percent: 30 },
      { cueType: 'Verse', groupId: 'b', percent: 0 },
      { cueType: 'Chorus', groupId: 'b', percent: 70 },
    ]
    expect(keptPreferredCueEntries(list)).toEqual(list)
  })

  it('drops entries with a bad id or percent', () => {
    expect(
      keptPreferredCueEntries([
        { cueType: '', groupId: 'a', percent: 10 },
        { cueType: 'Chorus', groupId: 7, percent: 10 },
        { cueType: 'Chorus', groupId: 'a', percent: 10.5 },
        { cueType: 'Chorus', groupId: 'a', percent: -1 },
        { cueType: 'Chorus', groupId: 'a', percent: 101 },
        'Chorus',
      ]),
    ).toEqual([])
  })

  it('keeps the first entry for a cue type and group', () => {
    expect(
      keptPreferredCueEntries([
        { cueType: 'Chorus', groupId: 'a', percent: 10 },
        { cueType: 'Chorus', groupId: 'a', percent: 20 },
      ]),
    ).toEqual([{ cueType: 'Chorus', groupId: 'a', percent: 10 }])
  })

  it('drops an entry that takes its cue type past 100', () => {
    expect(
      keptPreferredCueEntries([
        { cueType: 'Chorus', groupId: 'a', percent: 60 },
        { cueType: 'Chorus', groupId: 'b', percent: 50 },
        { cueType: 'Chorus', groupId: 'c', percent: 40 },
      ]),
    ).toEqual([
      { cueType: 'Chorus', groupId: 'a', percent: 60 },
      { cueType: 'Chorus', groupId: 'c', percent: 40 },
    ])
  })

  it('copies only the stored fields', () => {
    expect(
      keptPreferredCueEntries([{ cueType: 'Chorus', groupId: 'a', percent: 5, extra: true }]),
    ).toEqual([{ cueType: 'Chorus', groupId: 'a', percent: 5 }])
  })

  it('returns null for a value that is not a list', () => {
    expect(keptPreferredCueEntries({})).toBeNull()
    expect(keptPreferredCueEntries(undefined)).toBeNull()
  })
})
