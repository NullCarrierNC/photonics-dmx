/** YARG per-player star power reads. */
import type { CueData } from './cueData'

/** A star power meter byte, 0-255, as a whole percentage. */
export function starPowerPercent(amount: number): number {
  return Math.round((amount / 255) * 100)
}

/** Whether any player has star power active in the frame. */
export function isStarPowerActive(frame: Partial<CueData> | undefined): boolean {
  return (frame?.starPowerActiveCount ?? 0) > 0
}

/** Whether player `index` (0-based) has star power active in the frame. An absent player is not. */
export function isPlayerStarPowerActive(
  frame: Partial<CueData> | undefined,
  index: number,
): boolean {
  return frame?.playerStarPower?.[index]?.isActive === true
}

/**
 * The players star power is read for, in datagram order. A YARG frame keeps these players' entries
 * and drops any after them, and every per-player event, property and toggle names one of them.
 */
export const STAR_POWER_PLAYERS = [1, 2, 3, 4] as const

/** One player star power is read for. */
export type StarPowerPlayer = (typeof STAR_POWER_PLAYERS)[number]

/** Whether `value` is one of the players star power is read for. */
export function isStarPowerPlayer(value: unknown): value is StarPowerPlayer {
  return STAR_POWER_PLAYERS.some((player) => player === value)
}

/** A per-player star power edge, as the song event a cue graph or an action wait names it. */
export type StarPowerEvent = `star-power-${StarPowerPlayer}-${'on' | 'off'}`

/** One player's star power going on or off. */
interface StarPowerEdge {
  player: StarPowerPlayer
  on: boolean
}

function starPowerEvent({ player, on }: StarPowerEdge): StarPowerEvent {
  return `star-power-${player}-${on ? 'on' : 'off'}`
}

/** Every player's on edge, then every player's off edge. */
const STAR_POWER_EDGES: readonly StarPowerEdge[] = [true, false].flatMap((on) =>
  STAR_POWER_PLAYERS.map((player) => ({ player, on })),
)

/** Every per-player star power song event, each player's on edge first, then each off edge. */
export const STAR_POWER_EVENTS: readonly StarPowerEvent[] = STAR_POWER_EDGES.map(starPowerEvent)

const EDGE_BY_EVENT = new Map(
  STAR_POWER_EDGES.map((edge): [string, StarPowerEdge] => [starPowerEvent(edge), edge]),
)

/** The player and direction a star power song event names, or undefined for any other event. */
export function parseStarPowerEvent(eventType: string): StarPowerEdge | undefined {
  return EDGE_BY_EVENT.get(eventType)
}

/** A cue data property reading one player's star power meter, or its active flag. */
type PlayerStarPowerProperty =
  | `player-${StarPowerPlayer}-star-power`
  | `player-${StarPowerPlayer}-star-power-active`

/** One player's star power as a cue data property reads it: the active flag, or the meter. */
interface PlayerStarPowerRead {
  player: StarPowerPlayer
  active: boolean
}

/** The cue data property id for `read`. */
export function playerStarPowerProperty({
  player,
  active,
}: PlayerStarPowerRead): PlayerStarPowerProperty {
  return active ? `player-${player}-star-power-active` : `player-${player}-star-power`
}

/** Every player's meter read, then every player's active flag read. */
export const PLAYER_STAR_POWER_READS: readonly PlayerStarPowerRead[] = [false, true].flatMap(
  (active) => STAR_POWER_PLAYERS.map((player) => ({ player, active })),
)

/** Every per-player star power cue data property, in {@link PLAYER_STAR_POWER_READS} order. */
export const PLAYER_STAR_POWER_PROPERTIES: readonly PlayerStarPowerProperty[] =
  PLAYER_STAR_POWER_READS.map(playerStarPowerProperty)

const READ_BY_PROPERTY = new Map(
  PLAYER_STAR_POWER_READS.map((read): [string, PlayerStarPowerRead] => [
    playerStarPowerProperty(read),
    read,
  ]),
)

/** The player read a cue data property names, or undefined for any other property. */
export function parsePlayerStarPowerProperty(property: string): PlayerStarPowerRead | undefined {
  return READ_BY_PROPERTY.get(property)
}

/**
 * The star power edges from `previous` to `current`, one per player whose active flag changed, in
 * player order. A player absent from either frame counts as inactive there.
 */
export function starPowerEdges(
  previous: Partial<CueData> | undefined,
  current: Partial<CueData> | undefined,
): StarPowerEvent[] {
  const edges: StarPowerEvent[] = []
  for (const player of STAR_POWER_PLAYERS) {
    const was = isPlayerStarPowerActive(previous, player - 1)
    const now = isPlayerStarPowerActive(current, player - 1)
    if (now !== was) edges.push(starPowerEvent({ player, on: now }))
  }
  return edges
}

/** Whether two frames have the same players, with star power active for the same ones. */
export function starPowerActiveEqual(
  a: Partial<CueData> | undefined,
  b: Partial<CueData> | undefined,
): boolean {
  const x = a?.playerStarPower ?? []
  const y = b?.playerStarPower ?? []
  return x.length === y.length && x.every((player, i) => player.isActive === y[i].isActive)
}
