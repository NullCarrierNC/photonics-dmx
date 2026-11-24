/**
 * Data extraction utilities for the node execution engine.
 * Extracts values from CueData, AudioCueData, and configuration.
 */

import { DmxLightManager } from '../../../controllers/DmxLightManager'
import { CueData } from '../../types/cueTypes'
import { AudioCueData } from '../../types/audioCueTypes'
import { TrackedLight } from '../../../types'
import { NodeCueMode } from '../../types/nodeCueTypes'
import { parsePatternPropertyId, configLightGroupToLocationGroups } from '../utils/patternUtils'
import { getCueDomain } from '../../domains'
import { CONFIG_LIGHT_ARRAY_GROUPS } from '../../../constants/nodeConstants'
import {
  firstFlashMs,
  shortestShownMs,
  shortestStrobeHalfMs,
} from '../../../controllers/outputPacing'
import type { ILightingController } from '../../../controllers/sequencer/interfaces'
import { CLOCK_RATE_MS_DEFAULT } from '../../../../shared/clockRate'
import type { UnknownValueWarnings } from './valueResolver'

/** What flash sizes are read from: a sequencer's frame interval and output rate. */
export type FlashTiming = Pick<ILightingController, 'getFrameIntervalMs' | 'getOutputRateHz'>

/**
 * Resolve a cue-data property against the family the running cue belongs to.
 *
 * `mode` is the cue's declared domain, carried from the file it was loaded from, so a frame missing
 * an optional field still resolves against the right family and yarg is distinguishable from rb3.
 * Adding a mode needs no edit here: the descriptor it registers supplies the extractor.
 */
export function extractCueDataValue(
  property: string,
  cueData: CueData | AudioCueData,
  cueId: string,
  mode: NodeCueMode,
): number | string | boolean | undefined {
  return getCueDomain(mode).extractCueData(property, cueData, cueId)
}

/**
 * Extract config data value based on property.
 * Returns either a number (for counts and timings) or TrackedLight[] (for arrays).
 * Uses shared constants for DRY pattern filter handling.
 *
 * @param unknownValues The running cue's, which says whether it draws on the strobe group.
 * @param sequencer The running sequencer, whose frame interval and output rate size
 *   `shortest-flash-ms`, `shortest-strobe-half-ms` and `first-flash-ms`. A graph run without one
 *   takes the default clock rate with every frame sent.
 */
export function extractConfigDataValue(
  property: string,
  lightManager: DmxLightManager,
  unknownValues: UnknownValueWarnings,
  sequencer?: FlashTiming,
): number | TrackedLight[] {
  const frameMs = (): number => sequencer?.getFrameIntervalMs() ?? CLOCK_RATE_MS_DEFAULT
  // Handle base properties
  switch (property) {
    case 'shortest-flash-ms':
      return shortestShownMs(frameMs(), sequencer?.getOutputRateHz() ?? 0)
    case 'shortest-strobe-half-ms':
      return shortestStrobeHalfMs(frameMs(), sequencer?.getOutputRateHz() ?? 0)
    case 'first-flash-ms':
      return firstFlashMs(frameMs(), sequencer?.getOutputRateHz() ?? 0)
    case 'total-lights':
      return lightManager.getLightsInGroup(['front', 'back']).length
    case 'front-lights-count':
      return lightManager.getLightsInGroup('front').length
    case 'back-lights-count':
      return lightManager.getLightsInGroup('back').length
  }

  const wholeGroups = CONFIG_LIGHT_ARRAY_GROUPS.get(property)
  if (wholeGroups) {
    return lightManager.getLightsInGroup(unknownValues.drawableGroups(wholeGroups))
  }

  // Try to parse as a pattern filter property (DRY approach)
  const parsed = parsePatternPropertyId(property)
  if (parsed) {
    const locationGroups = configLightGroupToLocationGroups(parsed.group)
    return lightManager.getLights(locationGroups, parsed.target)
  }

  return 0
}
