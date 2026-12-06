import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { AccessoryRuntime, type AccessoryStateView } from '../../controllers/AccessoryRuntime'
import { AccessoryOutputState } from '../../controllers/AccessoryOutputState'
import { MasterOutputState } from '../../controllers/MasterOutputState'
import { createMockCueData } from '../../../main/ipc/mockCueData'
import { CueType, type CueData } from '../../cues/types/cueTypes'
import { fixedAccessory, smokeMachine } from '../helpers/accessories'
import type { DmxAccessory, TriggeredAccessory } from '../../types/accessories'

const F9 = { code: 'F9', ctrl: false, alt: false, shift: false, meta: false }
const F10 = { ...F9, code: 'F10' }

function setup(accessories: DmxAccessory[] = [smokeMachine()]) {
  const output = new AccessoryOutputState()
  output.setAccessories(accessories)
  const master = new MasterOutputState()
  const live = { input: true, held: false, console: false }
  const states: AccessoryStateView[][] = []
  const runtime = new AccessoryRuntime({
    output,
    master,
    liveInputEnabled: () => live.input,
    inputsHeld: () => live.held,
    consoleHoldsWire: () => live.console,
    onStatesChanged: (s) => states.push(s),
    timers: {
      now: () => Date.now(),
      setTimer: (cb, ms) => setTimeout(cb, ms),
      clearTimer: (handle) => clearTimeout(handle),
    },
  })
  const firing = (id = 'smoke-1') => output.isFiring(id)
  return { runtime, output, master, live, states, firing }
}

type Rig = ReturnType<typeof setup>

function frame(fields: Partial<CueData> = {}): CueData {
  return {
    ...createMockCueData(),
    trackMode: 'tracked',
    fogState: false,
    bonusEffect: false,
    lightingCue: CueType.Default,
    ...fields,
  }
}

beforeEach(() => {
  jest.useFakeTimers()
})

afterEach(() => {
  jest.useRealTimers()
})

describe('AccessoryRuntime fog', () => {
  it('fires on YARG fog and stops when the fog stops', () => {
    const { runtime, firing } = setup()

    runtime.observeCueFrame(frame({ fogState: true }))
    expect(firing()).toBe(true)
    runtime.observeCueFrame(frame({ fogState: false }))

    expect(firing()).toBe(false)
  })

  it('caps a long fog at the max duration and waits for the next fog to fire again', () => {
    const { runtime, firing } = setup([smokeMachine({ maxDurationMs: 1000 })])

    runtime.observeCueFrame(frame({ fogState: true }))
    jest.advanceTimersByTime(1000)
    runtime.observeCueFrame(frame({ fogState: true }))
    expect(firing()).toBe(false)

    runtime.observeCueFrame(frame({ fogState: false }))
    runtime.observeCueFrame(frame({ fogState: true }))
    expect(firing()).toBe(true)
  })

  it('fires on RB3 fog', () => {
    const { runtime, firing } = setup()

    runtime.observeRb3Fog(true)
    expect(firing()).toBe(true)
    runtime.observeRb3Fog(false)

    expect(firing()).toBe(false)
  })

  it.each([
    [
      'YARG',
      (runtime: AccessoryRuntime, on: boolean) => runtime.observeCueFrame(frame({ fogState: on })),
    ],
    ['RB3', (runtime: AccessoryRuntime, on: boolean) => runtime.observeRb3Fog(on)],
  ])('stops %s fog when the game goes quiet and fires on its fog again', (_, fog) => {
    const { runtime, firing } = setup([smokeMachine({ maxDurationMs: 60_000 })])

    fog(runtime, true)
    runtime.gameWentQuiet()
    expect(firing()).toBe(false)
    fog(runtime, true)

    expect(firing()).toBe(true)
  })

  it('ignores fog in a simulated frame', () => {
    const { runtime, firing } = setup()

    runtime.observeCueFrame(frame({ fogState: true, trackMode: 'simulated' }))

    expect(firing()).toBe(false)
  })

  it('fires nothing without a live input, and waits for the next fog once one starts', () => {
    const { runtime, live, firing } = setup()
    live.input = false

    runtime.observeCueFrame(frame({ fogState: true }))
    expect(firing()).toBe(false)
    live.input = true
    runtime.observeCueFrame(frame({ fogState: true }))

    expect(firing()).toBe(false)
  })

  it('fires nothing while a held fault holds the inputs', () => {
    const { runtime, live, firing } = setup()
    live.held = true

    runtime.observeCueFrame(frame({ fogState: true }))

    expect(firing()).toBe(false)
  })
})

describe('AccessoryRuntime cooldown', () => {
  it('refuses a fire during the cooldown and takes one after it', () => {
    const { runtime, firing } = setup([smokeMachine({ maxDurationMs: 500, cooldownMs: 2000 })])

    runtime.observeRb3Fog(true)
    runtime.observeRb3Fog(false)
    runtime.observeRb3Fog(true)
    expect(firing()).toBe(false)

    runtime.observeRb3Fog(false)
    jest.advanceTimersByTime(2000)
    runtime.observeRb3Fog(true)
    expect(firing()).toBe(true)
  })
})

