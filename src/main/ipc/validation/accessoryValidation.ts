/**
 * The DMX accessory list a save carries. The checks live in `accessoryParsing`, which the
 * accessories file's load runs too.
 */
import type { DmxAccessory } from '../../../photonics-dmx/types/accessories'
import { parseDmxAccessoryList } from '../../../photonics-dmx/helpers/accessoryParsing'
import type { ValidationResult } from './primitives'

export function validateDmxAccessoriesPayload(data: unknown): ValidationResult<DmxAccessory[]> {
  return parseDmxAccessoryList(data, 'accessories')
}
