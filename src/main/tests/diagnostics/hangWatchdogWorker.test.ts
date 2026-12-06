import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import {
  MARKER_BUFFER_BYTES,
  attachMarkerBuffer,
  beatHeart,
  markBlockingCall,
} from '../../../shared/blockingCallMarker'
import type { HangWatchdogWorkerData } from '../../diagnostics/hangWatchdog'
import type { MainThreadProbe } from '../../diagnostics/hangMonitor'

const HOUR_MS = 60 * 60 * 1000

let mockWorkerData: HangWatchdogWorkerData
const mockAppendFileSync = jest.fn()
const mockReadFileSync = jest.fn()

jest.mock('worker_threads', () => ({ workerData: mockWorkerData }))
jest.mock('fs', () => ({
  ...jest.requireActual<object>('fs'),
  appendFileSync: mockAppendFileSync,
  readFileSync: (...args: unknown[]) => mockReadFileSync(...args),
}))
const mockProbeMainThread = jest.fn<() => Promise<MainThreadProbe>>()
jest.mock('../../diagnostics/mainThreadProbe', () => ({
  probeMainThread: () => mockProbeMainThread(),
}))

/** The lines the worker wrote to the log file, without their timestamps. */
function loggedLines(): string[] {
  return mockAppendFileSync.mock.calls.map(([, line]) =>
    String(line).replace(/^\S+ /, '').trimEnd(),
  )
}

/** One poll interval, with or without a heartbeat from the main thread ahead of it. */
async function poll(beat: boolean): Promise<void> {
  if (beat) beatHeart()
  await jest.advanceTimersByTimeAsync(500)
}

describe('hang watchdog worker', () => {
  beforeEach(async () => {
    jest.useFakeTimers()
    jest.resetModules()
    mockAppendFileSync.mockReset()
    mockProbeMainThread.mockReset()
    mockProbeMainThread.mockResolvedValue({ kind: 'native' })
    jest.spyOn(process.stderr, 'write').mockImplementation(() => true)
    const buffer = new SharedArrayBuffer(MARKER_BUFFER_BYTES)
    mockWorkerData = {
      buffer,
      logsDir: '/logs',
      homeDir: '/Users/someone',
      stallMs: 3000,
      pollMs: 500,
    }
    attachMarkerBuffer(buffer)
    await import('../../diagnostics/hangWatchdogWorker')
  })
  afterEach(() => {
    attachMarkerBuffer(null)
    jest.clearAllTimers()
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  it('reports nothing when the wall clock jumps an hour between two heartbeats', async () => {
    for (let i = 0; i < 4; i++) await poll(true)

    jest.setSystemTime(Date.now() + HOUR_MS)
    await poll(false)
    await poll(true)

    expect(loggedLines()).toEqual([])
  })

  it('times a stall and its marked call on the same clock across a wall clock jump', async () => {
    for (let i = 0; i < 4; i++) await poll(true)
    markBlockingCall('driver open')
    jest.setSystemTime(Date.now() + HOUR_MS)
    for (let i = 0; i < 6; i++) await poll(false)

    expect(loggedLines()).toEqual([
      '[warn] [HangWatchdog] Main thread blocked for 3.0 s inside driver open (entered 3.0 s ago). It did not answer the inspector, so it is inside native code.',
    ])
  })

  it('writes the home folder as ~ in the stack of a stall', async () => {
    mockProbeMainThread.mockResolvedValue({
      kind: 'javascript',
      frames: ['load (/Users/someone/app/main.js:1:2)'],
    })
    for (let i = 0; i < 4; i++) await poll(true)
    for (let i = 0; i < 6; i++) await poll(false)

    expect(loggedLines()).toEqual([
      '[warn] [HangWatchdog] Main thread blocked for 3.0 s. JavaScript stack: load (~/app/main.js:1:2)',
    ])
  })

  it('names the configuration file the main thread is stuck reading', async () => {
    // The reset module graph holds its own marker, which the read marks through.
    const marker = await import('../../../shared/blockingCallMarker')
    marker.attachMarkerBuffer(mockWorkerData.buffer)
    const { readFileSyncWithRetry } = await import('../../../photonics-dmx/helpers/atomicFileWrite')
    for (let i = 0; i < 4; i++) await poll(true)
    mockReadFileSync.mockImplementationOnce(() => {
      jest.advanceTimersByTime(3000)
      return '{}'
    })

    readFileSyncWithRetry('/config/prefs.json')
    await jest.advanceTimersByTimeAsync(0)
    marker.attachMarkerBuffer(null)

    expect(loggedLines()).toEqual([
      '[warn] [HangWatchdog] Main thread blocked for 3.0 s inside read prefs.json (entered 3.0 s ago). It did not answer the inspector, so it is inside native code.',
    ])
  })
})
