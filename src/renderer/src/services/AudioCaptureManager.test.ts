/** @jest-environment jsdom */
/**
 * Behaviour of the renderer's audio capture: how it opens a device, what it reports when the
 * browser refuses, what each analysis frame publishes, and what it releases on stop.
 */
import { describe, expect, it, jest, beforeEach, afterEach } from '@jest/globals'
import { getDefaultStore } from 'jotai'
import { audioDataAtom } from '../atoms'
import { resetIpcApiMock } from '@renderer/tests/helpers/ipcApiMock'
import * as ipcApi from '../ipcApi'
import {
  FakeAnalyser,
  FakeAudioContext,
  FakeTrack,
  fakeStream,
  type FakeStream,
} from '@renderer/tests/helpers/fakeAudioCapture'

jest.mock(
  '../ipcApi',
  () =>
    jest.requireActual<typeof import('@renderer/tests/helpers/ipcApiMock')>(
      '@renderer/tests/helpers/ipcApiMock',
    ).ipcApiMock,
)

const sendAudioData = jest.mocked(ipcApi.sendAudioData)

import { AudioCaptureManager } from './AudioCaptureManager'

let track: FakeTrack
let stream: FakeStream
const source = { connect: jest.fn(), disconnect: jest.fn() }
let analyser: FakeAnalyser
let contextClose: jest.Mock<() => Promise<void>>
let contextStartState: AudioContextState
let contexts: FakeAudioContext[]
let audioContextCalls: number

const getUserMedia = jest.fn(async (_c: MediaStreamConstraints): Promise<unknown> => stream)
const enumerateDevices = jest.fn(async (): Promise<unknown[]> => [])

/** The analysis loop runs on a fixed interval, so a frame is one tick of that interval. */
const ANALYSIS_INTERVAL_MS = Math.round(1000 / 60)

function stepFrame(): void {
  jest.advanceTimersByTime(ANALYSIS_INTERVAL_MS)
}

/** How many analysis ticks are still scheduled. */
function pendingFrames(): number {
  return jest.getTimerCount()
}

const store = getDefaultStore()

beforeEach(() => {
  jest.clearAllMocks()
  resetIpcApiMock()
  track = new FakeTrack()
  stream = fakeStream(track)
  analyser = new FakeAnalyser()
  contextClose = jest.fn(() => Promise.resolve())
  contextStartState = 'running'
  contexts = []
  audioContextCalls = 0
  jest.useFakeTimers()
  store.set(audioDataAtom, null)

  getUserMedia.mockResolvedValue(stream)
  enumerateDevices.mockResolvedValue([])

  Object.defineProperty(globalThis.navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia, enumerateDevices },
  })
  ;(globalThis as unknown as { AudioContext: unknown }).AudioContext = function AudioContextStub() {
    audioContextCalls += 1
    const context = new FakeAudioContext({
      analyser,
      source,
      close: contextClose,
      state: contextStartState,
    })
    contexts.push(context)
    return context
  }
})

afterEach(() => {
  store.set(audioDataAtom, null)
  jest.useRealTimers()
})

/** A started manager, with the synchronous first analysis frame already run. */
async function started(deviceId?: string): Promise<AudioCaptureManager> {
  const manager = new AudioCaptureManager()
  await manager.start(deviceId)
  return manager
}

/** Fails `getUserMedia` with a DOMException of the given name. */
function refuseWith(name: string, message = 'refused'): void {
  const error = new DOMException(message, name)
  getUserMedia.mockRejectedValue(error)
}

describe('AudioCaptureManager start', () => {
  it('asks for the default device when none is named', async () => {
    await started()

    expect(getUserMedia).toHaveBeenCalledWith({ audio: true })
  })

  it('asks for the exact device it is given', async () => {
    await started('mic-2')

    expect(getUserMedia).toHaveBeenCalledWith({ audio: { deviceId: { exact: 'mic-2' } } })
  })

  it('takes the FFT size from config and turns off the built-in smoothing', async () => {
    await started()

    expect(analyser.fftSize).toBe(4096)
    expect(analyser.smoothingTimeConstant).toBe(0)
  })

  it('wires the stream into the analyser', async () => {
    await started()

    expect(source.connect).toHaveBeenCalledWith(analyser)
  })

  it('reports itself active', async () => {
    const manager = await started()

    expect(manager.isActive()).toBe(true)
  })

  it('ignores a second start', async () => {
    const manager = await started()

    await manager.start()

    expect(getUserMedia).toHaveBeenCalledTimes(1)
    expect(audioContextCalls).toBe(1)
  })
})

