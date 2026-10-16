import React from 'react'
import type { AccessoryConflict } from './accessoryChannelConflicts'

/** Each shared channel on its own line, critical ones in red. */
export function AccessoryConflictList({
  conflicts,
}: {
  conflicts: readonly AccessoryConflict[]
}): React.JSX.Element | null {
  if (conflicts.length === 0) return null
  return (
    <ul className="space-y-1 text-xs" aria-label="Channel conflicts">
      {conflicts.map((conflict, i) => (
        <li
          key={i}
          className={
            conflict.level === 'critical'
              ? 'text-red-600 dark:text-red-400 font-semibold'
              : 'text-amber-700 dark:text-amber-400'
          }>
          {conflict.level === 'critical'
            ? `Channel ${conflict.channel} is also used by ${conflict.with}.`
            : `Channel ${conflict.channel} is also used by ${conflict.with}, which is not active.`}
        </li>
      ))}
    </ul>
  )
}
