import React from 'react'
import {
  DMX_CHANNEL_MAX,
  DmxFixture,
  EXTRA_CHANNEL_TYPES,
  ExtraChannel,
  ExtraChannelType,
  FixtureTypes,
  isColourlessFixture,
  isCustomFixture,
  isExtraChannelType,
} from '../../../photonics-dmx/types'
import { highestChannelUsed } from '../../../photonics-dmx/helpers/rigTemplateSync'
import {
  EXTRA_CHANNEL_TYPE_LABELS,
  extraChannelDisplayLabel,
  findDuplicateChannelNumbers,
  UNUSED_CHANNEL_HINT_CLASS,
  UNUSED_CHANNEL_LABEL,
} from './lightChannelDisplay'
import { DraftNumberField } from './controls/DraftField'
import { FIELD_CLASS, FIELD_ERROR_CLASS } from './controls/fieldClasses'

interface ExtraChannelsEditorProps {
  light: DmxFixture
  /** Emits the new list, or `undefined` when the list is emptied (never persist `[]`). */
  onChange: (extraChannels: ExtraChannel[] | undefined) => void
}

/**
 * Editor for a fixture's user-added channels (beyond its fixture type's fixed channel set). Renders
 * a row per {@link DmxFixture.extraChannels} entry (type picker + DMX channel number, plus a
 * constant value input for `fixed` channels), an "+ Add Channel" button, and a non-blocking warning
 * when a DMX number is assigned more than once. Duplicates of a type are allowed. Colour-less
 * fixtures (dedicated STROBE and SINGLE) only offer the "Dimmer" and "Fixed value" types. These are
 * all the channels a custom light has, and its first is the one a rig light is addressed by, so
 * that one needs a channel number.
 */
