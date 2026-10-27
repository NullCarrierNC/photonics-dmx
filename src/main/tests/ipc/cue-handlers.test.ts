import { CueRegistry as CueRegistry } from '../../../photonics-dmx/cues/registries/CueRegistry'
import { withCollaboratorGetters } from './managerFacades'
import { INetCue, CueStyle } from '../../../photonics-dmx/cues/interfaces/INetCue'
import { ICueGroup } from '../../../photonics-dmx/cues/interfaces/INetCueGroup'
import { CueData, CueType } from '../../../photonics-dmx/cues/types/cueTypes'
import { ILightingController } from '../../../photonics-dmx/controllers/sequencer/interfaces'
import { DmxLightManager } from '../../../photonics-dmx/controllers/DmxLightManager'
import { beforeEach, describe, it, expect, jest } from '@jest/globals'

// Mock IPC and Controller Manager
const mockIpcMain = {
  handle: jest.fn() as jest.MockedFunction<any>,
  on: jest.fn(),
}

// Default stubs for the chain fanout surface used by SIMULATE_* handlers. Tests can
// override these by replacing the mock function after import.
const stubChainFanout = {
  handleCue: jest.fn(),
  onBeat: jest.fn(),
  onMeasure: jest.fn(),
  onKeyframe: jest.fn(),
  schedulePanTiltClear: jest.fn(),
  cancelPanTiltClear: jest.fn(),
  getChains: jest.fn().mockReturnValue([]),
}

const mockControllerManager = withCollaboratorGetters({
  getSenderManager: jest.fn().mockReturnValue({
    enableSender: jest.fn(),
    disableSender: jest.fn(),
  }),
  getCueHandler: jest.fn(),
  getLightingController: jest.fn(),
  getChainFanout: jest.fn(() => stubChainFanout),
  getMotionCueSimulator: jest.fn(() => ({
    hasNetCueActive: () => false,
    stop: jest.fn(),
    clearActive: jest.fn(),
    setNetCue: jest.fn(),
    setAudioCue: jest.fn(),
    run: jest.fn(() => Promise.resolve()),
    runAll: jest.fn(() => Promise.resolve()),
  })),
  ensureChainsHaveHandlersForSimulation: jest.fn(),
  getIsInitialized: jest.fn().mockReturnValue(true),
  getLifecyclePhase: jest.fn().mockReturnValue('running'),
  getDmxPublisher: jest.fn().mockReturnValue(null),
  getVenueFrameProcessor: jest.fn(() => ({ getVenuePostProcessing: () => 'Default' })),
  getIsYargEnabled: jest.fn().mockReturnValue(false),
  getIsRb3Enabled: jest.fn().mockReturnValue(false),
  getIsAudioEnabled: jest.fn().mockReturnValue(false),
  init: jest.fn(),
  startTestEffect: jest.fn(),
  stopTestEffect: jest.fn(),
  setOnConsoleEnter: jest.fn(),
  addSimulationParticipant: jest.fn(),
  addOnControllerRestart: jest.fn(),
})

// Mock implementation with descriptions
class MockCueImplementation implements INetCue {
  private _id: string
  constructor(
    public cueId: string,
    public description?: string,
  ) {
    this._id = `mock-${this.cueId}-${Math.random().toString(36).substring(2, 11)}`
  }
  get id(): string {
    return this._id
  }
  style = CueStyle.Primary

  async execute(
    _data: CueData,
    _controller: ILightingController,
    _lightManager: DmxLightManager,
  ): Promise<void> {
    // Mock implementation
  }

  onStop(): void {
    // Mock lifecycle method
  }

  onPause(): void {
    // Mock lifecycle method
  }
  retire(): void {}
}

// Import the module under test - need to mock this import
jest.mock('electron', () => ({
  ipcMain: mockIpcMain,
}))

jest.mock('../../utils/windowUtils', () => ({ sendToAllWindows: jest.fn() }))

