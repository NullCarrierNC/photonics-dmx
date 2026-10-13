import { beforeEach, describe, expect, it, jest } from '@jest/globals'

interface FakeWindow {
  isDestroyed: () => boolean
  webContents: { isDestroyed: () => boolean; send: jest.Mock }
}

let windows: FakeWindow[] = []
jest.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => windows },
}))

import { sendToAllWindows } from '../utils/windowUtils'

function fakeWindow(destroyed: boolean, contentsDestroyed: boolean, send = jest.fn()): FakeWindow {
  return {
    isDestroyed: () => destroyed,
    webContents: { isDestroyed: () => contentsDestroyed, send },
  }
}

describe('sendToAllWindows', () => {
  beforeEach(() => {
    windows = []
  })

  it('skips a window being torn down and sends to the rest', () => {
    const closed = fakeWindow(true, true)
    const closing = fakeWindow(false, true)
    const open = fakeWindow(false, false)
    windows = [closed, closing, open]

    sendToAllWindows('laser:points', 1)

    expect(closed.webContents.send).not.toHaveBeenCalled()
    expect(closing.webContents.send).not.toHaveBeenCalled()
    expect(open.webContents.send).toHaveBeenCalledWith('laser:points', 1)
  })

  it('carries on past a window whose send throws', () => {
    const failing = fakeWindow(
      false,
      false,
      jest.fn(() => {
        throw new TypeError('Object has been destroyed')
      }),
    )
    const open = fakeWindow(false, false)
    windows = [failing, open]

    expect(() => sendToAllWindows('laser:points', 1)).not.toThrow()
    expect(open.webContents.send).toHaveBeenCalledWith('laser:points', 1)
  })
})
