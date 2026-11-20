import equal from 'fast-deep-equal'
import {
  anchorChannel,
  isCustomFixture,
  ConfigLightLayoutType,
  ConfigStrobeType,
  DmxFixture,
  DmxLight,
  DmxRig,
  LightingConfiguration,
  SavedFixture,
} from '../../../../photonics-dmx/types'
import {
  channelsOutsideUniverse,
  deriveChannelLayoutForMaster,
  deriveExtraChannelsForMaster,
  highestChannelUsed,
  maxMasterDimmerForTemplate,
  templatePlacesRigLights,
} from '../../../../photonics-dmx/helpers/rigTemplateSync'
import { strobesOnStrobeCues } from '../../../../photonics-dmx/helpers/strobeChannelRigInspection'

/**
 * The lights whose address leaves channels their template routes outside the universe, by
 * position. Nothing is written for those channels.
 */
export function lightsOutsideUniverse(lights: DmxLight[], templates: DmxFixture[]): DmxLight[] {
  return lights
    .filter((light) => {
      const template = templates.find((t) => t.id === light.fixtureId)
      return template !== undefined && channelsOutsideUniverse(light, template).length > 0
    })
    .sort((a, b) => a.position - b.position)
}

/**
 * What the field a light's address is typed into is called. A custom light has no master dimmer,
 * so a list with one in it speaks of the address.
 */
export function addressFieldName(lights: readonly DmxFixture[]): string {
  return lights.some(isCustomFixture) ? 'address' : 'Master Dimmer channel'
}

export const LIGHT_LAYOUTS: ConfigLightLayoutType[] = [
  { id: 'front', label: 'Front only' },
  { id: 'two-rows', label: 'Two Rows (one in front of the other)' },
  { id: 'stacked', label: 'Stacked (one on top of the other)' },
  { id: 'front-back', label: 'Front and Back (back lights behind audience)' },
]

export function isTwoRowPrimaryLayout(layoutId: string): boolean {
  return layoutId === 'two-rows' || layoutId === 'front-back' || layoutId === 'stacked'
}

/** The positions of the lights built from one template, and that template's id and name. */
export interface TemplateLightPositions {
  templateId: string
  name: string
  positions: number[]
}

/**
 * The lights whose template has no master dimmer channel, grouped by template. Such a light is
 * unplaced and stays dark until the template has one ({@link templatePlacesRigLights}).
 */
export function lightsOfTemplatesWithoutMaster(
  lights: DmxLight[],
  templates: DmxFixture[],
): TemplateLightPositions[] {
  const byTemplate = new Map<string, TemplateLightPositions>()
  for (const light of lights) {
    const template = templates.find((t) => t.id === light.fixtureId)
    if (!template || templatePlacesRigLights(template)) continue
    const group = byTemplate.get(light.fixtureId) ?? {
      templateId: light.fixtureId,
      name: template.name,
      positions: [],
    }
    group.positions.push(light.position)
    byTemplate.set(light.fixtureId, group)
  }
  const groups = [...byTemplate.values()]
  for (const { positions } of groups) positions.sort((a, b) => a - b)
  return groups
}

export function splitLights(count: number, assignedBack: number | 'None') {
  if (assignedBack === 'None' || assignedBack === 0) {
    return { frontCount: count, backCount: 0 }
  }
  const frontCount = count - assignedBack
  const backCount = assignedBack
  return { frontCount, backCount }
}

/**
 * Build the working `allPrimaryLights` list from a saved `LightingConfiguration`.
 * Only include dedicated strobe entries when the strobe mode is `Dedicated` (avoids AllCapable duplicates).
 */
export function buildMergedPrimaryLightsFromConfig(
  config: Pick<LightingConfiguration, 'frontLights' | 'backLights' | 'strobeLights' | 'strobeType'>,
): (DmxLight & { group: 'front' | 'back' | 'strobe' })[] {
  const front = config.frontLights || []
  const back = config.backLights || []
  const strobe = config.strobeLights || []
  const strobeForMerge =
    config.strobeType === ConfigStrobeType.Dedicated
      ? strobe.map((l) => ({ ...l, group: 'strobe' as const }))
      : []
  return [
    ...front.map((l) => ({ ...l, group: 'front' as const })),
    ...back.map((l) => ({ ...l, group: 'back' as const })),
    ...strobeForMerge,
  ]
}

/** Addresses land on 1, 11, 21 … so a rig's numbering stays readable at a glance. */
const ADDRESS_STEP = 10

/**
 * Master dimmer for a light joining `existingLights`: the first address past everything already
 * placed, rounded up to the next step boundary. Deriving it from the lights themselves is what keeps
 * a fixture wider than the step from landing inside its neighbour, and it respects hand-edited
 * addresses that no counter could know about.
 *
 * `capped` means the template does not fit before the end of the universe, so the address was
 * pulled back and overlaps whatever is already there. Callers surface that rather than placing a
 * light that silently shares channels.
 */
export function nextMasterDimmerForNewLight(
  existingLights: DmxLight[],
  template: DmxFixture,
): { master: number; capped: boolean } {
  let highest = 0
  for (const light of existingLights) {
    highest = Math.max(highest, highestChannelUsed(light))
  }
  const stepped = Math.ceil(highest / ADDRESS_STEP) * ADDRESS_STEP + 1
  const max = maxMasterDimmerForTemplate(template)
  return stepped > max ? { master: max, capped: true } : { master: stepped, capped: false }
}

