import { afterAll, afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { AudioGameModeManager } from '../../processors/AudioGameModeManager'
import { AudioCueRegistry, type AudioCueGroup } from '../../cues/registries/AudioCueRegistry'
import type { IAudioCue } from '../../cues/interfaces/IAudioCue'
import type { AudioGameModeConfig } from '../../listeners/Audio/AudioTypes'

function cue(cueType: string, style: IAudioCue['style']): IAudioCue {
  return { id: cueType, cueType, name: cueType, description: '', style, execute: async () => {} }
}

function group(id: string, cues: IAudioCue[]): AudioCueGroup {
  return { id, name: id, description: '', cues: new Map(cues.map((c) => [c.cueType, c])) }
}

const config: AudioGameModeConfig = { enabled: true, cueDurationMin: 5, cueDurationMax: 10 }
const registry = AudioCueRegistry.getInstance()

beforeEach(() => {
  registry.reset()
  registry.registerGroup(
    group('g-main', [
      cue('audio-a', 'primary'),
      cue('audio-b', 'primary'),
      cue('audio-strobe', 'strobe'),
    ]),
  )
  registry.registerGroup(group('g-c', [cue('audio-c', 'primary')]))
  registry.setDefaultGroup('g-main')
  registry.setEnabledGroups(['g-main'])
})

afterAll(() => {
  registry.reset()
})

describe('AudioGameModeManager.ensureValidPrimary', () => {
  it('leaves the running cue and dwell timer untouched when it is still eligible', () => {
    const mgr = new AudioGameModeManager(config)
    const onSwitch = jest.fn()
    let lastDeadline: number | null = null
    mgr.setOnCueSwitch(onSwitch)
    mgr.setOnScheduleChange((info) => {
      lastDeadline = info.deadlineMs
    })
    mgr.start()
    const running = mgr.getActivePrimaryCue()
    const deadlineAfterStart = lastDeadline
    expect(['audio-a', 'audio-b']).toContain(running)

    // Deadline is broadcast to the renderer as a wall-clock timestamp (Date.now() frame),
    // so it lands a positive duration in the future, within the configured 5-10s window.
    expect(deadlineAfterStart).not.toBeNull()
    const remainingMs = (deadlineAfterStart ?? 0) - Date.now()
    expect(remainingMs).toBeGreaterThan(0)
    expect(remainingMs).toBeLessThanOrEqual(10_000 + 100)

    onSwitch.mockClear()

    mgr.ensureValidPrimary()

    expect(mgr.getActivePrimaryCue()).toBe(running) // cue unchanged
    expect(onSwitch).not.toHaveBeenCalled() // no re-roll
    expect(lastDeadline).toBe(deadlineAfterStart) // dwell timer not rescheduled
  })

  it('re-rolls when the running cue is no longer eligible', () => {
    const mgr = new AudioGameModeManager(config)
    mgr.start()
    expect(['audio-a', 'audio-b']).toContain(mgr.getActivePrimaryCue())

    // Only audio-c is now eligible (and it is not the current cue).
    registry.setEnabledGroups(['g-c'])
    const onSwitch = jest.fn()
    mgr.setOnCueSwitch(onSwitch)

    mgr.ensureValidPrimary()

    expect(mgr.getActivePrimaryCue()).toBe('audio-c')
    expect(onSwitch).toHaveBeenCalledWith('audio-c')
  })
})

describe('AudioGameModeManager pool when the enabled groups hold only strobes', () => {
  beforeEach(() => {
    registry.reset()
    registry.registerGroup(group('g-default', [cue('default-wash', 'primary')]))
    registry.registerGroup(group('g-other', [cue('other-wash', 'primary')]))
    registry.registerGroup(
      group('g-strobes', [cue('strobe-a', 'strobe'), cue('enabled-wash', 'primary')]),
    )
    registry.setDefaultGroup('g-default')
    registry.setEnabledGroups(['g-strobes'])
    registry.setDisabledCues({ 'g-strobes': ['enabled-wash'] })
  })

  it('picks the default group cues, which the handler can resolve', () => {
    const picks = new Set<string>()
    for (let i = 0; i < 50; i++) {
      const mgr = new AudioGameModeManager(config)
      mgr.start()
      mgr.ensureValidPrimary()
      picks.add(mgr.getActivePrimaryCue())
    }

    expect([...picks]).toEqual(['default-wash'])
    expect(registry.getCueImplementation('default-wash')?.style).toBe('primary')
  })

  it('re-rolls a primary from a group that is neither enabled nor the default', () => {
    registry.setEnabledGroups(['g-other'])
    const mgr = new AudioGameModeManager(config)
    mgr.start()
    expect(mgr.getActivePrimaryCue()).toBe('other-wash')

    registry.setEnabledGroups(['g-strobes'])
    mgr.ensureValidPrimary()

    expect(mgr.getActivePrimaryCue()).toBe('default-wash')
  })

  it('leaves the primary empty when the default group holds only strobes too', () => {
    registry.registerGroup(group('g-default', [cue('default-strobe', 'strobe')]))
    const mgr = new AudioGameModeManager(config)

    mgr.start()
    mgr.ensureValidPrimary()

    expect(mgr.getActivePrimaryCue()).toBe('')
  })
})

describe('AudioGameModeManager dwell', () => {
  it('never schedules a switch behind the clock', () => {
    // The IPC validator rejects a range like this, but the countdown does not rely on it.
    const random = jest.spyOn(Math, 'random').mockReturnValue(0)
    try {
      const mgr = new AudioGameModeManager({
        enabled: true,
        cueDurationMin: -10,
        cueDurationMax: -5,
      })
      const deadlines: Array<number | null> = []
      mgr.setOnScheduleChange((info) => deadlines.push(info.deadlineMs))
      const before = Date.now()

      mgr.start()

      expect(deadlines[0]).not.toBeNull()
      expect(deadlines[0] as number).toBeGreaterThanOrEqual(before)
    } finally {
      random.mockRestore()
    }
  })
})

describe('AudioCueRegistry.pickCueByGroupWeight', () => {
  afterEach(() => {
    registry.setGroupWeights({})
    jest.restoreAllMocks()
  })

  it('rolls the group by weight before the cue, however many cues it has', () => {
    registry.setEnabledGroups(['g-main', 'g-c'])
    jest.spyOn(Math, 'random').mockReturnValue(0.5)
    expect(registry.pickCueByGroupWeight(['audio-a', 'audio-b', 'audio-c'])).toBe('audio-c')
  })

  it('passes over a group weighted 0 while another has weight', () => {
    registry.setEnabledGroups(['g-main', 'g-c'])
    registry.setGroupWeights({ 'g-main': 0 })
    jest.spyOn(Math, 'random').mockReturnValue(0)
    expect(registry.pickCueByGroupWeight(['audio-a', 'audio-b', 'audio-c'])).toBe('audio-c')
  })

  it('picks nothing from an empty list of cue types', () => {
    expect(registry.pickCueByGroupWeight([])).toBeUndefined()
  })

  it('leaves the playing cue out of a switch even when its group alone has weight', () => {
    registry.setEnabledGroups(['g-main', 'g-c'])
    registry.setGroupWeights({ 'g-main': 0 })
    const mgr = new AudioGameModeManager({ enabled: true, cueDurationMin: 0, cueDurationMax: 0 })
    mgr.start()
    expect(mgr.getActivePrimaryCue()).toBe('audio-c')

    mgr.processFrame({ timestamp: 0, overallLevel: 0, bpm: null, beatDetected: true, energy: 0 })

    expect(['audio-a', 'audio-b']).toContain(mgr.getActivePrimaryCue())
    mgr.stop()
  })

  it('starts Game Mode on a cue from the weighted group', () => {
    registry.setEnabledGroups(['g-main', 'g-c'])
    registry.setGroupWeights({ 'g-main': 0 })
    const mgr = new AudioGameModeManager(config)
    mgr.start()
    expect(mgr.getActivePrimaryCue()).toBe('audio-c')
    mgr.stop()
  })
})
