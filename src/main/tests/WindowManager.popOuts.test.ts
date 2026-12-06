import { describe, expect, it, jest, beforeEach } from '@jest/globals'
import {
  createFakeBrowserWindow as mockCreateFakeBrowserWindow,
  type FakeBrowserWindow,
} from './fakeBrowserWindow'

/** Every window the manager built, in order. */
const mockBuilt: FakeBrowserWindow[] = []

jest.mock('electron', () => ({
  BrowserWindow: jest.fn((options: Record<string, unknown>) => {
    const window = mockCreateFakeBrowserWindow(options)
    mockBuilt.push(window)
    return window
  }),
  shell: { openExternal: jest.fn(() => Promise.resolve()) },
  screen: {
    getAllDisplays: jest.fn(() => [{ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }]),
    getPrimaryDisplay: jest.fn(() => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } })),
  },
}))
jest.mock('@electron-toolkit/utils', () => ({ is: { dev: false } }))

import { RENDERER_RECEIVE } from '../../shared/ipcChannels'
import { WindowManager } from '../WindowManager'

const lastBuilt = (): FakeBrowserWindow => mockBuilt[mockBuilt.length - 1]

const announcements = (window: FakeBrowserWindow) =>
  window.webContents.send.mock.calls
    .filter(([channel]) => channel === RENDERER_RECEIVE.POP_OUTS_CHANGED)
    .map(([, state]) => state)

describe('WindowManager pop-out windows', () => {
  let manager: WindowManager
  let main: FakeBrowserWindow

  beforeEach(() => {
    jest.clearAllMocks()
    mockBuilt.length = 0
    manager = new WindowManager()
    manager.createMainWindow()
    main = lastBuilt()
  })

  it('reports none open at first', () => {
    expect(manager.popOutWindows()).toEqual({ dmxPreview: false, audioPreview: false })
  })

  it('tells the main window when the DMX preview opens and closes', () => {
    manager.openDmxPreviewWindow()
    const popOut = lastBuilt()
    expect(announcements(main)).toEqual([{ dmxPreview: true, audioPreview: false }])

    popOut.destroyed = true
    popOut.emit('closed')

    expect(announcements(main)).toEqual([
      { dmxPreview: true, audioPreview: false },
      { dmxPreview: false, audioPreview: false },
    ])
  })

  it('tells the main window when the audio preview opens', () => {
    manager.openAudioPreviewWindow()

    expect(announcements(main)).toEqual([{ dmxPreview: false, audioPreview: true }])
  })

  it('says nothing when the cue editor opens', () => {
    manager.openCueEditorWindow()

    expect(announcements(main)).toEqual([])
  })

  it('names the window a page belongs to, and none for a page it does not hold', () => {
    manager.openDmxPreviewWindow()
    const popOut = lastBuilt()

    expect(manager.windowLabelOf(main.webContents.id)).toBe('main')
    expect(manager.windowLabelOf(popOut.webContents.id)).toBe('DMX preview')

    popOut.destroyed = true
    popOut.emit('closed')

    expect(manager.windowLabelOf(popOut.webContents.id)).toBeNull()
  })

  it('closes the DMX preview on request', () => {
    manager.openDmxPreviewWindow()
    const popOut = lastBuilt()

    manager.closeDmxPreviewWindow()

    expect(popOut.close).toHaveBeenCalledTimes(1)
  })

  it('closes the audio preview on request', () => {
    manager.openAudioPreviewWindow()
    const popOut = lastBuilt()

    manager.closeAudioPreviewWindow()

    expect(popOut.close).toHaveBeenCalledTimes(1)
  })
})
