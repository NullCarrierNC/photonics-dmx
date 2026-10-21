import React from 'react'
import { useAtomValue } from 'jotai'
import { lightingPrefsAtom } from '../atoms'
import { CueGroupWeightsPanel } from './cue-groups/CueGroupWeightsPanel'
import {
  getCueGroups,
  getEnabledCueGroups,
  setEnabledCueGroups,
  getAvailableCues,
  getDisabledYargCues,
  setDisabledYargCues,
} from '../ipcApi'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import { CueGroupsPanel, type CueGroupsDomain } from './cue-groups/CueGroupsPanel'
import {
  cueLabel,
  lightingCuesHeading,
  NO_CUES_LABEL,
  type LightingCueInfo,
} from './cue-groups/cueRowCopy'
import type { CueGroup } from '../../../photonics-dmx/types'

const YARG_DOMAIN: CueGroupsDomain<CueGroup, LightingCueInfo> = {
  key: 'yarg',
  label: 'YARG',
  title: 'YARG Lighting Cue Groups',
  description:
    'Cue groups contain different implementations of the same cue triggered by YARG. Having multiple groups enabled allows for a wider range of visual effects during gameplay. The Stage Kit group is used as a fallback if no other group contains the necessary cue. You can disable individual cues within an enabled group; the group stays enabled if at least one cue remains on.',
  getGroups: getCueGroups,
  getEnabled: getEnabledCueGroups,
  setEnabled: setEnabledCueGroups,
  getDisabled: getDisabledYargCues,
  setDisabled: setDisabledYargCues,
  getCues: getAvailableCues,
  changedEvent: RENDERER_RECEIVE.YARG_CUE_GROUPS_CHANGED,
  renderCueLabel: (cue) => cueLabel(cue.id, cue.yargDescription),
  emptyLabel: NO_CUES_LABEL,
  cuesHeading: lightingCuesHeading,
}

const YARG_WEIGHTS_DESCRIPTION =
  'Set how often Photonics picks each group when it chooses a cue at random. A group weighted 100 is picked twice as often as one weighted 50. A group weighted 0 is a last resort, used only when no group weighted above 0 has the cue. The Preferred Cue List, cue consistency window, Once Per Song and Stage Kit Mode all apply before the weights.'

/** The YARG lighting cue groups, with their weights in Advanced Mode. */
const YargEnabledCueGroups: React.FC = () => {
  const advancedModeEnabled = useAtomValue(lightingPrefsAtom).advancedModeEnabled ?? false
  return (
    <>
      <CueGroupsPanel domain={YARG_DOMAIN} />
      {advancedModeEnabled && (
        <CueGroupWeightsPanel
          source={YARG_DOMAIN}
          cueDomain="yarg"
          title="YARG Lighting Group Weights"
          description={YARG_WEIGHTS_DESCRIPTION}
        />
      )}
    </>
  )
}

export default YargEnabledCueGroups
