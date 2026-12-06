import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { ChainFanout } from '../../../photonics-dmx/controllers/ChainFanout'
import type { ControllerLifecycle } from '../../controllers/ControllerLifecycle'
import { holdFailedAfterFault, type FaultHost } from '../../controllers/uncaughtFault'
import { lifecycleAt } from './lifecycleStub'

function inputStops() {
  return {
    yargRb3: { disableYarg: jest.fn(async () => {}), disableRb3: jest.fn(async () => {}) },
    audio: { disableAudio: jest.fn(async () => {}) },
  }
}

function faultHost(listeners: ReturnType<typeof inputStops>): FaultHost {
  const fanout = new ChainFanout()
  return {
    getChainFanout: () => fanout,
    getFaultHold: () => ({ setHeld: () => {} }),
    getConsoleModeController: () => ({ leaveAfterFault: async () => {} }),
    preemptSimulation: async () => {},
    getAccessoryRuntime: () => ({ stopAll: () => {} }),
    getAccessoryOutput: () => ({ setHeld: () => {} }),
    getListenerLifecycle: () => listeners,
  }
}

describe('the fault response with a toggle running', () => {
  let lifecycle: ControllerLifecycle
  let listeners: ReturnType<typeof inputStops>
  let landToggle: () => void

  beforeEach(() => {
    jest.useFakeTimers()
    lifecycle = lifecycleAt('running')
    listeners = inputStops()
    void lifecycle.runQueuedOp(
      () =>
        new Promise<void>((resolve) => {
          landToggle = resolve
        }),
    )
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('stops the inputs before it waits on the toggle', async () => {
    void holdFailedAfterFault(new Error('frame path threw'), lifecycle, faultHost(listeners))
    await jest.advanceTimersByTimeAsync(100)

    expect(listeners.yargRb3.disableYarg).toHaveBeenCalled()
    expect(listeners.yargRb3.disableRb3).toHaveBeenCalled()
    expect(listeners.audio.disableAudio).toHaveBeenCalled()
  })

  it('settles, and lets a Retry start, while the toggle never lands', async () => {
    let settled = false
    void holdFailedAfterFault(new Error('frame path threw'), lifecycle, faultHost(listeners)).then(
      () => {
        settled = true
      },
    )
    let retryStarted = false
    void lifecycle.awaitFaultResponse().then(() => {
      retryStarted = true
    })
    await jest.advanceTimersByTimeAsync(5000)

    expect(settled).toBe(true)
    expect(retryStarted).toBe(true)
    expect(lifecycle.phase).toBe('failed')
  })

  it('stops the inputs again once a toggle that outlasted the wait lands', async () => {
    void holdFailedAfterFault(new Error('frame path threw'), lifecycle, faultHost(listeners))
    await jest.advanceTimersByTimeAsync(5000)
    const stopsBefore = listeners.yargRb3.disableYarg.mock.calls.length

    landToggle()
    await jest.advanceTimersByTimeAsync(0)

    expect(listeners.yargRb3.disableYarg.mock.calls.length).toBe(stopsBefore + 1)
    expect(listeners.audio.disableAudio.mock.calls.length).toBe(stopsBefore + 1)
  })

  it('leaves the inputs alone once the fault clears before the toggle lands', async () => {
    void holdFailedAfterFault(new Error('frame path threw'), lifecycle, faultHost(listeners))
    await jest.advanceTimersByTimeAsync(5000)
    const stopsBefore = listeners.yargRb3.disableYarg.mock.calls.length
    lifecycle.setPhase('running')

    landToggle()
    await jest.advanceTimersByTimeAsync(0)

    expect(listeners.yargRb3.disableYarg.mock.calls.length).toBe(stopsBefore)
  })
})
