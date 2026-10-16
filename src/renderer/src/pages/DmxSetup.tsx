import React, { useId } from 'react'
import { useAtom } from 'jotai'
import { dmxSetupTabAtom, type DmxSetupTab } from '../atoms'
import { PageTabPanel, PageTabs, type PageTab } from '../components/PageTabs'
import { useConfirm } from '../hooks/useConfirm'
import { DISCARD_UNSAVED_CHANGES } from '../hooks/useGuardedNavigate'
import { pageHasUnsavedChanges } from '../hooks/useUnloadGuard'
import LightTemplates from './LightTemplates'
import LightsLayout from './LightsLayout'
import DmxAccessories from './DmxAccessories'
import DmxConsole from './DmxConsole'

const TABS: PageTab<DmxSetupTab>[] = [
  { id: 'templates', label: 'Light Templates' },
  { id: 'layout', label: 'Light Layout' },
  { id: 'accessories', label: 'DMX Accessories' },
  { id: 'console', label: 'DMX Console' },
]

/** Everything that describes the rig on the wire, one tab each. */
const DmxSetup: React.FC = () => {
  const baseId = useId()
  const [tab, setTab] = useAtom(dmxSetupTabAtom)
  const confirm = useConfirm()

  /** Leaving a tab with unsaved changes asks first, as leaving the page does. */
  const selectTab = async (next: DmxSetupTab): Promise<boolean> => {
    if (next === tab) return true
    if (pageHasUnsavedChanges() && !(await confirm(DISCARD_UNSAVED_CHANGES))) return false
    setTab(next)
    return true
  }

  return (
    <div className="p-6 space-y-4 w-full mx-auto bg-gray-100 dark:bg-gray-800 text-gray-900 dark:text-gray-200">
      <h1 className="text-2xl font-bold text-gray-800 dark:text-gray-200">DMX Setup</h1>

      <PageTabs
        baseId={baseId}
        label="DMX Setup sections"
        tabs={TABS}
        selected={tab}
        onSelect={selectTab}
      />

      <PageTabPanel baseId={baseId} tab="templates" selected={tab} className="pt-2">
        <LightTemplates />
      </PageTabPanel>

      <PageTabPanel baseId={baseId} tab="layout" selected={tab} className="pt-2">
        <LightsLayout />
      </PageTabPanel>

      <PageTabPanel baseId={baseId} tab="accessories" selected={tab} className="pt-2">
        <DmxAccessories />
      </PageTabPanel>

      <PageTabPanel baseId={baseId} tab="console" selected={tab} className="pt-2">
        <DmxConsole />
      </PageTabPanel>
    </div>
  )
}

export default DmxSetup