describe('AccessoryRuntime bonus effect', () => {
  const bonusMachine = (fields: Partial<TriggeredAccessory> = {}) =>
    smokeMachine({ maxDurationMs: 60_000, triggers: [{ type: 'bonus-effect' }], ...fields })

  /** One bonus call at `bpm`. */
  function callBonus(runtime: AccessoryRuntime, bpm = 120): void {
    runtime.observeCueFrame(frame({ bonusEffect: true, beatsPerMinute: bpm }))
    runtime.observeCueFrame(frame({ bonusEffect: false, beatsPerMinute: bpm }))
  }

  it.each([
    [120, 2000],
    [60, 4000],
    [0, 2000],
  ])('holds a call at %s BPM for %s ms', (bpm, holdMs) => {
    const { runtime, firing } = setup([bonusMachine()])

    callBonus(runtime, bpm)
    jest.advanceTimersByTime(holdMs - 1)
    expect(firing()).toBe(true)

    jest.advanceTimersByTime(1)
    expect(firing()).toBe(false)
  })

  it('ignores calls during the hold', () => {
    const { runtime, firing } = setup([bonusMachine()])

    callBonus(runtime)
    jest.advanceTimersByTime(1000)
    const timers = jest.getTimerCount()
    callBonus(runtime)
    expect(jest.getTimerCount()).toBe(timers)
    jest.advanceTimersByTime(999)
    expect(firing()).toBe(true)

    jest.advanceTimersByTime(1)
    expect(firing()).toBe(false)
  })

  it.each([
    ['a controller restart', (runtime: AccessoryRuntime) => runtime.stopAll()],
    [
      'the gate closing and opening',
      (_: AccessoryRuntime, master: MasterOutputState) => {
        master.setAccessoriesOutputEnabled(false)
        master.setAccessoriesOutputEnabled(true)
      },
    ],
    [
      'a blackout',
      (_: AccessoryRuntime, master: MasterOutputState) => {
        master.setBlackout(true)
        master.setBlackout(false)
      },
    ],
  ])('fires on a call inside the hold after %s ended the burst', (_, interrupt) => {
    const { runtime, master, firing } = setup([bonusMachine()])

    callBonus(runtime)
    jest.advanceTimersByTime(300)
    interrupt(runtime, master)
    expect(firing()).toBe(false)
    jest.advanceTimersByTime(500)
    callBonus(runtime)

    expect(firing()).toBe(true)
  })

  it.each([
    ['blackout', ({ master }: Rig, on: boolean) => master.setBlackout(on)],
    ['the gate', ({ master }: Rig, on: boolean) => master.setAccessoriesOutputEnabled(!on)],
    ['the DMX Console', ({ live }: Rig, on: boolean) => void (live.console = on)],
    ['no live input', ({ live }: Rig, on: boolean) => void (live.input = !on)],
    ['a held fault', ({ live }: Rig, on: boolean) => void (live.held = on)],
  ])('fires on the next call after %s refused one', (_, refuse) => {
    const rig = setup([bonusMachine()])

    refuse(rig, true)
    callBonus(rig.runtime)
    expect(rig.firing()).toBe(false)
    refuse(rig, false)
    jest.advanceTimersByTime(200)
    callBonus(rig.runtime)

    expect(rig.firing()).toBe(true)
  })

  it('fires again on the first call after the hold ends', () => {
    const { runtime, firing } = setup([bonusMachine()])

    callBonus(runtime)
    jest.advanceTimersByTime(2000)
    callBonus(runtime)

    expect(firing()).toBe(true)
  })

  it('ends with the hold while the game keeps the bonus raised', () => {
    const { runtime, firing } = setup([bonusMachine()])

    runtime.observeCueFrame(frame({ bonusEffect: true, beatsPerMinute: 120 }))
    jest.advanceTimersByTime(2000)
    runtime.observeCueFrame(frame({ bonusEffect: true, beatsPerMinute: 120 }))
    expect(firing()).toBe(false)

    runtime.observeCueFrame(frame({ bonusEffect: false }))
    callBonus(runtime)
    expect(firing()).toBe(true)
  })

  it('ends at a max duration shorter than the hold and fires nothing until the next hold', () => {
    const { runtime, firing } = setup([bonusMachine({ maxDurationMs: 1000 })])

    callBonus(runtime)
    jest.advanceTimersByTime(1000)
    expect(firing()).toBe(false)
    callBonus(runtime)
    expect(firing()).toBe(false)

    jest.advanceTimersByTime(1000)
    callBonus(runtime)
    expect(firing()).toBe(true)
  })

  it('starts a hold that fires nothing for a call in the cooldown', () => {
    const { runtime, firing } = setup([bonusMachine({ maxDurationMs: 1000, cooldownMs: 1500 })])

    callBonus(runtime)
    jest.advanceTimersByTime(2000)
    callBonus(runtime)
    expect(firing()).toBe(false)

    jest.advanceTimersByTime(1000)
    callBonus(runtime)
    expect(firing()).toBe(false)

    jest.advanceTimersByTime(1000)
    callBonus(runtime)
    expect(firing()).toBe(true)
  })

  it('holds a fog burst it joins until both let go', () => {
    const { runtime, firing } = setup([
      bonusMachine({ triggers: [{ type: 'fog' }, { type: 'bonus-effect' }] }),
    ])

    runtime.observeCueFrame(frame({ fogState: true }))
    runtime.observeCueFrame(frame({ fogState: true, bonusEffect: true, beatsPerMinute: 120 }))
    runtime.observeCueFrame(frame({ fogState: false, bonusEffect: false }))
    jest.advanceTimersByTime(1999)
    expect(firing()).toBe(true)

    jest.advanceTimersByTime(1)
    expect(firing()).toBe(false)
  })

  it('refuses a call while the look is held dark, and takes the first once it shows again', () => {
    const { runtime, firing } = setup([bonusMachine()])

    runtime.lookHeldChanged(true)
    callBonus(runtime)
    expect(firing()).toBe(false)

    runtime.lookHeldChanged(false)
    callBonus(runtime)
    expect(firing()).toBe(true)
  })

  it('ends the bonus when the look goes dark, and takes the next call once it shows again', () => {
    const { runtime, firing } = setup([bonusMachine()])

    callBonus(runtime)
    jest.advanceTimersByTime(300)
    runtime.lookHeldChanged(true)
    expect(firing()).toBe(false)

    runtime.lookHeldChanged(false)
    jest.advanceTimersByTime(500)
    callBonus(runtime)
    expect(firing()).toBe(true)
  })

  it('ignores a bonus call in a simulated frame', () => {
    const { runtime, firing } = setup([bonusMachine()])

    runtime.observeCueFrame(frame({ bonusEffect: true, trackMode: 'simulated' }))

    expect(firing()).toBe(false)
  })
})

