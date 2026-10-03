import { describe, expect, it } from '@jest/globals'
import { isCueTypeSelectable } from './cueUtils'
import { getCueDomain } from '../../../../../photonics-dmx/cues/domains'
import { CueType } from '../../../../../photonics-dmx/cues/types/cueTypes'
import {
  isCueType,
  isHandlerOwnedCueType,
} from '../../../../../photonics-dmx/cues/types/cueTypeCatalog'

const offeredYargLightingTypes = (): string[] =>
  getCueDomain('yarg').cueTypesFor('lighting', { extraTypes: [] }).filter(isCueTypeSelectable)

describe('isCueTypeSelectable', () => {
  it('offers no cue type the cue handler plays itself', () => {
    const handlerOwned = offeredYargLightingTypes().filter(
      (type) => isCueType(type) && isHandlerOwnedCueType(type),
    )
    expect(handlerOwned).toEqual([])
  })

  it('offers the chart and strobe cues', () => {
    expect(offeredYargLightingTypes()).toEqual(
      expect.arrayContaining([CueType.Default, CueType.Verse, CueType.Strobe_Fast]),
    )
  })
})
