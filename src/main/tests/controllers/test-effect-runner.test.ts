/**
 * TestEffectRunner under multi-rig: start ensures every chain has this domain's handler so the
 * test cue reaches every rig (not just the primary), the interval re-dispatches the cue
 * continuously (so a held strobe keeps flashing), and stop stops the active cue and blackouts.
 */
import { describe, expect, it, jest } from '@jest/globals'

jest.mock('../../utils/windowUtils', () => ({
  sendToAllWindows: jest.fn(),
}))

import {
  TestEffectRunner,
  type TestEffectRunnerContext,
  type TestCueDispatcher,
} from '../../controllers/TestEffectRunner'
import type { ChainFanout } from '../../../photonics-dmx/controllers/ChainFanout'
import type { RigChain } from '../../../photonics-dmx/controllers/RigChain'

function makeChainStub(rigId: string): RigChain {
  return {
    rigId,
    isPrimary: rigId === 'a',
    cueHandlers: { yarg: null, rb3: null },
    sequencer: {
      blackout: jest.fn<() => Promise<void>>().mockResolvedValue(undefined),
    },
  } as unknown as RigChain
}

function makeFanout(chains: RigChain[]): ChainFanout {
  return {
    getChains: jest.fn(() => chains),
    handleCue: jest.fn<() => Promise<void>>().mockResolvedValue(undefined),
    stopActiveCue: jest.fn(),
    releaseLookHold: jest.fn(),
    blackout: jest.fn<() => Promise<void>>().mockResolvedValue(undefined),
  } as unknown as ChainFanout
}

/** A dispatcher wired like the YARG domain: dispatch/stop/release delegate to the fanout mocks. */
function makeDispatcher(fanout: ChainFanout, ensureHandlers: () => void): TestCueDispatcher {
  return {
    ensureHandlers,
    dispatch: (cue, data) => void fanout.handleCue(cue, data),
    stopActiveCue: () => fanout.stopActiveCue(),
    releaseLookHold: () => fanout.releaseLookHold(),
  }
}

