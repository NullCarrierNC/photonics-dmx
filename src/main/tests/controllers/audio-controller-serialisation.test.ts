import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'

type FrameListener = (
  event: { sender: { id: number }; senderFrame: { url: string } | null },
  data: unknown,
) => void

const mockIpcMain = {
  on: jest.fn<(channel: string, listener: FrameListener) => void>(),
  removeListener: jest.fn(),
  handle: jest.fn(),
}

jest.mock('electron', () => ({
  ipcMain: mockIpcMain,
}))

jest.mock('../../../photonics-dmx/cueHandlers/audioMotionCoordinator', () => {
  const actual = jest.requireActual<
    typeof import('../../../photonics-dmx/cueHandlers/audioMotionCoordinator')
  >('../../../photonics-dmx/cueHandlers/audioMotionCoordinator')
  return { createAudioMotionCoordinator: jest.fn(actual.createAudioMotionCoordinator) }
})

import { AudioController, type AudioControllerDeps } from '../../controllers/AudioController'
import { ChainFanout } from '../../controllers/ChainFanout'
import { noopRuntimeBroadcaster } from '../../../photonics-dmx/runtime/broadcaster'
import { fakeLightingController } from '../../../photonics-dmx/tests/helpers/fakeLightingController'
import type { RigChain } from '../../../photonics-dmx/controllers/RigChain'
import type { DmxLightManager } from '../../../photonics-dmx/controllers/DmxLightManager'
import type { ConfigurationManager } from '../../../services/configuration/ConfigurationManager'
import type { ConfigWriteOptions } from '../../../services/configuration/ConfigFile'
import { DEFAULT_AUDIO_CONFIG } from '../../../photonics-dmx/listeners/Audio/AudioConfig'
import {
  createDefaultCueDomainPrefs,
  createDefaultCueDomains,
  type CueDomain,
  type CueDomainPrefs,
} from '../../../services/configuration/cueDomainTypes'
import { RENDERER_RECEIVE, RENDERER_SEND } from '../../../shared/ipcChannels'
import { RENDERER_PAGE_URL, eventFromPage } from '../helpers/rendererEvent'
import { AudioCueProcessor } from '../../../photonics-dmx/processors/AudioCueProcessor'
import { createAudioMotionCoordinator } from '../../../photonics-dmx/cueHandlers/audioMotionCoordinator'
import type {
  AudioConfig,
  AudioGameModeConfig,
} from '../../../photonics-dmx/listeners/Audio/AudioTypes'

interface StoredAudio {
  audio: AudioConfig
  gameMode: AudioGameModeConfig
  cueDomains?: Record<CueDomain, CueDomainPrefs>
}

function makeController(
  setPreference: (...args: never[]) => Promise<void>,
  stored: StoredAudio = {
    audio: DEFAULT_AUDIO_CONFIG,
    gameMode: { enabled: false, cueDurationMin: 5, cueDurationMax: 20 },
  },
): {
  controller: AudioController
  sendToAllWindows: jest.Mock
} {
  const chains = [
    {
      rigId: 'primary',
      isPrimary: true,
      dmxLightManager: {} as DmxLightManager,
      sequencer: fakeLightingController(),
      cueHandlers: { yarg: null, rb3: null },
      audioCueHandler: null,
      rb3MenuCueHandler: null,
    } as unknown as RigChain,
  ]
  const chainFanout = new ChainFanout()
  chainFanout.setChains(chains)
  const prefs: Record<string, unknown> = {
    motionEnabled: false,
    cueDomains: stored.cueDomains ?? createDefaultCueDomains(),
  }
  const config = {
    getAudioConfig: () => stored.audio,
    getAudioGameModeConfig: () => stored.gameMode,
    setAudioGameModeConfig: async (gameMode: AudioGameModeConfig) => {
      stored.gameMode = gameMode
    },
    getPreference: (key: string) => prefs[key],
    setPreference,
  } as unknown as ConfigurationManager
  const sendToAllWindows = jest.fn()
  const deps = {
    getDmxLightManager: () => chains[0].dmxLightManager,
    getEffectsController: () => chains[0].sequencer,
    getRigChains: () => chains,
    getChainFanout: () => chainFanout,
    config,
    sendToAllWindows,
    runtimeBroadcaster: noopRuntimeBroadcaster(),
    getLiveInput: () => (made.getIsAudioEnabled() ? 'Audio' : null),
  } as unknown as AudioControllerDeps
  const made = new AudioController(deps)
  return { controller: made, sendToAllWindows }
}

