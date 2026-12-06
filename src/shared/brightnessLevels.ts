/**
 * The DMX value each named brightness level lights at by default, read by the stored preference
 * default, the engine's colour lookup before preferences load, the audio band steps and the
 * settings panel's reset alike. The audio band steps read each level as a fraction of Max.
 */

export interface BrightnessLevels {
  low: number
  medium: number
  high: number
  max: number
}

export const DEFAULT_BRIGHTNESS_LEVELS: Readonly<BrightnessLevels> = Object.freeze({
  low: 40,
  medium: 100,
  high: 200,
  max: 255,
})
