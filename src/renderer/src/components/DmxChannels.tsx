import React from 'react'
import {
  DMX_CHANNEL_MAX,
  DmxFixture,
  FixtureConfig,
  fixtureConfigFieldBounds,
  normalizeFixtureConfig,
} from '../../../photonics-dmx/types'
import {
  sortBaseChannelEntries,
  UNUSED_CHANNEL_HINT_CLASS,
  UNUSED_CHANNEL_LABEL,
} from './lightChannelDisplay'
import { DraftNumberField } from './controls/DraftField'
import { FIELD_CLASS, FIELD_ERROR_CLASS } from './controls/fieldClasses'

function fixtureConfigLabel(key: string): string {
  if (key === 'panDirectionCW') {
    return 'Pan increases clockwise from above'
  }
  if (key === 'panStageDeg') {
    return 'Pan upstage reference (deg)'
  }
  if (key === 'tiltStageDeg') {
    return 'Tilt vertical reference (deg)'
  }
  return key
}

function channelLabel(key: string): string {
  if (key === 'strobeChannel') {
    return 'Strobe Speed'
  }
  if (key === 'masterDimmer') {
    return 'Master Dimmer'
  }
  return key
}

interface DmxChannelsProps {
  light: DmxFixture
  onChannelChange: (channelName: string, value: number | boolean) => void
}

const DmxChannels: React.FC<DmxChannelsProps> = ({ light, onChannelChange }) => {
  /**
   * Helper function to render channels.
   * @param channels - The channels object to render.
   * @param title - Optional title for the channels section.
   * @param allowZero - Flag to determine if zero is allowed as a valid value.
   */
  const renderChannels = (
    channels: Readonly<Record<string, number | boolean | undefined>>,
    title?: string,
    allowZero: boolean = false,
  ) => {
    const sortedChannels = sortBaseChannelEntries(Object.entries(channels))

    /**
     * The two callers below edit different quantities, so each gets its own bound: DMX channel
     * *numbers* run 1 to 512, with 0 for a channel the fixture does not use, while config fields
     * are degrees/percent/raw-DMX with their own per-field ranges. The master dimmer is the
     * address a rig light is placed by, so it has to be a channel.
     */
    const boundsFor = (channelName: string): { min: number; max: number } =>
      allowZero
        ? fixtureConfigFieldBounds(
            channelName as keyof FixtureConfig,
            normalizeFixtureConfig(light.config),
          )
        : { min: channelName === 'masterDimmer' ? 1 : 0, max: DMX_CHANNEL_MAX }

    return (
      <div>
        {title && (
          <h3 className="text-lg font-semibold mb-2 text-gray-800 dark:text-gray-200">{title}</h3>
        )}
        {sortedChannels.map(([channelName, value]) => (
          <div key={channelName} className="flex items-center space-x-4 mb-2">
            <label
              htmlFor={channelName}
              className="text-sm capitalize w-1/3 text-gray-700 dark:text-gray-300">
              {allowZero ? fixtureConfigLabel(channelName) : channelLabel(channelName)}:
            </label>
            {typeof value === 'number' ? (
              <DraftNumberField
                id={channelName}
                min={boundsFor(channelName).min}
                max={boundsFor(channelName).max}
                value={value}
                onCommit={(newValue) => onChannelChange(channelName, newValue)}
                className={`${FIELD_CLASS} w-[100px]`}
                classNameWhenInvalid={allowZero ? undefined : `${FIELD_ERROR_CLASS} w-[100px]`}
              />
            ) : typeof value === 'boolean' ? (
              <input
                id={channelName}
                type="checkbox"
                checked={value}
                onChange={(e) => {
                  const newValue = e.target.checked
                  onChannelChange(channelName, newValue)
                }}
                className="h-4 w-4 text-blue-600 border-gray-300 rounded-sm"
              />
            ) : null}
            {!allowZero && value === 0 && channelName !== 'masterDimmer' && (
              <span className={UNUSED_CHANNEL_HINT_CLASS}>{UNUSED_CHANNEL_LABEL}</span>
            )}
          </div>
        ))}
      </div>
    )
  }

  return (
    <div className="space-y-6">
      {/* Regular channels: DMX channel numbers. A custom light has none of its own. */}
      {Object.keys(light.channels).length > 0 && renderChannels(light.channels, 'Channels', false)}

      {/* Config Channels - Allow zero if they exist */}
      {light.config &&
        renderChannels(
          normalizeFixtureConfig(light.config) as unknown as Record<string, number | boolean>,
          'Config Channels',
          true,
        )}
    </div>
  )
}

export default DmxChannels
