import React from 'react'
import HeldAudioToggle from '../components/HeldAudioToggle'
import CuePreviewAudio from '../components/CuePreviewAudio'
import { useMyLightsSync } from '../hooks/useMyLightsSync'

const AudioPreviewPage: React.FC = () => {
  useMyLightsSync()

  return (
    <div className="p-6 pb-4">
      <div className="flex flex-row items-center justify-between gap-4 mb-4">
        <h1 className="text-2xl font-bold text-gray-800 dark:text-gray-200">Spectrum Analyzer</h1>
        <HeldAudioToggle className="mb-0 w-auto min-w-[190px]" />
      </div>
      <CuePreviewAudio showTitle={false} showAudioQuickControls />
    </div>
  )
}

export default AudioPreviewPage
