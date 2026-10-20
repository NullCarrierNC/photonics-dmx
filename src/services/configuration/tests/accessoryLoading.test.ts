import { describe, expect, it, jest } from '@jest/globals'
import { loadAccessories } from '../accessoryLoading'
import { smokeMachine } from '../../../photonics-dmx/tests/helpers/accessories'
import type { DmxAccessoriesConfig } from '../../../photonics-dmx/types/accessories'
import { CueType } from '../../../photonics-dmx/cues/types/cueTypes'

const ESCAPE = { key: 'escape', scope: 'focused' } as const
const BACKQUOTE = { key: 'backquote', scope: 'focused' } as const

const stored = (accessories: unknown[]): DmxAccessoriesConfig => ({
  accessories: accessories as DmxAccessoriesConfig['accessories'],
  schemaVersion: 1,
})

describe('loadAccessories', () => {
  it('returns a clean file as it is', () => {
    const data = stored([smokeMachine()])
    const report = jest.fn()

    expect(loadAccessories(data, report, ESCAPE)).toBe(data)
    expect(report).not.toHaveBeenCalled()
  })

  it('removes an accessory that fails the parser and keeps the rest', () => {
    const report = jest.fn()
    const good = smokeMachine({ id: 'good' })

    const loaded = loadAccessories(
      stored([{ ...smokeMachine(), channels: [] }, good]),
      report,
      ESCAPE,
    )

    expect(loaded.accessories).toEqual([good])
    expect(report).toHaveBeenCalledWith(expect.stringContaining('at least one channel'), 'removed')
  })

  it('drops a cue type no accessory fires on, keeps the accessory and says so', () => {
    const report = jest.fn()
    const keyframed = smokeMachine({
      triggers: [{ type: 'cue-types', cueTypes: [CueType.Frenzy, CueType.Keyframe_First] }],
    })

    const loaded = loadAccessories(stored([keyframed]), report, ESCAPE)

    expect(loaded.accessories).toEqual([
      { ...keyframed, triggers: [{ type: 'cue-types', cueTypes: [CueType.Frenzy] }] },
    ])
    expect(report).toHaveBeenCalledWith(expect.stringContaining('Keyframe_First'), 'dropped')
  })

  it('removes a second accessory with an id already loaded', () => {
    const report = jest.fn()

    const loaded = loadAccessories(
      stored([smokeMachine(), smokeMachine({ name: 'Copy' })]),
      report,
      ESCAPE,
    )

    expect(loaded.accessories).toEqual([smokeMachine()])
    expect(report).toHaveBeenCalledWith(expect.stringContaining('smoke-1'), 'removed')
  })

  it('turns off an accessory whose key the blackout key takes and says so', () => {
    const report = jest.fn()
    const backtick = smokeMachine({
      triggers: [
        {
          type: 'key',
          binding: { code: 'Backquote', ctrl: false, alt: false, shift: false, meta: false },
          mode: 'one-shot',
          scope: 'focused',
        },
      ],
    })

    const loaded = loadAccessories(stored([backtick]), report, BACKQUOTE)

    expect(loaded.accessories).toEqual([{ ...backtick, enabled: false }])
    expect(report).toHaveBeenCalledWith(expect.stringContaining('Fogger'), 'failedClosed')
  })
})
