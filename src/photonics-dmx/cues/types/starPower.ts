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

/** Whether two frames have the same players, with star power active for the same ones. */
export function starPowerActiveEqual(
  a: Partial<CueData> | undefined,
  b: Partial<CueData> | undefined,
): boolean {
  const x = a?.playerStarPower ?? []
  const y = b?.playerStarPower ?? []
  return x.length === y.length && x.every((player, i) => player.isActive === y[i].isActive)
}
