import { describe, expect, it } from '@jest/globals'
import { CueLifetime } from '../../listeners/YARG/cueLifetime'
import { CueType } from '../../cues/types/cueTypes'

describe('CueLifetime', () => {
  it('expires a held cue on a beat once its lifetime has run, then starts it a new one', () => {
    const lifetime = new CueLifetime(() => 1000)
    expect(lifetime.expires(CueType.Verse, true, 0)).toBe(false)
    expect(lifetime.expires(CueType.Verse, true, 999)).toBe(false)
    expect(lifetime.expires(CueType.Verse, false, 1500)).toBe(false)
    expect(lifetime.expires(CueType.Verse, true, 1500)).toBe(true)
    expect(lifetime.expires(CueType.Verse, true, 2000)).toBe(false)
    expect(lifetime.expires(CueType.Verse, true, 2500)).toBe(true)
  })

  it('times a cue the frame changes to from its first frame', () => {
    const lifetime = new CueLifetime(() => 1000)
    lifetime.expires(CueType.Verse, true, 0)
    expect(lifetime.expires(CueType.Chorus, true, 1500)).toBe(false)
    expect(lifetime.expires(CueType.Chorus, true, 2000)).toBe(false)
    expect(lifetime.expires(CueType.Chorus, true, 2500)).toBe(true)
  })

  it('times the held cue afresh after a reset', () => {
    const lifetime = new CueLifetime(() => 1000)
    lifetime.expires(CueType.Verse, true, 0)
    lifetime.reset()
    expect(lifetime.expires(CueType.Verse, true, 1500)).toBe(false)
  })

  it('never expires a cue while the lifetime is 0', () => {
    const lifetime = new CueLifetime(() => 0)
    lifetime.expires(CueType.Verse, true, 0)
    expect(lifetime.expires(CueType.Verse, true, 600000)).toBe(false)
  })
})