describe('TestEffectRunner under multi-rig', () => {
  it('startTestEffect ensures every chain has a handler before ticking', async () => {
    const chains = [makeChainStub('a'), makeChainStub('b')]
    const fanout = makeFanout(chains)
    const ensureHandlers = jest.fn(() => {
      for (const c of chains) {
        c.cueHandlers.yarg = {} as unknown as RigChain['cueHandlers']['yarg']
      }
    })
    const ctx: TestEffectRunnerContext = {
      getChainFanout: () => fanout,
      ensureInitialized: jest.fn<() => Promise<void>>().mockResolvedValue(undefined),
    }
    const runner = new TestEffectRunner(ctx, makeDispatcher(fanout, ensureHandlers))

    runner.startTestEffect('Chorus')
    await Promise.resolve() // let ensureInitialized resolve
    await Promise.resolve()

    expect(ensureHandlers).toHaveBeenCalledTimes(1)
    await runner.stopTestEffect()
  })

  it('stopTestEffect stops the active cue and awaits per-chain blackout', async () => {
    const chains = [makeChainStub('a'), makeChainStub('b')]
    const fanout = makeFanout(chains)
    const ctx: TestEffectRunnerContext = {
      getChainFanout: () => fanout,
      ensureInitialized: jest.fn<() => Promise<void>>().mockResolvedValue(undefined),
    }
    const runner = new TestEffectRunner(ctx, makeDispatcher(fanout, jest.fn()))

    // startTestEffect first so stopTestEffect doesn't early-return.
    runner.startTestEffect('Chorus')
    await Promise.resolve()
    await Promise.resolve()

    await runner.stopTestEffect()

    expect(fanout.stopActiveCue).toHaveBeenCalledTimes(1)
    expect(fanout.blackout).toHaveBeenCalledWith(0)
  })

  it('startTestEffect releases the look hold before the first frame dispatches', async () => {
    jest.useFakeTimers()
    try {
      const fanout = makeFanout([makeChainStub('a')])
      const ctx: TestEffectRunnerContext = {
        getChainFanout: () => fanout,
        ensureInitialized: jest.fn<() => Promise<void>>().mockResolvedValue(undefined),
      }
      const runner = new TestEffectRunner(ctx, makeDispatcher(fanout, jest.fn()))

      runner.startTestEffect('Strobe_Fast')
      expect(fanout.releaseLookHold).toHaveBeenCalledTimes(1)
      await Promise.resolve()
      await Promise.resolve()
      jest.advanceTimersByTime(16 * 2)

      const release = (fanout.releaseLookHold as jest.Mock).mock.invocationCallOrder[0]
      const firstDispatch = (fanout.handleCue as jest.Mock).mock.invocationCallOrder[0]
      expect(firstDispatch).toBeGreaterThan(release)
      await runner.stopTestEffect()
    } finally {
      jest.useRealTimers()
    }
  })

  it('re-dispatches the cue continuously on the interval (held strobe keeps flashing)', async () => {
    jest.useFakeTimers()
    try {
      const chains = [makeChainStub('a'), makeChainStub('b')]
      const fanout = makeFanout(chains)
      const ctx: TestEffectRunnerContext = {
        getChainFanout: () => fanout,
        ensureInitialized: jest.fn<() => Promise<void>>().mockResolvedValue(undefined),
      }
      const ensureHandlers = jest.fn(() => {
        for (const c of chains)
          c.cueHandlers.yarg = {} as unknown as RigChain['cueHandlers']['yarg']
      })
      const runner = new TestEffectRunner(ctx, makeDispatcher(fanout, ensureHandlers))
      runner.startTestEffect('Strobe_Fast')
      // Drain the ensureInitialized microtask so the interval is armed.
      await Promise.resolve()
      await Promise.resolve()

      // A single tick would flash once; several ticks must dispatch several times.
      jest.advanceTimersByTime(16 * 5)
      expect((fanout.handleCue as jest.Mock).mock.calls.length).toBeGreaterThanOrEqual(3)
      await runner.stopTestEffect()
    } finally {
      jest.useRealTimers()
    }
  })

  it('stops ticking on cancel without touching the rig', async () => {
    jest.useFakeTimers()
    try {
      const chains = [makeChainStub('a')]
      const fanout = makeFanout(chains)
      const ctx: TestEffectRunnerContext = {
        getChainFanout: () => fanout,
        ensureInitialized: jest.fn<() => Promise<void>>().mockResolvedValue(undefined),
      }
      const runner = new TestEffectRunner(ctx, makeDispatcher(fanout, jest.fn()))
      runner.startTestEffect('Chorus')
      await Promise.resolve()
      await Promise.resolve()

      runner.cancel()
      ;(fanout.handleCue as jest.Mock).mockClear()
      jest.advanceTimersByTime(16 * 5)

      expect(fanout.handleCue).not.toHaveBeenCalled()
      expect(fanout.blackout).not.toHaveBeenCalled()
      expect(jest.getTimerCount()).toBe(0)
    } finally {
      jest.useRealTimers()
    }
  })

  it('does nothing if no rig chains are active', async () => {
    const fanout = makeFanout([])
    const ctx: TestEffectRunnerContext = {
      getChainFanout: () => fanout,
      ensureInitialized: jest.fn<() => Promise<void>>().mockResolvedValue(undefined),
    }
    const runner = new TestEffectRunner(ctx, makeDispatcher(fanout, jest.fn()))

    runner.startTestEffect('Chorus')
    await Promise.resolve()
    await Promise.resolve()

    expect(fanout.handleCue).not.toHaveBeenCalled()
    await runner.stopTestEffect()
  })
})