describe('AccessoryRuntime star power', () => {
  const starMachine = (fields: Partial<TriggeredAccessory> = {}) =>
    smokeMachine({ maxDurationMs: 60_000, triggers: [{ type: 'star-power' }], ...fields })

  /** A frame with each listed player's star power active or not. */
  const starFrame = (...active: boolean[]): CueData =>
    frame({
      playerStarPower: active.map((isActive) => ({ amount: isActive ? 200 : 0, isActive })),
      starPowerActiveCount: active.filter(Boolean).length,
    })

  it("holds a burst while any player's star power is active in the game's frames", () => {
    const { runtime, firing } = setup([starMachine()])

    runtime.observeCueFrame(starFrame(false, true))
    jest.advanceTimersByTime(5000)
    runtime.observeCueFrame(starFrame(true, false))
    expect(firing()).toBe(true)

    runtime.observeCueFrame(starFrame(false, false))
    expect(firing()).toBe(false)
  })

  it('fires nothing more past the max duration until star power stops and starts again', () => {
    const { runtime, firing } = setup([starMachine({ maxDurationMs: 1000 })])

    runtime.observeCueFrame(starFrame(true))
    jest.advanceTimersByTime(1000)
    runtime.observeCueFrame(starFrame(true))
    expect(firing()).toBe(false)

    runtime.observeCueFrame(starFrame(false))
    runtime.observeCueFrame(starFrame(true))
    expect(firing()).toBe(true)
  })

  it('lets go while the look is held and fires again on the next frame with star power once it shows', () => {
    const { runtime, firing } = setup([starMachine()])

    runtime.observeCueFrame(starFrame(true))
    runtime.lookHeldChanged(true)
    expect(firing()).toBe(false)
    runtime.observeCueFrame(starFrame(true))
    expect(firing()).toBe(false)

    runtime.lookHeldChanged(false)
    runtime.observeCueFrame(starFrame(true))
    expect(firing()).toBe(true)
  })

  it('fires on star power that started during a look hold on the first frame after it lets go', () => {
    const { runtime, firing } = setup([starMachine()])

    runtime.lookHeldChanged(true)
    runtime.observeCueFrame(starFrame(true))
    expect(firing()).toBe(false)

    runtime.lookHeldChanged(false)
    runtime.observeCueFrame(starFrame(true))
    expect(firing()).toBe(true)
  })

  it('fires nothing when a look hold lets go with no frame after it', () => {
    const { runtime, firing } = setup([starMachine()])

    runtime.observeCueFrame(starFrame(true))
    runtime.lookHeldChanged(true)
    runtime.lookHeldChanged(false)

    expect(firing()).toBe(false)
  })

  it('fires nothing when a look hold lets go after star power stopped', () => {
    const { runtime, firing } = setup([starMachine()])

    runtime.observeCueFrame(starFrame(true))
    runtime.lookHeldChanged(true)
    runtime.observeCueFrame(starFrame(false))
    runtime.lookHeldChanged(false)
    runtime.observeCueFrame(starFrame(false))

    expect(firing()).toBe(false)
  })

  it('times the max duration from the frame that resumes star power after a look hold', () => {
    const { runtime, firing } = setup([starMachine({ maxDurationMs: 1000 })])

    runtime.observeCueFrame(starFrame(true))
    jest.advanceTimersByTime(800)
    runtime.lookHeldChanged(true)
    runtime.observeCueFrame(starFrame(true))
    jest.advanceTimersByTime(500)
    runtime.lookHeldChanged(false)
    runtime.observeCueFrame(starFrame(true))
    jest.advanceTimersByTime(999)
    expect(firing()).toBe(true)

    jest.advanceTimersByTime(1)
    expect(firing()).toBe(false)
  })

  it('changes nothing for a frame without per-player star power', () => {
    const { runtime, firing } = setup([starMachine()])
    const noStarPower = frame()
    delete noStarPower.playerStarPower
    delete noStarPower.starPowerActiveCount

    runtime.observeCueFrame(noStarPower)
    expect(firing()).toBe(false)
    runtime.observeCueFrame(starFrame(true))
    expect(firing()).toBe(true)
  })

  it('ignores star power in a simulated frame', () => {
    const { runtime, firing } = setup([starMachine()])

    runtime.observeCueFrame({ ...starFrame(true), trackMode: 'simulated' })

    expect(firing()).toBe(false)
  })

  it('fires nothing without a live input', () => {
    const { runtime, live, firing } = setup([starMachine()])
    live.input = false

    runtime.observeCueFrame(starFrame(true))

    expect(firing()).toBe(false)
  })

  it('fires again on star power after the game goes quiet', () => {
    const { runtime, firing } = setup([starMachine()])

    runtime.observeCueFrame(starFrame(true))
    runtime.gameWentQuiet()
    expect(firing()).toBe(false)
    runtime.observeCueFrame(starFrame(true))

    expect(firing()).toBe(true)
  })
})

