import React from 'react'
import {
  isCustomFixture,
  type DmxFixture,
  type DmxLight,
  type ExtraChannel,
} from '../../../photonics-dmx/types'
import { DraftOptionalNumberField } from './controls/DraftField'
import {
  channelNumberText,
  extraChannelDisplayLabel,
  sortBaseChannelEntries,
} from './lightChannelDisplay'

const ADDRESS_FIELD_CLASS =
  'w-16 p-1 border border-gray-300 dark:border-gray-700 rounded-sm text-black dark:text-white dark:bg-gray-700 text-right'

interface RigLightChannelListProps {
  light: DmxLight
  channels: DmxFixture['channels']
  extraChannels: ExtraChannel[]
  /** Why the address taken is not the one typed, when it is not. */
  notice: string | null
  labelFor: (channelName: string) => string
  /** Answers false when the address taken is not the one typed, so the field shows it. */
  onAddressCommit: (asked: number) => boolean
}

/**
 * A rig light's channels. Its template owns them and their numbers derive from the light's
 * address, so the address is the one field: the master dimmer, or the first channel of a custom
 * light.
 */
const RigLightChannelList: React.FC<RigLightChannelListProps> = ({
  light,
  channels,
  extraChannels,
  notice,
  labelFor,
  onAddressCommit,
}) => {
  // No max here: the resolver holds an entry past the universe and says why. A light with no
  // address (0) shows an empty box, and emptying the box keeps the address it has.
  const addressField = (address: number): JSX.Element => (
    <DraftOptionalNumberField
      min={1}
      value={address === 0 ? undefined : address}
      onCommit={(asked) => (asked === undefined ? false : onAddressCommit(asked))}
      className={ADDRESS_FIELD_CLASS}
    />
  )

  return (
    <div className="mt-2 w-full">
      <ul className="text-sm space-y-1">
        {sortBaseChannelEntries(Object.entries(channels)).map(([channelName, value]) => (
          <li key={channelName} className="flex justify-between items-center">
            <span className="capitalize">{labelFor(channelName)}:</span>
            {channelName === 'masterDimmer' ? (
              addressField(value)
            ) : (
              <span>{channelNumberText(value)}</span>
            )}
          </li>
        ))}
        {notice !== null && (
          <li className="text-xs text-amber-600 dark:text-amber-400">{notice}</li>
        )}
        {extraChannels.map((extra, i) => {
          const isAddress = isCustomFixture(light) && i === 0
          return (
            <li key={`extra-${i}`} className="flex justify-between items-center">
              <span>
                {extraChannelDisplayLabel({ ...light, extraChannels }, i)}
                {isAddress ? ' (address)' : ''}:
              </span>
              {isAddress ? (
                addressField(extra.channel)
              ) : (
                <span>
                  {extra.type === 'fixed' && extra.channel !== 0
                    ? `${extra.channel} = ${extra.value ?? 0}`
                    : channelNumberText(extra.channel)}
                </span>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

export default RigLightChannelList
