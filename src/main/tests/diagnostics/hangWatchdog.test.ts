import { EventEmitter } from 'events'
import * as os from 'os'
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import {
  startHangWatchdog,
  type HangWatchdogWorkerData,
  type WatchdogWorkerFactory,
} from '../../diagnostics/hangWatchdog'
import { markerViews, readHeartbeat } from '../../../shared/blockingCallMarker'
import { resetLogConfiguration, setLogSink, type LogEntry } from '../../../shared/logger'

class FakeWorker extends EventEmitter {
  unref = jest.fn()
  terminate = jest.fn(() => Promise.resolve(0))
}

describe('startHangWatchdog', () => {
  beforeEach(() => {
    jest.useFakeTimers()
  })
  afterEach(() => {
    jest.useRealTimers()
    resetLogConfiguration()
  })

  it('beats the heart the worker reads, and stops both on stop', async () => {
    const worker = new FakeWorker()
    let data: HangWatchdogWorkerData | undefined
    const factory: WatchdogWorkerFactory = (_path, workerData) => {
      data = workerData
      return worker
    }
    const watchdog = startHangWatchdog('/logs', '/out/main/workers/hangWatchdog.js', factory)
    if (!watchdog || !data) throw new Error('watchdog did not start')
    expect(worker.unref).toHaveBeenCalled()
    expect(data.logsDir).toBe('/logs')
    expect(data.homeDir).toBe(os.homedir())

    const views = markerViews(data.buffer)
    jest.advanceTimersByTime(1000)
    expect(readHeartbeat(views)).toBe(4)

    await watchdog.stop()
    expect(worker.terminate).toHaveBeenCalled()
    jest.advanceTimersByTime(1000)
    expect(readHeartbeat(views)).toBe(4)
  })

  it('carries on without a watchdog when the worker cannot start', () => {
    const entries: LogEntry[] = []
    setLogSink((entry) => entries.push(entry))
    const watchdog = startHangWatchdog('/logs', '/missing.js', () => {
      throw new Error('Cannot find module')
    })
    expect(watchdog).toBeNull()
    expect(entries.some((e) => e.level === 'warn' && e.scope === 'HangWatchdog')).toBe(true)
  })
})
