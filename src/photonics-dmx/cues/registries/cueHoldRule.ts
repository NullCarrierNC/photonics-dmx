/**
 * Whether a cue type called again keeps the selection it last got. A cue type its slot is still
 * playing is held and keeps it whatever the window. The window decides only a cue type called again
 * after another: inside it the selection is reused, and at 0 or past it a new one is made.
 */
export function keepsSelection(held: boolean, sinceLastMs: number, windowMs: number): boolean {
  return held || sinceLastMs < windowMs
}
