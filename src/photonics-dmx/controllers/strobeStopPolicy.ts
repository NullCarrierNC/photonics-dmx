/**
 * The rules every input's strobe follows when it stops or Strobes Disabled keeps it off, so each
 * strobe command shows at least one full flash and a strobe kept off stays off.
 */

/** A flash a strobe shows, in monotonic ms. */
export interface StrobeFlash {
  /** When the flash turned on. */
  litAt: number
  /** How long after {@link litAt} it reaches its level. */
  fadeInMs: number
  /** When it is due to turn dark, where the strobe knows. */
  litUntil?: number | null
}

/**
 * When a stop may land: once the flash the strobe shows has been at its level for `firstFlashMs`
 * or has turned dark, and with nothing lit, `firstFlashMs` after the strobe started.
 */
export function stopHoldUntil(
  startedAt: number,
  flash: StrobeFlash | null,
  firstFlashMs: number,
): number {
  const shownUntil = (flash ? flash.litAt + flash.fadeInMs : startedAt) + firstFlashMs
  return flash?.litUntil != null ? Math.min(shownUntil, flash.litUntil) : shownUntil
}

/** Whether a stop that began waiting at the flash lit at `seenAt` holds again for `litAt`. */
export function reholdsFor(seenAt: number | null, litAt: number | null): boolean {
  return litAt !== null && (seenAt === null || litAt > seenAt)
}

/**
 * The strobe Strobes Disabled kept off. The input goes on naming it, and it stays off until the
 * input names another strobe or the strobe is stopped.
 */
export class StrobeRefusal<T> {
  private refused: T | null = null

  /** Keeps `strobe` off. */
  public refuse(strobe: T): void {
    this.refused = strobe
  }

  /**
   * Whether `strobe` may run. While strobes are disabled it is kept off, and another strobe ends
   * the refusal.
   */
  public allows(strobe: T, outputEnabled: boolean): boolean {
    if (!outputEnabled) {
      this.refused = strobe
      return false
    }
    if (strobe === this.refused) return false
    this.refused = null
    return true
  }

  public clear(): void {
    this.refused = null
  }
}
