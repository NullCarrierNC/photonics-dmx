import { describe, expect, it } from '@jest/globals'
import { CUE_DOMAINS, createDefaultCueDomains } from '../cueDomainTypes'

describe('RB3 cue domains', () => {
  it('registers rb3 and rb3Motion alongside the yarg and audio domains', () => {
    expect(CUE_DOMAINS).toContain('rb3')
    expect(CUE_DOMAINS).toContain('rb3Motion')
  })

  it('defaults the rb3 lighting domain like yarg lighting and rb3Motion like the motion domains', () => {
    const domains = createDefaultCueDomains()
    expect(domains.rb3.selectionMode).toBe('withinSong')
    expect(domains.rb3.enabledGroups).toEqual([])
    expect(domains.rb3Motion.selectionMode).toBe('perCueChange')
    expect(domains.rb3Motion.probabilityPercent).toBe(50)
    expect(domains.rb3Motion.minimumHoldMs).toBe(5000)
  })

  it('defaults the switch-timer range (seconds) on every motion domain and RB3 lighting', () => {
    const domains = createDefaultCueDomains()
    for (const d of ['rb3', 'yargMotion', 'audioMotion', 'rb3Motion'] as const) {
      expect(domains[d].cueDurationMin).toBe(5)
      expect(domains[d].cueDurationMax).toBe(20)
    }
    // The YARG and audio lighting domains carry no switch timer.
    expect(domains.yarg.cueDurationMin).toBeUndefined()
    expect(domains.audio.cueDurationMin).toBeUndefined()
  })
})
