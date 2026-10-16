import React, { useCallback, useEffect, useId, useMemo, useState } from 'react'
import { useAtom } from 'jotai'
import { lightingPrefsAtom } from '../atoms'
import YargEnabledCueGroups from '../components/YargEnabledCueGroups'
import YargPreferredCues from '../components/YargPreferredCues'
import AudioEnabledCueGroups from '../components/AudioEnabledCueGroups'
import Rb3EnabledCueGroups from '../components/Rb3EnabledCueGroups'
import MotionEnabledCueGroups from '../components/MotionEnabledCueGroups'
import MotionMasterToggle from '../components/MotionMasterToggle'
import CueConsistencySettings from '../components/CueConsistencySettings'
import DmxOutputSettings from '../components/DmxOutputSettings'
import StageKitYargPrioritySettings from '../components/StageKitYargPrioritySettings'
import VenuePostProcessingSettings from '../components/VenuePostProcessingSettings'
import YargFallbackSettings from '../components/YargFallbackSettings'
import StageKitRb3EnhancedSettings from '../components/StageKitRb3EnhancedSettings'
import BrightnessSettings from '../components/BrightnessSettings'
import WhiteChannelMixModeSettings from '../components/WhiteChannelMixModeSettings'
import ClockRateSettings from '../components/ClockRateSettings'
import BlackoutShortcutSettings from '../components/BlackoutShortcutSettings'
import LagCompensationSettings from '../components/LagCompensationSettings'
import ActiveRigsSettings from '../components/ActiveRigsSettings'
import AudioPreferencesTabContent from '../components/AudioPreferencesTabContent'
import AdvancedModeSettings from '../components/AdvancedModeSettings'
import NoticesSettings from '../components/NoticesSettings'
import { PageTabPanel, PageTabs, type PageTab } from '../components/PageTabs'
import { getMotionEnabled } from '../ipcApi'
import { addIpcListener, removeIpcListener } from '../utils/ipcHelpers'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import { createLogger } from '../../../shared/logger'

const log = createLogger('Preferences')

type PreferencesTabId = 'dmxOut' | 'yarg' | 'rb3' | 'audio' | 'advanced'

const ALL_TABS: PageTab<PreferencesTabId>[] = [
  { id: 'dmxOut', label: 'DMX Out' },
  { id: 'yarg', label: 'YARG' },
  { id: 'rb3', label: 'RB3' },
  { id: 'audio', label: 'Audio' },
  { id: 'advanced', label: 'Advanced' },
]

const Preferences: React.FC = () => {
  const [prefs] = useAtom(lightingPrefsAtom)
  const advancedModeEnabled = prefs.advancedModeEnabled ?? false

  const baseId = useId()
  const [activeTab, setActiveTab] = useState<PreferencesTabId>('dmxOut')
  const [motionMasterEnabled, setMotionMasterEnabled] = useState(true)
  const onMotionEnabledChange = useCallback((enabled: boolean) => {
    setMotionMasterEnabled(enabled)
  }, [])

  const visibleTabs = useMemo(
    () => ALL_TABS.filter((t) => t.id !== 'audio' || advancedModeEnabled),
    [advancedModeEnabled],
  )

  /** When Audio is hidden, treat selection as DMX Out so we never render a hidden tab (no effect setState). */
  const effectiveTab = useMemo(
    () => (!advancedModeEnabled && activeTab === 'audio' ? 'dmxOut' : activeTab),
    [advancedModeEnabled, activeTab],
  )

  useEffect(() => {
    let cancelled = false
    getMotionEnabled()
      .then((v) => {
        if (!cancelled && typeof v === 'boolean') {
          setMotionMasterEnabled(v)
        }
      })
      .catch((err) => {
        log.error('Failed to read the motion master state', err)
      })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    const onBroadcast = (value: boolean) => {
      setMotionMasterEnabled(value)
    }
    addIpcListener(RENDERER_RECEIVE.MOTION_ENABLED_CHANGED, onBroadcast)
    return () => {
      removeIpcListener(RENDERER_RECEIVE.MOTION_ENABLED_CHANGED, onBroadcast)
    }
  }, [])

  return (
    <div className="p-6 space-y-4">
      <h1 className="text-2xl font-bold text-gray-800 dark:text-gray-200">Settings</h1>

      <PageTabs
        baseId={baseId}
        label="Settings categories"
        tabs={visibleTabs}
        selected={effectiveTab}
        onSelect={setActiveTab}
      />

      <PageTabPanel baseId={baseId} tab="dmxOut" selected={effectiveTab}>
        {advancedModeEnabled && <ActiveRigsSettings />}
        <DmxOutputSettings />
        <BrightnessSettings />
        <WhiteChannelMixModeSettings />
      </PageTabPanel>

      <PageTabPanel baseId={baseId} tab="yarg" selected={effectiveTab}>
        <YargEnabledCueGroups />
        {advancedModeEnabled && <YargPreferredCues />}
        {motionMasterEnabled && <MotionEnabledCueGroups platform="yarg" />}
        <StageKitYargPrioritySettings />
        <VenuePostProcessingSettings />
        <YargFallbackSettings />
      </PageTabPanel>

      <PageTabPanel baseId={baseId} tab="rb3" selected={effectiveTab}>
        <StageKitRb3EnhancedSettings />
        {/* The cue-group pickers only apply to RB3 cue mode; direct mode drives the rig
            straight from LED state with no cue selection. */}
        {prefs.rb3Prefs?.processingMode !== 'direct' && (
          <>
            <Rb3EnabledCueGroups />
            {motionMasterEnabled && <MotionEnabledCueGroups platform="rb3" />}
          </>
        )}
      </PageTabPanel>

      {advancedModeEnabled && (
        <PageTabPanel baseId={baseId} tab="audio" selected={effectiveTab}>
          <AudioPreferencesTabContent />
          <AudioEnabledCueGroups />
          {motionMasterEnabled && <MotionEnabledCueGroups platform="audio" />}
        </PageTabPanel>
      )}

      <PageTabPanel baseId={baseId} tab="advanced" selected={effectiveTab}>
        <NoticesSettings />
        <BlackoutShortcutSettings />
        <LagCompensationSettings />
        <AdvancedModeSettings />
        {advancedModeEnabled && (
          <>
            <MotionMasterToggle
              enabled={motionMasterEnabled}
              onMotionEnabledChange={onMotionEnabledChange}
            />
            <CueConsistencySettings motionGloballyEnabled={motionMasterEnabled} />
            <ClockRateSettings />
          </>
        )}
      </PageTabPanel>
    </div>
  )
}

export default Preferences
