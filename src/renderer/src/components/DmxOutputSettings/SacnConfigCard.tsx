import React from 'react'
import CollapsibleSenderCard from './CollapsibleSenderCard'
import { DraftNumberField, DraftTextField, type CommitOutcome } from '../controls/DraftField'
import { SACN_UNIVERSE_MAX, SACN_UNIVERSE_MIN } from '../../../../shared/sacnUniverse'

export interface SacnConfig {
  universe: number
  networkInterface?: string
  useUnicast?: boolean
  unicastDestination?: string
  /** Unified refresh rate (Hz), 10 to 44. */
  refreshRateHz: number
}

const FIELD_CLASS =
  'border border-gray-300 dark:border-gray-600 rounded-sm px-3 py-2 bg-white dark:bg-gray-700 text-gray-900 dark:text-white'

/** One interface address the picker offers. */
export interface SacnInterfaceOption {
  name: string
  value: string
  family: string
}

interface SacnConfigCardProps {
  config: SacnConfig
  /** The interfaces this machine has, or null until they are listed. */
  networkInterfaces: SacnInterfaceOption[] | null
  /** Main's label for the stored interface, once it has been listed for that value. */
  storedLabel?: string
  expanded: boolean
  onToggle: () => void
  onConfigChange: (field: keyof SacnConfig, value: string | number | boolean) => CommitOutcome
}

/**
 * The interface picker. A stored interface it does not list, such as a name an Alpha 7 file
 * stored, stays selected under main's label for it.
 */
const NetworkInterfacePicker: React.FC<{
  stored: string
  networkInterfaces: SacnInterfaceOption[] | null
  storedLabel: string | undefined
  onPick: (value: string) => void
}> = ({ stored, networkInterfaces, storedLabel, onPick }) => {
  const listed = networkInterfaces?.some((iface) => iface.value === stored) ?? false
  const keptLabel = storedLabel ?? stored
  return (
    <select
      value={stored}
      onChange={(e) => onPick(e.target.value)}
      aria-label="Network Interface"
      className="border border-gray-300 dark:border-gray-600 rounded-sm px-3 py-2 w-64 bg-white dark:bg-gray-700 text-gray-900 dark:text-white">
      <option value="">Auto-detect (recommended)</option>
      {stored !== '' && !listed && <option value={stored}>{keptLabel}</option>}
      {(networkInterfaces ?? []).map((iface) => (
        <option key={iface.value} value={iface.value}>
          {iface.name} ({iface.family})
        </option>
      ))}
    </select>
  )
}

export const SacnConfigCard: React.FC<SacnConfigCardProps> = ({
  config,
  networkInterfaces,
  storedLabel,
  expanded,
  onToggle,
  onConfigChange,
}) => (
  <CollapsibleSenderCard title="sACN Configuration" expanded={expanded} onToggle={onToggle}>
    <div className="space-y-4">
      <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
        Configure sACN network settings. By default, sACN broadcasts to the entire network. You can
        specify unicast destination for specific targeting. If you have multiple network interfaces,
        be sure to select the one that targets the network your sACN receiver is connected to.
      </p>
      <div className="grid grid-cols-1 gap-4">
        <div className="flex items-center gap-2">
          <label className="text-sm font-medium text-gray-700 dark:text-gray-300 w-20 shrink-0">
            Universe:
          </label>
          <DraftNumberField
            aria-label="Universe"
            value={config.universe}
            onCommit={(universe) => onConfigChange('universe', universe)}
            className={`${FIELD_CLASS} w-20`}
            min={SACN_UNIVERSE_MIN}
            max={SACN_UNIVERSE_MAX}
          />
          <p className="text-xs text-gray-500 dark:text-gray-400 ml-2">
            ({SACN_UNIVERSE_MIN} to {SACN_UNIVERSE_MAX})
          </p>
        </div>
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <label className="text-sm font-medium text-gray-700 dark:text-gray-300 w-20 shrink-0">
              Refresh Rate:
            </label>
            <DraftNumberField
              aria-label="Refresh Rate"
              value={config.refreshRateHz}
              onCommit={(hz) => onConfigChange('refreshRateHz', hz)}
              className={`${FIELD_CLASS} w-20`}
              min={10}
              max={44}
            />
            <span className="text-xs text-gray-500 dark:text-gray-400">Hz (10 to 44)</span>
          </div>
          <p className="text-xs text-gray-500 dark:text-gray-400 ml-22 max-w-lg leading-snug">
            If you see flickering, try lowering this value to 20. (Faster is always better)
          </p>
        </div>
        <div className="flex items-center gap-2">
          <label className="text-sm font-medium text-gray-700 dark:text-gray-300 w-20 shrink-0">
            Network Interface:
          </label>
          <NetworkInterfacePicker
            stored={config.networkInterface ?? ''}
            networkInterfaces={networkInterfaces}
            storedLabel={storedLabel}
            onPick={(value) => void onConfigChange('networkInterface', value)}
          />
        </div>
        <div className="space-y-3">
          <div className="flex items-center gap-2">
            <input
              type="checkbox"
              id="sacn-unicast"
              checked={config.useUnicast ?? false}
              onChange={(e) => void onConfigChange('useUnicast', e.target.checked)}
              className="form-checkbox h-4 w-4 text-blue-600 rounded-sm"
            />
            <label
              htmlFor="sacn-unicast"
              className="text-sm font-medium text-gray-700 dark:text-gray-300">
              Use Unicast Destination
            </label>
          </div>
          {config.useUnicast && (
            <div className="flex items-center gap-2 ml-6">
              <label className="text-sm font-medium text-gray-700 dark:text-gray-300 w-20 shrink-0">
                Destination IP:
              </label>
              <DraftTextField
                aria-label="Destination IP"
                value={config.unicastDestination ?? ''}
                onCommit={(destination) => onConfigChange('unicastDestination', destination)}
                className={`${FIELD_CLASS} w-48`}
                placeholder="192.168.1.100"
              />
            </div>
          )}
        </div>
      </div>
    </div>
  </CollapsibleSenderCard>
)

export default SacnConfigCard
