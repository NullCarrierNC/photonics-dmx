/** What the main thread was doing when it stopped answering. */
export type MainThreadProbe =
  | { kind: 'javascript'; frames: string[] }
  | { kind: 'native' }
  | { kind: 'unavailable'; reason: string }

export interface HangMonitorDeps {
  readHeartbeat: () => number
  readBlockingCall: () => { label: string; startedAt: number } | null
  now: () => number
  /** Finds where the main thread is stuck. */
  probeMainThread: () => Promise<MainThreadProbe>
  write: (level: 'warn' | 'info', message: string) => void
  /** How long the heartbeat may stay still before the main thread counts as blocked. */
  stallMs: number
}

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`
}

/**
 * Watches the main thread's heartbeat from a worker. A heartbeat that stays still past `stallMs`
 * is reported once, with where the main thread is stuck, and again when it moves.
 */
export class HangMonitor {
  private lastBeat: number
  private lastBeatAt: number
  private stalled = false
  /**
   * Settles once every line queued so far is written. Lines go out in the order polls queue them.
   */
  private written: Promise<void> = Promise.resolve()

  constructor(private readonly deps: HangMonitorDeps) {
    this.lastBeat = deps.readHeartbeat()
    this.lastBeatAt = deps.now()
  }

  /** Check the heartbeat once. The worker calls this on an interval. */
  async poll(): Promise<void> {
    const beat = this.deps.readHeartbeat()
    const now = this.deps.now()
    if (beat !== this.lastBeat) {
      const silentFor = now - this.lastBeatAt
      const wasStalled = this.stalled
      this.stalled = false
      this.lastBeat = beat
      this.lastBeatAt = now
      if (wasStalled) {
        await this.inOrder(() =>
          this.deps.write('info', `Main thread answered again after ${seconds(silentFor)}`),
        )
      }
      return
    }
    if (this.stalled || now - this.lastBeatAt < this.deps.stallMs) return
    this.stalled = true
    const blockedFor = now - this.lastBeatAt
    const call = this.deps.readBlockingCall()
    const inCall = call
      ? ` inside ${call.label} (entered ${seconds(now - call.startedAt)} ago)`
      : ''
    const probe = this.deps.probeMainThread()
    await this.inOrder(async () =>
      this.deps.write(
        'warn',
        `Main thread blocked for ${seconds(blockedFor)}${inCall}. ${describe(await probe)}`,
      ),
    )
  }

  /**
   * Runs `writeLine` after every line queued before it. A line that throws rejects its own poll and
   * leaves the queue running.
   */
  private inOrder(writeLine: () => void | Promise<void>): Promise<void> {
    const line = this.written.then(writeLine)
    this.written = line.catch(() => undefined)
    return line
  }
}

function describe(probe: MainThreadProbe): string {
  switch (probe.kind) {
    case 'javascript':
      return `JavaScript stack: ${probe.frames.join(' < ')}`
    case 'native':
      return 'It did not answer the inspector, so it is inside native code.'
    case 'unavailable':
      return `No stack: ${probe.reason}`
  }
}
