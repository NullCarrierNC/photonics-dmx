import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useAtomValue } from 'jotai'
import { blackoutKeyTrigger, type DmxAccessory } from '../../../../photonics-dmx/types/accessories'
import { monotonicNowMs } from '../../../../shared/time'
import { blackoutShortcutOf } from '../../../../shared/blackoutShortcut'
import { lightingPrefsAtom } from '../../atoms'
import type { WireSenderId } from '../../../../photonics-dmx/types'
import { WIRE_SENDER_LABELS } from '../ActiveRigsSettings'
import type { ReceivedAccessoryState } from '../../state/accessories'
import { keyBindingLabel, triggerSummary } from './accessoryDisplay'
import { worstConflictLevel, type AccessoryConflict } from './accessoryChannelConflicts'
import { AccessoryConflictList } from './AccessoryConflictList'
import {
  routedNowhere,
  routedNowhereNote,
  routesTo,
  routingShown,
  useEnabledWireOutputs,
} from './accessoryRouting'

/** Seconds left in a burst or cooldown, ticking down from when the state arrived. */
function useSecondsLeft(state: ReceivedAccessoryState | undefined): number | null {
  const [now, setNow] = useState(() => monotonicNowMs())
  const active = state !== undefined && state.phase !== 'idle'
  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => setNow(monotonicNowMs()), 250)
    return () => clearInterval(timer)
  }, [active])
  if (!active) return null
  const left = state.remainingMs - (now - state.receivedAt)
  return Math.max(0, Math.ceil(left / 100) / 10)
}

function StateBadge({ state }: { state: ReceivedAccessoryState | undefined }): React.JSX.Element {
  const left = useSecondsLeft(state)
  if (state?.phase === 'firing') {
    return (
      <span className="text-xs font-semibold text-green-700 dark:text-green-400">
        Firing {left !== null ? `${left.toFixed(1)}s` : ''}
      </span>
    )
  }
  if (state?.phase === 'cooldown') {
    return (
      <span className="text-xs text-amber-700 dark:text-amber-400">
        Cooling down {left !== null ? `${left.toFixed(1)}s` : ''}
      </span>
    )
  }
  return <span className="text-xs text-gray-500 dark:text-gray-400">Idle</span>
}

type TestEdge = 'down' | 'up'

/** Sends `edge` when it changes whether the button is held, so each press and release goes once. */
function sendTestEdge(
  held: { current: boolean },
  onTest: { current: (edge: TestEdge) => void },
  edge: TestEdge,
): void {
  const down = edge === 'down'
  if (held.current === down) return
  held.current = down
  onTest.current(edge)
}

/** Whether a key presses the focused button, as a click would. */
function isPressKey(event: React.KeyboardEvent): boolean {
  return event.key === ' ' || event.key === 'Enter'
}

/**
 * The Test button, which fires the accessory while it is held with the pointer, Space or Enter. The
 * pointer leaving it, the button losing focus or being disabled, the window losing focus and the
 * card going away all release it.
 */
function HoldToTestButton({
  disabled,
  onTest,
}: {
  disabled: boolean
  onTest: (edge: TestEdge) => void
}): React.JSX.Element {
  const held = useRef(false)
  const latestOnTest = useRef(onTest)
  useLayoutEffect(() => {
    latestOnTest.current = onTest
  })

  useEffect(() => {
    if (disabled) sendTestEdge(held, latestOnTest, 'up')
  }, [disabled])

  useEffect(() => {
    const release = (): void => sendTestEdge(held, latestOnTest, 'up')
    window.addEventListener('blur', release)
    return () => {
      window.removeEventListener('blur', release)
      release()
    }
  }, [])

  const release = (): void => sendTestEdge(held, latestOnTest, 'up')

  return (
    <button
      type="button"
      disabled={disabled}
      onPointerDown={(event) => {
        if (event.button === 0) sendTestEdge(held, latestOnTest, 'down')
      }}
      onPointerUp={release}
      onPointerLeave={release}
      onPointerCancel={release}
      onKeyDown={(event) => {
        if (!isPressKey(event)) return
        event.preventDefault()
        if (!event.repeat) sendTestEdge(held, latestOnTest, 'down')
      }}
      onKeyUp={(event) => {
        if (!isPressKey(event)) return
        event.preventDefault()
        release()
      }}
      onBlur={release}
      className="px-3 py-1 text-xs rounded-sm bg-blue-500 text-white hover:bg-blue-600 disabled:opacity-50 select-none touch-none">
      Hold to test
    </button>
  )
}

/**
 * The enabled adapters the accessory publishes to, switched straight from the card. The last
 * routed adapter stays ticked. With one adapter enabled there is nothing to choose. The card says
 * how to route an accessory that reaches none of the enabled adapters.
 */
