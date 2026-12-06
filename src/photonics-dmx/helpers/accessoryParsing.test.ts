import { describe, expect, it } from '@jest/globals'
import { parseDmxAccessory, parseDmxAccessoryList } from './accessoryParsing'
import { fixedAccessory, smokeMachine } from '../tests/helpers/accessories'
import { CueType } from '../cues/types/cueTypes'

const parse = (overrides: Record<string, unknown>) =>
  parseDmxAccessory({ ...smokeMachine(), ...overrides }, 'a')

const errorOf = (overrides: Record<string, unknown>): string => {
  const result = parse(overrides)
  return result.ok ? '' : result.error
}

describe('parseDmxAccessory', () => {
  it('reads a complete accessory as stored', () => {
    const accessory = smokeMachine({
      triggers: [
        { type: 'fog' },
        { type: 'strobe' },
        { type: 'bonus-effect' },
        { type: 'star-power' },
        { type: 'cue-types', cueTypes: [CueType.Stomp] },
        {
          type: 'key',
          binding: { code: 'F9', ctrl: false, alt: false, shift: false, meta: false },
          mode: 'one-shot',
          scope: 'system-wide',
        },
      ],
      outputs: ['sacn'],
    })

    expect(parseDmxAccessory(accessory, 'a')).toEqual({ ok: true, value: accessory })
  })

  it('reads a fixed value accessory with no triggers or durations', () => {
    const accessory = fixedAccessory({
      channels: [
        { channel: 101, value: 40 },
        { channel: 102, value: 0 },
      ],
    })

    expect(parseDmxAccessory(accessory, 'a')).toEqual({ ok: true, value: accessory })
  })

  it('leaves out fields this build does not know', () => {
    const result = parseDmxAccessory({ ...fixedAccessory(), kind: 'smoke', maxDurationMs: 50 }, 'a')

    expect(result).toEqual({ ok: true, value: fixedAccessory() })
  })

  it.each([
    [{ name: ' ' }, 'a.name must be set'],
    [{ type: 'spotlight' }, 'a.type must be one of: triggered, fixed'],
    [{ channels: [] }, 'a.channels must hold at least one channel'],
    [{ channels: [{ channel: 513, onValue: 255, offValue: 0 }] }, 'a.channels[0].channel'],
    [{ channels: [{ channel: 1, onValue: 256, offValue: 0 }] }, 'a.channels[0].onValue'],
    [
      {
        channels: [
          { channel: 100, onValue: 255, offValue: 0 },
          { channel: 100, onValue: 9, offValue: 0 },
        ],
      },
      'a uses channel 100 twice',
    ],
    [{ maxDurationMs: 50 }, 'a.maxDurationMs must be 100 to 60000'],
    [{ cooldownMs: -1 }, 'a.cooldownMs must be 0 to 300000'],
    [{ triggers: [{ type: 'confetti' }] }, 'a.triggers[0].type confetti'],
    [{ outputs: ['ipc'] }, 'a.outputs holds ipc'],
  ])('refuses %j', (overrides, error) => {
    expect(errorOf(overrides)).toContain(error)
  })

  it('refuses a strobe cue type, which the strobe trigger covers', () => {
    expect(
      errorOf({ triggers: [{ type: 'cue-types', cueTypes: [CueType.Strobe_Fast] }] }),
    ).toContain('not a lighting cue')
  })

  it.each([CueType.Keyframe_Next, CueType.NoCue, CueType.Fallback])(
    'refuses %s, which fires no accessory',
    (cueType) => {
      expect(errorOf({ triggers: [{ type: 'cue-types', cueTypes: [cueType] }] })).toContain(
        'not a lighting cue',
      )
    },
  )

  it('drops and reports the cue types no accessory fires on, given somewhere to report', () => {
    const dropped: string[] = []
    const accessory = smokeMachine({
      triggers: [
        { type: 'fog' },
        { type: 'cue-types', cueTypes: [CueType.Stomp, CueType.Keyframe_Next] },
        { type: 'cue-types', cueTypes: [CueType.NoCue, CueType.Strobe_Fast] },
      ],
    })

    const result = parseDmxAccessory(accessory, 'a', undefined, (note) => dropped.push(note))

    expect(result).toEqual({
      ok: true,
      value: {
        ...accessory,
        triggers: [{ type: 'fog' }, { type: 'cue-types', cueTypes: [CueType.Stomp] }],
      },
    })
    expect(dropped).toEqual([
      'a.triggers[1] listed Keyframe_Next',
      'a.triggers[2] listed NoCue, Strobe_Fast',
    ])
  })

  const key = (code: string, extra: Record<string, unknown> = {}) => ({
    type: 'key',
    binding: { code, ctrl: false, alt: false, shift: false, meta: false },
    mode: 'one-shot',
    scope: 'focused',
    ...extra,
  })

  it('refuses Escape as a trigger key', () => {
    expect(errorOf({ triggers: [key('Escape')] })).toContain('reserved')
  })

  it('takes a bare letter in focus but not system wide', () => {
    expect(parse({ triggers: [key('KeyS')] }).ok).toBe(true)
    expect(errorOf({ triggers: [key('KeyS', { scope: 'system-wide' })] })).toContain('function key')
  })

  it('takes a chord system wide', () => {
    const chord = key('KeyS', { scope: 'system-wide' })
    chord.binding = { ...chord.binding, ctrl: true }

    expect(parse({ triggers: [chord] }).ok).toBe(true)
  })

  it('refuses a chord system wide on a key the OS hook cannot name', () => {
    const chord = key('IntlBackslash', { scope: 'system-wide' })
    chord.binding = { ...chord.binding, ctrl: true }

    expect(errorOf({ triggers: [chord] })).toContain('cannot take')
  })

  it('refuses a held key system wide', () => {
    expect(
      errorOf({ triggers: [key('F9', { scope: 'system-wide', mode: 'while-held' })] }),
    ).toContain('cannot be held system wide')
  })
})

