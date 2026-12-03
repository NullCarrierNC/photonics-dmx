import type { ILightingController } from '../../controllers/sequencer/interfaces'
import type { CueSession } from '../../cues/node/runtime/CueSession'
import type { BaseNodeCue } from '../../cues/node/runtime/BaseNodeCue'

/** The run states a node cue keeps private, one per sequencer it runs on. */
type RunStates = { states: Map<ILightingController, { session: CueSession }> }

/** The session `cue` runs on `sequencer`, which holds its variable stores. */
export function sessionOf(cue: BaseNodeCue, sequencer: ILightingController): CueSession {
  const state = (cue as unknown as RunStates).states.get(sequencer)
  if (!state) throw new Error('expected run state for sequencer')
  return state.session
}
