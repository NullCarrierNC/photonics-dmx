import { app, ipcMain, net, powerMonitor, powerSaveBlocker, shell } from 'electron'
import { WindowManager } from './WindowManager'
import { PowerAndSession } from './powerAndSession'
import { setupIpcHandlers } from './ipc/index'
import { ControllerManager } from './controllers/ControllerManager'
import { setupMenu, type HelpMenuActions } from './menu'
import { logsDirectory } from './logging/logsDirectory'
import { BlackoutShortcut } from './blackoutShortcut'
import { AccessoryKeyShortcuts } from './accessoryKeyShortcuts'
import { toggleMasterBlackout } from './ipc/master-output-handlers'
import {
  normalizeBlackoutShortcutKey,
  normalizeBlackoutShortcutScope,
  normalizeNoticePrefs,
} from '../services/configuration/configurationDefaults'
import { NoticeService } from './notices/NoticeService'
import { openExternalLink } from './externalLinks'
import { packagedSmokeReportPath, reportPackagedSmoke } from './packagedSmoke'
import { resolveNoticeEndpoints } from './notices/noticeEndpoints'
import { BUILD_NOTICE_CHANNEL } from '../shared/notices'
import { RENDERER_RECEIVE } from '../shared/ipcChannels'
import { sendToAllWindows } from './utils/windowUtils'
import { createLogger } from '../shared/logger'

const log = createLogger('Application')

const DOCUMENTATION_URL = 'https://photonics.rocks/docs/'
const REPORT_BUG_URL = 'https://github.com/NullCarrierNC/photonics-dmx/issues/new'

export class Application {
  private windowManager: WindowManager
  private controllerManager: ControllerManager
  private applicationShutdownPromise: Promise<void> | null = null
  private applicationShutdownCompleted = false
  private readonly blackoutShortcut = new BlackoutShortcut()
  private readonly accessoryKeys = new AccessoryKeyShortcuts()
  private notices: NoticeService | null = null

  /**
   * Get any buffered log lines onto disk before a forced exit.
   *
   * The entry point owns the file sink and this module cannot reach it, so it hands the flush down
   * rather than being imported back the other way.
   */
  public flushLogs: (() => Promise<void>) | null = null

  /** The entry point's shutdown for a Windows session end, handed down like {@link flushLogs}. */
  public shutdownForSessionEnd: (() => void) | null = null

  constructor() {
    this.windowManager = new WindowManager()
    this.controllerManager = new ControllerManager()
  }

  /**
   * Brings the window and IPC up first, then the controller graph.
   *
   * The window is what reports a controller failure, so it has to exist before one can happen:
   * building it after `controllerManager.init()` means a bad config file or an unreadable appData
   * directory leaves a running process with no window and no IPC, and nothing for the user to act
   * on. Both surfaces read the configuration the manager built in its constructor, so neither
   * depends on init having run.
   *
   * Rejects only when the window or IPC could not be set up, which the caller treats as fatal. A
   * controller failure resolves instead, leaving the app on the `failed` phase with a retry.
   */
  public async init(): Promise<void> {
    // Set controller manager in window manager for window state persistence
    this.windowManager.setControllerManager(this.controllerManager)

    // Ahead of the main window, so its session end is watched like every later window's.
    const controllers = this.controllerManager
    new PowerAndSession({
      app,
      powerMonitor,
      powerSaveBlocker,
      onWireOutputsChanged: (listener) =>
        controllers.getChainFanout().outputPacing.onWireRateRecorded(listener),
      hasEnabledWireOutputs: () =>
        controllers.getSenderManager().getEnabledWireSenders().length > 0,
      pauseSendFailureCounts: () => controllers.getSenderManager().pauseSendFailureCounts(),
      restartSendFailureCounts: () => controllers.getSenderManager().restartSendFailureCounts(),
      faultHold: controllers.getFaultHold(),
      shutdown: () => this.shutdownForSessionEnd?.(),
    })

    // Create main window
    this.windowManager.createMainWindow()

    const notices = this.createNoticeService()
    this.windowManager.getMainWindow()?.once('ready-to-show', () => notices.start())

    // Set up IPC handlers
    setupIpcHandlers(
      ipcMain,
      this.controllerManager,
      this.windowManager,
      (binding) => this.blackoutShortcut.set(binding),
      notices,
    )

    // A packaged build started for CI's launch check reports on the main window, then quits the
    // way a user's Quit does, so the check also covers a packaged shutdown.
    const smokeReport = packagedSmokeReportPath(app.isPackaged, process.env)
    if (smokeReport) {
      void reportPackagedSmoke(
        this.windowManager.getMainWindow()?.webContents ?? null,
        app.getVersion(),
        smokeReport,
        () => app.quit(),
      )
    }
    this.controllerManager
      .getConfig()
      .setRecoveryQueuedListener(() =>
        sendToAllWindows(RENDERER_RECEIVE.CONFIG_RECOVERY_QUEUED, undefined),
      )
    this.controllerManager
      .getConfig()
      .setUserLightsChangedListener((lights) =>
        sendToAllWindows(RENDERER_RECEIVE.MY_LIGHTS_CHANGED, lights),
      )

    // Set up application menu
    setupMenu(this.helpMenuActions(notices))

    // Arm the blackout shortcut. Only the system-wide scope needs main: the in-app half lives in
    // the renderer, which reads the same preferences for itself. Caught here because the caller
    // treats a rejection from init as fatal, and a key binding is not worth the app over.
    try {
      const config = this.controllerManager.getConfig()
      this.blackoutShortcut.init(
        () => {
          toggleMasterBlackout(this.controllerManager)
        },
        {
          key: normalizeBlackoutShortcutKey(config.getPreference('blackoutShortcutKey')),
          scope: normalizeBlackoutShortcutScope(config.getPreference('blackoutShortcutScope')),
        },
      )
    } catch (error) {
      log.error('Failed to arm the blackout shortcut:', error)
    }
    try {
      this.accessoryKeys.init(
        ({ id, trigger, binding }) =>
          this.controllerManager.getAccessoryRuntime().keyEdge(id, trigger, binding, 'down'),
        this.controllerManager.getAccessoryOutput(),
      )
    } catch (error) {
      log.error('Failed to arm the accessory keys:', error)
    }

    // Initialize controllers
    try {
      await this.controllerManager.init()
    } catch (error) {
      log.error('Controller initialization failed, continuing so the window can report it:', error)
    }
  }