describe('AudioCaptureManager start failures', () => {
  const startAndCatch = async (deviceId?: string): Promise<string> => {
    const manager = new AudioCaptureManager()
    try {
      await manager.start(deviceId)
    } catch (error) {
      return (error as Error).message
    }
    throw new Error('start resolved when it should have thrown')
  }

  it('explains a denied permission', async () => {
    refuseWith('NotAllowedError')

    expect(await startAndCatch()).toMatch(/Microphone permission denied/)
  })

  it('explains a missing default microphone', async () => {
    refuseWith('NotFoundError')

    expect(await startAndCatch()).toMatch(/No microphone found/)
  })

  it('points at the saved device when a named one is missing', async () => {
    refuseWith('NotFoundError')

    expect(await startAndCatch('mic-2')).toMatch(/saved device is no longer connected/)
  })

  it('explains a device another application holds', async () => {
    refuseWith('NotReadableError')

    expect(await startAndCatch()).toMatch(/already in use by another application/)
  })

  it('explains constraints the device cannot meet', async () => {
    refuseWith('OverconstrainedError')

    expect(await startAndCatch()).toMatch(/constraints cannot be satisfied/)
  })

  it('names any other browser error', async () => {
    refuseWith('SecurityError', 'blocked by policy')

    expect(await startAndCatch()).toBe('SecurityError: blocked by policy')
  })

  it('rethrows an error the browser did not raise', async () => {
    getUserMedia.mockRejectedValue(new Error('something else'))

    expect(await startAndCatch()).toBe('something else')
  })

  it('stays inactive after a failed start', async () => {
    refuseWith('NotAllowedError')
    const manager = new AudioCaptureManager()
    await manager.start().catch(() => undefined)

    expect(manager.isActive()).toBe(false)
  })

  it('gives the microphone back when the start fails after taking it', async () => {
    // getUserMedia resolves, so the device is live, and everything after it throws. The capturing
    // flag is not set yet and stop() bails on that flag, so nothing else can close it.
    ;(globalThis as unknown as { AudioContext: unknown }).AudioContext =
      function FailingAudioContext() {
        throw new Error('no audio device')
      }
    const manager = new AudioCaptureManager()

    await manager.start().catch(() => undefined)

    expect(track.stop).toHaveBeenCalled()
    expect(manager.isActive()).toBe(false)
  })
})

describe('AudioCaptureManager analysis frames', () => {
  it('publishes a frame to the main process as soon as it starts', async () => {
    await started()

    expect(sendAudioData).toHaveBeenCalledTimes(1)
  })

  it('publishes every frame to the main process', async () => {
    await started()

    stepFrame()
    stepFrame()

    expect(sendAudioData).toHaveBeenCalledTimes(3)
  })

  it('holds the preview atom back on the first frame', async () => {
    await started()

    expect(store.get(audioDataAtom)).toBeNull()
  })

  it('feeds the preview atom on every second frame', async () => {
    await started()

    stepFrame()

    expect(store.get(audioDataAtom)).not.toBeNull()
  })

  it("decodes flatness with the analyser's decibel range, over gated bins", async () => {
    analyser.maxDecibels = -20
    analyser.binByte = (bin) => (bin % 2 === 0 ? 50 : 70)
    const ratio = 10 ** ((20 * 80) / 255 / 10)
    const twoLevelFlatness = (2 * Math.sqrt(ratio)) / (1 + ratio)

    await started()

    const frame = sendAudioData.mock.calls[0][0]
    expect(frame.spectralFlatness).toBeCloseTo(twoLevelFlatness, 6)
    const bands = Object.values(frame.bandSpectralFeatures ?? {})
    expect(bands.length).toBeGreaterThan(0)
    for (const band of bands) expect(band.flatness).toBeCloseTo(twoLevelFlatness, 1)
  })

  it('publishes a frame without mel bands', async () => {
    await started()

    expect(sendAudioData.mock.calls[0][0]).not.toHaveProperty('melBands')
  })

  it('keeps running after a frame', async () => {
    await started()

    stepFrame()

    expect(pendingFrames()).toBe(1)
  })
})

