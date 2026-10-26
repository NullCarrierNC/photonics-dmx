/** YARG per-player star power reads. */

/** A star power meter byte, 0-255, as a whole percentage. */
export function starPowerPercent(amount: number): number {
  return Math.round((amount / 255) * 100)
}
