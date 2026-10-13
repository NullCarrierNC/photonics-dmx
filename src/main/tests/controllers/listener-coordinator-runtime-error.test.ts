import * as dgram from 'dgram'
import { afterEach, describe, expect, it, jest } from '@jest/globals'
import {
  ListenerCoordinator,
  type ListenerCoordinatorDeps,
} from '../../controllers/ListenerCoordinator'
import { DmxLightManager } from '../../../photonics-dmx/controllers/DmxLightManager'
import { ChainFanout } from '../../../photonics-dmx/controllers/ChainFanout'
import { noopRuntimeBroadcaster } from '../../../photonics-dmx/runtime/broadcaster'
import type { CueRuntime } from '../../../photonics-dmx/cueHandlers/CueRuntime'
import type { RigChain } from '../../../photonics-dmx/controllers/RigChain'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import { fakeLightingController } from '../../../photonics-dmx/tests/helpers/fakeLightingController'
import { FakeUdpSocket } from '../../../photonics-dmx/tests/helpers/fakeUdpSocket'
import { stubbedManager } from './lifecycleStub'

jest.mock('electron', () => ({
  app: { getPath: jest.fn(() => '/tmp/photonics-test') },
}))

jest.mock('../../utils/windowUtils', () => ({
  sendToAllWindows: jest.fn(),
  hasBrowserWindows: () => false,
  mainRuntimeBroadcaster: { emit: jest.fn() },
}))

/** Binds at once, reporting listening in the same call. */
class BindingUdpSocket extends FakeUdpSocket {
  override bind = jest.fn((_port?: number | (() => void), cb?: () => void) => {
    cb?.()
    this.emit('listening')
  })
}

/** The socket the next listener binds, when a test sets one. */
let mockNextSocket: FakeUdpSocket | null = null

jest.mock('dgram', () => ({
  createSocket: jest.fn(() => {
    const socket = mockNextSocket ?? new BindingUdpSocket()
    mockNextSocket = null
    return socket
  }),
}))

/** Fails at runtime in the same tick it starts listening, before the awaiting enable resumes. */
class FailsOnceListeningSocket extends BindingUdpSocket {
  override bind = jest.fn((_port?: number | (() => void), cb?: () => void) => {
    cb?.()
    this.emit('listening')
    this.emit('error', new Error('socket failed while starting'))
  })
}

/** Fails its bind the way a port another app holds does. */
class PortInUseSocket extends FakeUdpSocket {
  override bind = jest.fn((_port?: number | (() => void), _cb?: () => void) => {
    const error = Object.assign(new Error('bind EADDRINUSE 0.0.0.0'), { code: 'EADDRINUSE' })
    process.nextTick(() => this.emit('error', error))
  })
}

function makeChain(sequencer: ReturnType<typeof fakeLightingController>, rigId = 'stub'): RigChain {
  return {
    rigId,
    isPrimary: true,
    dmxLightManager: {} as DmxLightManager,
    sequencer,
    cueHandlers: {
      yarg: null,
      rb3: null,
    },
    audioCueHandler: null,
    rb3MenuCueHandler: null,
  } as unknown as RigChain
}

function makeDeps(
  options: {
    chains?: RigChain[]
    mode?: 'direct' | 'cue'
    decorateCueRuntime?: ListenerCoordinatorDeps['decorateCueRuntime']
  } = {},
): ListenerCoordinatorDeps & { sendToAllWindows: jest.Mock } {
  const effects = fakeLightingController()
  const dmx = {} as DmxLightManager
  const chains = options.chains ?? [makeChain(effects)]
  const chainFanout = new ChainFanout()
  chainFanout.setChains(chains)
  const sendToAllWindows = jest.fn()
  return {
    getDmxLightManager: () => dmx,
    getEffectsController: () => effects,
    getRigChains: () => chains,
    getChainFanout: () => chainFanout,
    getMotionEnabled: () => true,
    getActiveYargMotionCueRef: () => null,
    getMotionCueMinimumHoldMs: () => 5000,
    getMotionCueProbabilityPercent: () => 100,
    getActiveRb3MotionCueRef: () => null,
    getRb3MotionCueMinimumHoldMs: () => 5000,
    getRb3MotionCueProbabilityPercent: () => 100,
    getRb3MotionCueDurationRangeSec: () => ({ min: 5, max: 20 }),
    getRb3RotationEnabled: () => true,
    getFallbackCueTimeMs: () => 20000,
    getCueMaxLifetimeMs: () => 0,
    setVenuePostProcessing: jest.fn(),
    sendSenderError: jest.fn(),
    sendToAllWindows,
    runtimeBroadcaster: noopRuntimeBroadcaster(),
    setCueHandlerRef: jest.fn(),
    setRb3CueHandlerRef: jest.fn(),
    getRb3ProcessingMode: () => options.mode ?? 'direct',
    decorateCueRuntime: options.decorateCueRuntime,
  }
}

