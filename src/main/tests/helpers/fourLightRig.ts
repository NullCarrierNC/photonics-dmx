import { DmxLightManager } from '../../../photonics-dmx/controllers/DmxLightManager'
import { makeRig } from '../../../photonics-dmx/tests/helpers/multiRigFixtures'

/** The light manager of a four-light rig, the smallest rig RB3 direct mode runs on. */
export function fourLightManager(): DmxLightManager {
  const rig = makeRig({ id: 'stub', frontCount: 4 })
  return new DmxLightManager(rig.config, rig.name, rig.id)
}