  /**
   * Brings the main window up on its Notifications page. A window that is closed or still loading
   * gets the request once its page asks for notifications.
   */
  private showNotificationsPage(notices: NoticeService): void {
    const window = this.windowManager.getMainWindow()
    if (window && !window.isDestroyed() && !window.webContents.isLoading()) {
      window.webContents.send(RENDERER_RECEIVE.NOTICES_OPEN_PAGE, undefined)
    } else {
      notices.requestPage()
    }
    this.windowManager.focusMainWindow()
  }

  private helpMenuActions(notices: NoticeService): HelpMenuActions {
    return {
      openDocumentation: () => void openExternalLink(DOCUMENTATION_URL),
      // The page asks main for the check once it shows, so staying on unsaved work checks nothing.
      checkForUpdates: () => this.showNotificationsPage(notices),
      openLogsFolder: () => {
        void shell.openPath(logsDirectory()).then((error) => {
          if (error) log.error(`Failed to open the logs folder: ${error}`)
        })
      },
      reportBug: () => void openExternalLink(REPORT_BUG_URL),
    }
  }

  private createNoticeService(): NoticeService {
    const config = this.controllerManager.getConfig()
    this.notices = new NoticeService({
      fetch: (url, init) => net.fetch(url, init),
      ...resolveNoticeEndpoints(app.isPackaged, process.env),
      cacheDir: app.getPath('userData'),
      appVersion: app.getVersion(),
      channel: BUILD_NOTICE_CHANNEL,
      prefs: {
        get: () => normalizeNoticePrefs(config.getPreference('notices')),
        set: (notices, options) => config.updatePreferences({ notices }, options),
      },
      broadcast: (snapshot) => sendToAllWindows(RENDERER_RECEIVE.NOTICES_CHANGED, snapshot),
      openExternal: openExternalLink,
    })
    return this.notices
  }

  /** Closing the last window quits on every platform, with before-quit running the shutdown. */
  public handleAllWindowsClosed(): void {
    app.quit()
  }

  /**
   * A Dock click brings the main window back when it was closed, even with another window open. It
   * opens nothing while a Quit closes the windows.
   */
  public handleActivate(): void {
    if (!this.windowManager.getMainWindow() && !this.windowManager.isQuitting()) {
      this.windowManager.createMainWindow()
    }
  }

  /** A second launch hands the user back to the window this instance already has. */
  public handleSecondInstance(): void {
    this.windowManager.focusMainWindow()
  }

  /**
   * Closes every window for a user's Quit, asking any page with unsaved changes first. False when
   * the user stays on one, and the app then keeps running.
   */
  public closeWindowsForQuit(): Promise<boolean> {
    return this.windowManager.closeWindowsForQuit()
  }

  public getControllerManager(): ControllerManager {
    return this.controllerManager
  }

  public async shutdown(): Promise<void> {
    if (this.applicationShutdownCompleted) {
      return
    }

    this.applicationShutdownPromise ??= (async () => {
      log.info('Application shutdown initiated')

      // Allow max 5 seconds for shutdown
      const shutdownTimeout = setTimeout(() => {
        // At error level so a packaged build, which records nothing below it, still says why the
        // app went, and flushed before going since the line is still buffered in the stream.
        log.error('Shutdown taking too long, forcing exit')
        void Promise.resolve(this.flushLogs?.()).finally(() => process.exit(1))
      }, 5000)

      try {
        // Ahead of the controllers, but never at their expense: letting go of a key matters far
        // less than closing senders, so a failure here must not abort the rest of the shutdown.
        try {
          this.blackoutShortcut.dispose()
        } catch (error) {
          log.error('Failed to release the blackout shortcut:', error)
        }
        try {
          this.accessoryKeys.dispose()
        } catch (error) {
          log.error('Failed to release the accessory keys:', error)
        }

        // The controllers black the rig out whatever the notice work does. That work stops beside
        // them, and before the settings settle, so it writes nothing after them.
        await Promise.all([this.controllerManager?.shutdown(), this.notices?.dispose()])
        if (this.controllerManager) {
          // A settings save still on its way lands before the process exits.
          await this.controllerManager.getConfig().settled()
        }

        // Clear all windows
        if (this.windowManager) {
          await this.windowManager.closeAllWindows()
        }

        log.info('Application shutdown completed successfully')

        // Clear the timeout
        clearTimeout(shutdownTimeout)
        this.applicationShutdownCompleted = true
      } catch (error) {
        log.error('Error during application shutdown:', error)
        // Make sure we still clear the timeout
        clearTimeout(shutdownTimeout)
        throw error
      }
    })()

    try {
      await this.applicationShutdownPromise
    } finally {
      this.applicationShutdownPromise = null
    }
  }
}
