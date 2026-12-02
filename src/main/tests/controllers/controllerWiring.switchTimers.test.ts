/**
 * The controller wiring hands the listener coordinator one getter per RB3 switch timer: the
 * lighting group rotation reads the `rb3` range and the motion re-roll the `rb3Motion` range. The
 * two ranges are set apart here, so a getter that reads the other domain's range fails.
 */
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals'
import type { ListenerCoordinatorDeps } from '../../controllers/ListenerCoordinator'

let mockAppData = ''
jest.mock('electron', () => ({
  app: { getPath: () => mockAppData, isPackaged: false, getAppPath: () => mockAppData },
}))
jest.mock('../../utils/windowUtils', () => ({
  sendToAllWindows: jest.fn(),
  hasBrowserWindows: () => false,
  mainRuntimeBroadcaster: { emit: jest.fn() },
}))
const mockCoordinatorDeps: ListenerCoordinatorDeps[] = []
jest.mock('../../controllers/ListenerLifecycleController', () => ({
  ListenerLifecycleController: class {
    constructor(deps: ListenerCoordinatorDeps) {
      mockCoordinatorDeps.push(deps)
    }
  },
}))

import {
  buildControllerCollaborators,
  type ControllerHost,
} from '../../controllers/controllerWiring'
import { ConfigurationManager } from '../../../services/configuration/ConfigurationManager'
import { ChainFanout } from '../../../photonics-dmx/controllers/ChainFanout'

const LIGHTING = { min: 11, max: 13 }
const MOTION = { min: 3, max: 4 }

/** A host whose collaborators read `config` and need nothing else while they are built. */
function hostFor(config: ConfigurationManager): ControllerHost {
  const fanout = new ChainFanout()
  return {
    getConfig: () => config,
    getChainFanout: () => fanout,
    getRigChains: () => [],
    getDmxLightManager: () => null,
    getEffectsController: () => null,
    getDmxPublisher: () => null,
    getVenueFrameProcessor: () => {
      throw new Error('not reached while the collaborators are built')
    },
    ensureInitialized: async () => {},
    ensureChainsHaveHandlersForSimulation: () => {},
    setCueHandlerRef: () => {},
    setRb3CueHandlerRef: () => {},
    getNodeCueLoader: () => null,
    setNodeCueLoader: () => {},
    getEffectLoader: () => null,
    setEffectLoader: () => {},
    pushValidationError: () => {},
    refreshAudioCueSelection: () => {},
    getIsAudioEnabled: () => false,
    getLiveInput: () => null,
    getLifecyclePhase: () => 'running',
    pauseYarg: async () => {},
    pauseRb3: async () => {},
    pauseAudio: async () => {},
    restartControllers: async () => {},
  }
}

describe('RB3 switch timer wiring', () => {
  let deps: ListenerCoordinatorDeps

  beforeAll(async () => {
    mockAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'switch-timer-wiring-'))
    const config = new ConfigurationManager()
    await config.updateCueDomain('rb3', {
      cueDurationMin: LIGHTING.min,
      cueDurationMax: LIGHTING.max,
    })
    await config.updateCueDomain('rb3Motion', {
      cueDurationMin: MOTION.min,
      cueDurationMax: MOTION.max,
    })
    buildControllerCollaborators(hostFor(config))
    expect(mockCoordinatorDeps).toHaveLength(1)
    deps = mockCoordinatorDeps[0]
  })

  afterAll(() => {
    fs.rmSync(mockAppData, { recursive: true, force: true })
  })

  it('gives the lighting group rotation the RB3 lighting range', () => {
    expect(deps.getRb3LightingSwitchRangeSec()).toEqual(LIGHTING)
  })

  it('gives the motion re-roll the RB3 motion range', () => {
    expect(deps.getRb3MotionCueDurationRangeSec()).toEqual(MOTION)
  })
})
