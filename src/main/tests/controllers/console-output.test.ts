import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'

jest.mock('electron', () => ({
  app: { getPath: jest.fn(() => '/tmp/photonics-test') },
  ipcMain: { handle: jest.fn() },
}))

jest.mock('../../utils/copyDefaultData', () => ({ copyDefaultData: jest.fn(async () => {}) }))

jest.mock('../../utils/windowUtils', () => ({
  sendToAllWindows: jest.fn(),
  hasBrowserWindows: () => false,
  mainRuntimeBroadcaster: { emit: jest.fn() },
}))

jest.mock('../../controllers/cueDomainBindings', () => ({
  CUE_DOMAIN_BINDINGS: [{ domain: 'yarg' }],
  applyAllEnabledGroupsFromConfig: jest.fn(async () => {}),
}))

import { ControllerManager } from '../../controllers/ControllerManager'
import { ControllerLifecycle } from '../../controllers/ControllerLifecycle'
import type { DmxRig, WireSenderId } from '../../../photonics-dmx/types'
import { createDefaultCueDomainPrefs } from '../../../services/configuration/cueDomainTypes'
import {
  createMockLightingConfig,
  rgbLight,
} from '../../../photonics-dmx/tests/helpers/testFixtures'
import { listenerStub, senderLifecycleStub, stubConfig } from './lifecycleStub'

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** Long enough for the clock and the publisher to put several frames on the wire. */
const FRAMES_MS = 120

describe('DMX console output through the controllers', () => {
  let manager: ControllerManager
  let senders: ReturnType<typeof senderLifecycleStub>
  let listeners: ReturnType<typeof listenerStub>
  let enabled: WireSenderId[]
  let universes: Map<string, Record<number, number>>

  beforeEach(async () => {
    const light = rgbLight({
      id: 'front-1',
      channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 },
    })
    const rig: DmxRig = {
      id: 'A',
      name: 'A',
      active: true,
      config: createMockLightingConfig({ frontLights: [light] }),
    }
    const config = Object.assign(
      stubConfig({
        clockRate: 10,
        cueDomains: { yargMotion: createDefaultCueDomainPrefs('yargMotion') },
      }),
      { getActiveRigs: () => [rig], getDmxRig: () => rig },
    )

    enabled = ['artnet']
    universes = new Map()
    listeners = listenerStub()
    senders = senderLifecycleStub()
    senders.getSenderManager.mockReturnValue({
      getEnabledWireSenders: () => enabled,
      isIpcEnabled: () => false,
      sendIpc: () => {},
      send: (wireId: string, buffer: Record<number, number>) => {
        universes.set(wireId, { ...universes.get(wireId), ...buffer })
        return Promise.resolve(true)
      },
    })

    manager = new ControllerManager({
      config,
      lifecycle: new ControllerLifecycle(() => {}),
      collaborators: {
        registryInit: {
          initializeCueRegistry: jest.fn(async () => {}),
          initializeEffectLoader: jest.fn(async () => {}),
          initializeNodeCueLoader: jest.fn(async () => {}),
        },
        senderLifecycle: senders,
        listenerLifecycle: listeners,
      } as never,
    })
    await manager.init()
  })

  afterEach(async () => {
    await manager.shutdown()
  })

  it('puts the console frame on a wire sender that starts while the console is open', async () => {
    expect(await manager.enableConsoleMode('A')).toEqual({ success: true })
    manager.getConsoleModeController().sendConsoleDmx('A', { 1: 200, 4: 255 })
    expect(universes.get('sacn')).toBeUndefined()

    enabled = ['artnet', 'sacn']
    const [onStarted] = senders.setOnWireSenderStarted.mock.calls.at(-1)!
    onStarted('sacn')

    expect(universes.get('sacn')).toMatchObject({ 1: 200, 4: 255 })
  })

  it("puts the console's channels back on the wire after a restart with the console open", async () => {
    expect(await manager.enableConsoleMode('A')).toEqual({ success: true })
    manager.getConsoleModeController().sendConsoleDmx('A', { 1: 200, 4: 255 })

    await manager.restartControllers()

    expect(manager.getLifecyclePhase()).toBe('consoleMode')
    expect(universes.get('artnet')).toMatchObject({ 1: 200, 4: 255 })
  })

  it('puts a console frame sent while a restart tears down on the rebuilt wire', async () => {
    expect(await manager.enableConsoleMode('A')).toEqual({ success: true })
    manager.getConsoleModeController().sendConsoleDmx('A', { 1: 200 })
    senders.resetSenderForControllerRestart.mockImplementationOnce(async () => {
      manager.getConsoleModeController().sendConsoleDmx('A', { 1: 90, 4: 255 })
    })

    await manager.restartControllers()

    expect(universes.get('artnet')).toMatchObject({ 1: 90, 4: 255 })
  })

  it('hands cue output back after a disable lands while the entry pauses YARG', async () => {
    let yargEnabled = true
    let releasePause!: () => void
    let pauseStarted!: () => void
    const paused = new Promise<void>((resolve) => {
      pauseStarted = resolve
    })
    listeners.yargRb3.getIsYargEnabled.mockImplementation(() => yargEnabled)
    listeners.yargRb3.disableYarg.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          pauseStarted()
          releasePause = () => {
            yargEnabled = false
            resolve()
          }
        }),
    )

    const entry = manager.enableConsoleMode('A')
    await paused
    expect(await manager.disableConsoleMode()).toEqual({ success: true })
    releasePause()
    await entry
    expect(await manager.disableConsoleMode()).toEqual({ success: true })

    const lights = manager.getDmxLightManager()!.getLights(['front'], ['all'])
    manager
      .getLightingController()!
      .setState(
        lights,
        { red: 255, green: 0, blue: 0, intensity: 255, opacity: 1, blendMode: 'replace' },
        0,
      )
    await sleep(FRAMES_MS)

    expect(manager.getLifecyclePhase()).toBe('running')
    expect(universes.get('artnet')).toMatchObject({ 2: 255 })
  })
})