const coordinators: ListenerCoordinator[] = []

/** A coordinator whose listeners are disabled after the test, so no session outlives it. */
function coordinator(deps: ListenerCoordinatorDeps): ListenerCoordinator {
  const lc = new ListenerCoordinator(deps)
  coordinators.push(lc)
  return lc
}

afterEach(async () => {
  for (const lc of coordinators.splice(0)) {
    await lc.disableYarg()
    await lc.disableRb3()
  }
})

/** The socket the most recently started listener bound. */
function lastSocket(): FakeUdpSocket {
  const sockets = jest.mocked(dgram.createSocket).mock.results
  return sockets[sockets.length - 1].value as unknown as FakeUdpSocket
}

/** A blackout promise the test resolves by hand, so a teardown can be paused mid-flight. */
function deferredBlackout(): { blackout: () => Promise<void>; resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((r) => {
    resolve = r
  })
  return { blackout: () => promise, resolve }
}

describe('ListenerCoordinator enable result', () => {
  it('answers a YARG start as a success', async () => {
    const lc = coordinator(makeDeps())

    expect(await lc.enableYarg(true, async () => {})).toEqual({ success: true })
    expect(lc.getIsYargEnabled()).toBe(true)
  })

  it('answers a YARG port in use as a failure and leaves YARG off', async () => {
    mockNextSocket = new PortInUseSocket()
    const lc = coordinator(makeDeps())

    expect(await lc.enableYarg(true, async () => {})).toEqual({
      success: false,
      error: expect.stringContaining('YARG network port is already in use'),
    })
    expect(lc.getIsYargEnabled()).toBe(false)
  })

  it('answers a YARG session that fails as it starts as a failure', async () => {
    mockNextSocket = new FailsOnceListeningSocket()
    const deps = makeDeps()
    const lc = coordinator(deps)

    expect(await lc.enableYarg(true, async () => {})).toMatchObject({ success: false })
    expect(lc.getIsYargEnabled()).toBe(false)
    const announced = deps.sendToAllWindows.mock.calls.filter(
      ([channel]) => channel === RENDERER_RECEIVE.LISTENER_ENABLED_CHANGED,
    )
    expect(announced.at(-1)).toEqual([
      RENDERER_RECEIVE.LISTENER_ENABLED_CHANGED,
      { listener: 'yarg', enabled: false },
    ])

    expect(await lc.enableYarg(true, async () => {})).toEqual({ success: true })
    expect(lc.getIsYargEnabled()).toBe(true)
  })

  it('answers an RB3 start as a success', async () => {
    const lc = coordinator(makeDeps())

    expect(await lc.enableRb3(true, async () => {})).toEqual({ success: true })
    expect(lc.getIsRb3Enabled()).toBe(true)
  })

  it('answers an RB3E port in use as a failure and leaves RB3 off', async () => {
    mockNextSocket = new PortInUseSocket()
    const lc = coordinator(makeDeps())

    expect(await lc.enableRb3(true, async () => {})).toEqual({
      success: false,
      error: expect.stringContaining('RB3E network port is already in use'),
    })
    expect(lc.getIsRb3Enabled()).toBe(false)
  })

  it('answers an RB3 session that fails as it starts as a failure', async () => {
    mockNextSocket = new FailsOnceListeningSocket()
    const lc = coordinator(makeDeps())

    expect(await lc.enableRb3(true, async () => {})).toMatchObject({ success: false })
    expect(lc.getIsRb3Enabled()).toBe(false)
  })
})

