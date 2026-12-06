import { useEffect } from 'react'
import { disableSender, enableSender } from '../ipcApi'
import { wasRefused } from '../ipc/ipcResult'
import { registerIpcListener } from '../utils/ipcHelpers'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import type { IpcSenderConfig } from '../../../photonics-dmx/types'
import { createLogger } from '../../../shared/logger'

const log = createLogger('useIpcPreviewSender')

/**
 * Number of mounted views currently wanting the preview stream. Several surfaces show live DMX at
 * once (the preview, the console, the calibration wizard), so a plain enable on mount and disable
 * on unmount would let whichever unmounts first cut the stream out from under the others.
 */
let viewers = 0

/**
 * Turning the sender off immediately on unmount would also break two ordinary cases: StrictMode
 * mounts, unmounts and remounts in development, and moving between two preview pages unmounts the
 * old one before the new one mounts. Both would stop and restart the stream for no reason, so the
 * last viewer leaving schedules the stop and a new viewer arriving first cancels it.
 */
const RELEASE_GRACE_MS = 250
let releaseTimer: ReturnType<typeof setTimeout> | null = null

/** Whether the stream is on. Tracked apart from the count, because a viewer arriving during the
 *  grace period finds it still running and must not ask for it a second time. */
let streamOn = false

/** Counts the starts asked for, so only the latest one's failure marks the stream off. */
let startCount = 0

/** Stops following controller restarts, set while any viewer is counted. */
let stopRestartWatch: (() => void) | null = null

/**
 * Asks main for the stream. A refused or failed start leaves it off, so the next viewer or the
 * next controller restart asks again.
 */
function startStream(): void {
  streamOn = true
  startCount += 1
  const start = startCount
  const failed = (reason: unknown): void => {
    log.error('Failed to enable the IPC preview sender', reason)
    if (start === startCount) streamOn = false
  }
  enableSender({ sender: 'ipc' } as IpcSenderConfig).then((result) => {
    if (wasRefused(result)) failed(result.error)
  }, failed)
}

function acquire(): void {
  viewers += 1
  if (releaseTimer !== null) {
    clearTimeout(releaseTimer)
    releaseTimer = null
  }
  // A restart can leave the stream off however it ran before, and main ignores a start of a
  // stream that is already on.
  stopRestartWatch ??= registerIpcListener(RENDERER_RECEIVE.CONTROLLERS_RESTARTED, () => {
    if (viewers > 0) startStream()
  })
  if (!streamOn) startStream()
}

function release(): void {
  viewers = Math.max(0, viewers - 1)
  if (viewers > 0 || releaseTimer !== null) {
    return
  }
  releaseTimer = setTimeout(() => {
    releaseTimer = null
    if (viewers > 0) {
      return
    }
    streamOn = false
    stopRestartWatch?.()
    stopRestartWatch = null
    disableSender({ sender: 'ipc' }).catch((err) =>
      log.error('Failed to disable the IPC preview sender', err),
    )
  }, RELEASE_GRACE_MS)
}

/**
 * Keeps the IPC preview stream running for as long as at least one view needs it.
 *
 * The stream makes the publisher build and serialise a buffer per rig on every frame, so leaving it
 * on once a preview has been opened costs that work for the rest of the session on pages that show
 * nothing.
 */
export function useIpcPreviewSender(): void {
  useEffect(() => {
    acquire()
    return release
  }, [])
}

/** Test seam: forget any counted viewers and cancel a pending stop. */
export function __resetIpcPreviewSenderForTests(): void {
  viewers = 0
  streamOn = false
  startCount = 0
  stopRestartWatch?.()
  stopRestartWatch = null
  if (releaseTimer !== null) {
    clearTimeout(releaseTimer)
    releaseTimer = null
  }
}
