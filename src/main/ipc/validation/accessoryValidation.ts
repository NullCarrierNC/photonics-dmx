/**
 * The DMX accessory list a save carries. The checks live in `accessoryParsing`, which the
 * accessories file's load runs too.
 */
import type { DmxAccessory } from '../../../photonics-dmx/types/accessories'
import { parseDmxAccessoryList } from '../../../photonics-dmx/helpers/accessoryParsing'
import type { BlackoutShortcutBinding } from '../../../shared/blackoutShortcut'
import type { ValidationResult } from './primitives'

/** Refuses an enabled accessory holding a key the blackout key takes. */
export function validateDmxAccessoriesPayload(
  data: unknown,
  blackout: BlackoutShortcutBinding,
): ValidationResult<DmxAccessory[]> {
  return parseDmxAccessoryList(data, 'accessories', blackout)
}
