import React from 'react'
import { useAtomValue } from 'jotai'
import { usePreviewRigPicker } from '@renderer/hooks/usePreviewRigPicker'
import {
  DockedLightsDmxPreview,
  LiveLightsDmxChannelsPreview,
} from '@renderer/components/LiveDmxPreview'
import StrobeChannelPreviewNotice from '@renderer/components/StrobeChannelPreviewNotice'
import CuePreview from '@renderer/components/CuePreview'
import DmxRigSelector from '@renderer/components/DmxRigSelector'
import AudioCueSelectorPanel from '@renderer/components/AudioCueSelectorPanel'
import { useDmxPreview } from '@renderer/hooks/useDmxPreview'
import { liveInputAtom } from '@renderer/atoms'
import PreviewRigStatusMessage from '@renderer/components/PreviewRigStatusMessage'
import { lightingPrefsAtom } from '@renderer/atoms'

const DmxPreview: React.FC = () => {
  const rigPicker = usePreviewRigPicker()
  const { selectedRig, rigConfig, status } = useDmxPreview()
  const platform = useAtomValue(liveInputAtom)
  const prefs = useAtomValue(lightingPrefsAtom)

  return (
    <div className="p-6 w-full mx-auto bg-gray-100 dark:bg-gray-800 text-gray-900 dark:text-gray-200">
      <h1 className="text-2xl font-bold mb-4 text-gray-800 dark:text-gray-200">DMX Preview</h1>

      <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
        The DMX Preview allows you to see what your lighting rig should be doing while a game is
        running. The preview uses the actual DMX channel data being
        <em> sent</em> by Photonics. This is useful for debugging/testing your setup and confirming
        the configuration of your lights is correct. Be sure to enable a game mode (like YARG or
        RB3) and have the game running.
      </p>
      <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
        <strong>Note:</strong> It does not monitor for sACN/ArtNet data on the network.
      </p>

      {rigPicker.offered && <DmxRigSelector {...rigPicker} />}

      <hr className="my-6 border-gray-200 dark:border-gray-600" />

      {/* Audio Reactive Cue Selector - shown when Audio is the active input platform */}
      {platform === 'Audio' && <AudioCueSelectorPanel className="mb-4" />}

      {selectedRig !== null && rigConfig !== null && (
        <>
          <StrobeChannelPreviewNotice lightingConfig={rigConfig} className="mb-3" />
          <DockedLightsDmxPreview lightingConfig={rigConfig} />
          <CuePreview
            className={platform === 'Audio' ? 'mt-6' : ''}
            showAudioQuickControls={platform === 'Audio'}
          />
          <LiveLightsDmxChannelsPreview lightingConfig={rigConfig} />
        </>
      )}
      <PreviewRigStatusMessage status={status} rigModePrefs={prefs} className="mt-4" />
    </div>
  )
}

export default DmxPreview