describe('TestEffectRunner RB3 LED state', () => {
  function makeRb3Runner() {
    const chains = [makeChainStub('a')]
    const fanout = makeFanout(chains)
    const ensureHandlers = jest.fn(() => {
      for (const c of chains) c.cueHandlers.yarg = {} as unknown as RigChain['cueHandlers']['yarg']
    })
    const songEvent = jest.fn()
    const dispatcher: TestCueDispatcher = {
      ensureHandlers,
      dispatch: (cue, data) => void fanout.handleCue(cue, data),
      stopActiveCue: () => fanout.stopActiveCue(),
      releaseLookHold: () => fanout.releaseLookHold(),
      songEvent,
    }
    const ctx: TestEffectRunnerContext = {
      getChainFanout: () => fanout,
      ensureInitialized: jest.fn<() => Promise<void>>().mockResolvedValue(undefined),
    }
    return { runner: new TestEffectRunner(ctx, dispatcher), fanout, songEvent }
  }

  it('merges the LED bank masks + fog into dispatched frames', async () => {
    jest.useFakeTimers()
    try {
      const { runner, fanout } = makeRb3Runner()
      runner.startTestEffect('RB3')
      await Promise.resolve()
      await Promise.resolve()
      runner.setRb3LedState({ red: 0b0101, green: 0, blue: 0, yellow: 0b0100, fog: true })
      jest.advanceTimersByTime(16)
      const lastFrame = (fanout.handleCue as jest.Mock).mock.calls.at(-1)![1] as {
        ledBanks: { red: number; yellow: number }
        fogState: boolean
        ledColor: string
        ledPositions: number[]
      }
      expect(lastFrame.ledBanks.red).toBe(0b0101)
      expect(lastFrame.ledBanks.yellow).toBe(0b0100)
      expect(lastFrame.fogState).toBe(true)
      expect(lastFrame.ledColor).toBe('red')
      expect(lastFrame.ledPositions).toEqual([0, 2])
      await runner.stopTestEffect()
    } finally {
      jest.useRealTimers()
    }
  })

  it('emits led/fog edges once per state change, not per keepalive frame', async () => {
    jest.useFakeTimers()
    try {
      const { runner, songEvent } = makeRb3Runner()
      runner.startTestEffect('RB3')
      await Promise.resolve()
      await Promise.resolve()

      runner.setRb3LedState({ red: 0b0001, green: 0, blue: 0, yellow: 0, fog: false })
      jest.advanceTimersByTime(16 * 4) // several keepalives, no further state change
      expect(songEvent.mock.calls).toEqual([['led-1']])

      // Turning it off emits the off-edge exactly once.
      songEvent.mockClear()
      runner.setRb3LedState({ red: 0, green: 0, blue: 0, yellow: 0, fog: true })
      expect(songEvent.mock.calls).toEqual([['led-1-off'], ['fog-on']])
      await runner.stopTestEffect()
    } finally {
      jest.useRealTimers()
    }
  })

  it('resets LED state on stop so a restart begins dark', async () => {
    jest.useFakeTimers()
    try {
      const { runner, fanout } = makeRb3Runner()
      runner.startTestEffect('RB3')
      await Promise.resolve()
      await Promise.resolve()
      runner.setRb3LedState({ red: 0xff, green: 0, blue: 0, yellow: 0, fog: false })
      await runner.stopTestEffect()

      runner.startTestEffect('RB3')
      await Promise.resolve()
      await Promise.resolve()
      ;(fanout.handleCue as jest.Mock).mockClear()
      jest.advanceTimersByTime(16)
      const frame = (fanout.handleCue as jest.Mock).mock.calls.at(-1)![1] as {
        ledBanks: { red: number }
      }
      expect(frame.ledBanks.red).toBe(0)
      await runner.stopTestEffect()
    } finally {
      jest.useRealTimers()
    }
  })
})

describe('TestEffectRunner star power', () => {
  const lastFrame = (fanout: ChainFanout) =>
    (fanout.handleCue as jest.Mock).mock.calls.at(-1)![1] as {
      playerStarPower: Array<{ amount: number; isActive: boolean }>
      starPowerActiveCount: number
    }

  it("carries the players' star power on every frame until a stop", async () => {
    jest.useFakeTimers()
    try {
      const chains = [makeChainStub('a')]
      const fanout = makeFanout(chains)
      const ctx: TestEffectRunnerContext = {
        getChainFanout: () => fanout,
        ensureInitialized: jest.fn<() => Promise<void>>().mockResolvedValue(undefined),
      }
      const runner = new TestEffectRunner(ctx, makeDispatcher(fanout, jest.fn()))
      runner.startTestEffect('StarPower')
      await Promise.resolve()
      await Promise.resolve()

      runner.setStarPower({ player: 3, active: true })
      jest.advanceTimersByTime(16 * 3)
      expect(lastFrame(fanout).playerStarPower.map((player) => player.isActive)).toEqual([
        false,
        false,
        true,
        false,
      ])
      expect(lastFrame(fanout).starPowerActiveCount).toBe(1)

      runner.setStarPower({ player: 1, active: true, players: 2 })
      jest.advanceTimersByTime(16)
      expect(lastFrame(fanout).playerStarPower.map((player) => player.isActive)).toEqual([
        true,
        false,
      ])

      await runner.stopTestEffect()
      runner.startTestEffect('StarPower')
      await Promise.resolve()
      await Promise.resolve()
      jest.advanceTimersByTime(16)
      expect(lastFrame(fanout).starPowerActiveCount).toBe(0)
      await runner.stopTestEffect()
    } finally {
      jest.useRealTimers()
    }
  })
})

