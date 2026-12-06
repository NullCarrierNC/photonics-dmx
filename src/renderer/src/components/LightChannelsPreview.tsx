import React from 'react'
import { DmxFixture, isCustomFixture } from '../../../photonics-dmx/types'
import { LightIcon } from './LightIcon'
import { templatePlacesRigLights } from '../../../photonics-dmx/helpers/rigTemplateSync'
import {
  channelNumberText,
  extraChannelDisplayLabel,
  sortBaseChannelEntries,
} from './lightChannelDisplay'

/** A row whose channel is at 0, which the fixture does not use. */
const UNUSED_ROW_CLASS = 'italic opacity-60'

interface LightPreviewProps {
  light: DmxFixture
  onSelect: () => void
  isHighlighted: boolean
}

/**
 * Displays a preview card for a light fixture with its properties
 * @param {LightPreviewProps} props - Component props
 * @param {Light} props.light - The light fixture to display
 * @param {() => void} props.onSelect - Callback when the light is selected
 * @param {boolean} props.isHighlighted - Indicates if the light is highlighted
 * @returns {JSX.Element} A card displaying the light's properties
 */
const LightChannelsPreview: React.FC<LightPreviewProps> = ({ light, onSelect, isHighlighted }) => {
  // A rig light is placed by its master dimmer, or its first channel as a custom light, so a light
  // without one is unusable.
  const hasNoMaster = !templatePlacesRigLights(light)
  const extraChannels = light.extraChannels ?? []

  return (
    <div
      onClick={onSelect}
      className={`flex flex-col items-center space-y-2 p-4 max-w-[200px] rounded-lg shadow-sm cursor-pointer
                  text-gray-800 dark:text-gray-200
                  ${
                    hasNoMaster
                      ? 'bg-red-500 dark:bg-red-600'
                      : isHighlighted
                        ? 'bg-yellow-500 dark:bg-yellow-600'
                        : 'bg-gray-300 dark:bg-[#303548] hover:bg-gray-200 dark:hover:bg-[#40465a]'
                  }`}>
      {/* Light Name */}
      <span className="text-lg font-semibold">{light.name}</span>

      {/* Light Icon */}
      <LightIcon type={light} />

      {/* Channels */}
      <div className="mt-2 w-full">
        <ul className="text-sm space-y-1">
          {sortBaseChannelEntries(Object.entries(light.channels)).map(([channelName, value]) => {
            const isMaster = channelName === 'masterDimmer'
            const rowClass =
              value !== 0 ? '' : isMaster ? 'text-yellow-400 font-bold italic' : UNUSED_ROW_CLASS
            return (
              <li key={channelName} className={`flex justify-between ${rowClass}`}>
                <span className="capitalize">{channelName}:</span>
                <span>{isMaster ? value : channelNumberText(value)}</span>
              </li>
            )
          })}
          {/* Added channels, after the base channels in array order. */}
          {extraChannels.map((extra, i) => {
            // A custom light is addressed by its first channel, which it cannot do without.
            const isAddress = isCustomFixture(light) && i === 0
            const rowClass =
              extra.channel !== 0
                ? ''
                : isAddress
                  ? 'text-yellow-400 font-bold italic'
                  : UNUSED_ROW_CLASS
            return (
              <li key={`extra-${i}`} className={`flex justify-between ${rowClass}`}>
                <span>{extraChannelDisplayLabel(light, i)}:</span>
                <span>
                  {extra.type === 'fixed' && extra.channel !== 0
                    ? `${extra.channel} = ${extra.value ?? 0}`
                    : isAddress
                      ? extra.channel
                      : channelNumberText(extra.channel)}
                </span>
              </li>
            )
          })}
        </ul>
      </div>
    </div>
  )
}

export default LightChannelsPreview
