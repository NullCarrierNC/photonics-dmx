import type { WebContents } from 'electron'
import { onRendererGone } from '../utils/rendererGone'

/**
 * The pages showing the IPC preview stream. Each window counts its own viewers and asks for the
 * stream on and off, so main keeps it on while any page still wants it.
 */
export class PreviewStreamViewers {
  private readonly detachers = new Map<number, () => void>()

  constructor(private readonly onLastLeft: () => void) {}

  /** Records a page wanting the stream. A page that reloads, closes or stops running leaves it. */
  add(page: WebContents): void {
    const id = page.id
    if (this.detachers.has(id)) return
    const detach = onRendererGone(page, () => {
      if (this.forget(id) && this.detachers.size === 0) this.onLastLeft()
    })
    this.detachers.set(id, detach)
  }

  /** Drops a page that asked for the stream off. True when no page wants it now. */
  remove(page: WebContents): boolean {
    this.forget(page.id)
    return this.detachers.size === 0
  }

  private forget(id: number): boolean {
    const detach = this.detachers.get(id)
    if (!detach) return false
    detach()
    this.detachers.delete(id)
    return true
  }
}