// Import the setup function
import { setupLightHandlers } from '../../ipc/light-handlers'
import { LIGHT, RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import { sendToAllWindows } from '../../utils/windowUtils'
import { calledFromRenderer } from '../helpers/rendererEvent'

describe('IPC Light Handlers for Cue Registry', () => {
  let registry: CueRegistry
  let defaultGroup: ICueGroup
  let customGroup: ICueGroup

  // Store the original handlers for each IPC endpoint
  let getCueGroupsHandler: (event: unknown, ...args: any[]) => Promise<any>
  let getAvailableCuesHandler: (event: unknown, groupName?: string) => Promise<any>
  let simulateBeatHandler: (event: unknown, data?: any) => Promise<boolean>
  let startTestEffectHandler: (event: unknown, data?: any) => Promise<any>
  let getCueSourceGroupHandler: (event: unknown, cueType: CueType) => Promise<unknown>

  beforeEach(() => {
    // Reset mocks
    jest.clearAllMocks()
    mockControllerManager.getLightingController = jest.fn().mockReturnValue({ onBeat: jest.fn() })
    mockControllerManager.getCueHandler = jest.fn().mockReturnValue({ handleCue: jest.fn() })
    mockControllerManager.getLifecyclePhase = jest.fn().mockReturnValue('running')
    mockControllerManager.init = jest.fn()

    // Capture the handlers when they're registered
    mockIpcMain.handle.mockImplementation((channel: string, handler: any) => {
      if (channel === 'get-cue-groups') {
        getCueGroupsHandler = calledFromRenderer(handler)
      } else if (channel === 'get-available-cues') {
        getAvailableCuesHandler = calledFromRenderer(handler)
      } else if (channel === LIGHT.SIMULATE_BEAT) {
        simulateBeatHandler = calledFromRenderer(handler)
      } else if (channel === LIGHT.START_TEST_EFFECT) {
        startTestEffectHandler = calledFromRenderer(handler)
      } else if (channel === LIGHT.GET_CUE_SOURCE_GROUP) {
        getCueSourceGroupHandler = calledFromRenderer(handler)
      }
    })

    // Setup the handlers - this will register our mock handlers
    setupLightHandlers(mockIpcMain as any, mockControllerManager as any)

    // Get the registry and reset it
    registry = CueRegistry.getInstance()
    registry.reset()

    // Create test groups
    defaultGroup = {
      id: 'default',
      name: 'default',
      description: 'Default cue group with standard effects',
      cues: new Map([
        [
          CueType.Default,
          new MockCueImplementation('default', 'Default yellow lighting on front lights'),
        ],
        [
          CueType.Chorus,
          new MockCueImplementation('default-chorus', 'Default chorus effect with color changes'),
        ],
      ]),
    }

    customGroup = {
      id: 'custom',
      name: 'custom',
      description: 'Custom effects group',
      cues: new Map([
        [
          CueType.Chorus,
          new MockCueImplementation('custom-chorus', 'Custom chorus with blue effects'),
        ],
        [
          CueType.Verse,
          new MockCueImplementation('custom-verse', 'Custom verse with green effects'),
        ],
      ]),
    }

    // Register the groups AND set the default group
    registry.registerGroup(defaultGroup)
    registry.registerGroup(customGroup)
    registry.setDefaultGroup(defaultGroup.id)
  })

  describe('get-cue-groups handler', () => {
    it('should return all registered lighting cue groups with their descriptions', async () => {
      const groupInfo = await getCueGroupsHandler({})

      expect(groupInfo).toHaveLength(2)
      expect(groupInfo).toContainEqual({
        id: 'default',
        name: 'default',
        description: 'Default cue group with standard effects',
        cueTypes: [CueType.Default, CueType.Chorus],
      })
      expect(groupInfo).toContainEqual({
        id: 'custom',
        name: 'custom',
        description: 'Custom effects group',
        cueTypes: [CueType.Chorus, CueType.Verse],
      })
    })

    it('omits motion-only groups (no lighting cues) from the lighting cue group list', async () => {
      const motionOnlyGroup: ICueGroup = {
        id: 'motion-only',
        name: 'Default Motion',
        description: 'Motion programs only',
        cues: new Map(),
        motionCues: new Map([['m1', new MockCueImplementation('m1', 'A motion program')]]),
      }
      registry.registerGroup(motionOnlyGroup)

      const groupInfo = await getCueGroupsHandler({})

      expect(groupInfo).toHaveLength(2)
      expect(groupInfo.map((g: { id: string }) => g.id)).not.toContain('motion-only')
    })

    it('answers once the cold init has filled the registry', async () => {
      let finishInit = (): void => undefined
      mockControllerManager.getLifecyclePhase = jest.fn().mockReturnValue('initializing')
      mockControllerManager.init = jest.fn(
        () =>
          new Promise<void>((resolve) => {
            finishInit = resolve
          }),
      )
      registry.reset()

      const answer = getCueGroupsHandler({})
      registry.registerGroup(customGroup)
      finishInit()

      expect((await answer).map((g: { id: string }) => g.id)).toEqual(['custom'])
    })

    it('answers with what the registry holds when the cold init fails', async () => {
      mockControllerManager.getLifecyclePhase = jest.fn().mockReturnValue('initializing')
      mockControllerManager.init = jest.fn(() => Promise.reject(new Error('no appData')))

      const groupInfo = await getCueGroupsHandler({})

      expect(groupInfo).toHaveLength(2)
    })

    it('leaves a failed init for the user to retry', async () => {
      mockControllerManager.getLifecyclePhase = jest.fn().mockReturnValue('failed')
      mockControllerManager.init = jest.fn()

      await getCueGroupsHandler({})

      expect(mockControllerManager.init).not.toHaveBeenCalled()
    })
  })

  describe('get-available-cues handler', () => {
    it('should return cue descriptions for the specified group', async () => {
      const cues = await getAvailableCuesHandler({}, 'custom')

      expect(cues).toHaveLength(2)
      expect(cues).toContainEqual(
        expect.objectContaining({
          id: CueType.Chorus,
          yargDescription: 'Custom chorus with blue effects',
          groupName: 'custom',
        }),
      )
      expect(cues).toContainEqual(
        expect.objectContaining({
          id: CueType.Verse,
          yargDescription: 'Custom verse with green effects',
          groupName: 'custom',
        }),
      )
    })

    it('should default to "default" group if no group name provided', async () => {
      const cues = await getAvailableCuesHandler({})

      expect(cues).toHaveLength(2)
      expect(cues).toContainEqual(
        expect.objectContaining({
          id: CueType.Default,
          yargDescription: 'Default yellow lighting on front lights',
          groupName: 'default',
        }),
      )
    })

    it("should return empty array for a group that doesn't exist", async () => {
      const cues = await getAvailableCuesHandler({}, 'non-existent')
      expect(cues).toEqual([])
    })
  })

  describe('simulate-beat with cueGroup (non-destructive active groups)', () => {
    it('restores active groups after simulating with a different cueGroup', async () => {
      registry.setEnabledGroups(['default', 'custom'])
      registry.setActiveGroups(['default'])
      expect(registry.getActiveGroups()).toEqual(['default'])

      await simulateBeatHandler(
        {},
        {
          venueSize: 'Small',
          bpm: 120,
          cueGroup: 'custom',
          effectId: CueType.Chorus,
        },
      )

      expect(registry.getActiveGroups()).toEqual(['default'])
    })
  })

  describe('start-test-effect handler', () => {
    it('forwards effectId, venueSize, bpm, and cueGroup to controllerManager.startTestEffect', async () => {
      mockControllerManager.getIsInitialized = jest.fn().mockReturnValue(true)
      const effectId = 'Score'
      const venueSize = 'Large'
      const bpm = 120
      const cueGroup = 'yarg-stagekit'

      await startTestEffectHandler({}, { effectId, venueSize, bpm, cueGroup })

      expect(mockControllerManager.startTestEffect).toHaveBeenCalledTimes(1)
      expect(mockControllerManager.startTestEffect).toHaveBeenCalledWith(
        effectId,
        venueSize,
        bpm,
        cueGroup,
      )
    })
  })

  describe('cue state', () => {
    beforeEach(() => {
      registry.registerGroup({
        id: 'stars',
        name: 'Stars',
        description: 'Star power overlay',
        cues: new Map([[CueType.StarPower, new MockCueImplementation('stars-star-power')]]),
      })
    })

    it('pushes each update with the slot its cue plays in', () => {
      registry.getCueImplementationFromGroup(CueType.StarPower, 'stars', 'tracked')

      expect(sendToAllWindows).toHaveBeenCalledWith(
        RENDERER_RECEIVE.CUE_STATE_UPDATE,
        expect.objectContaining({
          cueType: CueType.StarPower,
          groupName: 'Stars',
          slot: 'star-power',
        }),
      )
    })

    it('answers the source group lookup with the slot its cue plays in', async () => {
      registry.getCueImplementationFromGroup(CueType.StarPower, 'stars', 'tracked')

      await expect(getCueSourceGroupHandler({}, CueType.StarPower)).resolves.toMatchObject({
        success: true,
        groupId: 'stars',
        slot: 'star-power',
      })
    })
  })
})
