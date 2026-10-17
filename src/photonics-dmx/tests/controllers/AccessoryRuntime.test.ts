import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { AccessoryRuntime, type AccessoryStateView } from '../../controllers/AccessoryRuntime'
import { AccessoryOutputState } from '../../controllers/AccessoryOutputState'
import { MasterOutputState } from '../../controllers/MasterOutputState'
import { createMockCueData } from '../../../main/ipc/mockCueData'
import { CueType, type CueData } from '../../cues/types/cueTypes'
import { fixedAccessory, smokeMachine } from '../helpers/accessories'
import type { DmxAccessory } from '../../types/accessories'

const F9 = { code: 'F9', ctrl: false, alt: false, shift: false, meta: false }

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

describe('AccessoryRuntime one-shot triggers', () => {
  it('fires on the bonus effect for the max duration', () => {
    const { runtime, firing } = setup([
      smokeMachine({ maxDurationMs: 800, triggers: [{ type: 'bonus-effect' }] }),
    ])

    runtime.observeCueFrame(frame({ bonusEffect: true }))
    runtime.observeCueFrame(frame({ bonusEffect: false }))
    expect(firing()).toBe(true)

    jest.advanceTimersByTime(800)
    expect(firing()).toBe(false)
  })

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

describe('AccessoryRuntime keys', () => {
  it('fires a one-shot key for the max duration', () => {
    const { runtime, firing } = setup([
      smokeMachine({
        maxDurationMs: 600,
        triggers: [{ type: 'key', binding: F9, mode: 'one-shot', scope: 'focused' }],
      }),
    ])

    runtime.keyEdge('smoke-1', 0, 'down')
    runtime.keyEdge('smoke-1', 0, 'up')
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

    runtime.keyEdge('smoke-1', 0, 'down')
    expect(firing()).toBe(true)
    runtime.keyEdge('smoke-1', 0, 'up')

    expect(firing()).toBe(false)
  })

  it('fires a key without a live input', () => {
    const { runtime, live, firing } = setup([
      smokeMachine({
        triggers: [{ type: 'key', binding: F9, mode: 'one-shot', scope: 'focused' }],
      }),
    ])
    live.input = false

    runtime.keyEdge('smoke-1', 0, 'down')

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

    runtime.keyEdge('smoke-1', 0, 'down')

    expect(firing()).toBe(false)
  })

  it('refuses a test fire with the reason while a held fault holds the inputs', () => {
    const { runtime, live, firing } = setup()
    live.held = true

    expect(runtime.test('smoke-1')).toEqual({
      success: false,
      error: 'The lighting controllers stopped after an error, so no accessory can fire.',
    })
    expect(firing()).toBe(false)
  })
})

describe('AccessoryRuntime with the DMX Console holding the wire', () => {
  it('ends a burst when the console takes the wire', () => {
    const { runtime, live, firing } = setup([smokeMachine({ maxDurationMs: 60_000 })])
    runtime.test('smoke-1')

    live.console = true
    runtime.consoleChanged()

    expect(firing()).toBe(false)
    expect(runtime.getStates()[0]?.phase).toBe('idle')
  })

  it('refuses a test fire with the reason', () => {
    const { runtime, live, firing } = setup()
    live.console = true

    expect(runtime.test('smoke-1')).toEqual({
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

    runtime.keyEdge('smoke-1', 1, 'down')
    runtime.observeRb3Fog(true)

    expect(firing()).toBe(false)
  })
})

describe('AccessoryRuntime test fire', () => {
  it('fires an accessory for its max duration', () => {
    const { runtime, firing } = setup()

    expect(runtime.test('smoke-1')).toEqual({ success: true })
    expect(firing()).toBe(true)
  })

  it('says why it refuses', () => {
    const { runtime, master } = setup()

    expect(runtime.test('missing')).toEqual({
      success: false,
      error: 'That accessory has no triggers or is not enabled.',
    })
    master.setAccessoriesOutputEnabled(false)
    expect(runtime.test('smoke-1')).toEqual({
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

  it('announces each state with the time left', () => {
    const { runtime, states } = setup([smokeMachine({ maxDurationMs: 1000 })])

    runtime.observeRb3Fog(true)
    jest.advanceTimersByTime(250)
    runtime.observeRb3Fog(false)

    expect(states.at(-2)).toEqual([{ id: 'smoke-1', phase: 'firing', remainingMs: 1000 }])
    expect(states.at(-1)).toEqual([{ id: 'smoke-1', phase: 'idle', remainingMs: 0 }])
  })
})
