import React, { useCallback, useState } from 'react'
import { createLogger } from '../../../../shared/logger'
import {
  STAR_POWER_PLAYERS,
  isStarPowerPlayer,
  type StarPowerPlayer,
} from '../../../../photonics-dmx/cues/types/cueTypes'

const log = createLogger('CueSimulationStarPower')

type ActivePlayers = Record<StarPowerPlayer, boolean>

const ALL_OFF: ActivePlayers = { 1: false, 2: false, 3: false, 4: false }

interface StarPowerToggles {
  active: ActivePlayers
  toggle: (player: StarPowerPlayer) => void
  /** How many players are in the song. */
  players: StarPowerPlayer
  /** Sets the song's player count, taken only while no player has star power. */
  setPlayers: (players: StarPowerPlayer) => void
}

/**
 * The state behind the star power toggles: each player's switch shows at once, and a switch main
 * refuses is put back. Every switch carries the song's player count. Every player shows off again
 * whenever `resetKey` changes.
 */
export function useStarPowerToggles(
  onSwitch: (
    player: StarPowerPlayer,
    active: boolean,
    players: StarPowerPlayer,
  ) => Promise<boolean>,
  resetKey: string,
): StarPowerToggles {
  const [active, setActive] = useState<ActivePlayers>(ALL_OFF)
  const [players, setPlayerCount] = useState<StarPowerPlayer>(4)
  const [shownFor, setShownFor] = useState(resetKey)
  if (shownFor !== resetKey) {
    setShownFor(resetKey)
    setActive(ALL_OFF)
  }

  const toggle = useCallback(
    (player: StarPowerPlayer) => {
      const next = !active[player]
      setActive((shown) => ({ ...shown, [player]: next }))
      // A refusal answered after a newer switch of the same player leaves the newer one alone.
      const refused = (): void =>
        setActive((shown) => (shown[player] === next ? { ...shown, [player]: !next } : shown))
      onSwitch(player, next, players).then(
        (taken) => {
          if (!taken) refused()
        },
        (error: unknown) => {
          log.error(`Failed to switch player ${player}'s star power`, error)
          refused()
        },
      )
    },
    [active, onSwitch, players],
  )

  const setPlayers = useCallback(
    (count: StarPowerPlayer) => {
      if (!STAR_POWER_PLAYERS.some((player) => active[player])) setPlayerCount(count)
    },
    [active],
  )

  return { active, toggle, players, setPlayers }
}

interface CueSimulationStarPowerProps {
  active: ActivePlayers
  onToggle: (player: StarPowerPlayer) => void
  players: StarPowerPlayer
  onPlayersChange: (players: StarPowerPlayer) => void
  disabled: boolean
}

const PLAYER_BUTTON_CLASS =
  'px-3 py-1 text-xs rounded-sm hover:opacity-80 disabled:opacity-50 disabled:cursor-not-allowed'

function playerClass(active: boolean): string {
  return `${PLAYER_BUTTON_CLASS} ${
    active
      ? 'bg-sky-500 text-white'
      : 'bg-gray-200 dark:bg-gray-600 text-gray-800 dark:text-gray-200'
  }`
}

/**
 * The song's player count and one star power toggle per player, laid out like the instrument note
 * buttons beside them. The count holds while any player has star power, and a player past it has
 * no toggle to press.
 */
export const CueSimulationStarPower: React.FC<CueSimulationStarPowerProps> = ({
  active,
  onToggle,
  players,
  onPlayersChange,
  disabled,
}) => (
  <>
    <div>
      <label
        htmlFor="cue-sim-star-power-players"
        className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
        Players
      </label>
      <select
        id="cue-sim-star-power-players"
        value={players}
        onChange={(e) => {
          const count = Number(e.target.value)
          if (isStarPowerPlayer(count)) onPlayersChange(count)
        }}
        className="p-2 border rounded-sm dark:bg-gray-700 dark:text-gray-200"
        style={{ width: '80px' }}
        disabled={disabled || STAR_POWER_PLAYERS.some((player) => active[player])}>
        {STAR_POWER_PLAYERS.map((count) => (
          <option key={count} value={count}>
            {count}
          </option>
        ))}
      </select>
    </div>
    <div>
      <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
        Star Power
      </label>
      <div className="flex flex-wrap gap-2">
        {STAR_POWER_PLAYERS.map((player) => (
          <button
            key={player}
            type="button"
            aria-label={`Player ${player} star power`}
            aria-pressed={active[player]}
            className={playerClass(active[player])}
            disabled={disabled || player > players}
            onClick={() => onToggle(player)}>
            P{player}
          </button>
        ))}
      </div>
    </div>
  </>
)

export default CueSimulationStarPower