describe('AccessoryRuntime game ends', () => {
  const gameEnds = [
    ['the game session ends', (runtime: AccessoryRuntime) => runtime.resetGameState()],
    ['the game goes quiet', (runtime: AccessoryRuntime) => runtime.gameWentQuiet()],
  ] as const

  it.each(gameEnds)('ends a bonus burst when %s', (_, gameEnd) => {
    const { runtime, firing } = setup([
      smokeMachine({ maxDurationMs: 60_000, triggers: [{ type: 'bonus-effect' }] }),
    ])

    runtime.observeCueFrame(frame({ bonusEffect: true }))
    gameEnd(runtime)

    expect(firing()).toBe(false)
  })

  it.each(gameEnds)('ends a star power burst when %s', (_, gameEnd) => {
    const { runtime, firing } = setup([
      smokeMachine({ maxDurationMs: 60_000, triggers: [{ type: 'star-power' }] }),
    ])

    runtime.observeCueFrame(
      frame({ playerStarPower: [{ amount: 200, isActive: true }], starPowerActiveCount: 1 }),
    )
    gameEnd(runtime)

    expect(firing()).toBe(false)
  })

  it.each(gameEnds)('ends a held burst a bonus joined when %s', (_, gameEnd) => {
    const { runtime, firing } = setup([
      smokeMachine({
        maxDurationMs: 60_000,
        triggers: [{ type: 'strobe' }, { type: 'bonus-effect' }],
      }),
    ])

    runtime.strobeChanged(true)
    runtime.observeCueFrame(frame({ bonusEffect: true }))
    gameEnd(runtime)

    expect(firing()).toBe(false)
  })

  it.each(gameEnds)('keeps a one-shot key burst running when %s', (_, gameEnd) => {
    const { runtime, firing } = setup([
      smokeMachine({
        maxDurationMs: 60_000,
        triggers: [
          { type: 'key', binding: F9, mode: 'one-shot', scope: 'focused' },
          { type: 'bonus-effect' },
        ],
      }),
    ])

    runtime.keyEdge('smoke-1', 0, F9, 'down')
    runtime.observeCueFrame(frame({ bonusEffect: true }))
    gameEnd(runtime)

    expect(firing()).toBe(true)
  })

  it.each(gameEnds)('keeps a burst a key joined running when %s', (_, gameEnd) => {
    const { runtime, firing } = setup([
      smokeMachine({
        maxDurationMs: 60_000,
        triggers: [
          { type: 'bonus-effect' },
          { type: 'key', binding: F9, mode: 'one-shot', scope: 'focused' },
        ],
      }),
    ])

    runtime.observeCueFrame(frame({ bonusEffect: true }))
    runtime.keyEdge('smoke-1', 1, F9, 'down')
    gameEnd(runtime)

    expect(firing()).toBe(true)
  })

  it.each(gameEnds)('keeps a held test fire running when %s', (_, gameEnd) => {
    const { runtime, firing } = setup([smokeMachine({ maxDurationMs: 60_000 })])

    runtime.test('smoke-1', 'down')
    gameEnd(runtime)

    expect(firing()).toBe(true)
  })
})