function AdapterRouting({
  accessory,
  busy,
  onToggleOutput,
}: {
  accessory: DmxAccessory
  busy: boolean
  onToggleOutput: (id: WireSenderId) => void
}): React.JSX.Element | null {
  const outputs = useEnabledWireOutputs()
  const routed = outputs.filter((id) => routesTo(accessory, id))
  const note = routedNowhere(accessory, outputs) ? (
    <p role="note" className="text-xs text-amber-700 dark:text-amber-400">
      {routedNowhereNote(outputs)}
    </p>
  ) : null
  if (!routingShown(outputs)) return note
  return (
    <>
      <div
        role="group"
        aria-labelledby={`accessory-${accessory.id}-adapters`}
        className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        <span
          id={`accessory-${accessory.id}-adapters`}
          className="text-gray-600 dark:text-gray-400">
          DMX Adapters
        </span>
        {outputs.map((id) => {
          const checked = routed.includes(id)
          const last = checked && routed.length === 1
          return (
            <label
              key={id}
              className="flex items-center gap-1"
              title={last ? 'An accessory needs at least one DMX adapter.' : undefined}>
              <input
                type="checkbox"
                checked={checked}
                disabled={busy || last}
                onChange={() => onToggleOutput(id)}
              />
              {WIRE_SENDER_LABELS[id]}
            </label>
          )
        })}
      </div>
      {note}
    </>
  )
}

interface AccessoryCardProps {
  accessory: DmxAccessory
  state: ReceivedAccessoryState | undefined
  conflicts: readonly AccessoryConflict[]
  busy: boolean
  onToggleEnabled: (enabled: boolean) => void
  onToggleOutput: (id: WireSenderId) => void
  onTest: (edge: TestEdge) => void
  onEdit: () => void
}

/** One accessory: what it drives, what fires it, and whether it is firing now. */
const AccessoryCard: React.FC<AccessoryCardProps> = ({
  accessory,
  state,
  conflicts,
  busy,
  onToggleEnabled,
  onToggleOutput,
  onTest,
  onEdit,
}) => {
  const level = worstConflictLevel(conflicts)
  const onBlackoutKey = blackoutKeyTrigger(
    accessory,
    blackoutShortcutOf(useAtomValue(lightingPrefsAtom)),
  )
  const border =
    level === 'critical'
      ? 'border-red-500'
      : level === 'warning'
        ? 'border-amber-500'
        : 'border-transparent'

  // A disabled card fades its details only. The controls that still work stay at full strength.
  const faded = accessory.enabled ? '' : 'opacity-60'

  return (
    <div
      data-testid={`accessory-${accessory.id}`}
      className={`flex flex-col gap-2 p-4 rounded-lg shadow-sm border-2 ${border} bg-gray-300 dark:bg-[#303548] text-gray-800 dark:text-gray-200`}>
      <div className="flex items-center gap-2">
        <span className={`text-lg font-semibold grow truncate ${faded}`}>{accessory.name}</span>
        <label className="flex items-center gap-1 text-xs">
          <input
            type="checkbox"
            checked={accessory.enabled}
            disabled={busy}
            onChange={(event) => onToggleEnabled(event.target.checked)}
          />
          Enabled
        </label>
      </div>

      <ul className={`text-sm space-y-0.5 ${faded}`}>
        {accessory.type === 'triggered'
          ? accessory.channels.map(({ channel, onValue, offValue }) => (
              <li key={channel} className="flex justify-between">
                <span>Channel {channel}</span>
                <span>
                  on {onValue}, off {offValue}
                </span>
              </li>
            ))
          : accessory.channels.map(({ channel, value }) => (
              <li key={channel} className="flex justify-between">
                <span>Channel {channel}</span>
                <span>{value}</span>
              </li>
            ))}
      </ul>

      <div className={`text-xs text-gray-600 dark:text-gray-400 ${faded}`}>
        {accessory.type === 'triggered'
          ? `${triggerSummary(accessory.triggers)}, up to ${accessory.maxDurationMs / 1000}s`
          : 'Fixed value, held whenever output runs'}
      </div>

      <AdapterRouting accessory={accessory} busy={busy} onToggleOutput={onToggleOutput} />

      {onBlackoutKey && (
        <p role="note" className="text-xs text-red-700 dark:text-red-400">
          {keyBindingLabel(onBlackoutKey.binding)} is the blackout key, so this accessory stays off
          until it has another key.
        </p>
      )}

      <AccessoryConflictList conflicts={conflicts} />

      <div className="flex items-center justify-between gap-2 pt-1">
        {!accessory.enabled ? (
          <span className="text-xs text-gray-500">Disabled</span>
        ) : accessory.type === 'fixed' ? (
          <span className="text-xs text-gray-600 dark:text-gray-400">Always on</span>
        ) : (
          <StateBadge state={state} />
        )}
        <div className="flex gap-2">
          {accessory.type === 'triggered' && (
            <HoldToTestButton disabled={!accessory.enabled || busy} onTest={onTest} />
          )}
          <button
            type="button"
            onClick={onEdit}
            className="px-3 py-1 text-xs rounded-sm border border-gray-500 hover:bg-gray-200 dark:hover:bg-gray-700">
            Edit
          </button>
        </div>
      </div>
    </div>
  )
}

export default AccessoryCard