describe('TestEffectRunner star power with no test cue', () => {
  it("sends frames while a player's star power is on and one on the switch that ends it", () => {
    jest.useFakeTimers()
    try {
      const fanout = makeFanout([makeChainStub('a')])
      const ctx: TestEffectRunnerContext = {
        getChainFanout: () => fanout,
        ensureInitialized: jest.fn<() => Promise<void>>().mockResolvedValue(undefined),
      }
      const runner = new TestEffectRunner(ctx, makeDispatcher(fanout, jest.fn()))
      const dispatched = (): unknown[] =>
        (fanout.handleCue as jest.Mock).mock.calls.map(([cue]) => cue)

      runner.setStarPower({ player: 1, active: true })
      jest.advanceTimersByTime(16 * 3)
      expect(dispatched()).toEqual(Array(4).fill('StarPower'))
      ;(fanout.handleCue as jest.Mock).mockClear()
      runner.setStarPower({ player: 1, active: false })
      jest.advanceTimersByTime(16 * 3)
      expect(dispatched()).toEqual(['StarPower'])
      expect(jest.getTimerCount()).toBe(0)
    } finally {
      jest.useRealTimers()
    }
  })

  it('stops the overlay when the count of players changes, so its next run splits the rig anew', () => {
    jest.useFakeTimers()
    try {
      const fanout = makeFanout([makeChainStub('a')])
      const ctx: TestEffectRunnerContext = {
        getChainFanout: () => fanout,
        ensureInitialized: jest.fn<() => Promise<void>>().mockResolvedValue(undefined),
      }
      const stopStarPower = jest.fn()
      const runner = new TestEffectRunner(ctx, {
        ...makeDispatcher(fanout, jest.fn()),
        stopStarPower,
      })

      runner.setStarPower({ player: 1, active: true, players: 4 })
      runner.setStarPower({ player: 1, active: false, players: 4 })
      expect(stopStarPower).not.toHaveBeenCalled()

      runner.setStarPower({ player: 1, active: true, players: 1 })
      expect(stopStarPower).toHaveBeenCalledTimes(1)
      runner.setStarPower({ player: 1, active: false, players: 1 })
      expect(stopStarPower).toHaveBeenCalledTimes(1)
    } finally {
      jest.useRealTimers()
    }
  })
})

describe('TestEffectRunner starts', () => {
  function pendingInit(): { ctx: TestEffectRunnerContext; resolve: () => void } {
    let resolve: () => void = () => {}
    const ready = new Promise<void>((r) => {
      resolve = r
    })
    return {
      ctx: { getChainFanout: () => fanout, ensureInitialized: () => ready },
      resolve: () => resolve(),
    }
  }
  let fanout: ChainFanout

  it('leaves nothing dispatching after stop when two starts wait on one init', async () => {
    jest.useFakeTimers()
    try {
      fanout = makeFanout([makeChainStub('a')])
      const { ctx, resolve } = pendingInit()
      const runner = new TestEffectRunner(ctx, makeDispatcher(fanout, jest.fn()))

      runner.startTestEffect('Chorus')
      runner.startTestEffect('Chorus')
      resolve()
      await Promise.resolve()
      await Promise.resolve()
      await runner.stopTestEffect()
      ;(fanout.handleCue as jest.Mock).mockClear()

      jest.advanceTimersByTime(1000)
      expect(fanout.handleCue).not.toHaveBeenCalled()
    } finally {
      jest.useRealTimers()
    }
  })

  it('does not start ticking for an effect id that names no cue', async () => {
    jest.useFakeTimers()
    try {
      fanout = makeFanout([makeChainStub('a')])
      const { ctx, resolve } = pendingInit()
      const runner = new TestEffectRunner(ctx, makeDispatcher(fanout, jest.fn()))

      runner.startTestEffect('not-a-cue')
      resolve()
      await Promise.resolve()
      await Promise.resolve()

      jest.advanceTimersByTime(1000)
      expect(fanout.handleCue).not.toHaveBeenCalled()
      expect(jest.getTimerCount()).toBe(0)
    } finally {
      jest.useRealTimers()
    }
  })
})
