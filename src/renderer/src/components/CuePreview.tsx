import React from 'react'
import { useCuePreviewInputPlatform } from '../hooks/useCuePreviewInputPlatform'
import CuePreviewYarg from './CuePreviewYarg'
import CuePreviewRb3e from './CuePreviewRb3e'
import CuePreviewAudio from './CuePreviewAudio'

interface CuePreviewProps {
  className?: string
  /** When true (DMX Preview + audio platform), show sensitivity/noise floor under the spectrum analyzer. */
  showAudioQuickControls?: boolean
  showBeatIndicator?: boolean
  showMeasureIndicator?: boolean
  showKeyframeIndicator?: boolean
  manualBeatType?: string
  manualMeasureType?: string
  manualKeyframeType?: string
}

const CuePreview: React.FC<CuePreviewProps> = ({
  className = '',
  showAudioQuickControls = false,
  showBeatIndicator = false,
  showMeasureIndicator = false,
  showKeyframeIndicator = false,
  manualBeatType = 'Manual Beat',
  manualMeasureType = 'Manual Measure',
  manualKeyframeType = 'Manual Keyframe',
}) => {
  const platform = useCuePreviewInputPlatform()

  // Render the appropriate component based on platform
  if (platform === 'RB3E') {
    return <CuePreviewRb3e className={className} />
  } else if (platform === 'YARG') {
    return (
      <CuePreviewYarg
        className={className}
        showBeatIndicator={showBeatIndicator}
        showMeasureIndicator={showMeasureIndicator}
        showKeyframeIndicator={showKeyframeIndicator}
        manualBeatType={manualBeatType}
        manualMeasureType={manualMeasureType}
        manualKeyframeType={manualKeyframeType}
      />
    )
  } else if (platform === 'AUDIO') {
    return (
      <CuePreviewAudio
        className={className}
        showAudioQuickControls={showAudioQuickControls}
        canPopOut
      />
    )
  }

  // Default state when no platform is detected yet
  return (
    <div className={`p-3 bg-gray-200 dark:bg-gray-700 rounded-lg mt-4 ${className}`}>
      <h3 className="text-lg font-semibold mb-1">Cue Preview</h3>
      <p className="text-gray-500 dark:text-gray-400">
        {platform === null ? 'You must enable YARG, RB3E, or Audio' : 'Waiting for data...'}
      </p>
    </div>
  )
}

export default CuePreview
