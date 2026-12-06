import { afterEach, describe, expect, it, jest } from '@jest/globals'
import type { MenuItemConstructorOptions } from 'electron'

const mockApp = { name: 'Photonics', isPackaged: false, getVersion: () => '1.2.3' }
const mockSetApplicationMenu = jest.fn((_menu: { template: MenuItemConstructorOptions[] }) => {})
const mockShowMessageBox = jest.fn((_options: unknown) => Promise.resolve({ response: 0 }))

jest.mock('electron', () => ({
  app: mockApp,
  Menu: {
    buildFromTemplate: (template: unknown) => ({ template }),
    setApplicationMenu: mockSetApplicationMenu,
  },
  dialog: { showMessageBox: mockShowMessageBox },
}))

import { setupMenu } from '../menu'

const help = {
  openDocumentation: jest.fn(),
  checkForUpdates: jest.fn(),
  openLogsFolder: jest.fn(),
  reportBug: jest.fn(),
}

const HELP_ITEMS = [
  'Documentation',
  'Check for Updates',
  'separator',
  'Open Logs Folder',
  'Report a Bug',
]

const realPlatform = process.platform

function buildMenu(platform: NodeJS.Platform, packaged: boolean): MenuItemConstructorOptions[] {
  Object.defineProperty(process, 'platform', { value: platform })
  mockApp.isPackaged = packaged
  setupMenu(help)
  return mockSetApplicationMenu.mock.lastCall![0].template
}

function submenu(
  template: MenuItemConstructorOptions[],
  label: string,
): MenuItemConstructorOptions[] {
  return template.find((menu) => menu.label === label)!.submenu as MenuItemConstructorOptions[]
}

function click(item: MenuItemConstructorOptions): void {
  item.click!({} as never, undefined, {} as never)
}

/** Each top-level menu as its label and the role, label or type of each item in order. */
function outline(template: MenuItemConstructorOptions[]): Record<string, string[]> {
  return Object.fromEntries(
    template.map((menu) => [
      menu.label,
      (menu.submenu as MenuItemConstructorOptions[]).map(
        (item) => item.role ?? item.label ?? item.type ?? '',
      ),
    ]),
  )
}

describe('setupMenu', () => {
  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: realPlatform })
    mockSetApplicationMenu.mockClear()
    mockShowMessageBox.mockClear()
  })

  it('builds the macOS menus with the app menu first', () => {
    expect(outline(buildMenu('darwin', true))).toEqual({
      Photonics: [
        'About',
        'separator',
        'services',
        'separator',
        'hide',
        'hideOthers',
        'unhide',
        'separator',
        'quit',
      ],
      File: ['close'],
      Edit: ['undo', 'redo', 'separator', 'cut', 'copy', 'paste'],
      View: ['resetZoom', 'zoomIn', 'zoomOut', 'separator', 'togglefullscreen'],
      Window: ['minimize', 'zoom', 'separator', 'front', 'separator', 'window'],
      Help: HELP_ITEMS,
    })
  })

  it('quits from File and closes from Window elsewhere, with no app menu', () => {
    expect(outline(buildMenu('win32', true))).toEqual({
      File: ['quit'],
      Edit: ['undo', 'redo', 'separator', 'cut', 'copy', 'paste'],
      View: ['resetZoom', 'zoomIn', 'zoomOut', 'separator', 'togglefullscreen'],
      Window: ['minimize', 'zoom', 'close'],
      Help: [...HELP_ITEMS, 'separator', 'About Photonics'],
    })
  })

  it('offers reload and DevTools in View only when not packaged', () => {
    expect(outline(buildMenu('linux', false)).View).toEqual([
      'reload',
      'forceReload',
      'toggleDevTools',
      'separator',
      'resetZoom',
      'zoomIn',
      'zoomOut',
      'separator',
      'togglefullscreen',
    ])
  })

  it('shows the app name and version from About', () => {
    click(submenu(buildMenu('darwin', true), 'Photonics')[0])

    expect(mockShowMessageBox).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'About Photonics',
        message: 'Photonics PREVIEW v1.2.3',
      }),
    )
  })

  it('shows About from Help outside macOS', () => {
    const helpMenu = submenu(buildMenu('win32', true), 'Help')

    click(helpMenu.find((item) => item.label === 'About Photonics')!)

    expect(mockShowMessageBox).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Photonics PREVIEW v1.2.3' }),
    )
  })

  it.each([
    ['Documentation', help.openDocumentation],
    ['Check for Updates', help.checkForUpdates],
    ['Open Logs Folder', help.openLogsFolder],
    ['Report a Bug', help.reportBug],
  ])('runs its action from Help, %s', (label, action) => {
    click(submenu(buildMenu('darwin', true), 'Help').find((item) => item.label === label)!)

    expect(action).toHaveBeenCalledTimes(1)
  })
})
