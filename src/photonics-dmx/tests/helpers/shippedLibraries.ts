import * as path from 'path'
import { ShippedNodeFiles } from '../../cues/node/loader/shippedNodeFiles'

const DEFAULTS = path.resolve(__dirname, '../../../../resources/defaults')

let shipped: ShippedNodeFiles | undefined

/** The libraries this build ships, read once from the project's defaults. */
export function shippedLibraries(): ShippedNodeFiles {
  shipped ??= ShippedNodeFiles.read(DEFAULTS)
  return shipped
}
