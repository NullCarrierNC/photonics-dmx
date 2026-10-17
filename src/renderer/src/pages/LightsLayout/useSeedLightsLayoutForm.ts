import { useCallback } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import { ConfigStrobeType } from '../../../../photonics-dmx/types'
import type { DmxLight, LightingConfiguration } from '../../../../photonics-dmx/types'
import { buildMergedPrimaryLightsFromConfig, isTwoRowPrimaryLayout } from './lightsLayoutHelpers'

/**
 * Returns the function that loads a rig config into the form state and the working
 * `allPrimaryLights` array, within the caller's update.
 */
export function useSeedLightsLayoutForm(
  setSelectedCount: Dispatch<SetStateAction<number | null>>,
  setSelectedLayout: Dispatch<SetStateAction<string>>,
  setAssignedToBack: Dispatch<SetStateAction<number | 'None'>>,
  setSelectedStrobe: Dispatch<SetStateAction<ConfigStrobeType>>,
  setDedicatedStrobeCount: Dispatch<SetStateAction<number>>,
  setAllPrimaryLights: Dispatch<SetStateAction<DmxLight[]>>,
): (config: LightingConfiguration) => void {
  return useCallback(
    (config: LightingConfiguration) => {
      setSelectedCount(config.numLights > 0 ? config.numLights : null)
      setSelectedLayout(config.lightLayout.id)
      setSelectedStrobe(config.strobeType)

      if (isTwoRowPrimaryLayout(config.lightLayout.id)) {
        setAssignedToBack(config.backLights.length > 0 ? config.backLights.length : 'None')
      } else {
        setAssignedToBack('None')
      }

      setAllPrimaryLights(buildMergedPrimaryLightsFromConfig(config))

      const strobe = config.strobeLights || []
      if (config.strobeType === ConfigStrobeType.Dedicated) {
        setDedicatedStrobeCount(strobe.length > 0 ? strobe.length : 0)
      } else {
        setDedicatedStrobeCount(0)
      }
    },
    [
      setAllPrimaryLights,
      setAssignedToBack,
      setDedicatedStrobeCount,
      setSelectedCount,
      setSelectedLayout,
      setSelectedStrobe,
    ],
  )
}