/**
 * Create one new `DmxLight` row for the layout editor from the user's fixture list, addressed clear
 * of `existingLights` and `otherLights`. Callers adding several in a pass include the ones they
 * have just built in `existingLights`.
 *
 * `existingLights` also sets the new light's position and which template it takes. `otherLights`
 * are rows it only has to stay clear of, such as the dedicated strobes beside a primary light.
 */
export function createDmxLightInstance(
  group: 'front' | 'back' | 'strobe',
  existingLights: DmxLight[],
  myFixtures: SavedFixture[],
  otherLights: DmxLight[] = [],
): { light: DmxLight & { group: 'front' | 'back' | 'strobe' }; addressCapped: boolean } {
  if (myFixtures.length === 0) {
    throw new Error('myFixtures must be non-empty to create a light instance')
  }
  const totalExisting = existingLights.length
  const templateIndex = totalExisting % myFixtures.length
  const selectedFixture = myFixtures[templateIndex]
  const { master: newMasterDimmer, capped: addressCapped } = nextMasterDimmerForNewLight(
    [...existingLights, ...otherLights],
    selectedFixture,
  )
  const extraChannels = deriveExtraChannelsForMaster(
    selectedFixture.extraChannels,
    anchorChannel(selectedFixture),
    newMasterDimmer,
  )

  return {
    light: {
      id: crypto.randomUUID(),
      fixtureId: selectedFixture.id,
      position: totalExisting + 1,
      ...deriveChannelLayoutForMaster(selectedFixture, newMasterDimmer),
      label: selectedFixture.label,
      name: selectedFixture.name,
      isStrobeEnabled: selectedFixture.isStrobeEnabled,
      group,
      config: selectedFixture.config || undefined,
      universe: selectedFixture.universe,
      mount: 'floor' as const,
      ...(extraChannels ? { extraChannels } : {}),
    },
    addressCapped,
  }
}

export function createDefaultDmxRig(): DmxRig {
  return {
    id: crypto.randomUUID(),
    name: 'Default Rig',
    active: true,
    config: {
      numLights: 0,
      lightLayout: { id: 'front', label: 'Front only' },
      strobeType: ConfigStrobeType.None,
      frontLights: [],
      backLights: [],
      strobeLights: [],
    },
  }
}

/**
 * The name New Rig gives a rig: "Rig N", counting on from the rigs there are and skipping any
 * number a rig already carries (compared without case), so a delete never leads to a repeat.
 */
export function newRigName(existingNames: readonly string[]): string {
  const taken = new Set(existingNames.map((name) => name.trim().toLowerCase()))
  let n = existingNames.length + 1
  while (taken.has(`rig ${n}`)) n += 1
  return `Rig ${n}`
}

/**
 * Re-exported from the shared rig import/export core (its canonical home) so existing callers here
 * keep importing it from `lightsLayoutHelpers`.
 */
export { mapLightsToNewIdsForSave } from '../../../../photonics-dmx/helpers/rigImportExport'
import { mapLightsToNewIdsForSave } from '../../../../photonics-dmx/helpers/rigImportExport'

/**
 * The lights a rig of `strobeType` lists as its strobe lights: none at all, every primary that
 * strobes in a Strobe Enabled Lights rig, or the dedicated strobe group.
 */
export function strobeLightsForMode(lights: DmxLight[], strobeType: ConfigStrobeType): DmxLight[] {
  if (strobeType === ConfigStrobeType.AllCapable) {
    return lights.filter((l) => l.group !== 'strobe' && strobesOnStrobeCues(l, strobeType, false))
  }
  if (strobeType === ConfigStrobeType.Dedicated) {
    return lights.filter((l) => l.group === 'strobe')
  }
  return []
}

/**
 * The editor's lights that a rig of `strobeType` saves. The strobe group belongs to Dedicated
 * mode, so in any other mode it is held for a switch back but saved nowhere.
 */
export function lightsSavedForMode(lights: DmxLight[], strobeType: ConfigStrobeType): DmxLight[] {
  if (strobeType === ConfigStrobeType.Dedicated) return lights
  return lights.filter((l) => l.group !== 'strobe')
}

/**
 * The config a save writes, from the lights currently on the editor canvas.
 *
 * Which lights count as strobes follows {@link strobeLightsForMode}. Saved lights are given fresh
 * ids, and a light that appears in two groups keeps one id across them.
 */
export function buildRigConfigForSave(
  primaryLights: DmxLight[],
  strobeType: ConfigStrobeType,
  numLights: number | null,
  layoutId: string,
): LightingConfiguration {
  const strobeSource = strobeLightsForMode(primaryLights, strobeType)
  const idMap: Record<string, string> = {}
  return {
    numLights: numLights || 0,
    lightLayout: LIGHT_LAYOUTS.find((layout) => layout.id === layoutId) || LIGHT_LAYOUTS[0],
    strobeType,
    frontLights: mapLightsToNewIdsForSave(
      primaryLights.filter((l) => l.group === 'front'),
      idMap,
    ),
    backLights: mapLightsToNewIdsForSave(
      primaryLights.filter((l) => l.group === 'back'),
      idMap,
    ),
    strobeLights: mapLightsToNewIdsForSave(strobeSource, idMap),
  }
}

export function lightingConfigsEqual(a: LightingConfiguration, b: LightingConfiguration): boolean {
  return equal(a, b)
}