describe('AudioCaptureManager stop', () => {
  it('clears the preview atom', async () => {
    const manager = await started()
    stepFrame()
    expect(store.get(audioDataAtom)).not.toBeNull()

    manager.stop()

    expect(store.get(audioDataAtom)).toBeNull()
  })

  it('releases the device, the source and the context', async () => {
    const manager = await started()

    manager.stop()

    expect(track.stop).toHaveBeenCalled()
    expect(source.disconnect).toHaveBeenCalled()
    expect(contextClose).toHaveBeenCalled()
  })

  it('finishes stopping when closing the context rejects', async () => {
    const manager = await started()
    contextClose.mockReturnValueOnce(Promise.reject(new Error('already closed')))

    expect(() => manager.stop()).not.toThrow()
    await Promise.resolve()

    expect(manager.isActive()).toBe(false)
  })

  it('stops the analysis loop', async () => {
    const manager = await started()
    expect(pendingFrames()).toBe(1)

    manager.stop()

    expect(pendingFrames()).toBe(0)
  })

  it('reports itself inactive', async () => {
    const manager = await started()

    manager.stop()

    expect(manager.isActive()).toBe(false)
  })

  it('ignores a stop when it never started', () => {
    const manager = new AudioCaptureManager()

    manager.stop()

    expect(contextClose).not.toHaveBeenCalled()
  })

  it('starts again after stopping', async () => {
    const manager = await started()
    manager.stop()

    await manager.start()

    expect(getUserMedia).toHaveBeenCalledTimes(2)
    expect(manager.isActive()).toBe(true)
  })
})

describe('AudioCaptureManager start and stop overlap', () => {
  /** Holds the first device request open until the test lets it through. */
  function gateFirstDeviceRequest(): { open: () => void } {
    let release: (() => void) | null = null
    let gated = true
    getUserMedia.mockImplementation(() => {
      if (!gated) {
        return Promise.resolve(stream)
      }
      gated = false
      return new Promise((resolve) => {
        release = () => resolve(stream)
      })
    })
    return { open: () => release?.() }
  }

  /** Waits for the manager to have asked the browser for a device. */
  async function deviceRequested(): Promise<void> {
    for (let attempt = 0; attempt < 20 && getUserMedia.mock.calls.length === 0; attempt++) {
      await Promise.resolve()
    }
  }

  it('gives the microphone back when a stop lands while the device is opening', async () => {
    const gate = gateFirstDeviceRequest()
    const manager = new AudioCaptureManager()
    const starting = manager.start()
    await deviceRequested()

    manager.stop()
    gate.open()
    await starting

    expect(manager.isActive()).toBe(false)
    expect(track.stop).toHaveBeenCalled()
    expect(audioContextCalls).toBe(0)
    expect(pendingFrames()).toBe(0)
    expect(sendAudioData).not.toHaveBeenCalled()
  })

  it('opens one device when two starts overlap', async () => {
    const gate = gateFirstDeviceRequest()
    const manager = new AudioCaptureManager()
    const first = manager.start()
    const second = manager.start()
    await deviceRequested()

    gate.open()
    await Promise.all([first, second])

    expect(getUserMedia).toHaveBeenCalledTimes(1)
    expect(audioContextCalls).toBe(1)
    expect(pendingFrames()).toBe(1)

    manager.stop()

    expect(pendingFrames()).toBe(0)
    expect(track.stop).toHaveBeenCalledTimes(1)
  })

  it('opens the device again when a stop and a start land while it is opening', async () => {
    const gate = gateFirstDeviceRequest()
    const manager = new AudioCaptureManager()
    const first = manager.start()
    await deviceRequested()

    manager.stop()
    const second = manager.start()
    gate.open()
    await Promise.all([first, second])

    expect(manager.isActive()).toBe(true)
    expect(pendingFrames()).toBe(1)
  })
})

