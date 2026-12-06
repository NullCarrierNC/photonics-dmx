/**
 * Migrations checked at every launch, once each config file is open and before anything reads them.
 *
 * These are shape migrations that `ConfigFile.applyMigration` cannot do on its own, either because
 * they span two files or because they need data the envelope migration has no access to. Each takes
 * the files it touches rather than the whole manager.
 */
import type { ConfigFile } from './ConfigFile'
import type {
  DmxFixture,
  DmxRig,
  DmxRigsConfig,
  LightingConfiguration,
} from '../../photonics-dmx/types'
import { createLogger } from '../../shared/logger'

const log = createLogger('ConfigurationManager')

/** The user-defined fixture library, as persisted. */
export interface UserLightsConfig {
  lights: DmxFixture[]
}

/**
 * Builds the first rig from the lighting layout of a build that predates rigs. It runs only at the
 * launch that finds no rigs file at all, so a rigs file emptied by the user, or set aside as
 * corrupt, never brings the old layout back. `openLegacyLayout` opens that build's
 * `lightsLayout.json` read-only, and only this launch opens it.
 */
export function migrateToDmxRigs(
  dmxRigs: ConfigFile<DmxRigsConfig>,
  openLegacyLayout: () => ConfigFile<LightingConfiguration>,
): void {
  if (dmxRigs.wasFoundAtLoad()) {
    return
  }

  const layout = openLegacyLayout().get()
  const lightCount =
    layout.frontLights.length + layout.backLights.length + layout.strobeLights.length
  if (layout.numLights === 0 && lightCount === 0) {
    return
  }

  const defaultRig: DmxRig = {
    id: crypto.randomUUID(),
    name: 'Default Rig',
    active: true,
    config: layout,
  }
  // Unstamped, so the rigs migrations bring it onto the current schema, the legacy `front-back`
  // rename included.
  dmxRigs.applyLoadMigration({ rigs: [defaultRig] })
  log.info('[Photonics Config] Migrated existing layout to default DMX rig')
}
