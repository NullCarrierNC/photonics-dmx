import React from 'react'
import {
  getCueGroups,
  getEnabledCueGroups,
  getDisabledYargCues,
  getPreferredYargCues,
  setPreferredYargCues,
} from '../ipcApi'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import { PreferredCuesPanel, type PreferredCuesDomain } from './cue-groups/PreferredCuesPanel'

const YARG_PREFERRED: PreferredCuesDomain = {
  key: 'yarg',
  title: 'YARG Preferred Cue List',
  description:
    'Give a cuefrom a particular cue group a specific probability of playing. When a listed cue is called, Photonics rolls against its percentage first. If the roll misses, the cue is picked from the enabled groups at random as usual. A cue that comes back inside the consistency window keeps the group it had. Entries for the same cue can add up to 100%.',
  getGroups: getCueGroups,
  getEnabled: getEnabledCueGroups,
  getDisabled: getDisabledYargCues,
  getPreferred: getPreferredYargCues,
  setPreferred: setPreferredYargCues,
  changedEvent: RENDERER_RECEIVE.YARG_CUE_GROUPS_CHANGED,
}

const YargPreferredCues: React.FC = () => <PreferredCuesPanel domain={YARG_PREFERRED} />

export default YargPreferredCues
