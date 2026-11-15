import { afterAll, afterEach, beforeAll, describe, expect, it, jest } from '@jest/globals'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import type { IpcMain } from 'electron'
import { CONFIG } from '../../../shared/ipcChannels'
import {
  ConfigStrobeType,
  FixtureTypes,
  type ChannelView,
  type DmxRig,
  type SavedFixture,
} from '../../../photonics-dmx/types'

const mockGetPath = jest.fn<(name: string) => string>()
jest.mock('electron', () => ({
  app: { getPath: (name: string) => mockGetPath(name) },
  dialog: { showSaveDialog: jest.fn(), showOpenDialog: jest.fn() },
}))

jest.mock('../../utils/windowUtils', () => ({
  sendToAllWindows: jest.fn(),
  hasBrowserWindows: () => false,
  mainRuntimeBroadcaster: { emit: jest.fn() },
}))

import { ConfigurationManager } from '../../../services/configuration/ConfigurationManager'
import { registerLightsRigsConfigHandlers } from '../../ipc/config/lights-rigs-handlers'
import type { ControllerManager } from '../../controllers/ControllerManager'
import { ControllerGraph } from '../../controllers/ControllerGraph'
import { ChainFanout } from '../../controllers/ChainFanout'
import { VenueFrameProcessor } from '../../../photonics-dmx/controllers/VenueFrameProcessor'
import { MasterOutputState } from '../../../photonics-dmx/controllers/MasterOutputState'
import { OutputFaultHold } from '../../../photonics-dmx/controllers/OutputFaultHold'
import { SenderManager } from '../../../photonics-dmx/controllers/SenderManager'
import { createDmxLightInstance } from '../../../renderer/src/pages/LightsLayout/lightsLayoutHelpers'
import { calledFromRenderer } from '../helpers/rendererEvent'
import { OutputPacing } from '../../../photonics-dmx/controllers/outputPacing'

const TEMPLATE: SavedFixture = {
  id: 'tpl-rgb',
  fixture: FixtureTypes.RGB,
  name: 'PAR 1',
  label: 'PAR 1',
  position: 0,
  isStrobeEnabled: false,
  channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, strobeChannel: 5 },
  strobeValues: { slow: 60, medium: 128, fast: 192, fastest: 255 },
}

let appData: string
let configDir: string

beforeAll(() => {
  appData = fs.mkdtempSync(path.join(os.tmpdir(), 'photonics-template-strobe-'))
  configDir = path.join(appData, 'Photonics.rocks')
  mockGetPath.mockImplementation((name) => (name === 'appData' ? appData : os.tmpdir()))
})

afterAll(() => {
  fs.rmSync(appData, { recursive: true, force: true })
})

/**
 * The app over a fresh directory: a real configuration, the rig and template save handlers, and a
 * controller graph that each controller restart rebuilds. Wire sends land in `wire`.
 */
function app() {
  fs.rmSync(configDir, { recursive: true, force: true })
  fs.mkdirSync(configDir, { recursive: true })
  fs.writeFileSync(
    path.join(configDir, 'lights.json'),
    JSON.stringify({ version: 1, data: { lights: [TEMPLATE] } }),
  )
  const config = new ConfigurationManager()
  const senderManager = new SenderManager(
    {
      broadcaster: { emit: () => {} },
      hasReceivers: () => false,
    },
    new OutputPacing(),
  )
  const wire: Record<number, number> = {}
  jest.spyOn(senderManager, 'getEnabledWireSenders').mockReturnValue(['sacn'])
  jest.spyOn(senderManager, 'send').mockImplementation((_slot, buffer) => {
    Object.assign(wire, buffer)
    return Promise.resolve(true)
  })
  const chainFanout = new ChainFanout()
  const graph = new ControllerGraph({
    getConfig: () => config,
    isRb3Enabled: () => false,
    isYargEnabled: () => true,
    isAudioEnabled: () => false,
    getSenderManager: () => senderManager,
    chainFanout,
    venueFrameProcessor: new VenueFrameProcessor(),
    masterOutput: new MasterOutputState(),
    faultHold: new OutputFaultHold(),
  })
  const handlers = new Map<string, (event: unknown, data: unknown) => Promise<unknown>>()
  const ipcMain = {
    handle: (channel: string, handler: (event: unknown, data: unknown) => Promise<unknown>) =>
      handlers.set(channel, calledFromRenderer(handler)),
  }
  const controllerManager = {
    getConfig: () => config,
    restartControllers: async () => graph.buildChains(),
  }
  registerLightsRigsConfigHandlers(
    ipcMain as Pick<IpcMain, 'handle'> as IpcMain,
    controllerManager as Pick<
      ControllerManager,
      'getConfig' | 'restartControllers'
    > as ControllerManager,
  )
  const invoke = (channel: string, data: unknown) =>
    handlers.get(channel)!(null, data) as Promise<{ success: boolean; error?: string }>
  return { config, graph, wire, strobeState: chainFanout.strobeState, invoke }
}

let built: ReturnType<typeof app> | null = null

afterEach(() => {
  built?.strobeState.reset()
  built?.graph.disposeChainsForShutdown()
  built?.graph.shutdownPublisherSafe()
  built?.graph.destroyClock()
  built = null
  jest.useRealTimers()
  jest.restoreAllMocks()
})

describe('a fixture template strobe value edit after placing the light', () => {
  it('reaches the strobe channel of a Dedicated strobe-row light', async () => {
    jest.useFakeTimers()
    built = app()
    const { config, wire, strobeState, invoke } = built
    const { light } = createDmxLightInstance('strobe', [], [TEMPLATE])
    const rig: DmxRig = {
      id: 'rig-1',
      name: 'Rig 1',
      active: true,
      config: {
        numLights: 0,
        lightLayout: { id: 'two-rows', label: 'Two Rows (one in front of the other)' },
        strobeType: ConfigStrobeType.Dedicated,
        frontLights: [],
        backLights: [],
        strobeLights: [light],
      },
    }
    expect(await invoke(CONFIG.SAVE_DMX_RIG, rig)).toEqual({ success: true })

    const lowered = { ...TEMPLATE, strobeValues: { ...TEMPLATE.strobeValues!, slow: 30 } }
    expect(await invoke(CONFIG.SAVE_MY_LIGHTS, [lowered])).toEqual({ success: true })

    strobeState.setActive('slow', 'net')
    await jest.advanceTimersByTimeAsync(100)

    const channels: ChannelView = config.getDmxRigs()[0].config.strobeLights[0].channels
    const strobeChannel = channels.strobeChannel!
    expect(wire[strobeChannel]).toBe(30)
  })
})