describe('AudioCaptureManager device loss', () => {
  async function startedWatching(): Promise<{ manager: AudioCaptureManager; lost: jest.Mock }> {
    const lost = jest.fn()
    const manager = new AudioCaptureManager(undefined, lost)
    await manager.start()
    return { manager, lost }
  }

  it('releases the device and stops the analysis loop when the track ends', async () => {
    const { manager, lost } = await startedWatching()

    track.dispatchEvent(new Event('ended'))

    expect(lost).toHaveBeenCalledTimes(1)
    expect(lost.mock.calls[0][0]).toContain('"USB Audio CODEC"')
    expect(manager.isActive()).toBe(false)
    expect(pendingFrames()).toBe(0)
    expect(contextClose).toHaveBeenCalled()
  })

  it('reports a context the system closes', async () => {
    const { manager, lost } = await startedWatching()

    contexts[0].enter('closed')

    expect(lost).toHaveBeenCalledTimes(1)
    expect(manager.isActive()).toBe(false)
    expect(pendingFrames()).toBe(0)
  })

  it('keeps capturing through an interruption the context comes back from', async () => {
    const { manager, lost } = await startedWatching()

    contexts[0].enter('interrupted')
    contexts[0].enter('running')
    jest.advanceTimersByTime(100)

    expect(lost).not.toHaveBeenCalled()
    expect(manager.isActive()).toBe(true)
    expect(pendingFrames()).toBe(1)
  })

  it('tries once to resume a context that is suspended after running', async () => {
    const { manager, lost } = await startedWatching()

    contexts[0].enter('suspended')
    contexts[0].enter('interrupted')

    expect(contexts[0].resume).toHaveBeenCalledTimes(1)
    expect(lost).not.toHaveBeenCalled()
    expect(manager.isActive()).toBe(true)
  })

  it('tries again after each return to running', async () => {
    const { manager } = await startedWatching()

    contexts[0].enter('suspended')
    contexts[0].enter('running')
    contexts[0].enter('suspended')

    expect(contexts[0].resume).toHaveBeenCalledTimes(2)
    expect(manager.isActive()).toBe(true)
  })

  it('keeps capturing after a refused resume until the context closes', async () => {
    const { manager, lost } = await startedWatching()
    contexts[0].resume.mockRejectedValueOnce(
      new Error('Cannot resume an interrupted AudioContext.'),
    )

    contexts[0].enter('interrupted')
    await Promise.resolve()

    expect(lost).not.toHaveBeenCalled()
    expect(manager.isActive()).toBe(true)

    contexts[0].enter('closed')

    expect(lost).toHaveBeenCalledTimes(1)
    expect(manager.isActive()).toBe(false)
  })

  it('leaves a context that has not run yet to start on its own', async () => {
    contextStartState = 'suspended'
    const { manager, lost } = await startedWatching()

    contexts[0].enter('interrupted')
    contexts[0].enter('running')

    expect(contexts[0].resume).not.toHaveBeenCalled()
    expect(lost).not.toHaveBeenCalled()
    expect(manager.isActive()).toBe(true)
  })

  it('hears nothing from the device and context a stop released', async () => {
    const { manager, lost } = await startedWatching()
    const firstTrack = track
    manager.stop()
    track = new FakeTrack('Second mic')
    getUserMedia.mockResolvedValue(fakeStream(track))
    await manager.start()

    firstTrack.dispatchEvent(new Event('ended'))
    contexts[0].dispatchEvent(new Event('statechange'))

    expect(lost).not.toHaveBeenCalled()
    expect(manager.isActive()).toBe(true)
    expect(track.stop).not.toHaveBeenCalled()
  })
})

describe('AudioCaptureManager devices', () => {
  it('offers only the audio inputs', async () => {
    enumerateDevices.mockResolvedValue([
      { kind: 'audioinput', deviceId: 'a' },
      { kind: 'videoinput', deviceId: 'b' },
      { kind: 'audiooutput', deviceId: 'c' },
    ])
    const manager = new AudioCaptureManager()

    const devices = await manager.getDevices()

    expect(devices.map((d) => d.deviceId)).toEqual(['a'])
  })

  it('offers none when enumeration fails', async () => {
    enumerateDevices.mockRejectedValue(new Error('no permission'))
    const manager = new AudioCaptureManager()

    expect(await manager.getDevices()).toEqual([])
  })
})

describe('AudioCaptureManager configuration', () => {
  it('resizes a live analyser', async () => {
    const manager = await started()

    manager.updateConfig({ fftSize: 1024 })

    expect(analyser.fftSize).toBe(1024)
  })

  it('leaves the analyser alone when the size is unchanged', async () => {
    const manager = await started()

    manager.updateConfig({ fftSize: 4096, sensitivity: 2 })

    expect(analyser.fftSize).toBe(4096)
  })

  it('takes a new size before it starts', async () => {
    const manager = new AudioCaptureManager()

    manager.updateConfig({ fftSize: 512 })
    await manager.start()

    expect(analyser.fftSize).toBe(512)
  })
})
