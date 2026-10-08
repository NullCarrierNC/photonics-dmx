import * as React from 'react'
import { FaMoon, FaSun, FaLightbulb, FaPlay, FaInfinity } from 'react-icons/fa'
import {
  FiActivity,
  FiLayout,
  FiCpu,
  FiInfo,
  FiSliders,
  FiPenTool,
  FiChevronLeft,
  FiChevronRight,
  FiExternalLink,
  FiBell,
} from 'react-icons/fi'
import { MdGraphicEq, MdTune } from 'react-icons/md'
import { useAtom, useAtomValue } from 'jotai'
import { Pages } from './../types'
import { currentPageAtom, lightingPrefsAtom } from './../atoms'
import { noticesAtom } from '../hooks/useNotices'
import { mostSevereUnread, SEVERITY_DOT } from './notices/noticeSeverity'
import { useGuardedNavigate } from '../hooks/useGuardedNavigate'
import { openCueEditorWindow, openAudioPreviewWindow } from '../ipcApi'
import { createLogger } from '../../../shared/logger'

const log = createLogger('LeftMenu')

interface LeftMenuProps {
  isDarkMode: boolean
  toggleDarkMode: () => void
  isCollapsed: boolean
  onToggleCollapse: () => void
}

const LeftMenu: React.FC<LeftMenuProps> = ({
  isDarkMode,
  toggleDarkMode,
  isCollapsed,
  onToggleCollapse,
}) => {
  const activeMenu = useAtomValue(currentPageAtom)
  const [prefs] = useAtom(lightingPrefsAtom)
  const advancedModeEnabled = prefs.advancedModeEnabled ?? false
  const unread = mostSevereUnread(useAtomValue(noticesAtom).notices)
  const handleMenuClick = useGuardedNavigate()

  const handleCueEditorClick = () => {
    openCueEditorWindow().catch((error) => log.error('Failed to open the cue editor:', error))
  }

  const handleAudioPreviewClick = () => {
    openAudioPreviewWindow().catch((error) => log.error('Failed to open the audio preview:', error))
  }

  const buttonClasses = (menuName: Pages) =>
    `flex items-center ${isCollapsed ? 'justify-center' : 'space-x-2'} p-2 hover:text-gray-400 ${
      activeMenu === menuName
        ? 'bg-gray-300 text-gray-900 dark:bg-gray-700 dark:text-white px-3 py-2 rounded-md'
        : 'text-gray-800 dark:text-gray-300'
    }`

  return (
    <div className={`flex flex-col w-full h-full ${isDarkMode ? 'text-white' : 'text-gray-800'}`}>
      <div className="flex flex-col space-y-2 flex-grow w-full">
        {/* Status Button */}
        <button
          onClick={() => void handleMenuClick(Pages.Status)}
          className={buttonClasses(Pages.Status)}
          title={isCollapsed ? 'Status' : undefined}>
          <FiActivity className="text-xl" />
          {!isCollapsed && <span className="text-[10pt]">Status</span>}
        </button>

        {/* My Lights Button */}
        <button
          onClick={() => void handleMenuClick(Pages.MyLights)}
          className={buttonClasses(Pages.MyLights)}
          title={isCollapsed ? 'My Lights' : undefined}>
          <FaLightbulb className="text-xl" />
          {!isCollapsed && <span className="text-[10pt]">My Lights</span>}
        </button>

        {/* Light Layout Button */}
        <button
          onClick={() => void handleMenuClick(Pages.LightLayout)}
          className={buttonClasses(Pages.LightLayout)}
          title={isCollapsed ? 'Light Layout' : undefined}>
          <FiLayout className="text-xl" />
          {!isCollapsed && <span className="text-[10pt]">Light Layout</span>}
        </button>

        {/* DMX Console */}
        <button
          onClick={() => void handleMenuClick(Pages.DmxConsole)}
          className={buttonClasses(Pages.DmxConsole)}
          title={isCollapsed ? 'DMX Console' : undefined}>
          <MdTune className="text-xl" />
          {!isCollapsed && <span className="text-[10pt]">DMX Console</span>}
        </button>

        {/* Cue Preview Button */}
        <button
          onClick={() => void handleMenuClick(Pages.CuePreview)}
          className={buttonClasses(Pages.CuePreview)}
          title={isCollapsed ? 'DMX Preview' : undefined}>
          <FaPlay className="text-xl" />
          {!isCollapsed && <span className="text-[10pt]">DMX Preview</span>}
        </button>

        {/* Cue Simulation Button */}
        <button
          onClick={() => void handleMenuClick(Pages.CueSimulation)}
          className={buttonClasses(Pages.CueSimulation)}
          title={isCollapsed ? 'Cue Simulation' : undefined}>
          <FaInfinity className="text-xl" />
          {!isCollapsed && <span className="text-[10pt]">Cue Simulation</span>}
        </button>

        {/* Preferences */}
        <button
          onClick={() => void handleMenuClick(Pages.Preferences)}
          className={buttonClasses(Pages.Preferences)}
          title={isCollapsed ? 'Preferences' : undefined}>
          <FiSliders className="text-xl" />
          {!isCollapsed && <span className="text-[10pt]">Preferences</span>}
        </button>

        {advancedModeEnabled && (
          <>
            {/* Audio Preview — separate window (no main route; never show as selected) */}
            <button
              onClick={handleAudioPreviewClick}
              className={`flex items-center ${isCollapsed ? 'justify-center' : 'space-x-2'} p-2 hover:text-gray-400 text-gray-800 dark:text-gray-300`}
              title={isCollapsed ? 'Audio Preview' : undefined}>
              <MdGraphicEq className="text-xl" />
              {!isCollapsed && (
                <span className="text-[10pt] flex items-center gap-1">
                  Spectrum Analyzer
                  <FiExternalLink className="text-[10pt]" />
                </span>
              )}
            </button>

            {/* Cue Editor Button */}
            <button
              onClick={handleCueEditorClick}
              className={buttonClasses(Pages.CueEditor)}
              title={isCollapsed ? 'Cue Editor' : undefined}>
              <FiPenTool className="text-xl" />
              {!isCollapsed && (
                <span className="text-[10pt] flex items-center gap-1">
                  Cue Editor
                  <FiExternalLink className="text-[10pt]" />
                </span>
              )}
            </button>
          </>
        )}

        {/* Network Debug Button */}
        <button
          onClick={() => void handleMenuClick(Pages.NetworkDebug)}
          className={buttonClasses(Pages.NetworkDebug)}
          title={isCollapsed ? 'Network Debug' : undefined}>
          <FiCpu className="text-xl" />
          {!isCollapsed && <span className="text-[10pt]">Network Debug</span>}
        </button>

        {/* About */}
        <button
          onClick={() => void handleMenuClick(Pages.About)}
          className={buttonClasses(Pages.About)}
          title={isCollapsed ? 'About' : undefined}>
          <FiInfo className="text-xl" />
          {!isCollapsed && <span className="text-[10pt]">About</span>}
        </button>

        {/* Notifications */}
        <button
          onClick={() => void handleMenuClick(Pages.Notifications)}
          className={buttonClasses(Pages.Notifications)}
          title={isCollapsed ? 'Notifications' : undefined}>
          <span className="relative">
            <FiBell className="text-xl" />
            {unread && (
              <span
                className={`absolute -top-1 -right-1 h-2.5 w-2.5 rounded-full ${SEVERITY_DOT[unread]}`}
                aria-hidden="true"
              />
            )}
          </span>
          {!isCollapsed && <span className="text-[10pt]">Notifications</span>}
        </button>
      </div>

      {/* Light/Dark Mode Switch and Collapse Toggle */}
      <div className="flex items-center w-full">
        <button
          onClick={toggleDarkMode}
          className={`flex items-center flex-1 p-2 hover:text-gray-400 ${isCollapsed ? 'justify-center' : ''}`}
          aria-label="Toggle Dark Mode"
          title={isCollapsed ? (isDarkMode ? 'Dark Mode' : 'Light Mode') : undefined}>
          {isDarkMode ? <FaMoon className="text-sm" /> : <FaSun className="text-sm" />}
          {!isCollapsed && (
            <span className="text-sm ml-2">{isDarkMode ? 'Dark Mode' : 'Light Mode'}</span>
          )}
        </button>

        <button
          onClick={onToggleCollapse}
          className="flex items-center justify-center p-2 hover:bg-gray-200 dark:hover:bg-gray-800 rounded-md transition-colors"
          aria-label={isCollapsed ? 'Expand menu' : 'Collapse menu'}>
          {isCollapsed ? (
            <FiChevronRight className="text-xl" />
          ) : (
            <FiChevronLeft className="text-xl" />
          )}
        </button>
      </div>
    </div>
  )
}

export default LeftMenu