describe('AudioController motion tunables missing from prefs.json', () => {
  afterEach(() => {
    jest.clearAllMocks()
  })

  it('runs audio motion on the values a fresh install is seeded with', async () => {
    const { controller } = makeController(() => Promise.resolve(), {
      audio: DEFAULT_AUDIO_CONFIG,
      gameMode: { enabled: false, cueDurationMin: 5, cueDurationMax: 20 },
      cueDomains: {
        ...createDefaultCueDomains(),
        audioMotion: { enabledGroups: [], knownGroups: [], disabledCues: {} },
      },
    })

    await controller.enableAudioInternal()
    await controller.disableAudio()

    const options = jest.mocked(createAudioMotionCoordinator).mock.calls[0][0]
    const seeded = createDefaultCueDomainPrefs('audioMotion')
    expect(options?.getMotionCueProbabilityPercent?.()).toBe(seeded.probabilityPercent)
    expect(options?.getMotionCueMinimumHoldMs?.()).toBe(seeded.minimumHoldMs)
  })
})

describe('AudioController enable and disable', () => {
  let controller: AudioController | null = null

  afterEach(async () => {
    await controller?.disableAudio()
    controller = null
    jest.clearAllMocks()
  })

  it('turns audio off when the disable arrives while an enable is still under way', async () => {
    let storePreference!: () => void
    const made = makeController(
      () =>
        new Promise<void>((resolve) => {
          storePreference = resolve
        }),
    )
    controller = made.controller

    const enabling = controller.enableAudioInternal()
    const disabling = controller.disableAudio()
    await Promise.resolve()
    storePreference()
    await Promise.all([enabling, disabling])

    expect(controller.getIsAudioEnabled()).toBe(false)
    expect(made.sendToAllWindows).toHaveBeenLastCalledWith(RENDERER_RECEIVE.AUDIO_ENABLED_CHANGED, {
      enabled: false,
      liveInput: null,
    })
  })

  it('tells every window when audio starts and when it stops', async () => {
    const made = makeController(() => Promise.resolve())
    controller = made.controller
    const announced = () =>
      made.sendToAllWindows.mock.calls
        .filter(([channel]) => channel === RENDERER_RECEIVE.AUDIO_ENABLED_CHANGED)
        .map(([, payload]) => payload)

    await controller.enableAudioInternal()
    await controller.enableAudioInternal()
    await controller.disableAudio()

    expect(announced()).toEqual([
      { enabled: true, liveInput: 'Audio' },
      { enabled: false, liveInput: null },
    ])
  })

  it('opens the capture window before it tells the windows audio has started', async () => {
    const made = makeController(() => Promise.resolve())
    controller = made.controller
    const openCaptureWindow = jest.fn()
    controller.setOpenCaptureWindow(openCaptureWindow)

    await controller.enableAudioInternal()

    expect(openCaptureWindow).toHaveBeenCalledTimes(1)
    const announcedAt = made.sendToAllWindows.mock.calls.findIndex(
      ([channel]) => channel === RENDERER_RECEIVE.AUDIO_ENABLE,
    )
    expect(openCaptureWindow.mock.invocationCallOrder[0]).toBeLessThan(
      made.sendToAllWindows.mock.invocationCallOrder[announcedAt],
    )
  })

  it('keeps audio running when the active cue type cannot be stored', async () => {
    controller = makeController(() => Promise.reject(new Error('read only'))).controller

    await controller.enableAudioInternal()

    expect(controller.getIsAudioEnabled()).toBe(true)
  })

  it('leaves no frame listener or processor behind when an enable fails', async () => {
    const made = makeController(() => Promise.resolve())
    controller = made.controller
    made.sendToAllWindows.mockImplementation((channel: unknown) => {
      if (channel === RENDERER_RECEIVE.AUDIO_ENABLE) throw new Error('window gone')
    })

    await expect(controller.enableAudioInternal()).rejects.toThrow('window gone')

    expect(controller.getIsAudioEnabled()).toBe(false)
    expect(mockIpcMain.removeListener).toHaveBeenCalled()
    expect((controller as unknown as { audioProcessor: unknown }).audioProcessor).toBeNull()
  })

  describe('audio frames', () => {
    const CAPTURE_WINDOW = 7
    const frame = { timestamp: 1, overallLevel: 0.5, bpm: 120, beatDetected: false, energy: 0.3 }

    /** Delivers a frame to the listener audio registered, as if `senderId` sent it from `url`. */
    const sendFrame = (senderId: number, url = RENDERER_PAGE_URL) => {
      const registered = mockIpcMain.on.mock.calls.filter(
        ([channel]) => channel === RENDERER_SEND.AUDIO_DATA,
      )
      const listener = registered[registered.length - 1][1]
      listener(eventFromPage(url, { sender: { id: senderId } }), frame)
    }

    let mirrored: jest.Mock

    beforeEach(async () => {
      controller = makeController(() => Promise.resolve()).controller
      controller.setCaptureContentsId(() => CAPTURE_WINDOW)
      mirrored = jest.fn()
      controller.setBroadcastAudioMirror(mirrored)
      await controller.enableAudioInternal()
    })

    it('takes a frame from the window capturing audio', () => {
      sendFrame(CAPTURE_WINDOW)

      expect(mirrored).toHaveBeenCalledTimes(1)
    })

    it('drops a frame from a page of another origin inside the capturing window', () => {
      sendFrame(CAPTURE_WINDOW, 'https://example.com/')

      expect(mirrored).not.toHaveBeenCalled()
    })

    it('drops a frame from any other window', () => {
      sendFrame(CAPTURE_WINDOW + 1)

      expect(mirrored).not.toHaveBeenCalled()
    })
  })

  describe('settings saved while an enable is under way', () => {
    let storePreference!: () => void
    let stored: StoredAudio
    let made: ReturnType<typeof makeController>

    beforeEach(() => {
      stored = {
        audio: DEFAULT_AUDIO_CONFIG,
        gameMode: { enabled: false, cueDurationMin: 5, cueDurationMax: 20 },
      }
      made = makeController(
        () =>
          new Promise<void>((resolve) => {
            storePreference = resolve
          }),
        stored,
      )
      controller = made.controller
    })

    afterEach(() => {
      jest.restoreAllMocks()
    })

    it('applies an audio config saved mid-enable to the processor', async () => {
      const updateConfig = jest.spyOn(AudioCueProcessor.prototype, 'updateConfig')
      const enabling = controller!.enableAudioInternal()
      await Promise.resolve()
      stored.audio = { ...DEFAULT_AUDIO_CONFIG, sensitivity: 3 }
      const updating = controller!.updateAudioConfig(stored.audio)
      storePreference()
      await Promise.all([enabling, updating])

      expect(updateConfig).toHaveBeenLastCalledWith(expect.objectContaining({ sensitivity: 3 }))
    })

    it('starts Game Mode switched on mid-enable', async () => {
      const enabling = controller!.enableAudioInternal()
      await Promise.resolve()
      const switching = controller!.setAudioGameModeConfig({ ...stored.gameMode, enabled: true })
      await Promise.resolve()
      storePreference()
      await Promise.all([enabling, switching])

      expect(controller!.isAudioGameModeActive()).toBe(true)
    })

    it('hands the windows the audio config saved mid-enable', async () => {
      const enabling = controller!.enableAudioInternal()
      await Promise.resolve()
      stored.audio = { ...DEFAULT_AUDIO_CONFIG, deviceId: 'mic-2' }
      storePreference()
      await enabling

      expect(made.sendToAllWindows).toHaveBeenCalledWith(
        RENDERER_RECEIVE.AUDIO_ENABLE,
        expect.objectContaining({ deviceId: 'mic-2' }),
      )
    })
  })
})

describe('AudioController storing the active cue type', () => {
  let controller: AudioController | null = null

  afterEach(async () => {
    await controller?.disableAudio()
    controller = null
    jest.clearAllMocks()
  })

  it('stores it as an automatic write as audio starts and its cues change', async () => {
    const setPreference = jest.fn((_key: string, _value: unknown, _options?: ConfigWriteOptions) =>
      Promise.resolve(),
    )
    controller = makeController(setPreference).controller

    await controller.enableAudioInternal()
    controller.refreshAudioCueSelection()

    expect(controller.getIsAudioEnabled()).toBe(true)
    expect(setPreference.mock.calls.map(([key, , options]) => [key, options])).toEqual([
      ['activeAudioCueType', { automatic: true }],
      ['activeAudioCueType', { automatic: true }],
    ])
  })
})
