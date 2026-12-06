import { describe, expect, it } from '@jest/globals'
import { NODE_LOGIC_TYPES } from '../../../../../photonics-dmx/cues/types/nodeCueTypes'
import { logicTypesFor } from './logicNodeFactories'

describe('logicTypesFor', () => {
  it('offers every logic type in the cue editor, in palette order', () => {
    expect(logicTypesFor('cue')).toEqual(NODE_LOGIC_TYPES)
  })

  it('leaves the cue-only Stop Effect out of the effect editor', () => {
    expect(logicTypesFor('effect')).toEqual(NODE_LOGIC_TYPES.filter((t) => t !== 'stop-effect'))
  })
})