describe('parseDmxAccessoryList', () => {
  it('refuses an id used twice', () => {
    const result = parseDmxAccessoryList([smokeMachine(), smokeMachine()], 'list')

    expect(result).toEqual({ ok: false, error: 'list holds the id smoke-1 twice' })
  })
})

describe('parseDmxAccessory against the blackout key', () => {
  const BACKQUOTE = { key: 'backquote', scope: 'focused' } as const
  const keyed = (code: string, mods: Record<string, boolean> = {}, enabled = true) =>
    smokeMachine({
      enabled,
      triggers: [
        { type: 'fog' },
        {
          type: 'key',
          binding: { code, ctrl: false, alt: false, shift: false, meta: false, ...mods },
          mode: 'one-shot',
          scope: 'focused',
        },
      ],
    })
  const errorWith = (accessory: unknown, blackout: Parameters<typeof parseDmxAccessory>[2]) => {
    const result = parseDmxAccessory(accessory, 'a', blackout)
    return result.ok ? '' : result.error
  }

  it.each([
    ['Backquote', {}],
    ['Backquote', { shift: true }],
    ['IntlBackslash', {}],
    ['IntlBackslash', { shift: true }],
  ])(
    'refuses %s %j on an enabled accessory while the backtick is the blackout key',
    (code, mods) => {
      expect(errorWith(keyed(code, mods), BACKQUOTE)).toBe(
        `a.triggers[1].binding ${code} is the blackout key`,
      )
    },
  )

  it('takes a chord on the backtick, which the blackout key leaves alone', () => {
    expect(errorWith(keyed('Backquote', { ctrl: true }), BACKQUOTE)).toBe('')
  })

  it('takes the backtick while blackout is on Escape or has no key', () => {
    expect(errorWith(keyed('Backquote'), { key: 'escape', scope: 'focused' })).toBe('')
    expect(errorWith(keyed('Backquote'), { key: 'backquote', scope: 'disabled' })).toBe('')
  })

  it('keeps a turned off accessory that holds the blackout key', () => {
    expect(errorWith(keyed('Backquote', {}, false), BACKQUOTE)).toBe('')
  })

  it('refuses the blackout key in a saved list', () => {
    const result = parseDmxAccessoryList([keyed('IntlBackslash')], 'list', BACKQUOTE)

    expect(result).toEqual({
      ok: false,
      error: 'list[0].triggers[1].binding IntlBackslash is the blackout key',
    })
  })
})

describe('parseDmxAccessory for a fixed value accessory', () => {
  it.each([
    [{ channels: [] }, 'a.channels must hold at least one channel'],
    [{ channels: [{ channel: 101, value: 256 }] }, 'a.channels[0].value must be 0 to 255'],
    [{ channels: [{ channel: 101, onValue: 255, offValue: 0 }] }, 'a.channels[0].value'],
  ])('refuses %j', (overrides, error) => {
    const result = parseDmxAccessory({ ...fixedAccessory(), ...overrides }, 'a')

    expect(result.ok ? '' : result.error).toContain(error)
  })
})
