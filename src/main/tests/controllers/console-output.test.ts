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
    manager.getConsoleModeController().sendConsoleDmx({ 1: 200, 4: 255 })
    expect(universes.get('sacn')).toBeUndefined()

    enabled = ['artnet', 'sacn']
    const [onStarted] = senders.setOnWireSenderStarted.mock.calls.at(-1)!
    onStarted('sacn')

    expect(universes.get('sacn')).toMatchObject({ 1: 200, 4: 255 })
  })
})
