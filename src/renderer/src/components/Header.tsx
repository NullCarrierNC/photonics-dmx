import * as React from 'react'
import { useAtom } from 'jotai'
import { currentPageAtom } from './../atoms'
import { Pages } from './../types'

import { FiHelpCircle } from 'react-icons/fi'
import { MASTER_OUTPUT_SIDEBAR_WIDTH_PX } from './MasterOutputSidebar'
import NotificationBell from './notices/NotificationBell'

const Header: React.FC = () => {
  const [currentPage] = useAtom(currentPageAtom)

  // Total over Pages, so a new page cannot reach the header with no title. CueSequencer routes to
  // the Cue Editor (see AppPageRouter), so it carries that page's title.
  const pageTitles: Record<Pages, string> = {
    [Pages.Status]: 'Status',
    [Pages.DmxSetup]: 'DMX Setup',
    [Pages.NetworkDebug]: 'Network Debug',
    [Pages.CuePreview]: 'DMX Preview',
    [Pages.CueSimulation]: 'Cue Simulation',
    [Pages.CueSequencer]: 'Cue Editor',
    [Pages.CueEditor]: 'Cue Editor',
    [Pages.Preferences]: 'Preferences',
    [Pages.About]: 'About Photonics (ALPHA VERSION)',
    [Pages.Notifications]: 'Notifications',
  }

  return (
    <div className="flex items-center justify-between py-4 pl-4 w-full">
      <h1 className="text-xl font-semibold text-white dark:text-gray-200">
        {pageTitles[currentPage] || currentPage}
      </h1>
      <div className="ml-auto">
        <NotificationBell />
      </div>
      {/* As wide as the master output sidebar below it, so the icon centres over that column. */}
      <a
        href="https://photonics.rocks/docs/"
        target="_blank"
        rel="noopener noreferrer"
        className="flex items-center justify-center shrink-0 text-white font-bold hover:text-gray-300 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-blue-500"
        style={{ width: MASTER_OUTPUT_SIDEBAR_WIDTH_PX }}
        aria-label="Help">
        <FiHelpCircle size={32} className="text-white" />
      </a>
    </div>
  )
}

export default Header
