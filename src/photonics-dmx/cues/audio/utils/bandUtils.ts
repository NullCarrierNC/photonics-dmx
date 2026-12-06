import type { Brightness } from '../../../types'
import { getGlobalBrightnessConfig } from '../../../helpers'
import { DEFAULT_BRIGHTNESS_LEVELS } from '../../../../shared/brightnessLevels'

export const clamp01 = (value: number): number => Math.max(0, Math.min(1, value))

const DEFAULT_BRIGHTNESS_MAP = DEFAULT_BRIGHTNESS_LEVELS

/** The brightness levels the map holds a value for. 'linear' is the unquantized response, so it has
 *  no step and cannot index the map. */
type DiscreteBrightness = Exclude<Brightness, 'linear'>

const DISCRETE_LEVELS: DiscreteBrightness[] = ['low', 'medium', 'high', 'max']

/**
 * Map a normalized value (0–1) to an intensity scale.
 * When linearResponse is false, quantizes to discrete brightness steps.
 */
export const getIntensityScale = (value: number, linearResponse: boolean): number => {
  const normalized = clamp01(value)
  if (linearResponse) {
    return normalized
  }

  const step = Math.min(4, Math.floor(normalized * 5))
  if (step === 0) {
    return 0
  }

  const brightnessMap = getGlobalBrightnessConfig() || DEFAULT_BRIGHTNESS_MAP
  const level = DISCRETE_LEVELS[step - 1]
  const maxValue = brightnessMap.max || DEFAULT_BRIGHTNESS_MAP.max
  const levelValue = brightnessMap[level] || DEFAULT_BRIGHTNESS_MAP[level]

  return levelValue / maxValue
}
