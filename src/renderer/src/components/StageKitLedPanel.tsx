import React, { useCallback, useRef, useState } from 'react'
import { setRb3SimLedState } from '../ipcApi'
import { createLogger } from '../../../shared/logger'

const log = createLogger('StageKitLedPanel')

/**
 * Drives the simulated RB3 StageKit LED state for cue simulation: one toggle row per colour bank
 * (red/green/blue/yellow x 8 LEDs) plus fog and an all-off. Each change pushes the four 8-bit bank
 * masks to the running RB3 test effect, so the always-active RB3 mirror cue (and any led-N-event
 * cue) renders exactly what the live StageKit stream would produce.
 */

type Bank = 'red' | 'green' | 'blue' | 'yellow'

const BANKS: { key: Bank; label: string; on: string; off: string }[] = [
  {
    key: 'red',
    label: 'Red',
    on: 'bg-red-500 border-red-600 text-white',
    off: 'border-red-400 text-red-500',
  },
  {
    key: 'green',
    label: 'Green',
    on: 'bg-green-500 border-green-600 text-white',
    off: 'border-green-400 text-green-600',
  },
  {
    key: 'blue',
    label: 'Blue',
    on: 'bg-blue-500 border-blue-600 text-white',
    off: 'border-blue-400 text-blue-500',
  },
  {
    key: 'yellow',
    label: 'Yellow',
    on: 'bg-yellow-400 border-yellow-500 text-black',
    off: 'border-yellow-500 text-yellow-600',
  },
]

const EMPTY: Record<Bank, number> = { red: 0, green: 0, blue: 0, yellow: 0 }

type LedState = { masks: Record<Bank, number>; fog: boolean }

const DARK: LedState = { masks: EMPTY, fog: false }

interface StageKitLedPanelProps {
  disabled?: boolean
}

const StageKitLedPanel: React.FC<StageKitLedPanelProps> = ({ disabled = false }) => {
  const [shown, setShown] = useState<LedState>(DARK)
  // The last state main took, which a refused push falls back to.
  const taken = useRef<LedState>(DARK)
  const { masks, fog } = shown

  const push = useCallback((next: LedState) => {
    setShown(next)
    // A push answered after a newer one was shown leaves the newer one alone.
    const refused = (): void => setShown((current) => (current === next ? taken.current : current))
    setRb3SimLedState({ ...next.masks, fog: next.fog }).then(
      (result) => {
        if (result.success) taken.current = next
        else refused()
      },
      (error) => {
        log.error('Failed to push the simulated LED state', error)
        refused()
      },
    )
  }, [])

  const toggleLed = useCallback(
    (bank: Bank, index: number) => {
      push({ masks: { ...masks, [bank]: masks[bank] ^ (1 << index) }, fog })
    },
    [masks, fog, push],
  )

  const toggleFog = useCallback(() => push({ masks, fog: !fog }), [masks, fog, push])

  const allOff = useCallback(() => push(DARK), [push])

  return (
    <div className="mb-4 p-3 rounded-sm border border-gray-300 dark:border-gray-600">
      <div className="flex items-center justify-between mb-2">
        <span className="text-sm font-medium">StageKit LEDs</span>
        <div className="flex gap-2">
          <button
            className={`text-xs rounded-sm border px-2 py-1 disabled:opacity-50 ${fog ? 'bg-gray-500 border-gray-600 text-white' : 'border-gray-400'}`}
            disabled={disabled}
            onClick={toggleFog}>
            Fog
          </button>
          <button
            className="text-xs rounded-sm border border-gray-400 px-2 py-1 disabled:opacity-50"
            disabled={disabled}
            onClick={allOff}>
            All off
          </button>
        </div>
      </div>
      <div className="space-y-1">
        {BANKS.map((bank) => (
          <div key={bank.key} className="flex items-center gap-1">
            <span className="w-14 text-xs">{bank.label}</span>
            {Array.from({ length: 8 }, (_, i) => {
              const lit = (masks[bank.key] & (1 << i)) !== 0
              return (
                <button
                  key={i}
                  aria-label={`${bank.label} LED ${i + 1}`}
                  aria-pressed={lit}
                  className={`h-6 w-6 rounded-sm border text-[10px] disabled:opacity-50 ${lit ? bank.on : bank.off}`}
                  disabled={disabled}
                  onClick={() => toggleLed(bank.key, i)}>
                  {i + 1}
                </button>
              )
            })}
          </div>
        ))}
      </div>
    </div>
  )
}

export default StageKitLedPanel
