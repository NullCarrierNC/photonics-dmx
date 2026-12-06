/**
 * Worker entry for the hang watchdog. It writes straight to the day's log file, through the same
 * home folder mask as main's log file lines.
 */

import { appendFileSync } from 'fs'
import { workerData } from 'worker_threads'
import {
  markerViews,
  monotonicNow,
  readBlockingCall,
  readHeartbeat,
} from '../../shared/blockingCallMarker'
import { dailyLogFilePath, logFileHomeMask } from '../logging/fileLogSink'
import { HangMonitor } from './hangMonitor'
import { probeMainThread } from './mainThreadProbe'
import type { HangWatchdogWorkerData } from './hangWatchdog'

const data = workerData as HangWatchdogWorkerData
const views = markerViews(data.buffer)
const maskHome = logFileHomeMask(data.homeDir)

function write(level: 'warn' | 'info', message: string): void {
  const now = Date.now()
  const line = `${new Date(now).toISOString()} [${level}] [HangWatchdog] ${message}\n`
  try {
    appendFileSync(dailyLogFilePath(data.logsDir, now), maskHome(line))
  } catch {
    // The main thread's sink reports an unwritable log directory. Nothing to add from here.
  }
  process.stderr.write(line)
}

const monitor = new HangMonitor({
  readHeartbeat: () => readHeartbeat(views),
  readBlockingCall: () => readBlockingCall(views),
  now: monotonicNow,
  probeMainThread: () =>
    probeMainThread().catch((err: unknown) => ({
      kind: 'unavailable' as const,
      reason: err instanceof Error ? err.message : String(err),
    })),
  write,
  stallMs: data.stallMs,
})

setInterval(() => void monitor.poll(), data.pollMs)
