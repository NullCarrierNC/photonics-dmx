import { describe, expect, it } from '@jest/globals'
import { StageKitLightMapper } from '../../processors/StageKitLightMapper'

describe('StageKitLightMapper description', () => {
  it('names the four-light chase order the mapper produces', () => {
    const mapper = new StageKitLightMapper(4)
    const labels = StageKitLightMapper.getAllStageKitLedPositions().map(
      (led) => mapper.mapSingleLedToDmx4Light(led) + 1,
    )

    expect(mapper.getMappingDescription()).toContain(labels.join('→'))
  })

  it('names the LEDs each of the four lights carries', () => {
    const mapper = new StageKitLightMapper(4)

    for (const { dmxIndex, stageKitLeds } of mapper.getDmxLightMappingDetails()) {
      expect(mapper.mapLedPositionsToDmxLights(stageKitLeds)).toEqual([dmxIndex])
    }
  })
})
