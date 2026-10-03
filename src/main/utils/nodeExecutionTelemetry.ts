/**
 * Node execution messages for the cue editor's live highlighting. They are collected only while a
 * window watches or the node-cue debug switch is on, and go out as one batch per frame.
 */
import type { NodeExecutionPayload } from '../../shared/ipc/eventTypes'

/** How long visits collect before they go out as one batch. */
export const NODE_EXECUTION_FLUSH_MS = 33

/** What a node did within one batch: whether it lit at all, and whether it ended the batch dark. */
interface NodeVisits {
  cueId: string
  nodeId: string
  activated: boolean
  last: NodeExecutionPayload['type']
  timestamp: number
}

export class NodeExecutionTelemetry {
  /** Open watches per window, by web contents id. */
  private readonly watches = new Map<number, number>()
  private debugEnabled = false
  private readonly pending = new Map<string, NodeVisits>()
  private flushTimer: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly send: (batch: NodeExecutionPayload[]) => void) {}

  /** Whether anything wants node execution messages right now. */
  public isWanted(): boolean {
    return this.debugEnabled || this.watches.size > 0
  }

  /** Open (`true`) or close one watch for a window. */
  public watch(windowId: number, watching: boolean): void {
    const count = (this.watches.get(windowId) ?? 0) + (watching ? 1 : -1)
    if (count > 0) this.watches.set(windowId, count)
    else this.watches.delete(windowId)
    this.dropPendingIfUnwanted()
  }

  /** Close every watch a window holds, as when it goes away. */
  public forget(windowId: number): void {
    this.watches.delete(windowId)
    this.dropPendingIfUnwanted()
  }

  public setDebugEnabled(enabled: boolean): void {
    this.debugEnabled = enabled
    this.dropPendingIfUnwanted()
  }

  public record(visit: NodeExecutionPayload): void {
    if (!this.isWanted()) return
    const key = `${visit.cueId}\u0000${visit.nodeId}`
    const visits = this.pending.get(key)
    if (visits) {
      visits.activated ||= visit.type === 'activated'
      visits.last = visit.type
      visits.timestamp = visit.timestamp
    } else {
      this.pending.set(key, {
        cueId: visit.cueId,
        nodeId: visit.nodeId,
        activated: visit.type === 'activated',
        last: visit.type,
        timestamp: visit.timestamp,
      })
    }
    this.flushTimer ??= setTimeout(() => this.flush(), NODE_EXECUTION_FLUSH_MS)
  }

  private clearPending(): void {
    this.pending.clear()
    if (this.flushTimer !== null) clearTimeout(this.flushTimer)
    this.flushTimer = null
  }

  /**
   * Each node that lit during the batch reports `activated`, and each that ended it dark reports
   * `deactivated` after that, so a node that lit and went dark within one batch still shows.
   */
  private flush(): void {
    this.flushTimer = null
    const batch: NodeExecutionPayload[] = []
    for (const { cueId, nodeId, activated, last, timestamp } of this.pending.values()) {
      if (activated) batch.push({ type: 'activated', cueId, nodeId, timestamp })
      if (last === 'deactivated') batch.push({ type: 'deactivated', cueId, nodeId, timestamp })
    }
    this.pending.clear()
    if (batch.length > 0 && this.isWanted()) this.send(batch)
  }

  private dropPendingIfUnwanted(): void {
    if (!this.isWanted()) this.clearPending()
  }
}