describe('ListenerCoordinator YARG runtime socket failure', () => {
  it('clears and blacks out every rig when the socket fails after binding', async () => {
    const deps = makeDeps()
    const lc = coordinator(deps)
    await lc.enableYargInternal()

    const chain = deps.getRigChains()[0]
    const removeAllEffects = chain.sequencer.removeAllEffects as jest.Mock
    const blackout = chain.sequencer.blackout as jest.Mock
    removeAllEffects.mockClear()
    blackout.mockClear()

    lastSocket().emit('error', new Error('runtime failure'))
    await new Promise((r) => setImmediate(r))

    expect(lc.getIsYargEnabled()).toBe(false)
    expect(removeAllEffects).toHaveBeenCalled()
    expect(blackout).toHaveBeenCalledWith(0)
  })

  it('closes the socket and blacks out when a cue handler fails to shut down', async () => {
    const deps = makeDeps()
    const lc = coordinator(deps)
    await lc.enableYargInternal()
    const chain = deps.getRigChains()[0]
    jest.spyOn(chain.cueHandlers.yarg!, 'shutdown').mockImplementation(() => {
      throw new Error('a cue failed to stop')
    })
    const blackout = chain.sequencer.blackout as jest.Mock
    blackout.mockClear()
    const socket = lastSocket()

    expect(() => socket.emit('error', new Error('runtime failure'))).not.toThrow()
    await new Promise((r) => setImmediate(r))

    expect(socket.close).toHaveBeenCalledTimes(1)
    expect(blackout).toHaveBeenCalledWith(0)
    expect(lc.getIsYargEnabled()).toBe(false)
    expect(chain.cueHandlers.yarg).toBeNull()
  })

  it('ignores an error from a listener the session has already replaced', async () => {
    const deps = makeDeps()
    const lc = coordinator(deps)
    await lc.enableYargInternal()
    const firstSocket = lastSocket()
    await lc.disableYarg()
    await lc.enableYargInternal()
    const chain = deps.getRigChains()[0]
    const blackout = chain.sequencer.blackout as jest.Mock
    blackout.mockClear()
    deps.sendToAllWindows.mockClear()

    firstSocket.emit('error', new Error('late from the old socket'))
    await new Promise((r) => setImmediate(r))

    expect(lc.getIsYargEnabled()).toBe(true)
    expect(chain.cueHandlers.yarg).not.toBeNull()
    expect(blackout).not.toHaveBeenCalled()
    expect(deps.sendToAllWindows).not.toHaveBeenCalledWith(
      RENDERER_RECEIVE.YARG_ERROR,
      expect.anything(),
    )
  })
})

