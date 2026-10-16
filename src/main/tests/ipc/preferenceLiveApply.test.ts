import { describe, expect, it, jest } from '@jest/globals'

jest.mock('../../utils/windowUtils', () => ({ sendToAllWindows: jest.fn() }))

import {
  PERSIST_ONLY,
  PREFERENCE_LIVE_APPLY,
  applySavedPreferences,
  type LiveApplyTargets,
} from '../../ipc/config/preferenceLiveApply'
import { validatePreferencesSave } from '../../ipc/inputValidation'
import {
  DEFAULT_PREFERENCES,
  MAIN_OWNED_PREFERENCE_KEYS,
  type RendererPreferenceKey,
} from '../../../services/configuration/configurationDefaults'
import { DEFAULT_AUDIO_GAME_MODE } from '../../../photonics-dmx/listeners/Audio/AudioTypes'

const FULL = {
  dimmerPercent: 100,
  blackout: false,
  strobeOutputEnabled: true,
  accessoriesOutputEnabled: true,
}

function fakeControllerManager() {
  const master = { update: jest.fn() }
  const publisher = {
    setOutputRateHz: jest.fn(),
    setWhiteChannelMixMode: jest.fn(),
  }
  const venue = { setVenuePostProcessingEnabled: jest.fn() }
  const getAllPreferences = jest.fn(() => DEFAULT_PREFERENCES)
  const applyRb3ProcessingMode = jest.fn(async () => {})
  const controllerManager: LiveApplyTargets = {
    getMasterOutput: () => master,
    getDmxPublisher: () => publisher,
    getVenueFrameProcessor: () => venue,
    getConfig: () => ({ getAllPreferences }),
    applyRb3ProcessingMode,
  }
  const touched = (): number =>
    [...Object.values(master), ...Object.values(publisher), ...Object.values(venue)].reduce(
      (n, fn) => n + fn.mock.calls.length,
      0,
    ) +
    getAllPreferences.mock.calls.length +
    applyRb3ProcessingMode.mock.calls.length
  return {
    controllerManager,
    master,
    publisher,
    applyRb3ProcessingMode,
    touched,
  }
}

describe('preference live apply', () => {
  it('declares every preference the save validator admits', () => {
    const result = validatePreferencesSave(
      { ...DEFAULT_PREFERENCES },
      () => DEFAULT_AUDIO_GAME_MODE,
    )
    if (!result.ok) throw new Error(result.error)

    const admitted = Object.keys(result.value)
    const pageSaved = Object.keys(DEFAULT_PREFERENCES).filter(
      (key) => !(MAIN_OWNED_PREFERENCE_KEYS as readonly string[]).includes(key),
    )
    expect(admitted.sort()).toEqual(pageSaved.sort())
    for (const key of admitted) {
      expect(PREFERENCE_LIVE_APPLY).toHaveProperty(key)
    }
  })

  it('applies an accessories gate another writer saved', () => {
    const { controllerManager, master } = fakeControllerManager()

    applySavedPreferences(
      { accessoriesOutputEnabled: false },
      { controllerManager, onBlackoutShortcutChanged: jest.fn(), masterAtSaveStart: FULL },
    )

    expect(master.update).toHaveBeenCalledWith({ accessoriesOutputEnabled: false })
  })

  it('applies both master controls of a save in one update', () => {
    const { controllerManager, master } = fakeControllerManager()

    applySavedPreferences(
      { masterDimmerPercent: 40, strobeOutputEnabled: false },
      { controllerManager, onBlackoutShortcutChanged: jest.fn(), masterAtSaveStart: FULL },
    )

    expect(master.update).toHaveBeenCalledTimes(1)
    expect(master.update).toHaveBeenCalledWith({ dimmerPercent: 40, strobeOutputEnabled: false })
  })

  it('leaves master controls alone for a save of the values live when it started', () => {
    const { controllerManager, master } = fakeControllerManager()

    applySavedPreferences(
      { masterDimmerPercent: 100, strobeOutputEnabled: true },
      { controllerManager, onBlackoutShortcutChanged: jest.fn(), masterAtSaveStart: FULL },
    )

    for (const [update] of master.update.mock.calls) {
      expect(update).toEqual({})
    }
  })

  it('rebinds the blackout shortcut once for a save carrying key and scope', () => {
    const { controllerManager } = fakeControllerManager()
    const onBlackoutShortcutChanged = jest.fn()

    applySavedPreferences(
      { blackoutShortcutKey: 'backquote', blackoutShortcutScope: 'focused' },
      { controllerManager, onBlackoutShortcutChanged, masterAtSaveStart: FULL },
    )

    expect(onBlackoutShortcutChanged).toHaveBeenCalledTimes(1)
  })

  it('applies an RB3 processing mode save to the running session', () => {
    const { controllerManager, applyRb3ProcessingMode } = fakeControllerManager()

    applySavedPreferences(
      { rb3Prefs: { processingMode: 'cue' } },
      { controllerManager, onBlackoutShortcutChanged: jest.fn(), masterAtSaveStart: FULL },
    )

    expect(applyRb3ProcessingMode).toHaveBeenCalledTimes(1)
  })

  it('applies nothing for a save of persist-only preferences', () => {
    const { controllerManager, touched } = fakeControllerManager()
    const persistOnly = Object.fromEntries(
      Object.entries(DEFAULT_PREFERENCES).filter(
        ([key]) => PREFERENCE_LIVE_APPLY[key as RendererPreferenceKey] === PERSIST_ONLY,
      ),
    )

    applySavedPreferences(persistOnly, {
      controllerManager,
      onBlackoutShortcutChanged: jest.fn(),
      masterAtSaveStart: FULL,
    })

    expect(Object.keys(persistOnly).length).toBeGreaterThan(0)
    expect(touched()).toBe(0)
  })
})
