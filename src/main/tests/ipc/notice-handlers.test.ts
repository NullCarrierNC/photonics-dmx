import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { NOTICES, RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import { setupNoticeHandlers } from '../../ipc/notice-handlers'
import { fakeIpcMain } from '../helpers/simulationHost'
import { fakeNoticeService } from '../helpers/noticeFeed'

jest.mock('electron', () => ({}))

const notices = fakeNoticeService()

function register(eventFields: object = {}) {
  const fake = fakeIpcMain(eventFields)
  setupNoticeHandlers(fake.ipcMain, notices)
  return fake.invoke
}

describe('notice handlers', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('answers the snapshot once the cache has loaded', async () => {
    expect(await register()(NOTICES.GET_STATE)).toEqual({
      enabled: true,
      permissionAnswered: true,
      notices: [],
    })
  })

  it('shows the Notifications page in the window that asks while a page request waits', async () => {
    const send = jest.fn()
    const invoke = register({ sender: { send } })

    await invoke(NOTICES.GET_STATE)
    expect(send).not.toHaveBeenCalled()

    notices.takePageRequest.mockReturnValueOnce(true)
    await invoke(NOTICES.GET_STATE)
    expect(send).toHaveBeenCalledWith(RENDERER_RECEIVE.NOTICES_OPEN_PAGE, undefined)
  })

  it('runs a check and answers its result', async () => {
    expect(await register()(NOTICES.CHECK_NOW)).toEqual({ outcome: 'up-to-date' })
  })

  it.each([NOTICES.MARK_READ, NOTICES.OPEN_LINK, NOTICES.GET_IMAGE])(
    '%s refuses anything but a positive integer id',
    async (channel) => {
      const invoke = register()
      for (const id of [0, -1, 1.5, '709', 'https://evil.example/', null]) {
        expect(await invoke(channel, id)).toMatchObject({ success: false })
      }
      expect(notices.markRead).not.toHaveBeenCalled()
      expect(notices.openLink).not.toHaveBeenCalled()
      expect(notices.imageDataUrl).not.toHaveBeenCalled()
    },
  )

  it('marks read, opens and fetches images by id', async () => {
    const invoke = register()

    expect(await invoke(NOTICES.MARK_READ, 720)).toEqual({ success: true })
    expect(await invoke(NOTICES.OPEN_LINK, 709)).toEqual({ success: true })
    expect(await invoke(NOTICES.GET_IMAGE, 740)).toBe('data:image/png;base64,AA==')
    expect(notices.markRead).toHaveBeenCalledWith(720)
    expect(notices.openLink).toHaveBeenCalledWith(709)
    expect(notices.imageDataUrl).toHaveBeenCalledWith(740)
  })

  it('reports a link that could not be opened', async () => {
    notices.openLink.mockResolvedValueOnce(false)

    expect(await register()(NOTICES.OPEN_LINK, 716)).toMatchObject({ success: false })
  })

  it('turns notices on or off and refuses anything but a boolean', async () => {
    const invoke = register()

    expect(await invoke(NOTICES.SET_ENABLED, 'false')).toMatchObject({ success: false })
    expect(await invoke(NOTICES.SET_ENABLED, false)).toEqual({ success: true })
    expect(notices.setEnabled).toHaveBeenCalledTimes(1)
    expect(notices.setEnabled).toHaveBeenCalledWith(false)
  })
})
