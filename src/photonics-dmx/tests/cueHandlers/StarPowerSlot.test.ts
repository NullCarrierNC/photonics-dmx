import { describe, expect, it, jest } from '@jest/globals'

import { RigClaimState } from '../../cueHandlers/RigClaimState'
import { StarPowerSlot } from '../../cueHandlers/StarPowerSlot'
import { CueStyle, INetCue } from '../../cues/interfaces/INetCue'
import { CueData, CueType, defaultCueData } from '../../cues/types/cueTypes'

const starPowerFrame: CueData = {
  ...defaultCueData,
  currentScene: 'Gameplay',
  trackMode: 'tracked',
  lightingCue: CueType.Chorus,
  playerStarPower: [{ amount: 255, isActive: true }],
  starPowerActiveCount: 1,
}

describe('StarPowerSlot', () => {
  it('lets go of the shared claim when its cue fails to stop', async () => {
    const cue = { cueId: 'StarPower', id: 'StarPower', style: CueStyle.Secondary } as INetCue
    const shows = new RigClaimState()
    const shown: boolean[] = []
    shows.on('change', (answer: boolean) => shown.push(answer))
    const slot = new StarPowerSlot({
      sequencer: { handleSongEvent: jest.fn() },
      shows,
      lookHeld: () => false,
      resolve: () => cue,
      run: () => Promise.resolve(),
      stop: () => {
        throw new Error('stop failed')
      },
    })
    await slot.dispatch(starPowerFrame, starPowerFrame)

    expect(() => slot.stop()).toThrow('stop failed')
    expect(shown).toEqual([true, false])
  })
})
