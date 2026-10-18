import { useAtom, useSetAtom } from 'jotai'
import { useState, useEffect, useCallback, useRef } from 'react'
import {
  currentPageAtom,
  dmxLightsLibraryAtom,
  dmxRigsAtom,
  dmxRigsLoadedAtom,
  dmxRigsLoadFailedAtom,
  isSenderErrorAtom,
  lightingPrefsAtom,
  myDmxLightsAtom,
  senderErrorAtom,
  currentCueStateAtom,
  enttecProComPortAtom,
  senderSacnEnabledAtom,
  senderArtNetEnabledAtom,
  senderEnttecProEnabledAtom,
  LightingPreferences,
  senderOpenDmxEnabledAtom,
  openDmxComPortAtom,
  syncOutputSenderAtoms,
  yargListenerEnabledAtom,
  rb3eListenerEnabledAtom,
  audioListenerEnabledAtom,
} from './atoms'
import squareLogo from './assets/images/photonics-icon.png'
import LeftMenu from './components/LeftMenu'
import MasterOutputSidebar, {
  MASTER_OUTPUT_SIDEBAR_WIDTH_PX,
} from './components/MasterOutputSidebar'
import HeaderProjects from './components/Header'
import StatusBar from './components/StatusBar'
import { AppPageRouter } from './components/AppPageRouter'
import SenderErrorIndicator from './components/SenderErrorIndicator'
import LifecycleFailedBanner from './components/LifecycleFailedBanner'
import PacketFormatBanners from './components/notices/PacketFormatBanners'
import NoticesPermissionDialog from './components/notices/NoticesPermissionDialog'
import { useNoticesSync } from './hooks/useNotices'
import { usePacketFormatWarningsSync } from './hooks/usePacketFormatWarnings'
import { useTimeout } from './utils/useTimeout'
import { useAppIpcListeners } from './hooks/useAppIpcListeners'
import { AudioCaptureManager } from './services/AudioCaptureManager'
import { AudioConfig } from '../../photonics-dmx/listeners/Audio/AudioTypes'
import { useToast } from './hooks/useToast'
import { useYargErrorHandler } from './hooks/useYargErrorHandler'
import { ErrorBoundary } from './components/ErrorBoundary'
import { useDarkMode } from './DarkModeProvider'
import type {
  CueFileLoadReport,
  CueStateUpdatePayload,
  NodeCueRuntimeErrorPayload,
} from '../../shared/ipcTypes'
import { persistPrefs } from './ipc/persistPrefs'
import {
  setAudioEnabled,
  getLightLibrary,
  getMyLights,
  getDmxRigs,
  getSystemStatus,
} from './ipcApi'
import { registerIpcListener } from './utils/ipcHelpers'
import { configRecoveryMessages, type ConfigRecoveryFile } from './utils/configRecoveryMessages'
import { cueFileLoadMessages } from './utils/cueFileLoadMessages'
import { RENDERER_RECEIVE } from '../../shared/ipcChannels'
import type { AudioErrorPayload, Rb3ErrorPayload } from '../../shared/ipc/eventTypes'
import { createLogger } from '../../shared/logger'
const log = createLogger('App')

/**
 * Main application component
 * Creates the main app layout, loads configurations from the Node process,
 * and sets up global error handling
 *
 * @returns React component with the complete application structure
 */
