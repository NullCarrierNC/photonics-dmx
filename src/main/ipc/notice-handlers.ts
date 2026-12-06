import { IpcMain } from 'electron'
import { NOTICES, RENDERER_RECEIVE } from '../../shared/ipcChannels'
import type { NoticeService } from '../notices/NoticeService'
import { ipcError, ipcSuccess } from './ipcResult'
import { createLogger } from '../../shared/logger'
import { handleInvoke } from './handleInvoke'

const log = createLogger('notice-handlers')

const isNoticeId = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value > 0

/** What the notice channels call on the notice service. */
export type NoticeChannelTarget = Pick<
  NoticeService,
  | 'loaded'
  | 'snapshot'
  | 'check'
  | 'markRead'
  | 'openLink'
  | 'imageDataUrl'
  | 'setEnabled'
  | 'takePageRequest'
>

/** Notices are reached by id, so a page never hands main a URL to open or fetch. */
export function setupNoticeHandlers(
  ipcMain: Pick<IpcMain, 'handle'>,
  notices: NoticeChannelTarget,
): void {
  // The main window's page asks for notices once its listeners are up, so a page request made
  // while it was closed or loading reaches it here.
  handleInvoke(ipcMain, NOTICES.GET_STATE, log, async (event) => {
    await notices.loaded
    if (notices.takePageRequest()) {
      event.sender.send(RENDERER_RECEIVE.NOTICES_OPEN_PAGE, undefined)
    }
    return notices.snapshot()
  })

  handleInvoke(ipcMain, NOTICES.CHECK_NOW, log, () => notices.check())

  handleInvoke(ipcMain, NOTICES.MARK_READ, log, async (_event, id: unknown) => {
    if (!isNoticeId(id)) return ipcError('Notice id must be a positive integer')
    await notices.markRead(id)
    return ipcSuccess()
  })

  handleInvoke(ipcMain, NOTICES.OPEN_LINK, log, async (_event, id: unknown) => {
    if (!isNoticeId(id)) return ipcError('Notice id must be a positive integer')
    return (await notices.openLink(id)) ? ipcSuccess() : ipcError('The notice has no link to open')
  })

  handleInvoke(ipcMain, NOTICES.GET_IMAGE, log, (_event, id: unknown) => {
    if (!isNoticeId(id)) return ipcError('Notice id must be a positive integer')
    return notices.imageDataUrl(id)
  })

  handleInvoke(ipcMain, NOTICES.SET_ENABLED, log, async (_event, enabled: unknown) => {
    if (typeof enabled !== 'boolean') return ipcError('enabled must be a boolean')
    await notices.setEnabled(enabled)
    return ipcSuccess()
  })
}