const ExtraChannelsEditor: React.FC<ExtraChannelsEditorProps> = ({ light, onChange }) => {
  const extras = light.extraChannels ?? []
  const custom = isCustomFixture(light)
  // A colour-less fixture takes dimmer and fixed (mode) channels only. A strobe speed channel is
  // added to a custom light alone, which has one at most.
  const hasStrobeRow = extras.some((extra) => extra.type === 'strobe')
  const offeredTypesFor = (row: ExtraChannel): readonly ExtraChannelType[] => {
    if (isColourlessFixture(light)) return ['dimmer', 'fixed']
    const strobeOffered = custom && (row.type === 'strobe' || !hasStrobeRow)
    return strobeOffered ? EXTRA_CHANNEL_TYPES : EXTRA_CHANNEL_TYPES.filter((t) => t !== 'strobe')
  }

  const emit = (next: ExtraChannel[]): void => onChange(next.length ? next : undefined)

  const handleAdd = (): void => {
    // The most common real-world addition for each fixture type: white on a colour fixture, a
    // second dimmer on a single channel light, a mode channel on a strobe, and a dimmer as the
    // first channel of a custom light. It starts on the first channel past the fixture's highest,
    // or at 0 (not used) when the fixture already reaches the end of the universe.
    const highest = highestChannelUsed(light)
    const channel = highest < DMX_CHANNEL_MAX ? highest + 1 : 0
    const startsWithDimmer =
      light.fixture === FixtureTypes.SINGLE || (custom && extras.length === 0)
    const seed: ExtraChannel = startsWithDimmer
      ? { type: 'dimmer', channel }
      : light.fixture === FixtureTypes.STROBE
        ? { type: 'fixed', channel, value: 0 }
        : { type: 'white', channel }
    emit([...extras, seed])
  }

  const handleTypeChange = (index: number, type: ExtraChannelType): void => {
    const next = extras.map((ec, i) => {
      if (i !== index) return ec
      if (type === 'fixed') return { type, channel: ec.channel, value: ec.value ?? 0 }
      // A dimmer channel carries the master dimmer's value as it stands and a strobe channel a
      // strobe speed: no held value, no trim.
      if (type === 'dimmer' || type === 'strobe') return { type, channel: ec.channel }
      // Drop the fixed value when leaving 'fixed'; keep brightness trim on colour emitters.
      const { value: _value, ...rest } = ec
      return { ...rest, type, channel: ec.channel }
    })
    emit(next)
  }

  const handleChannelChange = (index: number, channel: number): void => {
    emit(extras.map((ec, i) => (i === index ? { ...ec, channel } : ec)))
  }

  const handleValueChange = (index: number, value: number): void => {
    emit(extras.map((ec, i) => (i === index ? { ...ec, value } : ec)))
  }

  const handleRemove = (index: number): void => {
    emit(extras.filter((_, i) => i !== index))
  }

  const duplicates = findDuplicateChannelNumbers(light)

  return (
    <div className="space-y-2 max-w-[360px]">
      <h3 className="text-lg font-semibold text-gray-800 dark:text-gray-200">
        {custom ? 'Channels' : 'Additional Channels'}
      </h3>
      <p className="text-xs text-gray-600 dark:text-gray-400">
        {custom
          ? 'Add each channel this light has. Lights in a rig are addressed by the first one.'
          : 'If your light has more than the basic RGB channels, or it has more than one R/G/B channel, you can add additional channels here.'}
      </p>

      {/* One grid for every row, so the type, channel number and remove button of each line up
          whatever follows a row's channel number. */}
      {extras.length > 0 && (
        <div className="grid grid-cols-[minmax(0,1fr)_100px_auto_auto] items-center gap-2">
          {extras.map((extra, i) => {
            const label = extraChannelDisplayLabel(light, i)
            const isAddress = custom && i === 0
            return (
              <React.Fragment key={`extra-${i}`}>
                <select
                  aria-label={`${label} type`}
                  value={extra.type}
                  onChange={(e) => {
                    if (isExtraChannelType(e.target.value)) handleTypeChange(i, e.target.value)
                  }}
                  className={`${FIELD_CLASS} w-full min-w-0`}>
                  {offeredTypesFor(extra).map((type) => (
                    <option key={type} value={type}>
                      {EXTRA_CHANNEL_TYPE_LABELS[type]}
                    </option>
                  ))}
                </select>
                <DraftNumberField
                  aria-label={`${label} DMX channel`}
                  min={isAddress ? 1 : 0}
                  max={DMX_CHANNEL_MAX}
                  value={extra.channel}
                  onCommit={(channel) => handleChannelChange(i, channel)}
                  className={`${FIELD_CLASS} w-full`}
                  classNameWhenInvalid={`${FIELD_ERROR_CLASS} w-full`}
                />
                <span className="flex items-center space-x-2">
                  {isAddress ? (
                    <span className={UNUSED_CHANNEL_HINT_CLASS}>Address</span>
                  ) : (
                    extra.channel === 0 && (
                      <span className={UNUSED_CHANNEL_HINT_CLASS}>{UNUSED_CHANNEL_LABEL}</span>
                    )
                  )}
                  {extra.type === 'fixed' && extra.channel !== 0 && (
                    <span
                      className="flex items-center space-x-1"
                      title="DMX value 0 to 255 held on this channel whenever DMX output is running">
                      <span className="text-gray-600 dark:text-gray-400">=</span>
                      <DraftNumberField
                        aria-label={`${label} held value`}
                        min={0}
                        max={255}
                        value={extra.value ?? 0}
                        onCommit={(value) => handleValueChange(i, value)}
                        className={`${FIELD_CLASS} w-[80px]`}
                      />
                    </span>
                  )}
                </span>
                <button
                  type="button"
                  aria-label={`Remove ${label}`}
                  onClick={() => handleRemove(i)}
                  className="text-xs px-2 py-1 rounded-sm border border-gray-400 dark:border-gray-600 hover:bg-gray-200 dark:hover:bg-gray-600 text-red-500">
                  ✕
                </button>
              </React.Fragment>
            )
          })}
        </div>
      )}

      {duplicates.length > 0 && (
        <p className="text-xs text-orange-500 dark:text-orange-400">
          {duplicates.length === 1
            ? `Channel ${duplicates[0]} is assigned more than once.`
            : `Channels ${duplicates.join(', ')} are assigned more than once.`}
        </p>
      )}

      <button
        type="button"
        onClick={handleAdd}
        className="px-3 py-1 text-sm bg-blue-500 text-white rounded-sm hover:bg-blue-600">
        + Add Channel
      </button>
    </div>
  )
}

export default ExtraChannelsEditor
