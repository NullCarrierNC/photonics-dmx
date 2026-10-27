import {
  STAR_POWER_PLAYERS,
  starPowerPercent,
  type CueData,
  type StarPowerPlayer,
} from '../cues/types/cueTypes'

/** One boolean for each entry of the tuple `T`. */
type FlagPer<T extends readonly unknown[]> = { -readonly [K in keyof T]: boolean }

/** `T` and every shorter tuple that keeps its first entry. */
type Leading<T extends readonly unknown[]> = T extends readonly [...infer Head, unknown]
  ? T | Leading<Head>
  : never

/**
 * Whether each player in the song has star power active, in player order. One flag per player, as
 * a YARG frame lists one entry per player, so the length is the song's player count.
 */
export type StarPowerPlayers = Readonly<Leading<FlagPer<typeof STAR_POWER_PLAYERS>>>

/** Four players, none with star power. */
export const NO_STAR_POWER: StarPowerPlayers = [false, false, false, false]

/** The first `count` players, each with star power as `isActive` gives it. */
export function starPowerPlayers(
  count: StarPowerPlayer,
  isActive: (player: StarPowerPlayer) => boolean,
): StarPowerPlayers {
  const [one, two, three, four] = STAR_POWER_PLAYERS.map(isActive)
  if (count === 1) return [one]
  if (count === 2) return [one, two]
  if (count === 3) return [one, two, three]
  return [one, two, three, four]
}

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
  player: StarPowerPlayer,
  active: boolean,
  count: StarPowerPlayer,
): StarPowerPlayers {
  return starPowerPlayers(count, (p) => (p === player ? active : (players[p - 1] ?? false)))
}

/** Whether `value` holds one boolean for each of one to four players. */
export function isStarPowerPlayers(value: unknown): value is StarPowerPlayers {
  return (
    Array.isArray(value) &&
    value.length >= 1 &&
    value.length <= STAR_POWER_PLAYERS.length &&
    value.every((flag) => typeof flag === 'boolean')
  )
}
