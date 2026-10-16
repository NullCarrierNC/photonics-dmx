import { app, Menu, dialog, MenuItemConstructorOptions } from 'electron'
import { withNativeDialog } from './nativeDialogs'
import { createLogger } from '../shared/logger'

const log = createLogger('menu')

/** What the Help menu's items do. */
export interface HelpMenuActions {
  openDocumentation: () => void
  checkForUpdates: () => void
  openLogsFolder: () => void
  reportBug: () => void
}

function showAbout(): void {
  withNativeDialog(() =>
    dialog.showMessageBox({
      type: 'info',
      title: `About ${app.name}`,
      message: `${app.name} PREVIEW v${app.getVersion()}`,
      buttons: ['OK'],
    }),
  ).catch((err) => log.error('Failed to show the About dialog:', err))
}

/**
 * Create the About menu
 */
function createAboutMenu(help: HelpMenuActions): MenuItemConstructorOptions[] {
  const isMac = process.platform === 'darwin'

  return [
    // macOS-specific application menu
    ...(isMac
      ? ([
          {
            label: app.name,
            submenu: [
              { label: 'About', click: showAbout },
              { type: 'separator' as const },
              { role: 'services' },
              { type: 'separator' as const },
              { role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' as const },
              { role: 'quit' },
            ] as MenuItemConstructorOptions[],
          },
        ] as MenuItemConstructorOptions[])
      : []),
    // File menu
    {
      label: 'File',
      submenu: [isMac ? { role: 'close' } : { role: 'quit' }] as MenuItemConstructorOptions[],
    },
    // Edit menu
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' as const },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
      ] as MenuItemConstructorOptions[],
    },
    // View menu. Reload and DevTools are for development, and a packaged build leaves them out.
    {
      label: 'View',
      submenu: [
        ...(app.isPackaged
          ? []
          : ([
              { role: 'reload' },
              { role: 'forceReload' },
              { role: 'toggleDevTools' },
              { type: 'separator' as const },
            ] as MenuItemConstructorOptions[])),
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' as const },
        { role: 'togglefullscreen' },
      ] as MenuItemConstructorOptions[],
    },
    // Window menu
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        ...(isMac
          ? ([
              { type: 'separator' as const },
              { role: 'front' },
              { type: 'separator' as const },
              { role: 'window' },
            ] as MenuItemConstructorOptions[])
          : ([{ role: 'close' }] as MenuItemConstructorOptions[])),
      ] as MenuItemConstructorOptions[],
    },
    // Help menu. macOS puts About in the app menu, so elsewhere it closes this one.
    {
      label: 'Help',
      role: 'help',
      submenu: [
        { label: 'Documentation', click: help.openDocumentation },
        { label: 'Check for Updates', click: help.checkForUpdates },
        { type: 'separator' as const },
        { label: 'Open Logs Folder', click: help.openLogsFolder },
        { label: 'Report a Bug', click: help.reportBug },
        ...(isMac
          ? []
          : ([
              { type: 'separator' as const },
              { label: `About ${app.name}`, click: showAbout },
            ] as MenuItemConstructorOptions[])),
      ] as MenuItemConstructorOptions[],
    },
  ]
}

/**
 * Set up the application menu
 */
export function setupMenu(help: HelpMenuActions): void {
  const menuTemplate = createAboutMenu(help)
  const menu = Menu.buildFromTemplate(menuTemplate)
  Menu.setApplicationMenu(menu)
}