describe('AccessoryRuntime lighting cue triggers', () => {
  function cueSetup(cueTypes: CueType[], fields: Partial<TriggeredAccessory> = {}) {
    return setup([
      smokeMachine({ maxDurationMs: 5000, triggers: [{ type: 'cue-types', cueTypes }], ...fields }),
    ])
  }

  it('fires on a listed cue once, however often YARG sends it again', () => {
    const { runtime, firing } = setup([
      smokeMachine({
        maxDurationMs: 500,
        triggers: [{ type: 'cue-types', cueTypes: [CueType.Stomp] }],
      }),
    ])

    runtime.observeCueFrame(frame({ lightingCue: CueType.Stomp }))
    jest.advanceTimersByTime(500)
    runtime.observeCueFrame(frame({ lightingCue: CueType.Stomp }))
    expect(firing()).toBe(false)

    runtime.observeCueFrame(frame({ lightingCue: CueType.Default }))
    runtime.observeCueFrame(frame({ lightingCue: CueType.Stomp }))
    expect(firing()).toBe(true)
  })

  it.each([CueType.Keyframe_First, CueType.Keyframe_Next, CueType.Keyframe_Previous])(
    'keeps the cue it fired on through a %s',
    (keyframe) => {
      const { runtime, firing } = setup([
        smokeMachine({
          maxDurationMs: 500,
          triggers: [{ type: 'cue-types', cueTypes: [CueType.Verse] }],
        }),
      ])

      runtime.observeCueFrame(frame({ lightingCue: CueType.Verse }))
      jest.advanceTimersByTime(500)
      runtime.observeCueFrame(frame({ lightingCue: keyframe }))
      runtime.observeCueFrame(frame({ lightingCue: CueType.Verse }))

      expect(firing()).toBe(false)
    },
  )

  it.each([CueType.Menu, CueType.Score])(
    'keeps the cue it fired on through a %s during gameplay',
    (menuSide) => {
      const { runtime, firing } = setup([
        smokeMachine({
          maxDurationMs: 500,
          triggers: [{ type: 'cue-types', cueTypes: [CueType.Verse, menuSide] }],
        }),
      ])

      runtime.observeCueFrame(frame({ lightingCue: CueType.Verse }))
      jest.advanceTimersByTime(500)
      runtime.observeCueFrame(frame({ lightingCue: menuSide }))
      expect(firing()).toBe(false)
      runtime.observeCueFrame(frame({ lightingCue: CueType.Verse }))

      expect(firing()).toBe(false)
    },
  )

  it('fires on the menu cue outside gameplay', () => {
    const { runtime, firing } = setup([
      smokeMachine({ triggers: [{ type: 'cue-types', cueTypes: [CueType.Menu] }] }),
    ])

    runtime.observeCueFrame(frame({ currentScene: 'Menu', lightingCue: CueType.Menu }))

    expect(firing()).toBe(true)
  })

  it('ends a burst when the cue changes to one it does not list, into its cooldown', () => {
    const { runtime, firing } = cueSetup([CueType.Verse], { cooldownMs: 2000 })

    runtime.observeCueFrame(frame({ lightingCue: CueType.Verse }))
    jest.advanceTimersByTime(1000)
    runtime.observeCueFrame(frame({ lightingCue: CueType.Chorus }))
    expect(firing()).toBe(false)
    expect(runtime.getStates()[0]).toEqual({ id: 'smoke-1', phase: 'cooldown', remainingMs: 2000 })

    runtime.observeCueFrame(frame({ lightingCue: CueType.Verse }))
    expect(firing()).toBe(false)
    jest.advanceTimersByTime(2000)
    runtime.observeCueFrame(frame({ lightingCue: CueType.Chorus }))
    runtime.observeCueFrame(frame({ lightingCue: CueType.Verse }))
    expect(firing()).toBe(true)
  })

  it('holds a burst across listed cues until the max duration from the first one', () => {
    const { runtime, firing } = cueSetup([CueType.Verse, CueType.Chorus], { cooldownMs: 2000 })

    runtime.observeCueFrame(frame({ lightingCue: CueType.Verse }))
    jest.advanceTimersByTime(3000)
    runtime.observeCueFrame(frame({ lightingCue: CueType.Chorus }))
    jest.advanceTimersByTime(1999)
    expect(firing()).toBe(true)

    jest.advanceTimersByTime(1)
    expect(firing()).toBe(false)
    expect(runtime.getStates()[0]?.phase).toBe('cooldown')
  })

  it.each([CueType.Keyframe_First, CueType.Keyframe_Next, CueType.Keyframe_Previous])(
    'holds a burst through a %s and ends it on the next unlisted cue',
    (keyframe) => {
      const { runtime, firing } = cueSetup([CueType.Verse])

      runtime.observeCueFrame(frame({ lightingCue: CueType.Verse }))
      runtime.observeCueFrame(frame({ lightingCue: keyframe }))
      expect(firing()).toBe(true)

      runtime.observeCueFrame(frame({ lightingCue: CueType.Chorus }))
      expect(firing()).toBe(false)
    },
  )

  it.each([CueType.Menu, CueType.Score])(
    'holds a burst through a %s during gameplay and ends it on the next unlisted cue',
    (menuSide) => {
      const { runtime, firing } = cueSetup([CueType.Verse])

      runtime.observeCueFrame(frame({ lightingCue: CueType.Verse }))
      runtime.observeCueFrame(frame({ lightingCue: menuSide }))
      expect(firing()).toBe(true)

      runtime.observeCueFrame(frame({ lightingCue: CueType.Chorus }))
      expect(firing()).toBe(false)
    },
  )

  it('holds a burst through a strobe and ends it on the next unlisted cue', () => {
    const { runtime, firing } = cueSetup([CueType.Verse])

    runtime.observeCueFrame(frame({ lightingCue: CueType.Verse }))
    runtime.strobeChanged(true)
    runtime.observeCueFrame(frame({ lightingCue: CueType.Strobe_Fast }))
    runtime.observeCueFrame(frame({ lightingCue: CueType.Strobe_Off }))
    runtime.strobeChanged(false)
    expect(firing()).toBe(true)

    runtime.observeCueFrame(frame({ lightingCue: CueType.Chorus }))
    expect(firing()).toBe(false)
  })

  it.each([
    CueType.Blackout_Fast,
    CueType.Blackout_Slow,
    CueType.Blackout_Spotlight,
    CueType.NoCue,
  ])('ends a burst on a %s cue, into its cooldown', (blackout) => {
    const { runtime, firing } = cueSetup([CueType.Verse], { cooldownMs: 2000 })

    runtime.observeCueFrame(frame({ lightingCue: CueType.Verse }))
    runtime.observeCueFrame(frame({ lightingCue: blackout }))

    expect(firing()).toBe(false)
    expect(runtime.getStates()[0]?.phase).toBe('cooldown')
  })

  it('ends a burst its cue held when the game session ends', () => {
    const { runtime, firing } = cueSetup([CueType.Verse])

    runtime.observeCueFrame(frame({ lightingCue: CueType.Verse }))
    runtime.resetGameState()

    expect(firing()).toBe(false)
  })

  it('ends a burst its cue held when the game goes quiet', () => {
    const { runtime, firing } = cueSetup([CueType.Verse], { maxDurationMs: 60_000 })

    runtime.observeCueFrame(frame({ lightingCue: CueType.Verse }))
    runtime.gameWentQuiet()

    expect(firing()).toBe(false)
  })

  it('fires again on the same cue once the game comes back from quiet', () => {
    const { runtime, firing } = cueSetup([CueType.Verse], { maxDurationMs: 60_000 })

    runtime.observeCueFrame(frame({ lightingCue: CueType.Verse }))
    runtime.gameWentQuiet()
    runtime.observeCueFrame(frame({ lightingCue: CueType.Verse }))

    expect(firing()).toBe(true)
  })

  it('ends a burst its cue held when the Fallback look takes over', () => {
    const { runtime, firing } = cueSetup([CueType.Verse], { maxDurationMs: 60_000 })

    runtime.observeCueFrame(frame({ lightingCue: CueType.Verse }))
    runtime.observeCueFrame(frame({ lightingCue: CueType.Fallback }))

    expect(firing()).toBe(false)
  })

  it('fires the same cue again once it takes the look back from the Fallback', () => {
    const { runtime, firing } = cueSetup([CueType.Verse], { maxDurationMs: 60_000 })

    runtime.observeCueFrame(frame({ lightingCue: CueType.Verse }))
    runtime.observeCueFrame(frame({ lightingCue: CueType.Fallback }))
    runtime.observeCueFrame(frame({ lightingCue: CueType.Verse }))

    expect(firing()).toBe(true)
  })

  it('stays off through the blackout run the Fallback look replaced', () => {
    const { runtime, firing } = cueSetup([CueType.Blackout_Fast], { maxDurationMs: 60_000 })

    runtime.observeCueFrame(frame({ lightingCue: CueType.Blackout_Fast }))
    runtime.observeCueFrame(frame({ lightingCue: CueType.Fallback }))
    runtime.observeCueFrame(frame({ lightingCue: CueType.Fallback }))
    expect(firing()).toBe(false)
    runtime.observeCueFrame(frame({ lightingCue: CueType.Verse }))
    runtime.observeCueFrame(frame({ lightingCue: CueType.Blackout_Fast }))

    expect(firing()).toBe(true)
  })

  it('keeps a burst a key fired through a change to an unlisted cue', () => {
    const { runtime, firing } = setup([
      smokeMachine({
        triggers: [
          { type: 'cue-types', cueTypes: [CueType.Verse] },
          { type: 'key', binding: F9, mode: 'one-shot', scope: 'focused' },
        ],
      }),
    ])

    runtime.keyEdge('smoke-1', 1, F9, 'down')
    runtime.observeCueFrame(frame({ lightingCue: CueType.Chorus }))

    expect(firing()).toBe(true)
  })
})

