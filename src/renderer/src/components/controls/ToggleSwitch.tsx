import React from 'react'

export interface ToggleSwitchProps {
  label: string
  checked: boolean
  onToggle: () => void
  disabled?: boolean
  /** Smaller label and switch, for inline rows such as the calibration wizard. */
  compact?: boolean
  /**
   * The status bar's look: the switch leads its label, and the light label turns green while the
   * switch is on.
   */
  statusBar?: boolean
  /** An on switch whose output is not getting through, drawn amber. */
  warning?: boolean
}

/**
 * The sliding on/off switch used across the settings surfaces.
 *
 * The output sender, game listener and audio switches draw from here, so the colour animation and
 * the label spacing match where they share a row. The game mode, smoothing and cue editor toolbar
 * switches draw their own.
 */
export const ToggleSwitch: React.FC<ToggleSwitchProps> = ({
  label,
  checked,
  onToggle,
  disabled = false,
  compact = false,
  statusBar = false,
  warning = false,
}) => {
  const labelColour = disabled
    ? 'text-gray-500'
    : statusBar
      ? checked
        ? warning
          ? 'text-amber-400'
          : 'text-green-400'
        : 'text-gray-100'
      : 'text-gray-900 dark:text-gray-100'
  const onColour = warning ? 'bg-amber-500' : 'bg-green-500'
  const labelElement = (
    <label
      className={`${compact ? 'text-sm font-medium' : 'text-lg font-semibold'} ${labelColour}`}>
      {label}
    </label>
  )
  const switchElement = (
    <button
      type="button"
      role="switch"
      onClick={onToggle}
      disabled={disabled}
      aria-checked={checked}
      aria-label={label}
      className={`${compact ? 'w-9 h-5' : 'w-12 h-6'} rounded-full transition-colors ${
        checked ? onColour : 'bg-gray-400'
      } relative focus:outline-hidden focus-visible:ring-2 focus-visible:ring-blue-500 ${disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}>
      <div
        className={`${compact ? 'w-5 h-5' : 'w-6 h-6'} bg-white rounded-full shadow-md transform transition-transform duration-200 ${
          checked ? (compact ? 'translate-x-4' : 'translate-x-6') : 'translate-x-0'
        }`}></div>
    </button>
  )

  if (statusBar) {
    return (
      <div className="flex items-center gap-2">
        {switchElement}
        {labelElement}
      </div>
    )
  }
  return (
    <div
      className={
        compact
          ? 'flex items-center gap-2 justify-between'
          : 'flex items-center gap-4 justify-between'
      }>
      {labelElement}
      {switchElement}
    </div>
  )
}
