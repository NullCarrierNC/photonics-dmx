import React from 'react'
import { useAtomValue } from 'jotai'
import AudioToggle from '../components/AudioToggle'
import CuePreviewAudio from '../components/CuePreviewAudio'
import { audioListenerEnabledAtom } from '../atoms'
import { useIoSwitchHolds } from '../hooks/useIoSwitchHolds'
import { useMyLightsSync } from '../hooks/useMyLightsSync'

const AudioPreviewPage: React.FC = () => {
  useMyLightsSync()
  const isAudioEnabled = useAtomValue(audioListenerEnabledAtom)
  const { lifecycleLocked, inputsNotReady, inputHoldReason } = useIoSwitchHolds()
  // The footer's holds, with the reason as the tooltip. Running audio can still be switched off.
  const heldReason = lifecycleLocked || (inputsNotReady && !isAudioEnabled) ? inputHoldReason : null

  return (
    <div className="p-6 pb-4">
      <div className="flex flex-row items-center justify-between gap-4 mb-4">
        <h1 className="text-2xl font-bold text-gray-800 dark:text-gray-200">Spectrum Analyzer</h1>
        <span title={heldReason ?? undefined}>
          <AudioToggle
            className="mb-0 w-auto min-w-[190px]"
            notReady={inputsNotReady}
            disabled={lifecycleLocked}
          />
        </span>
      </div>
      <CuePreviewAudio showTitle={false} showAudioQuickControls />
    </div>
  )
}

export default AudioPreviewPage
