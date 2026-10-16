import { useEffect, useState } from 'react'
import { registerIpcListener } from '../utils/ipcHelpers'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import type { DmxValuesPayload } from '../../../shared/ipcTypes'

/**
 * The accessory channels the publisher last sent, coalesced to one update per animation frame.
 * Empty while the console holds the wire, since console frames carry no accessories.
 */
export function useAccessoryDmxValues(): Record<number, number> {
  const [values, setValues] = useState<Record<number, number>>({})

  useEffect(() => {
    let rafId: number | null = null
    let latest: DmxValuesPayload | null = null
    const flush = (): void => {
      rafId = null
      if (latest === null) return
      const payload = latest
      latest = null
      setValues(payload.kind === 'rigs' ? payload.accessories ?? {} : {})
    }
    const unregister = registerIpcListener(RENDERER_RECEIVE.DMX_VALUES, (payload) => {
      latest = payload
      if (rafId === null) rafId = window.requestAnimationFrame(flush)
    })
    return () => {
      unregister()
      if (rafId !== null) window.cancelAnimationFrame(rafId)
    }
  }, [])

  return values
}
