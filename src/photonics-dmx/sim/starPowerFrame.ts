import { starPowerPercent, type CueData } from '../cues/types/cueTypes'

/**
 * Whether each player in the song has star power active, in player order. One flag per player, as
 * a YARG frame lists one entry per player, so the length is the song's player count.
 */
export type StarPowerPlayers =
  | readonly [boolean]
  | readonly [boolean, boolean]
  | readonly [boolean, boolean, boolean]
  | readonly [boolean, boolean, boolean, boolean]

/** Four players, none with star power. */
export const NO_STAR_POWER: StarPowerPlayers = [false, false, false, false]

/** The YARG frame fields for star power, as the packet parser derives them. */
export type StarPowerFields = Required<
  Pick<CueData, 'playerStarPower' | 'starPowerActiveCount' | 'starPowerMaxPercent'>
>

/** A full meter for each active player and an empty one for the rest, with the frame's totals. */
export function starPowerFields(players: StarPowerPlayers): StarPowerFields {
  const playerStarPower = players.map((isActive) => ({ amount: isActive ? 255 : 0, isActive }))
  return {
    playerStarPower,
    starPowerActiveCount: players.filter(Boolean).length,
    starPowerMaxPercent: Math.max(...playerStarPower.map((p) => starPowerPercent(p.amount))),
  }
}

/** `players` with `player`'s star power switched to `active`, in a song of `count` players. */
export function withPlayerStarPower(
  players: StarPowerPlayers,
  player: number,
  active: boolean,
  count: 1 | 2 | 3 | 4,
): StarPowerPlayers {
  const [one, two, three, four] = [1, 2, 3, 4].map((p) =>
    p === player ? active : (players[p - 1] ?? false),
  )
  if (count === 1) return [one]
  if (count === 2) return [one, two]
  if (count === 3) return [one, two, three]
  return [one, two, three, four]
}

/** Whether `value` holds one boolean for each of one to four players. */
export function isStarPowerPlayers(value: unknown): value is StarPowerPlayers {
  return (
    Array.isArray(value) &&
    value.length >= 1 &&
    value.length <= 4 &&
    value.every((flag) => typeof flag === 'boolean')
  )
}
