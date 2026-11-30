import React from 'react'
import { useAtomValue } from 'jotai'
import { lightingPrefsAtom } from '../../atoms'

/**
 * Intro copy and usage notes for the Light Layout tab.
 */
const LightsLayoutIntro: React.FC = () => {
  const rb3DirectMode = useAtomValue(lightingPrefsAtom).rb3Prefs?.processingMode === 'direct'

  return (
    <>
      <p className="text-sm text-gray-600 dark:text-gray-400 mb-2">
        The Light Layout allows you to assign the lights you created in Light Templates to specific
        lighting fixture positions and to configure their DMX starting channel, so each light is
        unique.
      </p>
      <p className="text-sm text-gray-600 dark:text-gray-400 mb-2">
        The light's first channel, usually the Master Dimmer, acts like the light&apos;s index, and
        all other channels will be calculated for you automatically.
      </p>
      <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
        E.g. If you defined your light as MasterDimmer=1, Red=2, Green=3, Blue=4 and here you set
        Front 1 Master Dimmer to 11, your R/G/B channels automatically become 12/13/14.
      </p>
      <p className="text-sm mb-2 italic font-bold text-orange-400">
        YARG &amp; RB3 can scale from 2 lights up, but we recommend and have tested mostly 4 and 8
        light configurations. A minimum of 4 lights is recommended.
      </p>
      {rb3DirectMode && (
        <p className="text-sm mb-2 italic font-bold text-orange-400">
          In the legacy Direct Processing mode, RB3 needs at least 4 lights in your layout. With 5
          to 7 lights it drives the 4 lowest positions, and with more than 8 the 8 lowest.
        </p>
      )}
      <p className="text-sm mb-4 italic font-bold text-amber-700 dark:text-yellow-400">
        For the most Stage Kit like experience: assign 4 lights to the front/top. If you have 8,
        assign the remaining 4 to the back/bottom.
      </p>
    </>
  )
}

export default LightsLayoutIntro
