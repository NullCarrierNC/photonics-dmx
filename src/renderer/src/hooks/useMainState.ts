import { useCallback, useEffect, useRef, useState } from 'react'
import { registerIpcListener } from '../utils/ipcHelpers'
import { useLatestGenerationGate } from './useLatestGenerationGate'
import type { IpcEventChannel, IpcEventMap } from '../../../shared/ipcTypes'

/** An announcement that carries main's state, and how a mirror takes it. */
export interface MainStatePush {
  listen: (taken: (take: () => void) => void) => () => void
}

/** The push main sends on `channel`, whose payload `take` applies. */
export function onPush<C extends IpcEventChannel>(
  channel: C,
  take: (payload: IpcEventMap[C]) => void,
): MainStatePush {
  return {
    listen: (taken) => registerIpcListener(channel, (payload) => taken(() => take(payload))),
  }
}

/** Where a mirror of main's state reads from and what it follows, taken once on mount. */
export interface MainStateSource<T> {
  read: () => Promise<T>
  /** Takes a read's answer while no newer read or push has landed. */
  apply: (value: T) => void
  /** Takes a failed read, and whether it was still the newest. */
  failed: (error: unknown, newest: boolean) => void
  pushes?: readonly MainStatePush[]
  /** Notices after which main is read again. */
  rereadOn?: readonly IpcEventChannel[]
}

/**
 * Mirrors a piece of main's state: reads it on mount and on each `rereadOn` notice, and takes each
 * push as it arrives. A push or a later read wins over a read still under way, and unmounting
 * drops every answer still to come. Returns a read to run on demand.
 */
export function useMainState<T>(source: MainStateSource<T>): () => void {
  const [mounted] = useState(source)
  const { nextGeneration, isCurrentGeneration } = useLatestGenerationGate()
  const readNow = useRef<() => void>(() => {})

  useEffect(() => {
    const read = (): void => {
      const token = nextGeneration()
      mounted.read().then(
        (value) => {
          if (isCurrentGeneration(token)) mounted.apply(value)
        },
        (error: unknown) => mounted.failed(error, isCurrentGeneration(token)),
      )
    }
    const taken = (take: () => void): void => {
      nextGeneration()
      take()
    }
    const stops = [
      ...(mounted.pushes ?? []).map((push) => push.listen(taken)),
      ...(mounted.rereadOn ?? []).map((channel) => registerIpcListener(channel, read)),
    ]
    readNow.current = read
    read()
    return () => {
      nextGeneration()
      readNow.current = () => {}
      for (const stop of stops) stop()
    }
  }, [mounted, nextGeneration, isCurrentGeneration])

  return useCallback(() => readNow.current(), [])
}
