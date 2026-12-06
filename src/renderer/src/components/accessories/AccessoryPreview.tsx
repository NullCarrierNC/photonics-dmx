import React from 'react'
import { useAtomValue } from 'jotai'
import type { DmxAccessory } from '../../../../photonics-dmx/types/accessories'
import { WIRE_SENDER_IDS } from '../../../../photonics-dmx/types'
import type { AccessoryPreviewValues } from '../../../../shared/ipcTypes'
import { accessoriesAtom } from '../../state/accessories'
import { useAccessoryDmxValues } from '../../hooks/useAccessoryDmxValues'
import { routesTo } from './accessoryRouting'

/** The value an adapter the accessory routes to carries on its channel, the first one found. */
function valueOn(
  values: AccessoryPreviewValues,
  accessory: DmxAccessory,
  channel: number,
): number | undefined {
  for (const id of WIRE_SENDER_IDS) {
    const value = routesTo(accessory, id) ? values[id]?.[channel] : undefined
    if (value !== undefined) return value
  }
  return undefined
}

/** Whether the wire carries a triggered accessory's on value on a channel that has one. */
function isFiring(accessory: DmxAccessory, values: AccessoryPreviewValues): boolean {
  if (accessory.type === 'fixed') return false
  return accessory.channels.some(
    ({ channel, onValue, offValue }) =>
      onValue !== offValue && valueOn(values, accessory, channel) === onValue,
  )
}

function useEnabledAccessories(): DmxAccessory[] {
  return useAtomValue(accessoriesAtom).filter((accessory) => accessory.enabled)
}

/**
 * A card of one chip per enabled accessory under the 2D and 3D preview. A triggered one lights
 * while it fires, and a fixed value one shows the values the wire carries.
 */
export const AccessoryPreviewStrip: React.FC = () => {
  const accessories = useEnabledAccessories()
  return accessories.length === 0 ? null : <PreviewStrip accessories={accessories} />
}

const PreviewStrip: React.FC<{ accessories: DmxAccessory[] }> = ({ accessories }) => {
  const values = useAccessoryDmxValues()
  return (
    <section className="mt-4 flex flex-wrap items-center gap-2 rounded-lg bg-gray-200 dark:bg-gray-700 px-4 py-3">
      <h3 className="text-sm font-semibold text-gray-800 dark:text-gray-200">Accessories:</h3>
      <ul aria-label="DMX accessories" className="flex flex-wrap gap-2">
        {accessories.map((accessory) => {
          const firing = isFiring(accessory, values)
          return (
            <li
              key={accessory.id}
              data-firing={firing}
              className={`flex items-center gap-1 px-2 py-1 rounded-full text-xs ${
                firing
                  ? 'bg-amber-400 text-gray-900 font-semibold'
                  : 'bg-gray-300 text-gray-700 dark:bg-gray-600 dark:text-gray-200'
              }`}>
              {accessory.name}
              {accessory.type === 'fixed' &&
                accessory.channels.map(({ channel }) => (
                  <span key={channel} className="opacity-70">
                    #{channel}={valueOn(values, accessory, channel) ?? 0}
                  </span>
                ))}
            </li>
          )
        })}
      </ul>
    </section>
  )
}

/** Each enabled accessory's channels and the values the wire carries, under the channel table. */
export const AccessoryChannelsPreview: React.FC = () => {
  const accessories = useEnabledAccessories()
  return accessories.length === 0 ? null : <ChannelsPreview accessories={accessories} />
}

const ChannelsPreview: React.FC<{ accessories: DmxAccessory[] }> = ({ accessories }) => {
  const values = useAccessoryDmxValues()
  return (
    <section className="mt-4">
      <h3 className="text-lg font-semibold mb-2 text-gray-800 dark:text-gray-200">Accessories</h3>
      {accessories.map((accessory) => (
        <div key={accessory.id} className="p-4 border rounded-lg shadow-sm mb-4">
          <h4 className="font-semibold mb-2 text-gray-800 dark:text-gray-200">{accessory.name}</h4>
          <ul className="space-y-1">
            {accessory.channels.map(({ channel }) => (
              <li key={channel} className="flex justify-between gap-2">
                <span className="text-gray-700 dark:text-gray-300">
                  Channel <span className="text-xs text-gray-500">(#{channel})</span>:
                </span>
                <span>{valueOn(values, accessory, channel) ?? 0}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  )
}
