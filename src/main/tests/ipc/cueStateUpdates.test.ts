import { describe, expect, it } from '@jest/globals'
import { CUE_STATE_REPEAT_MS, createCueStateFilter } from '../../ipc/cueStateUpdates'
import type { CueStateUpdate } from '../../../photonics-dmx/cues/registries/CueRegistry'
import { CueType } from '../../../photonics-dmx/cues/types/cueTypes'

const update = (overrides: Partial<CueStateUpdate> = {}): CueStateUpdate => ({
  cueType: CueType.Verse,
  groupId: 'g1',
  isFallback: false,
  cueStyle: 'primary',
  slot: 'primary',
  counter: 1,
  limit: 0,
  ...overrides,
})

function setup() {
  let now = 0
  const filter = createCueStateFilter(() => now)
  return { filter, advance: (ms: number) => (now += ms) }
}

describe('cue state updates', () => {
  it('sends the same state once however many rigs and frames resolve it', () => {
    const { filter } = setup()
    const sent = Array.from({ length: 60 }, (_, i) => filter(update({ counter: i + 1 })))
    expect(sent.filter(Boolean)).toHaveLength(1)
  })

  it.each([
    ['cue type', { cueType: CueType.Chorus }],
    ['group', { groupId: 'g2' }],
    ['fallback flag', { isFallback: true }],
  ])('sends at once when the %s changes', (_case, change) => {
    const { filter } = setup()
    filter(update())
    expect(filter(update(change))).toBe(true)
  })

  it('repeats an unchanged state while the cue keeps running', () => {
    const { filter, advance } = setup()
    filter(update())
    advance(CUE_STATE_REPEAT_MS - 1)
    expect(filter(update())).toBe(false)
    advance(1)
    expect(filter(update())).toBe(true)
  })

  it.each(['secondary', 'strobe', 'star-power'] as const)(
    'tracks the primary and %s slots apart',
    (slot) => {
      const { filter } = setup()
      filter(update())
      expect(filter(update({ cueStyle: 'secondary', slot }))).toBe(true)
      expect(filter(update())).toBe(false)
    },
  )

  it.each([
    ['strobe', CueType.Strobe_Fast],
    ['star-power', CueType.StarPower],
  ] as const)(
    'tracks the secondary overlay and the %s slot apart, both secondary in style',
    (slot, cueType) => {
      const { filter } = setup()
      const overlay = update({ cueType: CueType.Sweep, cueStyle: 'secondary', slot: 'secondary' })
      const beside = update({ cueType, cueStyle: 'secondary', slot })

      expect([filter(overlay), filter(beside)]).toEqual([true, true])
      expect([filter(overlay), filter(beside)]).toEqual([false, false])
    },
  )
})
