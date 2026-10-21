import React from 'react'
import {
  getAudioCueGroups,
  getEnabledAudioCueGroups,
  setEnabledAudioCueGroups,
  getAvailableAudioCues,
  getDisabledAudioCues,
  setDisabledAudioCues,
} from '../ipcApi'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import {
  CueGroupsPanel,
  type CueGroupsDomain,
  type CueGroupRowData,
  type CueRowData,
} from './cue-groups/CueGroupsPanel'
import { cueLabel, lightingCuesHeading, NO_CUES_LABEL } from './cue-groups/cueRowCopy'
import { CueGroupWeightsPanel, picksShare } from './cue-groups/CueGroupWeightsPanel'

interface AudioCueInfo extends CueRowData {
  description: string
  groupName?: string
}

interface AudioCueGroup extends CueGroupRowData {
  description: string
  hasGameModeCue: boolean
}

const AUDIO_DOMAIN: CueGroupsDomain<AudioCueGroup, AudioCueInfo> = {
  key: 'audio',
  label: 'audio',
  title: 'Audio Lighting Cue Groups',
  description:
    'Audio cue groups contain different implementations of the audio-reactive effects. Enable the groups you want available when Audio Reactive mode is running. You can disable individual cues within an enabled group; the group stays enabled if at least one cue remains on.',
  getGroups: getAudioCueGroups,
  getEnabled: getEnabledAudioCueGroups,
  setEnabled: setEnabledAudioCueGroups,
  getDisabled: getDisabledAudioCues,
  setDisabled: setDisabledAudioCues,
  getCues: getAvailableAudioCues,
  changedEvent: RENDERER_RECEIVE.AUDIO_CUE_GROUPS_CHANGED,
  renderCueLabel: (cue) => cueLabel(cue.id, cue.description),
  emptyLabel: NO_CUES_LABEL,
  cuesHeading: lightingCuesHeading,
}

const AUDIO_WEIGHTS_DESCRIPTION =
  'Set how often Game Mode plays each group. Photonics picks a group by weight, then one of its cues at random. A group weighted 100 is picked twice as often as one weighted 50, and a group weighted 0 is a last resort. Groups with only strobe cues are never picked.'

const hasGameModeCue = (group: AudioCueGroup) => group.hasGameModeCue

/** The audio lighting cue groups and their weights. The audio tab only shows in Advanced Mode. */
const AudioEnabledCueGroups: React.FC = () => (
  <>
    <CueGroupsPanel domain={AUDIO_DOMAIN} />
    <CueGroupWeightsPanel
      source={AUDIO_DOMAIN}
      cueDomain="audio"
      title="Audio Lighting Group Weights"
      description={AUDIO_WEIGHTS_DESCRIPTION}
      canWin={hasGameModeCue}
      shareLabel={picksShare}
    />
  </>
)

export default AudioEnabledCueGroups
