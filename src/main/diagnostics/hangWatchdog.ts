import { Worker } from 'worker_threads'
import { MARKER_BUFFER_BYTES, attachMarkerBuffer, beatHeart } from '../../shared/blockingCallMarker'
import { createLogger } from '../../shared/logger'
import { currentHomeDir } from '../logging/fileLogSink'

const log = createLogger('HangWatchdog')

const HEARTBEAT_MS = 250
const POLL_MS = 500
const STALL_MS = 3000

export interface HangWatchdogWorkerData {
  buffer: SharedArrayBuffer
  logsDir: string
  /** The folder the worker's log file lines write as `~`. */
  homeDir: string
  stallMs: number
  pollMs: number
}

export interface HangWatchdog {
  stop(): Promise<void>
}

/** The parts of a `Worker` the watchdog uses. */
interface WatchdogWorker {
  unref(): void
  terminate(): Promise<number>
  on(event: 'error', listener: (err: Error) => void): unknown
}

/** The worker the watchdog runs in. Injected by tests. */
export type WatchdogWorkerFactory = (
  workerPath: string,
  data: HangWatchdogWorkerData,
) => WatchdogWorker

const defaultWorkerFactory: WatchdogWorkerFactory = (workerPath, workerData) =>
  new Worker(workerPath, { workerData })

/**
 * Starts a worker that logs when the main thread stops turning its event loop for a few seconds,
 * with the JavaScript stack or the native call it is stuck in, since a blocked main thread cannot
 * log for itself. Returns null when the worker cannot start, and the app runs without it.
 */
export function startHangWatchdog(
  logsDir: string,
  workerPath: string,
  createWorker: WatchdogWorkerFactory = defaultWorkerFactory,
): HangWatchdog | null {
  const buffer = new SharedArrayBuffer(MARKER_BUFFER_BYTES)
  let worker: WatchdogWorker
  try {
    worker = createWorker(workerPath, {
      buffer,
      logsDir,
      homeDir: currentHomeDir(),
      stallMs: STALL_MS,
      pollMs: POLL_MS,
    })
  } catch (err) {
    log.warn('Hang watchdog could not start:', err)
    return null
  }
  attachMarkerBuffer(buffer)
  const heartbeat = setInterval(beatHeart, HEARTBEAT_MS)
  heartbeat.unref()
  // Neither the worker nor the heartbeat may keep the process alive once the app has shut down.
  worker.unref()
  worker.on('error', (err) => log.warn('Hang watchdog stopped:', err))

  return {
    async stop() {
      clearInterval(heartbeat)
      attachMarkerBuffer(null)
      await worker.terminate()
    },
  }
}