describe('AccessoryRuntime strobe', () => {
  it('holds an accessory on while a strobe runs', () => {
    const { runtime, firing } = setup([smokeMachine({ triggers: [{ type: 'strobe' }] })])

    runtime.strobeChanged(true)
    expect(firing()).toBe(true)
    runtime.strobeChanged(false)

    expect(firing()).toBe(false)
  })
})

describe('AccessoryRuntime with more than one holding trigger', () => {
  it('stays on while a strobe holds a burst the fog started, until the strobe stops', () => {
    const { runtime, firing } = setup([
      smokeMachine({ maxDurationMs: 10_000, triggers: [{ type: 'fog' }, { type: 'strobe' }] }),
    ])

    runtime.observeCueFrame(frame({ fogState: true }))
    runtime.strobeChanged(true)
    runtime.observeCueFrame(frame({ fogState: false }))
    expect(firing()).toBe(true)

    runtime.strobeChanged(false)
    expect(firing()).toBe(false)
  })

  it('stays on while fog holds a burst its cue started, after the cue changes', () => {
    const { runtime, firing } = setup([
      smokeMachine({
        maxDurationMs: 10_000,
        triggers: [{ type: 'fog' }, { type: 'cue-types', cueTypes: [CueType.Verse] }],
      }),
    ])

    runtime.observeCueFrame(frame({ lightingCue: CueType.Verse }))
    runtime.observeCueFrame(frame({ lightingCue: CueType.Verse, fogState: true }))
    runtime.observeCueFrame(frame({ lightingCue: CueType.Chorus, fogState: true }))
    expect(firing()).toBe(true)

    runtime.observeCueFrame(frame({ lightingCue: CueType.Chorus, fogState: false }))
    expect(firing()).toBe(false)
  })

  it('stays on until the last of two held keys is released', () => {
    const { runtime, firing } = setup([
      smokeMachine({
        maxDurationMs: 10_000,
        triggers: [
          { type: 'key', binding: F9, mode: 'while-held', scope: 'focused' },
          { type: 'key', binding: F10, mode: 'while-held', scope: 'focused' },
        ],
      }),
    ])

    runtime.keyEdge('smoke-1', 0, F9, 'down')
    runtime.keyEdge('smoke-1', 1, F10, 'down')
    runtime.keyEdge('smoke-1', 0, F9, 'up')
    expect(firing()).toBe(true)

    runtime.keyEdge('smoke-1', 1, F10, 'up')
    expect(firing()).toBe(false)
  })

  it('ends at the max duration while every holder holds on', () => {
    const { runtime, firing } = setup([
      smokeMachine({ maxDurationMs: 1000, triggers: [{ type: 'fog' }, { type: 'strobe' }] }),
    ])

    runtime.observeCueFrame(frame({ fogState: true }))
    runtime.strobeChanged(true)
    jest.advanceTimersByTime(1000)

    expect(firing()).toBe(false)
  })

  it('runs a held burst to the max duration once a one-shot trigger joins it', () => {
    const { runtime, firing } = setup([
      smokeMachine({
        maxDurationMs: 1000,
        triggers: [
          { type: 'fog' },
          { type: 'key', binding: F9, mode: 'one-shot', scope: 'focused' },
        ],
      }),
    ])

    runtime.observeCueFrame(frame({ fogState: true }))
    runtime.keyEdge('smoke-1', 1, F9, 'down')
    runtime.observeCueFrame(frame({ fogState: false }))
    expect(firing()).toBe(true)

    jest.advanceTimersByTime(1000)
    expect(firing()).toBe(false)
  })
})

