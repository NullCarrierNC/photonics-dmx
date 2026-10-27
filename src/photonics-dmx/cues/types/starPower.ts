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

/** The players a star power song event names, 1 to 4. */
const STAR_POWER_EVENT_PLAYERS = [1, 2, 3, 4] as const

/** A per-player star power edge, as the song event a cue graph or an action wait names it. */
export type StarPowerEvent =
  `star-power-${(typeof STAR_POWER_EVENT_PLAYERS)[number]}-${'on' | 'off'}`

/**
 * The star power edges from `previous` to `current`, one per player whose active flag changed, in
 * player order. A player absent from either frame counts as inactive there.
 */
export function starPowerEdges(
  previous: Partial<CueData> | undefined,
  current: Partial<CueData> | undefined,
): StarPowerEvent[] {
  const edges: StarPowerEvent[] = []
  for (const player of STAR_POWER_EVENT_PLAYERS) {
    const was = isPlayerStarPowerActive(previous, player - 1)
    const now = isPlayerStarPowerActive(current, player - 1)
    if (now !== was) edges.push(`star-power-${player}-${now ? 'on' : 'off'}`)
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
