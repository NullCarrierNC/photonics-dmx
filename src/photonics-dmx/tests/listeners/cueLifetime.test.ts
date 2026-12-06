import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { CueLifetime, type CueLifetimeSchedulePayload } from '../../listeners/YARG/cueLifetime'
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

/** Wall clock at monotonic 0, so a deadline reads as WALL_MS plus its monotonic offset. */
const WALL_MS = 1_700_000_000_000

/** A lifetime reading `lifetimeMs()` live, with every payload it reports collected in order. */
function recordingLifetime(lifetimeMs: () => number): {
  lifetime: CueLifetime
  payloads: CueLifetimeSchedulePayload[]
} {
  const payloads: CueLifetimeSchedulePayload[] = []
  const lifetime = new CueLifetime(lifetimeMs, (payload) => payloads.push(payload))
  return { lifetime, payloads }
}

/** Runs `expires` with the wall clock moved in step with the monotonic `now`. */
function at(lifetime: CueLifetime, cueType: CueType, onBeat: boolean, now: number): boolean {
  jest.setSystemTime(WALL_MS + now)
  return lifetime.expires(cueType, onBeat, now)
}

const cleared: CueLifetimeSchedulePayload = { deadlineMs: null, pending: false }

describe('CueLifetime countdown', () => {
  beforeEach(() => {
    jest.useFakeTimers()
    jest.setSystemTime(WALL_MS)
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('reports a held cue counting down to the end of its lifetime', () => {
    const { lifetime, payloads } = recordingLifetime(() => 1000)

    at(lifetime, CueType.Verse, false, 0)

    expect(payloads).toEqual([{ deadlineMs: WALL_MS + 1000, pending: false }])
  })

  it('reports nothing frame by frame while the lifetime runs', () => {
    const { lifetime, payloads } = recordingLifetime(() => 1000)

    for (let now = 0; now < 1000; now += 12) at(lifetime, CueType.Verse, now % 48 === 0, now)

    expect(payloads).toHaveLength(1)
  })

  it('reports the lifetime pending its beat once it runs out, keeping the deadline', () => {
    const { lifetime, payloads } = recordingLifetime(() => 1000)
    at(lifetime, CueType.Verse, false, 0)

    at(lifetime, CueType.Verse, false, 999)
    at(lifetime, CueType.Verse, false, 1000)
    at(lifetime, CueType.Verse, false, 1100)

    expect(payloads).toEqual([
      { deadlineMs: WALL_MS + 1000, pending: false },
      { deadlineMs: WALL_MS + 1000, pending: true },
    ])
  })

  it('reports the new lifetime an expiry starts', () => {
    const { lifetime, payloads } = recordingLifetime(() => 1000)
    at(lifetime, CueType.Verse, false, 0)
    at(lifetime, CueType.Verse, false, 1200)

    expect(at(lifetime, CueType.Verse, true, 1500)).toBe(true)

    expect(payloads.at(-1)).toEqual({ deadlineMs: WALL_MS + 2500, pending: false })
    expect(payloads).toHaveLength(3)
  })

  it('reports an expiry on the frame the lifetime runs out without passing through pending', () => {
    const { lifetime, payloads } = recordingLifetime(() => 1000)
    at(lifetime, CueType.Verse, false, 0)

    expect(at(lifetime, CueType.Verse, true, 1000)).toBe(true)

    expect(payloads).toEqual([
      { deadlineMs: WALL_MS + 1000, pending: false },
      { deadlineMs: WALL_MS + 2000, pending: false },
    ])
  })

  it('reports a new lifetime when the frame changes cue', () => {
    const { lifetime, payloads } = recordingLifetime(() => 1000)
    at(lifetime, CueType.Verse, false, 0)
    at(lifetime, CueType.Verse, false, 1100)

    at(lifetime, CueType.Chorus, false, 1300)

    expect(payloads.at(-1)).toEqual({ deadlineMs: WALL_MS + 2300, pending: false })
  })

  it('clears the countdown on a reset, once', () => {
    const { lifetime, payloads } = recordingLifetime(() => 1000)
    at(lifetime, CueType.Verse, false, 0)

    lifetime.reset()
    lifetime.reset()

    expect(payloads).toEqual([{ deadlineMs: WALL_MS + 1000, pending: false }, cleared])
  })

  it('reports nothing for a reset with no cue held', () => {
    const { lifetime, payloads } = recordingLifetime(() => 1000)

    lifetime.reset()

    expect(payloads).toEqual([])
  })

  it('reports no countdown while the Max Cue Time is off', () => {
    const { lifetime, payloads } = recordingLifetime(() => 0)

    at(lifetime, CueType.Verse, true, 0)
    at(lifetime, CueType.Verse, true, 5000)
    at(lifetime, CueType.Chorus, true, 6000)
    lifetime.reset()

    expect(payloads).toEqual([])
  })

  it('moves the deadline when the Max Cue Time changes mid-hold', () => {
    let lifetimeMs = 1000
    const { lifetime, payloads } = recordingLifetime(() => lifetimeMs)
    at(lifetime, CueType.Verse, false, 0)
    at(lifetime, CueType.Verse, false, 400)

    lifetimeMs = 3000
    at(lifetime, CueType.Verse, false, 500)
    at(lifetime, CueType.Verse, false, 600)

    expect(payloads).toEqual([
      { deadlineMs: WALL_MS + 1000, pending: false },
      { deadlineMs: WALL_MS + 3000, pending: false },
    ])
  })

  it('reports the hold pending at once when a shorter Max Cue Time has already run out', () => {
    let lifetimeMs = 3000
    const { lifetime, payloads } = recordingLifetime(() => lifetimeMs)
    at(lifetime, CueType.Verse, false, 0)

    lifetimeMs = 1000
    at(lifetime, CueType.Verse, false, 1500)

    expect(payloads.at(-1)).toEqual({ deadlineMs: WALL_MS + 1000, pending: true })
  })

  it('clears the countdown when the Max Cue Time turns off mid-hold and resumes it when back on', () => {
    let lifetimeMs = 1000
    const { lifetime, payloads } = recordingLifetime(() => lifetimeMs)
    at(lifetime, CueType.Verse, false, 0)

    lifetimeMs = 0
    at(lifetime, CueType.Verse, false, 200)
    at(lifetime, CueType.Verse, false, 300)
    lifetimeMs = 2000
    at(lifetime, CueType.Verse, false, 400)

    expect(payloads).toEqual([
      { deadlineMs: WALL_MS + 1000, pending: false },
      cleared,
      { deadlineMs: WALL_MS + 2000, pending: false },
    ])
  })

  it('times the deadline on the monotonic clock, whatever the wall clock does', () => {
    const { lifetime, payloads } = recordingLifetime(() => 1000)
    at(lifetime, CueType.Verse, false, 0)

    jest.setSystemTime(WALL_MS + 60_000)
    expect(lifetime.expires(CueType.Verse, true, 500)).toBe(false)
    jest.setSystemTime(WALL_MS - 60_000)
    expect(lifetime.expires(CueType.Verse, true, 1000)).toBe(true)

    expect(payloads.at(-1)).toEqual({ deadlineMs: WALL_MS - 59_000, pending: false })
  })

  it('answers the countdown it last reported', () => {
    const { lifetime, payloads } = recordingLifetime(() => 1000)
    expect(lifetime.lastSchedule()).toEqual(cleared)

    at(lifetime, CueType.Verse, false, 0)
    expect(lifetime.lastSchedule()).toEqual(payloads.at(-1))

    at(lifetime, CueType.Verse, false, 1100)
    expect(lifetime.lastSchedule()).toEqual({ deadlineMs: WALL_MS + 1000, pending: true })

    lifetime.reset()
    expect(lifetime.lastSchedule()).toEqual(cleared)
  })

  it('answers expires as it does with no listener', () => {
    const frames: Array<[CueType, boolean, number]> = [
      [CueType.Verse, true, 0],
      [CueType.Verse, true, 999],
      [CueType.Verse, false, 1500],
      [CueType.Verse, true, 1500],
      [CueType.Verse, true, 2000],
      [CueType.Chorus, true, 2100],
      [CueType.Chorus, false, 3200],
      [CueType.Chorus, true, 3300],
    ]
    const silent = new CueLifetime(() => 1000)
    const { lifetime } = recordingLifetime(() => 1000)

    const answers = frames.map(([cue, beat, now]) => at(lifetime, cue, beat, now))

    expect(answers).toEqual(frames.map(([cue, beat, now]) => silent.expires(cue, beat, now)))
    expect(answers).toEqual([false, false, false, true, false, false, false, true])
  })
})