describe('ListenerCoordinator RB3 runtime socket failure', () => {
  it.each(['direct', 'cue'] as const)(
    'closes the socket once and keeps the controllers running in %s mode',
    async (mode) => {
      const { manager } = stubbedManager()
      const deps = makeDeps({ mode })
      const lc = coordinator(deps)
      await lc.enableRb3Internal()
      const socket = lastSocket()

      // A throw from a socket's error handler reaches the process as an uncaught exception.
      let thrown: unknown = null
      try {
        socket.emit('error', new Error('recvmsg EHOSTUNREACH'))
      } catch (error) {
        thrown = error
        manager.handleUncaughtException(error)
      }
      await new Promise((r) => setImmediate(r))

      expect(thrown).toBeNull()
      expect(manager.getLifecyclePhase()).toBe('running')
      expect(socket.close).toHaveBeenCalledTimes(1)
      expect(lc.getIsRb3Enabled()).toBe(false)
      expect(deps.sendToAllWindows).toHaveBeenCalledWith(RENDERER_RECEIVE.RB3_ERROR, {
        type: 'runtime-error',
        message: 'recvmsg EHOSTUNREACH',
        autoDisabled: true,
      })
    },
  )

  it('blackouts rigs when auto-disabling after a post-bind runtime error', async () => {
    const deps = makeDeps()
    const lc = coordinator(deps)
    await lc.enableRb3Internal()

    const chain = deps.getRigChains()[0]
    const removeAllEffects = chain.sequencer.removeAllEffects as jest.Mock
    const blackout = chain.sequencer.blackout as jest.Mock
    removeAllEffects.mockClear()
    blackout.mockClear()

    const co = lc as unknown as {
      rb3eListener: { emit: (event: string, payload: unknown) => void } | null
    }
    co.rb3eListener!.emit('rb3-error', {
      type: 'runtime-error',
      message: 'runtime failure',
    })

    await new Promise((r) => setImmediate(r))

    expect(removeAllEffects).toHaveBeenCalled()
    expect(blackout).toHaveBeenCalledWith(0)
  })

  it('auto-disables RB3 and notifies the renderer after a post-bind runtime error', async () => {
    const deps = makeDeps()
    const lc = coordinator(deps)
    await lc.enableRb3Internal()

    const co = lc as unknown as {
      isRb3Enabled: boolean
      rb3eListener: { emit: (event: string, payload: unknown) => void } | null
      processorManager: { destroy: jest.Mock } | null
    }
    expect(co.isRb3Enabled).toBe(true)
    expect(co.rb3eListener).not.toBeNull()

    co.rb3eListener!.emit('rb3-error', {
      type: 'runtime-error',
      message: 'runtime failure',
    })

    await new Promise((r) => setImmediate(r))

    expect(co.isRb3Enabled).toBe(false)
    expect(co.rb3eListener).toBeNull()
    expect(co.processorManager).toBeNull()
    expect(deps.sendToAllWindows).toHaveBeenCalledWith(RENDERER_RECEIVE.RB3_ERROR, {
      type: 'runtime-error',
      message: 'runtime failure',
      autoDisabled: true,
    })
  })

  it('ends disabled with one notice when the socket fails before the enable resumes', async () => {
    jest
      .mocked(dgram.createSocket)
      .mockImplementationOnce(() => new FailsOnceListeningSocket() as unknown as dgram.Socket)
    const deps = makeDeps()
    const lc = coordinator(deps)

    await lc.enableRb3Internal()

    const co = lc as unknown as {
      rb3eListener: unknown
      processorManager: unknown
    }
    expect(lc.getIsRb3Enabled()).toBe(false)
    expect(co.rb3eListener).toBeNull()
    expect(co.processorManager).toBeNull()
    const notices = deps.sendToAllWindows.mock.calls.filter(
      ([channel]) => channel === RENDERER_RECEIVE.RB3_ERROR,
    )
    expect(notices).toEqual([
      [
        RENDERER_RECEIVE.RB3_ERROR,
        { type: 'runtime-error', message: 'socket failed while starting', autoDisabled: true },
      ],
    ])

    await lc.enableRb3Internal()
    expect(lc.getIsRb3Enabled()).toBe(true)
  })

  it('ignores an error from a listener the session has already replaced', async () => {
    const deps = makeDeps()
    const lc = coordinator(deps)
    await lc.enableRb3Internal()

    const co = lc as unknown as {
      rb3eListener: { emit: (event: string, payload: unknown) => void } | null
    }
    const firstListener = co.rb3eListener!
    await lc.disableRb3()
    await lc.enableRb3Internal()
    deps.sendToAllWindows.mockClear()

    firstListener.emit('rb3-error', { type: 'runtime-error', message: 'late from the old socket' })
    await new Promise((r) => setImmediate(r))

    expect(lc.getIsRb3Enabled()).toBe(true)
    expect(co.rb3eListener).not.toBeNull()
    expect(co.rb3eListener).not.toBe(firstListener)
    expect(deps.sendToAllWindows).not.toHaveBeenCalledWith(
      RENDERER_RECEIVE.RB3_ERROR,
      expect.anything(),
    )
  })

  it('serializes concurrent runtime teardown so processor destroy runs once', async () => {
    const deps = makeDeps()
    const lc = coordinator(deps)
    await lc.enableRb3Internal()

    const co = lc as unknown as {
      rb3eListener: { emit: (event: string, payload: unknown) => void } | null
      processorManager: { destroy: () => void } | null
    }
    const destroy = jest.spyOn(co.processorManager!, 'destroy')

    co.rb3eListener!.emit('rb3-error', {
      type: 'runtime-error',
      message: 'first',
    })
    co.rb3eListener!.emit('rb3-error', {
      type: 'runtime-error',
      message: 'second',
    })

    await new Promise((r) => setImmediate(r))

    expect(destroy).toHaveBeenCalledTimes(1)
    expect(
      deps.sendToAllWindows.mock.calls.filter(([channel]) => channel === RENDERER_RECEIVE.RB3_ERROR)
        .length,
    ).toBe(1)
    destroy.mockRestore()
  })

  it('sends no notice for a runtime error that arrives during a manual disable', async () => {
    const deps = makeDeps()
    const lc = coordinator(deps)
    await lc.enableRb3Internal()

    const co = lc as unknown as {
      rb3eListener: { emit: (event: string, payload: unknown) => void } | null
    }
    const listener = co.rb3eListener!

    const disableP = lc.disableRb3()
    listener.emit('rb3-error', { type: 'runtime-error', message: 'raced with manual disable' })
    await disableP
    await new Promise((r) => setImmediate(r))

    expect(deps.sendToAllWindows).not.toHaveBeenCalledWith(
      RENDERER_RECEIVE.RB3_ERROR,
      expect.anything(),
    )
  })

  it('blacks out every rig and nulls every menu handler across a multi-rig teardown', async () => {
    const chainA = makeChain(fakeLightingController(), 'a')
    const chainB = makeChain(fakeLightingController(), 'b')
    const deps = makeDeps({ chains: [chainA, chainB] })
    const lc = coordinator(deps)
    await lc.enableRb3Internal()

    chainA.rb3MenuCueHandler = { shutdown: jest.fn() } as unknown as RigChain['rb3MenuCueHandler']
    chainB.rb3MenuCueHandler = { shutdown: jest.fn() } as unknown as RigChain['rb3MenuCueHandler']

    const co = lc as unknown as {
      rb3eListener: { emit: (event: string, payload: unknown) => void } | null
    }
    co.rb3eListener!.emit('rb3-error', { type: 'runtime-error', message: 'multi-rig failure' })
    await new Promise((r) => setImmediate(r))

    for (const chain of [chainA, chainB]) {
      expect(chain.sequencer.removeAllEffects).toHaveBeenCalled()
      expect(chain.sequencer.blackout).toHaveBeenCalledWith(0)
      expect(chain.rb3MenuCueHandler).toBeNull()
    }
  })

  it('lets the resumed teardown finish tearing down the new session started during it', async () => {
    const paused = deferredBlackout()
    const chain = makeChain(fakeLightingController({ blackout: paused.blackout }))
    const deps = makeDeps({ chains: [chain] })
    const lc = coordinator(deps)
    await lc.enableRb3Internal()

    const co = lc as unknown as {
      rb3eListener: { emit: (event: string, payload: unknown) => void } | null
      processorManager: unknown
      isRb3Enabled: boolean
    }
    const firstListener = co.rb3eListener!
    firstListener.emit('rb3-error', { type: 'runtime-error', message: 'first session failure' })
    // The teardown is now paused inside the blackout await, before the old listener is shut down.

    const enableP = lc.enableRb3Internal()
    paused.resolve()
    await enableP
    await new Promise((r) => setImmediate(r))

    expect(co.isRb3Enabled).toBe(true)
    expect(co.rb3eListener).not.toBeNull()
    expect(co.rb3eListener).not.toBe(firstListener)
    expect(co.processorManager).not.toBeNull()
  })

  it('has enableYargInternal wait for an in-flight RB3 teardown before building YARG handlers', async () => {
    const paused = deferredBlackout()
    const chain = makeChain(fakeLightingController({ blackout: paused.blackout }))
    const deps = makeDeps({ chains: [chain] })
    const lc = coordinator(deps)
    await lc.enableRb3Internal()

    const co = lc as unknown as {
      rb3eListener: { emit: (event: string, payload: unknown) => void } | null
    }
    co.rb3eListener!.emit('rb3-error', { type: 'runtime-error', message: 'teardown in flight' })

    const enableYargP = lc.enableYargInternal()
    let yargSettled = false
    enableYargP.then(
      () => {
        yargSettled = true
      },
      () => {
        yargSettled = true
      },
    )
    await new Promise((r) => setImmediate(r))
    expect(yargSettled).toBe(false)

    paused.resolve()
    await enableYargP

    expect(yargSettled).toBe(true)
    expect(lc.getIsYargEnabled()).toBe(true)
  })

  it('cue mode clears the RB3 chain handler and calls onDisable on the decorated runtime', async () => {
    const onDisable = jest.fn()
    const decorateCueRuntime = jest.fn(
      (_domain: string, base: CueRuntime): CueRuntime => ({ ...base, onDisable }),
    )
    const chain = makeChain(fakeLightingController())
    const deps = makeDeps({ chains: [chain], mode: 'cue', decorateCueRuntime })
    const lc = coordinator(deps)
    await lc.enableRb3Internal()

    expect(chain.cueHandlers.rb3).not.toBeNull()

    const co = lc as unknown as {
      rb3eListener: { emit: (event: string, payload: unknown) => void } | null
    }
    co.rb3eListener!.emit('rb3-error', { type: 'runtime-error', message: 'cue mode failure' })
    await new Promise((r) => setImmediate(r))

    expect(onDisable).toHaveBeenCalled()
    expect(chain.cueHandlers.rb3).toBeNull()
    expect(lc.getRb3CueHandler()).toBeNull()
  })
})
