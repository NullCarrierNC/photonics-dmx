/**
 * The YARG lighting domain stores the cue consistency window. Startup applies it to the YARG
 * registry through its binding, and so does a change from Preferences. The RB3 registry is never
 * given a window, so it keeps the selection policy's built-in one.
 */
import { beforeEach, describe, expect, it, jest } from '@jest/globals'

const yargRegistry = {
  getAllGroups: jest.fn(() => ['stagekit']),
  setEnabledGroups: jest.fn(),
  setCueConsistencyWindow: jest.fn(),
  setCueGroupSelectionMode: jest.fn(),
  setDisabledCues: jest.fn(),
  setPreferredCueList: jest.fn(),
  setStageKitPriority: jest.fn(),
}

const rb3Registry = {
  setCueConsistencyWindow: jest.fn(),
  setCueGroupSelectionMode: jest.fn(),
  setStageKitPriority: jest.fn(),
}

jest.mock('../../../photonics-dmx/cues/registries/CueRegistry', () => ({
  CueRegistry: { getInstance: () => yargRegistry },
}))
jest.mock('../../../photonics-dmx/cues/registries/cueRegistries', () => ({
  getCueRegistry: (domain: string) => (domain === 'rb3' ? rb3Registry : yargRegistry),
}))

import { CUE_DOMAIN_BINDINGS, cueDomainBinding } from '../../controllers/cueDomainBindings'
import { CUE_CONSISTENCY_WINDOW_MS_DEFAULT } from '../../../shared/cueConsistencyWindow'

const YARG_WINDOW = 7500
const RB3_WINDOW = 12000

/** A config whose lighting domains carry the windows given, none where a window is undefined. */
function configWith(windows: { yarg?: number; rb3?: number }): never {
  return {
    getPreference: (key: string) => {
      if (key === 'stageKitPrefs') return { yargPriority: 'random' }
      if (key === 'cueDomains') {
        return {
          yarg: {
            enabledGroups: ['stagekit'],
            knownGroups: ['stagekit'],
            disabledCues: {},
            consistencyWindowMs: windows.yarg,
          },
          rb3: {
            enabledGroups: [],
            knownGroups: [],
            disabledCues: {},
            selectionMode: 'withinSong',
            consistencyWindowMs: windows.rb3,
          },
        }
      }
      throw new Error(`unexpected key ${key}`)
    },
    getCueGroupSelectionMode: () => 'withinSong' as const,
    getRb3CueGroupSelectionMode: () => 'withinSong' as const,
  } as never
}

const config = configWith({ yarg: YARG_WINDOW, rb3: RB3_WINDOW })

describe('cue consistency window', () => {
  beforeEach(() => {
    yargRegistry.setCueConsistencyWindow.mockClear()
    rb3Registry.setCueConsistencyWindow.mockClear()
  })

  it('declares the applier on the YARG lighting domain only', () => {
    const declaring = CUE_DOMAIN_BINDINGS.filter((b) => b.applyConsistencyWindow)
    expect(declaring.map((b) => b.domain)).toEqual(['yarg'])
  })

  it('applies a change to the YARG window to the YARG registry and not the RB3 one', () => {
    cueDomainBinding('yarg').applyConsistencyWindow!(4200)

    expect(yargRegistry.setCueConsistencyWindow).toHaveBeenCalledWith(4200)
    expect(rb3Registry.setCueConsistencyWindow).not.toHaveBeenCalled()
  })

  it("applies the YARG domain's stored window to the YARG registry at startup", async () => {
    await cueDomainBinding('yarg').applyStartupSettings?.(config)

    expect(yargRegistry.setCueConsistencyWindow).toHaveBeenCalledWith(YARG_WINDOW)
    expect(rb3Registry.setCueConsistencyWindow).not.toHaveBeenCalled()
  })

  it('gives the RB3 registry no window at startup, even one stored on the rb3 domain', async () => {
    await cueDomainBinding('rb3').applyStartupSettings?.(config)

    expect(rb3Registry.setCueConsistencyWindow).not.toHaveBeenCalled()
    expect(yargRegistry.setCueConsistencyWindow).not.toHaveBeenCalled()
  })

  it('applies the default window at startup when the yarg domain stores none', async () => {
    await cueDomainBinding('yarg').applyStartupSettings?.(configWith({}))

    expect(yargRegistry.setCueConsistencyWindow).toHaveBeenCalledWith(
      CUE_CONSISTENCY_WINDOW_MS_DEFAULT,
    )
  })

  // RB3E has no autogen track, so every RB3 dispatch is 'tracked' and stage kit priority has
  // nothing to discriminate on. The game-mode rotation owns RB3 group choice.
  it('turns stage kit priority off for RB3 at startup', async () => {
    await cueDomainBinding('rb3').applyStartupSettings?.(config)
    expect(rb3Registry.setStageKitPriority).toHaveBeenCalledWith('never')
  })

  it('leaves the YARG stage kit priority coming from preferences', async () => {
    await cueDomainBinding('yarg').applyStartupSettings?.(config)
    expect(yargRegistry.setStageKitPriority).toHaveBeenCalledWith('random')
  })
})
