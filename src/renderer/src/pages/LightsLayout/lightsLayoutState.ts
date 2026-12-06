import type { DmxLight } from '../../../../photonics-dmx/types'

/**
 * Reassigns front vs back for non-strobe primary rows without mutating the input.
 */
export function reassignNonStrobeGroups(
  nonStrobeSorted: DmxLight[],
  frontCount: number,
  backCount: number,
): DmxLight[] {
  let f = frontCount
  let b = backCount
  return nonStrobeSorted.map((light, idx) => {
    let group: 'front' | 'back'
    if (f > 0) {
      group = 'front'
      f--
    } else if (b > 0) {
      group = 'back'
      b--
    } else {
      group = 'front'
    }
    return { ...light, group, position: idx + 1 }
  })
}

/**
 * In dedicated strobe mode, strobe group rows are strobe-enabled, without mutating. Each keeps its
 * template's fixture type.
 */
export function mapDedicatedStrobeGroupRows(lights: DmxLight[]): DmxLight[] {
  return lights.map((light) =>
    light.group === 'strobe' ? { ...light, isStrobeEnabled: true } : light,
  )
}

/**
 * Drops dedicated strobe rows down to `keep`, from the highest position first, so the earlier
 * strobes keep their addresses and hand-set channels. Leaves every other row as it is.
 */
export function dropHighestStrobes(lights: DmxLight[], keep: number): DmxLight[] {
  const strobes = lights.filter((light) => light.group === 'strobe')
  const surplus = Math.max(0, strobes.length - keep)
  const dropped = new Set([...strobes].sort((a, b) => b.position - a.position).slice(0, surplus))
  return lights.filter((light) => !dropped.has(light))
}