describe('AccessoryRuntime keys', () => {
  it('fires a one-shot key for the max duration', () => {
    const { runtime, firing } = setup([
      smokeMachine({
        maxDurationMs: 600,
        triggers: [{ type: 'key', binding: F9, mode: 'one-shot', scope: 'focused' }],
      }),
    ])

    runtime.keyEdge('smoke-1', 0, F9, 'down')
    runtime.keyEdge('smoke-1', 0, F9, 'up')
    expect(firing()).toBe(true)
    jest.advanceTimersByTime(600)

    expect(firing()).toBe(false)
  })

  it('holds an accessory on while its key is held', () => {
    const { runtime, firing } = setup([
      smokeMachine({
        triggers: [{ type: 'key', binding: F9, mode: 'while-held', scope: 'focused' }],
      }),
    ])

    runtime.keyEdge('smoke-1', 0, F9, 'down')
    expect(firing()).toBe(true)
    runtime.keyEdge('smoke-1', 0, F9, 'up')

    expect(firing()).toBe(false)
  })

  it('ignores a press whose key is not the one its trigger is bound to', () => {
    const { runtime, firing } = setup([
      smokeMachine({
        triggers: [{ type: 'key', binding: F9, mode: 'one-shot', scope: 'focused' }],
      }),
    ])

    runtime.keyEdge('smoke-1', 0, F10, 'down')

    expect(firing()).toBe(false)
  })

  it('ignores a release whose key is not the one its trigger is bound to', () => {
    const { runtime, firing } = setup([
      smokeMachine({
        triggers: [{ type: 'key', binding: F9, mode: 'while-held', scope: 'focused' }],
      }),
    ])

    runtime.keyEdge('smoke-1', 0, F9, 'down')
    runtime.keyEdge('smoke-1', 0, F10, 'up')

    expect(firing()).toBe(true)
  })

  it('fires a key without a live input', () => {
    const { runtime, live, firing } = setup([
      smokeMachine({
        triggers: [{ type: 'key', binding: F9, mode: 'one-shot', scope: 'focused' }],
      }),
    ])
    live.input = false

    runtime.keyEdge('smoke-1', 0, F9, 'down')

    expect(firing()).toBe(true)
  })
})

describe('AccessoryRuntime gate and blackout', () => {
  it('ends a burst when the gate closes and refuses to fire while it is closed', () => {
    const { runtime, master, firing } = setup()
    runtime.observeRb3Fog(true)

    master.setAccessoriesOutputEnabled(false)
    expect(firing()).toBe(false)
    runtime.observeRb3Fog(false)
    runtime.observeRb3Fog(true)

    expect(firing()).toBe(false)
  })

  it('ends a burst on blackout', () => {
    const { runtime, master, firing } = setup()
    runtime.observeRb3Fog(true)

    master.setBlackout(true)

    expect(firing()).toBe(false)
  })

  it('ends a burst on the gate without starting its cooldown', () => {
    const { runtime, master, firing } = setup([smokeMachine({ cooldownMs: 2000 })])
    runtime.observeRb3Fog(true)

    master.setAccessoriesOutputEnabled(false)
    expect(runtime.getStates()[0]?.phase).toBe('idle')
    master.setAccessoriesOutputEnabled(true)
    runtime.observeRb3Fog(false)
    runtime.observeRb3Fog(true)

    expect(firing()).toBe(true)
  })

  it('keeps a running cooldown through a gate or blackout toggle', () => {
    const { runtime, master, firing } = setup([
      smokeMachine({ maxDurationMs: 500, cooldownMs: 10_000 }),
    ])
    runtime.observeRb3Fog(true)
    runtime.observeRb3Fog(false)

    master.setAccessoriesOutputEnabled(false)
    master.setAccessoriesOutputEnabled(true)
    master.setBlackout(true)
    master.setBlackout(false)
    runtime.observeRb3Fog(true)
    expect(firing()).toBe(false)
    expect(runtime.getStates()[0]?.phase).toBe('cooldown')

    runtime.observeRb3Fog(false)
    jest.advanceTimersByTime(10_000)
    runtime.observeRb3Fog(true)
    expect(firing()).toBe(true)
  })

  it('ends a running cooldown on a controller restart', () => {
    const { runtime, firing } = setup([smokeMachine({ maxDurationMs: 500, cooldownMs: 10_000 })])
    runtime.observeRb3Fog(true)
    runtime.observeRb3Fog(false)

    runtime.stopAll()
    runtime.observeRb3Fog(true)

    expect(firing()).toBe(true)
  })

  it('clears every timer on dispose', () => {
    const { runtime } = setup([smokeMachine({ maxDurationMs: 500, cooldownMs: 10_000 })])
    runtime.observeRb3Fog(true)
    runtime.observeRb3Fog(false)

    runtime.dispose()

    expect(jest.getTimerCount()).toBe(0)
  })
})

describe('AccessoryRuntime held fault', () => {
  it('refuses a key fire while a held fault holds the inputs', () => {
    const { runtime, live, firing } = setup([
      smokeMachine({
        triggers: [{ type: 'key', binding: F9, mode: 'while-held', scope: 'focused' }],
      }),
    ])
    live.held = true

    runtime.keyEdge('smoke-1', 0, F9, 'down')

    expect(firing()).toBe(false)
  })

  it('refuses a test fire with the reason while a held fault holds the inputs', () => {
    const { runtime, live, firing } = setup()
    live.held = true

    expect(runtime.test('smoke-1', 'down')).toEqual({
      success: false,
      error: 'The lighting controllers stopped after an error, so no accessory can fire.',
    })
    expect(firing()).toBe(false)
  })
})

describe('AccessoryRuntime with the DMX Console holding the wire', () => {
  it('ends a burst when the console takes the wire', () => {
    const { runtime, live, firing } = setup([smokeMachine({ maxDurationMs: 60_000 })])
    runtime.test('smoke-1', 'down')

    live.console = true
    runtime.consoleChanged()

    expect(firing()).toBe(false)
    expect(runtime.getStates()[0]?.phase).toBe('idle')
  })

  it('refuses a test fire with the reason', () => {
    const { runtime, live, firing } = setup()
    live.console = true

    expect(runtime.test('smoke-1', 'down')).toEqual({
      success: false,
      error: 'The DMX Console holds the output, so no accessory can fire.',
    })
    expect(firing()).toBe(false)
  })

  it('refuses key and game fires', () => {
    const { runtime, live, firing } = setup([
      smokeMachine({
        triggers: [
          { type: 'fog' },
          { type: 'key', binding: F9, mode: 'one-shot', scope: 'focused' },
        ],
      }),
    ])
    live.console = true

    runtime.keyEdge('smoke-1', 1, F9, 'down')
    runtime.observeRb3Fog(true)

    expect(firing()).toBe(false)
  })
})

