import type { LightingPreferences } from '../atoms'

/** The preferences that decide which controls can make a rig active. */
export type RigModePrefs = Pick<
  LightingPreferences,
  'advancedModeEnabled' | 'allowMultipleActiveRigs'
>

/**
 * What a page or window says while no rig is active, naming the controls that make one active in
 * this mode. The Active DMX Rig picker shows while one rig may be active, and Active Rigs in
 * Preferences shows with Advanced Mode.
 */
export function noActiveRigMessage({
  advancedModeEnabled = false,
  allowMultipleActiveRigs = false,
}: RigModePrefs): string {
  if (!allowMultipleActiveRigs) {
    return advancedModeEnabled
      ? 'No rig is active. Choose one with Active DMX Rig on DMX Preview, or under Active Rigs in Preferences.'
      : 'No rig is active. Choose one with Active DMX Rig on DMX Preview.'
  }
  return advancedModeEnabled
    ? 'No rig is active. Make one active under Active Rigs in Preferences.'
    : 'No rig is active. Turn on Advanced Mode on the Advanced tab of Preferences, then make one active under Active Rigs.'
}
