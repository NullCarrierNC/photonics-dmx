// Controllable monotonic clock (the `mock`-prefixed binding is read on every call).
let mockNowMs = 0
jest.mock('../../../shared/time', () => ({
  monotonicNowMs: () => mockNowMs,
}))

import { Rb3GameModeManager, Rb3GameModeSchedulePayload } from '../../processors/Rb3GameModeManager'

// Deterministic countdown + picks: Math.random() -> value.
function withRandom(value: number, fn: () => void): void {
  const spy = jest.spyOn(Math, 'random').mockReturnValue(value)
  try {
    fn()
  } finally {
    spy.mockRestore()
  }
}

describe('Rb3GameModeManager', () => {
  beforeEach(() => {
    mockNowMs = 0
  })

  it('holds the group when rotation is disabled, but still picks a starting group and re-rolls motion', () => {
    const onSwitchDue = jest.fn()
    const onPrimaryChange = jest.fn()
    const mgr = new Rb3GameModeManager({
      getPrimaryGroupPool: () => ['g1', 'g2'],
      getLightingRangeSec: () => ({ min: 5, max: 5 }),
      getMotionRangeSec: () => ({ min: 5, max: 5 }),
      onSwitchDue,
      getRotationEnabled: () => false,
    })
    mgr.setOnPrimaryCueChange(onPrimaryChange)

    mockNowMs = 1000
    mgr.start()
    const group = mgr.getActivePrimaryGroupId()
    expect(['g1', 'g2']).toContain(group)
    expect(onPrimaryChange).toHaveBeenCalledTimes(1)

    // Well past both countdowns: the lighting timer never arms, so no edge switches the group, and
    // the motion timer still fires.
    mockNowMs = 999999
    mgr.tick()
    mgr.notifyLight1Edge()
    expect(mgr.getActivePrimaryGroupId()).toBe(group)
    expect(onPrimaryChange).toHaveBeenCalledTimes(1)
    expect(onSwitchDue).toHaveBeenCalledTimes(1)
  })

  it('waits a whole lighting dwell once rotation is re-enabled mid-song', () => {
    const onPrimaryChange = jest.fn()
    const schedules: Rb3GameModeSchedulePayload[] = []
    let rotate = false
    const mgr = new Rb3GameModeManager({
      getPrimaryGroupPool: () => ['g1', 'g2'],
      getLightingRangeSec: () => ({ min: 5, max: 5 }),
      onSwitchDue: jest.fn(),
      getRotationEnabled: () => rotate,
    })
    mgr.setOnPrimaryCueChange(onPrimaryChange)
    mgr.setOnScheduleChange((p) => schedules.push(p))

    mockNowMs = 1000
    mgr.start()
    onPrimaryChange.mockClear()
    mockNowMs = 9000
    mgr.tick()
    mgr.notifyLight1Edge()
    expect(onPrimaryChange).not.toHaveBeenCalled()

    rotate = true
    mgr.tick()
    mgr.notifyLight1Edge()
    expect(onPrimaryChange).not.toHaveBeenCalled()
    expect(schedules.at(-1)).toEqual({ deadlineMs: expect.any(Number), pending: false })

    mockNowMs = 13999
    mgr.tick()
    mgr.notifyLight1Edge()
    expect(onPrimaryChange).not.toHaveBeenCalled()

    mockNowMs = 14000
    mgr.tick()
    mgr.notifyLight1Edge()
    expect(onPrimaryChange).toHaveBeenCalledTimes(1)
  })

  it('keeps the group on a Light-1 edge once rotation turns off after a switch armed, and re-rolls motion', () => {
    const onSwitchDue = jest.fn()
    const onPrimaryChange = jest.fn()
    let rotate = true
    const mgr = new Rb3GameModeManager({
      getPrimaryGroupPool: () => ['g1', 'g2'],
      getLightingRangeSec: () => ({ min: 5, max: 5 }),
      getMotionRangeSec: () => ({ min: 5, max: 5 }),
      onSwitchDue,
      getRotationEnabled: () => rotate,
    })
    mgr.setOnPrimaryCueChange(onPrimaryChange)

    mockNowMs = 1000
    mgr.start()
    const group = mgr.getActivePrimaryGroupId()
    mockNowMs = 6500
    mgr.tick()
    rotate = false
    mgr.notifyLight1Edge()

    expect(mgr.getActivePrimaryGroupId()).toBe(group)
    expect(onPrimaryChange).toHaveBeenCalledTimes(1)
    expect(onSwitchDue).toHaveBeenCalledTimes(1)
  })

  it('fires the lighting and motion timers apart, each on its own deadline', () => {
    const onSwitchDue = jest.fn()
    const onPrimaryChange = jest.fn()
    const schedules: Rb3GameModeSchedulePayload[] = []
    const mgr = new Rb3GameModeManager({
      getPrimaryGroupPool: () => ['a', 'b'],
      getLightingRangeSec: () => ({ min: 10, max: 10 }),
      getMotionRangeSec: () => ({ min: 3, max: 3 }),
      onSwitchDue,
    })
    mgr.setOnPrimaryCueChange(onPrimaryChange)
    mgr.setOnScheduleChange((p) => schedules.push(p))

    mockNowMs = 0
    mgr.start() // lighting deadline 10000, motion deadline 3000
    onPrimaryChange.mockClear()
    const shown = schedules.length

    for (const at of [3000, 6000, 9000]) {
      mockNowMs = at
      mgr.tick()
      mgr.notifyLight1Edge()
    }
    expect(onSwitchDue).toHaveBeenCalledTimes(3)
    expect(onPrimaryChange).not.toHaveBeenCalled()
    // The motion timer is not the countdown the renderer shows.
    expect(schedules).toHaveLength(shown)

    mockNowMs = 10000
    mgr.tick()
    mgr.notifyLight1Edge()
    expect(onPrimaryChange).toHaveBeenCalledTimes(1)
    // The next motion deadline is 12000, so this edge rotated the group only.
    expect(onSwitchDue).toHaveBeenCalledTimes(3)
  })

  it('emits in order primary -> schedule -> motion when both timers are due on one edge', () => {
    const log: string[] = []
    const mgr = new Rb3GameModeManager({
      getPrimaryGroupPool: () => ['a', 'b'],
      getLightingRangeSec: () => ({ min: 5, max: 5 }),
      getMotionRangeSec: () => ({ min: 3, max: 3 }),
      onSwitchDue: () => log.push('motion'),
    })
    mgr.setOnPrimaryCueChange(() => log.push('primary'))
    mgr.setOnScheduleChange(() => log.push('schedule'))

    withRandom(0, () => {
      mockNowMs = 0
      mgr.start()
    })
    mockNowMs = 6000
    mgr.tick()
    log.length = 0
    mgr.notifyLight1Edge()
    expect(log).toEqual(['primary', 'schedule', 'motion'])
  })

  it('pinning the group stops the lighting timer only, and motion keeps re-rolling', () => {
    const onSwitchDue = jest.fn()
    const onPrimaryChange = jest.fn()
    const schedules: Rb3GameModeSchedulePayload[] = []
    let rotate = true
    const mgr = new Rb3GameModeManager({
      getPrimaryGroupPool: () => ['a', 'b'],
      getLightingRangeSec: () => ({ min: 5, max: 5 }),
      getMotionRangeSec: () => ({ min: 4, max: 4 }),
      onSwitchDue,
      getRotationEnabled: () => rotate,
    })
    mgr.setOnPrimaryCueChange(onPrimaryChange)
    mgr.setOnScheduleChange((p) => schedules.push(p))

    mockNowMs = 0
    mgr.start()
    onPrimaryChange.mockClear()
    mockNowMs = 1000
    rotate = false
    mgr.tick()
    expect(schedules.at(-1)).toEqual({ deadlineMs: null, pending: false })

    for (const at of [4000, 8000, 12000]) {
      mockNowMs = at
      mgr.tick()
      mgr.notifyLight1Edge()
    }
    expect(onSwitchDue).toHaveBeenCalledTimes(3)
    expect(onPrimaryChange).not.toHaveBeenCalled()
    expect(schedules.at(-1)).toEqual({ deadlineMs: null, pending: false })
  })

  it('un-pinning starts a fresh lighting dwell and leaves the motion countdown where it was', () => {
    const onSwitchDue = jest.fn()
    const onPrimaryChange = jest.fn()
    let rotate = false
    const mgr = new Rb3GameModeManager({
      getPrimaryGroupPool: () => ['a', 'b'],
      getLightingRangeSec: () => ({ min: 5, max: 5 }),
      getMotionRangeSec: () => ({ min: 4, max: 4 }),
      onSwitchDue,
      getRotationEnabled: () => rotate,
    })
    mgr.setOnPrimaryCueChange(onPrimaryChange)

    mockNowMs = 0
    mgr.start() // motion deadline 4000
    onPrimaryChange.mockClear()
    mockNowMs = 2000
    rotate = true
    mgr.tick() // lighting deadline 7000

    mockNowMs = 4000
    mgr.tick()
    mgr.notifyLight1Edge()
    expect(onSwitchDue).toHaveBeenCalledTimes(1)
    expect(onPrimaryChange).not.toHaveBeenCalled()

    mockNowMs = 6999
    mgr.tick()
    mgr.notifyLight1Edge()
    expect(onPrimaryChange).not.toHaveBeenCalled()

    mockNowMs = 7000
    mgr.tick()
    mgr.notifyLight1Edge()
    expect(onPrimaryChange).toHaveBeenCalledTimes(1)
    expect(onSwitchDue).toHaveBeenCalledTimes(1)
  })

  it('runs only the timer whose range it is given', () => {
    const lightingOnly = { onSwitchDue: jest.fn(), onPrimaryChange: jest.fn() }
    const motionOnly = { onSwitchDue: jest.fn(), onPrimaryChange: jest.fn() }
    const managers = [
      [
        lightingOnly,
        new Rb3GameModeManager({
          getPrimaryGroupPool: () => ['a', 'b'],
          getLightingRangeSec: () => ({ min: 5, max: 5 }),
          onSwitchDue: lightingOnly.onSwitchDue,
        }),
      ],
      [
        motionOnly,
        new Rb3GameModeManager({
          getPrimaryGroupPool: () => ['a', 'b'],
          getMotionRangeSec: () => ({ min: 5, max: 5 }),
          onSwitchDue: motionOnly.onSwitchDue,
        }),
      ],
    ] as const
    mockNowMs = 0
    for (const [spies, mgr] of managers) {
      mgr.setOnPrimaryCueChange(spies.onPrimaryChange)
      mgr.start()
      spies.onPrimaryChange.mockClear()
    }
    mockNowMs = 6000
    for (const [, mgr] of managers) {
      mgr.tick()
      mgr.notifyLight1Edge()
    }

    expect(lightingOnly.onPrimaryChange).toHaveBeenCalledTimes(1)
    expect(lightingOnly.onSwitchDue).not.toHaveBeenCalled()
    expect(motionOnly.onPrimaryChange).not.toHaveBeenCalled()
    expect(motionOnly.onSwitchDue).toHaveBeenCalledTimes(1)
  })

  it('a motion range change does not move the lighting deadline', () => {
    const onPrimaryChange = jest.fn()
    const schedules: Rb3GameModeSchedulePayload[] = []
    let motionRange = { min: 2, max: 2 }
    const mgr = new Rb3GameModeManager({
      getPrimaryGroupPool: () => ['a', 'b'],
      getLightingRangeSec: () => ({ min: 10, max: 10 }),
      getMotionRangeSec: () => motionRange,
      onSwitchDue: jest.fn(),
    })
    mgr.setOnPrimaryCueChange(onPrimaryChange)
    mgr.setOnScheduleChange((p) => schedules.push(p))

    mockNowMs = 0
    mgr.start()
    onPrimaryChange.mockClear()
    const deadline = schedules.at(-1)!.deadlineMs

    motionRange = { min: 30, max: 30 }
    mockNowMs = 2000
    mgr.tick()
    mgr.notifyLight1Edge() // the motion re-roll draws its next countdown from the new range
    mgr.ensureValidPrimary() // re-emits the lighting countdown as it stands
    expect(schedules.at(-1)!.deadlineMs).toBe(deadline)

    mockNowMs = 9999
    mgr.tick()
    mgr.notifyLight1Edge()
    expect(onPrimaryChange).not.toHaveBeenCalled()
    mockNowMs = 10000
    mgr.tick()
    mgr.notifyLight1Edge()
    expect(onPrimaryChange).toHaveBeenCalledTimes(1)
  })

  it('shows no countdown once rotation turns off', () => {
    const schedules: Rb3GameModeSchedulePayload[] = []
    let rotate = true
    const mgr = new Rb3GameModeManager({
      getPrimaryGroupPool: () => ['g1', 'g2'],
      getLightingRangeSec: () => ({ min: 5, max: 5 }),
      getMotionRangeSec: () => ({ min: 5, max: 5 }),
      onSwitchDue: jest.fn(),
      getRotationEnabled: () => rotate,
    })
    mgr.setOnScheduleChange((p) => schedules.push(p))

    mockNowMs = 1000
    mgr.start()
    mockNowMs = 6500
    mgr.tick()
    rotate = false
    mgr.tick()

    expect(schedules.at(-1)).toEqual({ deadlineMs: null, pending: false })
  })

  it('shows no countdown when a song starts with rotation off', () => {
    const schedules: Rb3GameModeSchedulePayload[] = []
    const mgr = new Rb3GameModeManager({
      getPrimaryGroupPool: () => ['g1', 'g2'],
      getLightingRangeSec: () => ({ min: 5, max: 5 }),
      getMotionRangeSec: () => ({ min: 5, max: 5 }),
      onSwitchDue: jest.fn(),
      getRotationEnabled: () => false,
    })
    mgr.setOnScheduleChange((p) => schedules.push(p))

    mockNowMs = 1000
    mgr.start()
    mockNowMs = 9000
    mgr.tick()
    mgr.notifyLight1Edge()
    mgr.ensureValidPrimary()

    expect(schedules.length).toBeGreaterThan(0)
    expect(schedules.every((p) => p.deadlineMs === null && !p.pending)).toBe(true)
  })

  it('arms on the countdown then fires on the next Light-1 edge, and re-arms', () => {
    const onSwitchDue = jest.fn()
    const mgr = new Rb3GameModeManager({
      getPrimaryGroupPool: () => ['g1'],
      getLightingRangeSec: () => ({ min: 5, max: 5 }),
      getMotionRangeSec: () => ({ min: 5, max: 5 }),
      onSwitchDue,
    })

    mockNowMs = 1000
    mgr.start() // deadline = 6000

    mockNowMs = 3000
    mgr.tick()
    mgr.notifyLight1Edge()
    expect(onSwitchDue).not.toHaveBeenCalled()

    mockNowMs = 6500
    mgr.tick()
    expect(onSwitchDue).not.toHaveBeenCalled()
    mgr.notifyLight1Edge()
    expect(onSwitchDue).toHaveBeenCalledTimes(1)

    // Re-armed: nothing until the new countdown (deadline 11500) elapses.
    mockNowMs = 8000
    mgr.tick()
    mgr.notifyLight1Edge()
    expect(onSwitchDue).toHaveBeenCalledTimes(1)
    mockNowMs = 12000
    mgr.tick()
    mgr.notifyLight1Edge()
    expect(onSwitchDue).toHaveBeenCalledTimes(2)
  })

  it('does nothing before start or after stop', () => {
    const onSwitchDue = jest.fn()
    const mgr = new Rb3GameModeManager({
      getPrimaryGroupPool: () => ['g1'],
      getLightingRangeSec: () => ({ min: 0, max: 0 }),
      getMotionRangeSec: () => ({ min: 0, max: 0 }),
      onSwitchDue,
    })
    mockNowMs = 100
    mgr.tick()
    mgr.notifyLight1Edge()
    expect(onSwitchDue).not.toHaveBeenCalled()

    mgr.start()
    mgr.stop()
    mockNowMs = 200
    mgr.tick()
    mgr.notifyLight1Edge()
    expect(onSwitchDue).not.toHaveBeenCalled()
  })

  it('with one group: the primary never changes but every dwell still re-rolls motion', () => {
    const onSwitchDue = jest.fn()
    const onPrimary = jest.fn()
    const mgr = new Rb3GameModeManager({
      getPrimaryGroupPool: () => ['only'],
      getLightingRangeSec: () => ({ min: 5, max: 5 }),
      getMotionRangeSec: () => ({ min: 5, max: 5 }),
      onSwitchDue,
    })
    mgr.setOnPrimaryCueChange(onPrimary)

    mockNowMs = 0
    mgr.start()
    expect(onPrimary).toHaveBeenCalledTimes(1)
    expect(onPrimary).toHaveBeenLastCalledWith('only')

    mockNowMs = 6000
    mgr.tick()
    mgr.notifyLight1Edge()
    // Motion re-rolls (onSwitchDue) even though the single group did not change (no extra primary emit).
    expect(onSwitchDue).toHaveBeenCalledTimes(1)
    expect(onPrimary).toHaveBeenCalledTimes(1)
  })

  it('with >=2 groups: rotates to a different group (avoid-repeat) on switch', () => {
    const onPrimary = jest.fn()
    const mgr = new Rb3GameModeManager({
      getPrimaryGroupPool: () => ['a', 'b'],
      getLightingRangeSec: () => ({ min: 5, max: 5 }),
      getMotionRangeSec: () => ({ min: 5, max: 5 }),
      onSwitchDue: jest.fn(),
    })
    mgr.setOnPrimaryCueChange(onPrimary)

    withRandom(0, () => {
      mockNowMs = 0
      mgr.start() // pickRandom(['a','b']) -> 'a'
    })
    expect(mgr.getActivePrimaryGroupId()).toBe('a')

    mockNowMs = 6000
    mgr.tick()
    mgr.notifyLight1Edge() // others = ['b'] -> 'b' deterministically
    expect(mgr.getActivePrimaryGroupId()).toBe('b')
    expect(onPrimary).toHaveBeenLastCalledWith('b')
  })

  it('emits schedule pending on arm, then a fresh deadline after the switch', () => {
    const schedules: Rb3GameModeSchedulePayload[] = []
    const mgr = new Rb3GameModeManager({
      getPrimaryGroupPool: () => ['g1'],
      getLightingRangeSec: () => ({ min: 5, max: 5 }),
      getMotionRangeSec: () => ({ min: 5, max: 5 }),
      onSwitchDue: jest.fn(),
    })
    mgr.setOnScheduleChange((p) => schedules.push(p))

    mockNowMs = 0
    mgr.start()
    expect(schedules[0]).toEqual({ deadlineMs: expect.any(Number), pending: false })

    mockNowMs = 6000
    mgr.tick()
    expect(schedules[schedules.length - 1]).toEqual({
      deadlineMs: expect.any(Number),
      pending: true,
    })

    mgr.notifyLight1Edge()
    expect(schedules[schedules.length - 1]).toEqual({
      deadlineMs: expect.any(Number),
      pending: false,
    })
  })

  it('stop() clears the renderer countdown', () => {
    const schedules: Rb3GameModeSchedulePayload[] = []
    const mgr = new Rb3GameModeManager({
      getPrimaryGroupPool: () => ['g1'],
      getLightingRangeSec: () => ({ min: 5, max: 5 }),
      getMotionRangeSec: () => ({ min: 5, max: 5 }),
      onSwitchDue: jest.fn(),
    })
    mgr.setOnScheduleChange((p) => schedules.push(p))
    mockNowMs = 0
    mgr.start()
    mgr.stop()
    expect(schedules[schedules.length - 1]).toEqual({ deadlineMs: null, pending: false })
  })

  it('emits in order primary -> schedule -> motion on a group-changing switch', () => {
    const log: string[] = []
    const mgr = new Rb3GameModeManager({
      getPrimaryGroupPool: () => ['a', 'b'],
      getLightingRangeSec: () => ({ min: 5, max: 5 }),
      getMotionRangeSec: () => ({ min: 5, max: 5 }),
      onSwitchDue: () => log.push('motion'),
    })
    mgr.setOnPrimaryCueChange(() => log.push('primary'))
    mgr.setOnScheduleChange(() => log.push('schedule'))

    withRandom(0, () => {
      mockNowMs = 0
      mgr.start()
    })
    log.length = 0 // ignore start emissions

    mockNowMs = 6000
    mgr.tick() // schedule (pending)
    log.length = 0
    mgr.notifyLight1Edge()
    expect(log).toEqual(['primary', 'schedule', 'motion'])
  })

  it('ensureValidPrimary re-rolls only when the active group left the pool', () => {
    let pool = ['a', 'b']
    const onPrimary = jest.fn()
    const mgr = new Rb3GameModeManager({
      getPrimaryGroupPool: () => pool,
      getLightingRangeSec: () => ({ min: 5, max: 5 }),
      getMotionRangeSec: () => ({ min: 5, max: 5 }),
      onSwitchDue: jest.fn(),
    })
    mgr.setOnPrimaryCueChange(onPrimary)

    withRandom(0, () => {
      mockNowMs = 0
      mgr.start() // -> 'a'
    })
    onPrimary.mockClear()

    // Still valid: no re-pick.
    mgr.ensureValidPrimary()
    expect(onPrimary).not.toHaveBeenCalled()
    expect(mgr.getActivePrimaryGroupId()).toBe('a')

    // 'a' removed: re-picks the remaining group.
    pool = ['b']
    mgr.ensureValidPrimary()
    expect(mgr.getActivePrimaryGroupId()).toBe('b')
    expect(onPrimary).toHaveBeenCalledWith('b')
  })

  it('picks the starting group and each switch through the group picker', () => {
    const pickGroup = jest.fn((pool: string[]) => pool[pool.length - 1])
    const mgr = new Rb3GameModeManager({
      getPrimaryGroupPool: () => ['a', 'b', 'c'],
      getLightingRangeSec: () => ({ min: 5, max: 5 }),
      getMotionRangeSec: () => ({ min: 5, max: 5 }),
      onSwitchDue: () => {},
      getRotationEnabled: () => true,
      pickGroup: pickGroup,
    })
    mockNowMs = 1000
    mgr.start()
    expect(mgr.getActivePrimaryGroupId()).toBe('c')
    expect(pickGroup).toHaveBeenLastCalledWith(['a', 'b', 'c'])

    mockNowMs = 7000
    mgr.tick()
    mgr.notifyLight1Edge()
    expect(pickGroup).toHaveBeenLastCalledWith(['a', 'b'])
    expect(mgr.getActivePrimaryGroupId()).toBe('b')
  })
})