export const App = (): JSX.Element => {
  // State atoms
  const setMyLights = useSetAtom(myDmxLightsAtom)
  const setLightLibrary = useSetAtom(dmxLightsLibraryAtom)
  const setDmxRigs = useSetAtom(dmxRigsAtom)
  const setDmxRigsLoaded = useSetAtom(dmxRigsLoadedAtom)
  const setDmxRigsLoadFailed = useSetAtom(dmxRigsLoadFailedAtom)
  const [currentPage] = useAtom(currentPageAtom)
  const { isDarkMode, toggleDarkMode } = useDarkMode()
  const [, setPrefs] = useAtom(lightingPrefsAtom)
  const [isLeftMenuCollapsed, setIsLeftMenuCollapsed] = useState(false)
  const setIsSenderError = useSetAtom(isSenderErrorAtom)
  const setSenderError = useSetAtom(senderErrorAtom)
  const setCueState = useSetAtom(currentCueStateAtom)
  const setEnttecProComPort = useSetAtom(enttecProComPortAtom)
  const setOpenDmxComPort = useSetAtom(openDmxComPortAtom)
  const setSacnEnabled = useSetAtom(senderSacnEnabledAtom)
  const setArtNetEnabled = useSetAtom(senderArtNetEnabledAtom)
  const setEnttecProEnabled = useSetAtom(senderEnttecProEnabledAtom)
  const setOpenDmxEnabled = useSetAtom(senderOpenDmxEnabledAtom)
  const setYargEnabled = useSetAtom(yargListenerEnabledAtom)
  const setRb3Enabled = useSetAtom(rb3eListenerEnabledAtom)
  const setAudioListenerEnabled = useSetAtom(audioListenerEnabledAtom)
  const [appVer, setAppVer] = useState('')
  const { showToast } = useToast()

  // Audio capture manager ref (created once, persists for app lifetime)
  const audioCaptureManagerRef = useRef<AudioCaptureManager | null>(null)

  // Create a clearErrorTimeout callback that will be used to reset error state
  const clearErrorState = useCallback((): void => {
    setIsSenderError(false)
  }, [setIsSenderError])

  // Set up our timeout hook for error handling
  const { reset: resetErrorTimeout } = useTimeout(clearErrorState, 6000)

  // Handler for sender errors (non-network; network errors use SENDER_NETWORK_ERROR + toast)
  const handleSenderError = useCallback(
    (msg: string): void => {
      log.error('Sender error:', msg)
      showToast(msg, 'error', 5000)
    },
    [showToast],
  )

  const handleYargError = useYargErrorHandler({ showToast, setYargEnabled })

  const handleRb3Error = useCallback(
    (payload: Rb3ErrorPayload): void => {
      const isWarning = payload.severity === 'warning'
      if (isWarning) {
        log.warn('RB3E warning:', payload)
      } else {
        log.error('RB3E error:', payload)
      }
      if (payload.autoDisabled) {
        setRb3Enabled(false)
      }
      showToast(
        `RB3E: ${payload.message}`,
        isWarning ? 'warning' : 'error',
        isWarning ? 10000 : 5000,
      )
    },
    [showToast, setRb3Enabled],
  )

  const handleAudioError = useCallback(
    (payload: AudioErrorPayload): void => {
      log.error('Audio error:', payload)
      if (payload.autoDisabled) {
        setAudioListenerEnabled(false)
      }
      showToast(`Audio: ${payload.message}`, 'error', 5000)
    },
    [showToast, setAudioListenerEnabled],
  )

  const handleNodeCueRuntimeError = useCallback(
    (payload: NodeCueRuntimeErrorPayload): void => {
      const text = payload?.nodeId ? `${payload.nodeId}: ${payload.message}` : payload?.message
      log.error('Node cue runtime error:', text)
      showToast(text ?? 'Node cue runtime error', 'error', 5000)
    },
    [showToast],
  )

  const handleCueValidationErrors = useCallback(
    (reports: CueFileLoadReport[]): void => {
      for (const { text, level } of cueFileLoadMessages(reports)) {
        showToast(text, level, level === 'error' ? 7000 : 10000)
      }
    },
    [showToast],
  )

  const handleConfigCorruptRecovered = useCallback(
    (payload: { files: ConfigRecoveryFile[] }): void => {
      for (const message of configRecoveryMessages(payload.files)) {
        showToast(message, 'warning', 10000)
      }
    },
    [showToast],
  )

  // Handler for cue state updates
  const handleCueStateUpdate = useCallback(
    (cueState: CueStateUpdatePayload): void => {
      setCueState(cueState)
    },
    [setCueState],
  )

  // Handler for sender start failures
  const handleSenderStartFailure = useCallback(
    (data: { sender: string; error: string }): void => {
      log.error(`Sender "${data.sender}" failed to start:`, data.error)

      // Update the UI state to reflect that the sender is not running
      switch (data.sender) {
        case 'sacn':
          setSacnEnabled(false)
          break
        case 'artnet':
          setArtNetEnabled(false)
          break
        case 'enttecpro':
          setEnttecProEnabled(false)
          break
        case 'opendmx':
          setOpenDmxEnabled(false)
          break
        case 'ipc':
          // The preview sender carries no toggle in the UI, so the toast below is the whole report.
          break
        default:
          log.warn(`Unknown sender type in failure notification: ${data.sender}`)
      }

      const senderName =
        data.sender === 'artnet'
          ? 'ArtNet'
          : data.sender === 'sacn'
            ? 'sACN'
            : data.sender.toUpperCase()
      showToast(`Failed to start ${senderName} sender: ${data.error}`, 'error', 5000)
    },
    [setSacnEnabled, setArtNetEnabled, setEnttecProEnabled, setOpenDmxEnabled, showToast],
  )

  // Handler for sender network errors (invalid destinations, etc.)
  const handleSenderNetworkError = useCallback(
    (data: { sender: string; error: string; autoDisabled: boolean }): void => {
      log.error(`Sender "${data.sender}" network error:`, data.error)

      // Update the UI state to reflect that the sender is not running
      switch (data.sender) {
        case 'sacn':
          setSacnEnabled(false)
          break
        case 'artnet':
          setArtNetEnabled(false)
          break
        case 'enttecpro':
          setEnttecProEnabled(false)
          break
        case 'opendmx':
          setOpenDmxEnabled(false)
          break
        default:
          log.warn(`Unknown sender type in network error notification: ${data.sender}`)
      }

      // Show error toast message
      const senderName =
        data.sender === 'artnet'
          ? 'ArtNet'
          : data.sender === 'sacn'
            ? 'sACN'
            : data.sender.toUpperCase()
      const errorMessage = data.autoDisabled
        ? `${senderName} destination unreachable. ${senderName} has been automatically disabled. Error: ${data.error}`
        : `${senderName} network error: ${data.error}`
      showToast(errorMessage, 'error', 5000)
    },
    [setSacnEnabled, setArtNetEnabled, setEnttecProEnabled, setOpenDmxEnabled, showToast],
  )

  // Handler for audio:enable from main process
  const handleAudioEnable = useCallback(
    async (config: AudioConfig): Promise<void> => {
      log.info('Received audio:enable from main process', config)

      try {
        // Create AudioCaptureManager if it doesn't exist
        if (!audioCaptureManagerRef.current) {
          audioCaptureManagerRef.current = new AudioCaptureManager(config)
          log.info('Created AudioCaptureManager')
        } else {
          // Update config if manager already exists
          audioCaptureManagerRef.current.updateConfig(config)
        }

        // Start capturing audio
        await audioCaptureManagerRef.current.start(config.deviceId)
        log.info('Audio capture started')
      } catch (error) {
        log.error('Failed to start audio capture:', error)
        setIsSenderError(true)
        // Show full error message - extract message from Error objects or convert to string
        const errorMessage =
          error instanceof Error
            ? error.message
            : error instanceof DOMException
              ? `${error.name}: ${error.message}`
              : String(error)
        setSenderError(`Failed to start audio capture: ${errorMessage}`)
        resetErrorTimeout()

        // Automatically disable audio in main process since it failed to start
        try {
          await setAudioEnabled(false)
          log.info('Audio automatically disabled due to capture failure')
        } catch (disableError) {
          log.error('Failed to disable audio after capture failure:', disableError)
        }
      }
    },
    [setIsSenderError, setSenderError, resetErrorTimeout],
  )

  // Handler for audio:disable from main process
  const handleAudioDisable = useCallback((): void => {
    log.info('Received audio:disable from main process')

    if (audioCaptureManagerRef.current) {
      audioCaptureManagerRef.current.stop()
      log.info('Audio capture stopped')
    }
  }, [])

  // Handler for audio:config-update from main process
  const handleAudioConfigUpdate = useCallback(
    (config: AudioConfig | undefined): void => {
      log.info('Received audio:config-update from main process', config)

      // Update AudioCaptureManager if it exists (only when config is defined; updateConfig expects Partial<AudioConfig>)
      if (config && audioCaptureManagerRef.current) {
        audioCaptureManagerRef.current.updateConfig(config)
        log.info('AudioCaptureManager configuration updated')
      }

      if (!config) return

      // Update lightingPrefsAtom so preview components can react to colour changes. The main
      // process sends the whole merged config, so the stored config is replaced outright. `bands`
      // is copied so the atom never shares the array the IPC payload came in on.
      setPrefs((prev) => ({
        ...prev,
        audioConfig: { ...config, bands: [...config.bands] },
      }))
      log.info('Lighting preferences updated with new audio config')
    },
    [setPrefs],
  )

  // The running senders are read on mount, and again after a controller restart, which restores
  // senders from preferences and may mutate rigs via template-sync (see `syncRigsWithUserLights` in
  // the main process), so the UI reflects the actual runtime state without waiting on a navigation.
  useEffect(() => {
    const readSenders = (): void => {
      getSystemStatus()
        .then((status) => {
          if (status?.success && status.senderStatus) {
            syncOutputSenderAtoms(status.senderStatus)
          }
        })
        .catch((err) => {
          log.error('App: failed to read which senders are running', err)
        })
    }
    const handleControllersRestarted = () => {
      readSenders()

      getDmxRigs()
        .then((rigs) => {
          setDmxRigs(rigs || [])
          setDmxRigsLoaded(true)
          setDmxRigsLoadFailed(false)
        })
        .catch((err) => log.error('App: failed to refresh DMX rigs after restart', err))
    }

    readSenders()
    return registerIpcListener(RENDERER_RECEIVE.CONTROLLERS_RESTARTED, handleControllersRestarted)
  }, [setDmxRigs, setDmxRigsLoaded, setDmxRigsLoadFailed])

  const handleToggleLeftMenu = async (): Promise<void> => {
    const newCollapsed = !isLeftMenuCollapsed
    setIsLeftMenuCollapsed(newCollapsed)
    await persistPrefs({ leftMenuCollapsed: newCollapsed }, 'the menu state', (message) =>
      showToast(message, 'error', 5000),
    )
  }

  // Load light library effect
  useEffect(() => {
    const loadLightLibrary = async (): Promise<void> => {
      try {
        const data = await getLightLibrary()
        setLightLibrary(data || [])
      } catch (error) {
        log.error('Failed to load light library:', error)
      }
    }

    void loadLightLibrary()
  }, [setLightLibrary])

  // Load my lights effect
  useEffect(() => {
    const loadMyLights = async (): Promise<void> => {
      try {
        const data = await getMyLights()
        setMyLights(data || [])
      } catch (error) {
        log.error('Failed to load my lights:', error)
      }
    }

    void loadMyLights()
  }, [setMyLights])

  // Load DMX rigs at app start so any page that surfaces rig-aware UI (e.g. RoutedRigsHint
  // under the wire-sender toggles on the Status page) has data on first paint instead of
  // waiting for a route that happens to fetch rigs itself (Light Layout, the DMX Console, etc.).
  useEffect(() => {
    const loadDmxRigs = async (): Promise<void> => {
      try {
        const rigs = await getDmxRigs()
        setDmxRigs(rigs || [])
        setDmxRigsLoaded(true)
      } catch (error) {
        log.error('Failed to load DMX rigs:', error)
        setDmxRigsLoadFailed(true)
      }
    }

    void loadDmxRigs()
  }, [setDmxRigs, setDmxRigsLoaded, setDmxRigsLoadFailed])

  useAppIpcListeners({
    setAppVer,
    setPrefs: setPrefs as (prefs: LightingPreferences) => void,
    setEnttecProComPort,
    setOpenDmxComPort,
    setIsLeftMenuCollapsed,
    handleSenderError,
    handleYargError,
    handleRb3Error,
    handleAudioError,
    handleNodeCueRuntimeError,
    handleSenderNetworkError,
    handleCueStateUpdate,
    handleSenderStartFailure,
    handleCueValidationErrors,
    handleConfigCorruptRecovered,
    handleAudioEnable,
    handleAudioDisable,
    handleAudioConfigUpdate,
  })

  useNoticesSync()
  usePacketFormatWarningsSync()

  useEffect(() => {
    return () => {
      audioCaptureManagerRef.current?.stop()
    }
  }, [])

  const sidebarWidth = isLeftMenuCollapsed ? 80 : 218

  return (
    <div className="flex h-screen bg-gray-100 dark:bg-gray-900 text-black dark:text-gray-200">
      {/* Left Sidebar */}
      <div
        className="fixed top-0 left-0 h-full shadow-lg flex flex-col bg-white dark:bg-gray-900 dark:text-white overflow-y-auto transition-all duration-300"
        style={{ width: `${sidebarWidth}px` }}>
        {/* Sidebar Header */}
        <div
          className={`h-16 bg-gray-800 dark:bg-gray-950 text-white flex items-center ${isLeftMenuCollapsed ? 'justify-center' : 'px-4 py-3'}`}>
          <img
            src={squareLogo}
            alt="Logo"
            className="h-full"
            style={{ width: 'auto', height: '100%', padding: isLeftMenuCollapsed ? '4px' : 0 }}
            title={isLeftMenuCollapsed ? `Photonics ${appVer}` : undefined}
          />
          {!isLeftMenuCollapsed && <span className="grow text-left ml-2">Photonics {appVer}</span>}
        </div>

        {/* Sidebar Content with LeftMenu */}
        <div className={`grow overflow-y-auto ${isLeftMenuCollapsed ? 'p-2' : 'p-4'}`}>
          <LeftMenu
            isDarkMode={isDarkMode}
            toggleDarkMode={toggleDarkMode}
            isCollapsed={isLeftMenuCollapsed}
            onToggleCollapse={() => void handleToggleLeftMenu()}
          />
        </div>
      </div>

      {/* Right Content Area. Both sidebars are `fixed` and out of normal flow, so margins reserve
          their width: the left one for the whole column, the master output one only below the
          header, which runs the full width above it. */}
      <div
        className="grow flex flex-col h-screen transition-all duration-300"
        style={{ marginLeft: `${sidebarWidth}px` }}>
        {/* Main Content Header */}
        <div className="h-16 shrink-0 bg-gray-800 dark:bg-gray-950 text-white flex items-center justify-center z-10">
          <HeaderProjects />
        </div>

        <div
          className="grow flex flex-col min-h-0"
          style={{ marginRight: `${MASTER_OUTPUT_SIDEBAR_WIDTH_PX}px` }}>
          {/* Packet format warnings and the controller-failure notice, above the page so they show
              whichever page is open */}
          <PacketFormatBanners />
          <LifecycleFailedBanner />

          {/* Scrollable Content Area - Using grow to fill available space */}
          <div className="grow overflow-y-auto app-scrollbar bg-gray-200 dark:bg-gray-800">
            <ErrorBoundary name="AppContent">
              <SenderErrorIndicator />
              <ErrorBoundary key={currentPage} name={`Page:${currentPage}`}>
                <AppPageRouter currentPage={currentPage} />
              </ErrorBoundary>
            </ErrorBoundary>
          </div>

          {/* Status Bar - Positioned at the bottom of the flex container */}
          <StatusBar />
        </div>
      </div>
      <MasterOutputSidebar />
      <NoticesPermissionDialog />
    </div>
  )
}

export default App