describe('AccessoryRuntime test fire', () => {
  it('fires an accessory while the Test button is held', () => {
    const { runtime, firing } = setup()

    expect(runtime.test('smoke-1', 'down')).toEqual({ success: true })
    expect(firing()).toBe(true)

    expect(runtime.test('smoke-1', 'up')).toEqual({ success: true })
    expect(firing()).toBe(false)
  })

  it('caps a long hold at the max duration and starts the cooldown', () => {
    const { runtime, firing } = setup([smokeMachine({ maxDurationMs: 1000, cooldownMs: 2000 })])

    runtime.test('smoke-1', 'down')
    jest.advanceTimersByTime(1000)
    expect(firing()).toBe(false)

    runtime.test('smoke-1', 'up')
    expect(runtime.test('smoke-1', 'down')).toEqual({
      success: false,
      error: 'Fogger is cooling down.',
    })
  })

  it('lets a held game burst it joined run on after the release', () => {
    const { runtime, firing } = setup()

    runtime.observeRb3Fog(true)
    runtime.test('smoke-1', 'down')
    runtime.test('smoke-1', 'up')

    expect(firing()).toBe(true)
  })

  it('takes a release with nothing held', () => {
    const { runtime } = setup()

    expect(runtime.test('missing', 'up')).toEqual({ success: true })
    expect(runtime.test('smoke-1', 'up')).toEqual({ success: true })
  })

  it('says why it refuses', () => {
    const { runtime, master } = setup()

    expect(runtime.test('missing', 'down')).toEqual({
      success: false,
      error: 'That accessory has no triggers or is not enabled.',
    })
    master.setAccessoriesOutputEnabled(false)
    expect(runtime.test('smoke-1', 'down')).toEqual({
      success: false,
      error: 'Accessories are disabled in Global Output.',
    })
  })
})

describe('AccessoryRuntime fixed value accessories', () => {
  it('fires nothing and reports no state for one', () => {
    const { runtime, output, states } = setup([fixedAccessory()])

    runtime.observeRb3Fog(true)

    expect(output.isFiring('fan-1')).toBe(false)
    expect(runtime.getStates()).toEqual([])
    expect(states).toEqual([])
  })
})

describe('AccessoryRuntime list changes', () => {
  it('keeps the burst of an accessory saved unchanged', () => {
    const { runtime, output, firing } = setup()
    runtime.observeRb3Fog(true)

    output.setAccessories([smokeMachine()])

    expect(firing()).toBe(true)
  })

  it('turns off an accessory whose settings changed while it fired', () => {
    const { runtime, output, firing } = setup()
    runtime.observeRb3Fog(true)

    output.setAccessories([smokeMachine({ maxDurationMs: 5000 })])

    expect(firing()).toBe(false)
  })

  it('keeps a running cooldown through an edit', () => {
    const { runtime, output, firing } = setup([
      smokeMachine({ maxDurationMs: 500, cooldownMs: 10_000 }),
    ])
    runtime.observeRb3Fog(true)
    runtime.observeRb3Fog(false)
    jest.advanceTimersByTime(4000)

    output.setAccessories([smokeMachine({ maxDurationMs: 800, cooldownMs: 10_000 })])
    runtime.observeRb3Fog(true)
    expect(firing()).toBe(false)
    expect(runtime.getStates()).toEqual([{ id: 'smoke-1', phase: 'cooldown', remainingMs: 6000 }])

    runtime.observeRb3Fog(false)
    jest.advanceTimersByTime(6000)
    runtime.observeRb3Fog(true)
    expect(firing()).toBe(true)
  })

  it('keeps a running cooldown through a disable and enable', () => {
    const accessory = smokeMachine({ maxDurationMs: 500, cooldownMs: 10_000 })
    const { runtime, output, firing } = setup([accessory])
    runtime.observeRb3Fog(true)
    runtime.observeRb3Fog(false)

    output.setAccessories([{ ...accessory, enabled: false }])
    output.setAccessories([accessory])
    runtime.observeRb3Fog(true)

    expect(firing()).toBe(false)
    expect(runtime.getStates()[0]?.phase).toBe('cooldown')
  })

  it('starts the cooldown of a burst an edit stops', () => {
    const { runtime, output, firing } = setup([
      smokeMachine({ maxDurationMs: 5000, cooldownMs: 10_000 }),
    ])
    runtime.observeRb3Fog(true)

    output.setAccessories([smokeMachine({ maxDurationMs: 6000, cooldownMs: 10_000 })])
    runtime.observeRb3Fog(false)
    runtime.observeRb3Fog(true)

    expect(firing()).toBe(false)
    expect(runtime.getStates()[0]?.phase).toBe('cooldown')
  })

  it('ends a cooldown an edit carried on a controller restart', () => {
    const accessory = smokeMachine({ maxDurationMs: 500, cooldownMs: 10_000 })
    const { runtime, output, firing } = setup([accessory])
    runtime.observeRb3Fog(true)
    runtime.observeRb3Fog(false)

    output.setAccessories([{ ...accessory, enabled: false }])
    runtime.stopAll()
    output.setAccessories([accessory])
    runtime.observeRb3Fog(true)

    expect(firing()).toBe(true)
  })

  it('announces each state with the time left', () => {
    const { runtime, states } = setup([smokeMachine({ maxDurationMs: 1000 })])

    runtime.observeRb3Fog(true)
    jest.advanceTimersByTime(250)
    runtime.observeRb3Fog(false)

    expect(states.at(-2)).toEqual([{ id: 'smoke-1', phase: 'firing', remainingMs: 1000 }])
    expect(states.at(-1)).toEqual([{ id: 'smoke-1', phase: 'idle', remainingMs: 0 }])
  })
})
