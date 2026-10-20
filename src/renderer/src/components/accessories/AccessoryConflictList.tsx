import React from 'react'
import type { AccessoryConflict } from './accessoryChannelConflicts'

type Conflicts = { conflicts: readonly AccessoryConflict[] }

/** Each shared channel on its own line, critical ones in red. */
function ConflictList({
  conflicts,
  describe,
}: Conflicts & { describe: (conflict: AccessoryConflict) => string }): React.JSX.Element | null {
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
          {describe(conflict)}
        </li>
      ))}
    </ul>
  )
}

/** The rigs and other accessories sharing an accessory's channels. */
export function AccessoryConflictList({ conflicts }: Conflicts): React.JSX.Element | null {
  return (
    <ConflictList
      conflicts={conflicts}
      describe={({ channel, level, with: other }) =>
        level === 'critical'
          ? `Channel ${channel} is also used by ${other}.`
          : `Channel ${channel} is also used by ${other}, which is not active.`
      }
    />
  )
}

/** The accessories sharing a rig's channels. */
export function RigAccessoryConflictList({ conflicts }: Conflicts): React.JSX.Element | null {
  return (
    <ConflictList
      conflicts={conflicts}
      describe={({ channel, level, with: accessory }) =>
        level === 'critical'
          ? `Channel ${channel} is also used by the accessory ${accessory}.`
          : `Channel ${channel} is also used by the accessory ${accessory}, once this rig is active.`
      }
    />
  )
}
