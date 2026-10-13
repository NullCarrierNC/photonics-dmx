import { describe, expect, it, jest } from '@jest/globals'
import {
  ListenerCoordinator,
  type ListenerCoordinatorDeps,
} from '../../controllers/ListenerCoordinator'
import { DmxLightManager } from '../../../photonics-dmx/controllers/DmxLightManager'
import { ChainFanout } from '../../../photonics-dmx/controllers/ChainFanout'
import { noopRuntimeBroadcaster } from '../../../photonics-dmx/runtime/broadcaster'
import type { RigChain } from '../../../photonics-dmx/controllers/RigChain'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import { withCapturedLogEntries } from '../captureLogSink'
import { fakeLightingController } from '../../../photonics-dmx/tests/helpers/fakeLightingController'

/** Binds at once, reporting listening in the same call. */
jest.mock('dgram', () => {
  const { EventEmitter } = jest.requireActual<typeof import('events')>('events')
  return {
    createSocket: jest.fn(() => {
      const sock = new EventEmitter()
      return Object.assign(sock, {
        bind: (_port: number, callback?: () => void) => {
          callback?.()
          sock.emit('listening')
        },
        close: (callback?: () => void) => callback?.(),
        address: () => ({ address: '0.0.0.0', port: 0 }),
      })
    }),
  }
})

function makeDeps(): ListenerCoordinatorDeps & { sendToAllWindows: jest.Mock } {
  const effects = fakeLightingController()
  const dmx = {} as DmxLightManager
  const fakeChain = {
    rigId: 'stub',
    isPrimary: true,
    dmxLightManager: dmx,
    sequencer: effects,
    cueHandlers: {
      yarg: null,
      rb3: null,
    },
    audioCueHandler: null,
    rb3MenuCueHandler: null,
  } as unknown as RigChain
  const chains: RigChain[] = [fakeChain]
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
    getRb3ProcessingMode: () => 'direct',
  }
}

type EmittingListener = { emit: (event: string, payload?: unknown) => void }

/** A listener a coordinator is running, to emit its events from. */
function listenerOf(
  lc: ListenerCoordinator,
  which: 'yargListener' | 'rb3eListener',
): EmittingListener {
  return (lc as unknown as Record<typeof which, EmittingListener>)[which]
}

function yargListenerOf(lc: ListenerCoordinator): EmittingListener {
  return listenerOf(lc, 'yargListener')
}

describe('ListenerCoordinator YARG warning forwarding', () => {
  it('logs warnings at warn severity and forwards severity plus datagramVersion without auto-disable', async () => {
    const deps = makeDeps()
    const lc = new ListenerCoordinator(deps)
    await lc.enableYargInternal()

    const listener = yargListenerOf(lc)
    expect(listener).toEqual(expect.objectContaining({ emit: expect.any(Function) }))

    const payload = {
      type: 'datagram-version-newer',
      severity: 'warning' as const,
      message: 'YARG datagram version 6 is newer than this build supports (5).',
      datagramVersion: 6,
    }

    withCapturedLogEntries((entries) => {
      listener.emit('yarg-error', payload)
      expect(entries.some((e) => e.level === 'warn' && e.scope === 'ListenerCoordinator')).toBe(
        true,
      )
      expect(entries.some((e) => e.level === 'error' && e.scope === 'ListenerCoordinator')).toBe(
        false,
      )
    })

    expect(deps.sendToAllWindows).toHaveBeenCalledWith(RENDERER_RECEIVE.YARG_ERROR, {
      type: payload.type,
      message: payload.message,
      severity: 'warning',
      datagramVersion: 6,
    })
    expect(
      deps.sendToAllWindows.mock.calls.some(
        (call) => (call[1] as { autoDisabled?: boolean }).autoDisabled === true,
      ),
    ).toBe(false)

    await lc.disableYarg()
  })
})

/** The warnings the coordinator last told every window about. */
function lastWarnings(deps: { sendToAllWindows: jest.Mock }): unknown {
  const sent = deps.sendToAllWindows.mock.calls.filter(
    (call) => call[0] === RENDERER_RECEIVE.PACKET_FORMAT_WARNINGS,
  )
  return sent.at(-1)?.[1]
}

describe('ListenerCoordinator packet format warnings', () => {
  it('tells every window which YARG datagram version it cannot read', async () => {
    const deps = makeDeps()
    const lc = new ListenerCoordinator(deps)
    await lc.enableYargInternal()
    const listener = yargListenerOf(lc)

    listener.emit('packet-format-unrecognised', { datagramVersion: 7 })
    expect(lastWarnings(deps)).toEqual([{ source: 'yarg', datagramVersion: 7 }])
    listener.emit('packet-format-unrecognised', {})
    expect(lastWarnings(deps)).toEqual([{ source: 'yarg' }])

    await lc.disableYarg()
  })

  it('holds the warnings it raised for a window that asks later', async () => {
    const deps = makeDeps()
    const lc = new ListenerCoordinator(deps)
    await lc.enableYargInternal()

    yargListenerOf(lc).emit('packet-format-unrecognised', { datagramVersion: 7 })

    expect(lc.getPacketFormatWarnings()).toEqual([{ source: 'yarg', datagramVersion: 7 }])
    await lc.disableYarg()
    expect(lc.getPacketFormatWarnings()).toEqual([])
  })

  it('withdraws the YARG warning once the stream reads again', async () => {
    const deps = makeDeps()
    const lc = new ListenerCoordinator(deps)
    await lc.enableYargInternal()
    const listener = yargListenerOf(lc)

    listener.emit('packet-format-unrecognised', { datagramVersion: 7 })
    listener.emit('packet-format-readable')

    expect(lastWarnings(deps)).toEqual([])
    await lc.disableYarg()
  })

  it('withdraws the YARG warning when YARG is turned off', async () => {
    const deps = makeDeps()
    const lc = new ListenerCoordinator(deps)
    await lc.enableYargInternal()
    yargListenerOf(lc).emit('packet-format-unrecognised', { datagramVersion: 7 })

    await lc.disableYarg()

    expect(lastWarnings(deps)).toEqual([])
  })

  it('withdraws the RB3E warning when RB3 is turned off', async () => {
    const deps = makeDeps()
    const lc = new ListenerCoordinator(deps)
    await lc.enableRb3Internal()
    listenerOf(lc, 'rb3eListener').emit('packet-format-unrecognised', {})
    expect(lastWarnings(deps)).toEqual([{ source: 'rb3e' }])

    await lc.disableRb3()

    expect(lastWarnings(deps)).toEqual([])
  })
})
