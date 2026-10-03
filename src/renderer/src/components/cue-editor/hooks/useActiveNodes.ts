import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { RENDERER_RECEIVE } from '../../../../../shared/ipcChannels'
import { addIpcListener, removeIpcListener } from '../../../utils/ipcHelpers'
import { watchNodeExecution } from '../../../ipcApi'
import type { NodeExecutionPayload } from '../../../../../shared/ipc/eventTypes'
import { createLogger } from '../../../../../shared/logger'

const log = createLogger('useActiveNodes')

const MIN_HIGHLIGHT_MS = 300

/**
 * Opens (`true`) or closes this window's watch. A refused or failed watch costs only the
 * highlighting, so it is logged.
 */
function setWatching(watching: boolean): void {
  watchNodeExecution(watching)
    .then((result) => {
      if (!result.success) log.warn('Node execution watch refused', result.error)
    })
    .catch((error: unknown) => log.error('Node execution watch failed', error))
}

/**
 * Tracks which nodes are currently executing for active-node highlighting.
 * Watches node execution while a graph is open, filters each batch by the current graph (cue or
 * effect id), and enforces a minimum highlight duration (`MIN_HIGHLIGHT_MS`) so fast logic nodes
 * stay visible.
 */
export function useActiveNodes(currentGraphId: string | null): Set<string> {
  const [activeNodeIds, setActiveNodeIds] = useState<Set<string>>(() => new Set())
  const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())
  const rafRef = useRef<number | null>(null)
  const pendingRef = useRef<Map<string, 'activated' | 'deactivated'>>(new Map())
  const graphIdRef = useRef(currentGraphId)

  const flushPending = useCallback(() => {
    rafRef.current = null
    const pending = pendingRef.current
    if (pending.size === 0) return
    pendingRef.current = new Map()
    setActiveNodeIds((prev) => {
      const next = new Set(prev)
      for (const [nodeId, type] of pending) {
        if (type === 'activated') {
          next.add(nodeId)
        } else {
          next.delete(nodeId)
        }
      }
      return next
    })
  }, [])

  const handleNodeVisit = useCallback(
    (payload: NodeExecutionPayload) => {
      if (payload.cueId !== graphIdRef.current) return

      const { type, nodeId } = payload

      if (type === 'activated') {
        const existing = timersRef.current.get(nodeId)
        if (existing) {
          clearTimeout(existing)
          timersRef.current.delete(nodeId)
        }
        pendingRef.current.set(nodeId, 'activated')
        if (!rafRef.current) {
          rafRef.current = requestAnimationFrame(flushPending)
        }
      } else {
        const timer = setTimeout(() => {
          timersRef.current.delete(nodeId)
          pendingRef.current.set(nodeId, 'deactivated')
          if (!rafRef.current) {
            rafRef.current = requestAnimationFrame(flushPending)
          }
        }, MIN_HIGHLIGHT_MS)
        timersRef.current.set(nodeId, timer)
      }
    },
    [flushPending],
  )

  const handleNodeExecution = useCallback(
    (batch: NodeExecutionPayload[]) => {
      for (const payload of batch) handleNodeVisit(payload)
    },
    [handleNodeVisit],
  )

  const watching = currentGraphId !== null
  useEffect(() => {
    if (!watching) return undefined
    setWatching(true)
    return () => setWatching(false)
  }, [watching])

  useEffect(() => {
    addIpcListener(RENDERER_RECEIVE.NODE_EXECUTION, handleNodeExecution)
    return () => removeIpcListener(RENDERER_RECEIVE.NODE_EXECUTION, handleNodeExecution)
  }, [handleNodeExecution])

  // A graph opened, switched to or closed starts with nothing lit, and the timers and queued
  // changes of the one before it go. This runs as the change commits, so every node reported from
  // then on is checked against the new graph.
  useLayoutEffect(() => {
    graphIdRef.current = currentGraphId
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reset when the graph changes
    setActiveNodeIds((prev) => (prev.size === 0 ? prev : new Set()))
    for (const t of timersRef.current.values()) clearTimeout(t)
    timersRef.current.clear()
    pendingRef.current.clear()
  }, [currentGraphId])

  useEffect(() => {
    // Clear pending highlight timers and the queued animation frame on unmount so their
    // callbacks do not run setState after the component is gone.
    const timers = timersRef.current
    const raf = rafRef
    return () => {
      for (const t of timers.values()) clearTimeout(t)
      timers.clear()
      if (raf.current !== null) {
        cancelAnimationFrame(raf.current)
        raf.current = null
      }
    }
  }, [])

  return activeNodeIds
}
