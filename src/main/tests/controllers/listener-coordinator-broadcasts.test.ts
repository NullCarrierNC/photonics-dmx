import { afterEach, describe, expect, it, jest } from '@jest/globals'
import {
  ListenerCoordinator,
  type ListenerCoordinatorDeps,
} from '../../controllers/ListenerCoordinator'
import { ChainFanout } from '../../../photonics-dmx/controllers/ChainFanout'
import { noopRuntimeBroadcaster } from '../../../photonics-dmx/runtime/broadcaster'
import { fourLightManager } from '../helpers/fourLightRig'
import type { RigChain } from '../../../photonics-dmx/controllers/RigChain'
import type { ProcessingMode } from '../../../photonics-dmx/processors/ProcessorManager'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import { fakeLightingController } from '../../../photonics-dmx/tests/helpers/fakeLightingController'
import {
  buildYargPacket,
  buildYargShutdownPacket,
} from '../../../photonics-dmx/tests/helpers/yargPacket'
import {
  buildGameStatePacket,
  buildRb3ePacket,
  buildStageKitPacket,
} from '../../../photonics-dmx/tests/helpers/rb3ePacket'
import {
  RB3_MAIN_HUB_SCREEN,
  Rb3ePacketType,
  Rb3RightChannel,
} from '../../../photonics-dmx/listeners/RB3/rb3eTypes'
import type { FakeUdpSocket } from '../../../photonics-dmx/tests/helpers/fakeUdpSocket'
import { AccessoryRuntime } from '../../../photonics-dmx/controllers/AccessoryRuntime'
import { AccessoryOutputState } from '../../../photonics-dmx/controllers/AccessoryOutputState'
import { MasterOutputState } from '../../../photonics-dmx/controllers/MasterOutputState'
import { smokeMachine } from '../../../photonics-dmx/tests/helpers/accessories'
import { RB3_STROBE_WATCHDOG_MS } from '../../../photonics-dmx/listeners/RB3/StageKitTypes'
import { DEFAULT_STROBE_WATCHDOG_MS } from '../../../photonics-dmx/processors/strobeWatchdog'
import { SceneIndexByte } from '../../../photonics-dmx/listeners/YARG/yargTypes'
import { getCueRegistry } from '../../../photonics-dmx/cues/registries/cueRegistries'
import { CueStyle } from '../../../photonics-dmx/cues/interfaces/INetCue'
import type { ICueGroup } from '../../../photonics-dmx/cues/interfaces/INetCueGroup'
import { CueType } from '../../../photonics-dmx/cues/types/cueTypes'

const mockSockets: FakeUdpSocket[] = []

jest.mock('dgram', () => {
  const { FakeUdpSocket } = jest.requireActual<
    typeof import('../../../photonics-dmx/tests/helpers/fakeUdpSocket')
  >('../../../photonics-dmx/tests/helpers/fakeUdpSocket')
  return {
    createSocket: jest.fn(() => {
      const socket = new FakeUdpSocket()
      mockSockets.push(socket)
      return socket
    }),
  }
})

function makeDeps(
  getRb3ProcessingMode: () => ProcessingMode = () => 'direct',
): ListenerCoordinatorDeps & { sendToAllWindows: jest.Mock; setRb3CueHandlerRef: jest.Mock } {
  const sequencer = fakeLightingController()
  const chains = [
    {
      rigId: 'stub',
      isPrimary: true,
      dmxLightManager: fourLightManager(),
      sequencer,
      cueHandlers: { yarg: null, rb3: null },
      audioCueHandler: null,
      rb3MenuCueHandler: null,
    } as unknown as RigChain,
  ]
  const chainFanout = new ChainFanout()
  chainFanout.setChains(chains)
  return {
    getDmxLightManager: () => chains[0].dmxLightManager,
    getEffectsController: () => sequencer,
    getRigChains: () => chains,
    getChainFanout: () => chainFanout,
    getMotionEnabled: () => false,
    getActiveYargMotionCueRef: () => null,
    getMotionCueMinimumHoldMs: () => 5000,
    getMotionCueProbabilityPercent: () => 100,
    getActiveRb3MotionCueRef: () => null,
    getRb3MotionCueMinimumHoldMs: () => 5000,
    getRb3MotionCueProbabilityPercent: () => 100,
    getRb3MotionCueDurationRangeSec: () => ({ min: 5, max: 20 }),
    getRb3LightingSwitchRangeSec: () => ({ min: 5, max: 20 }),
    getRb3RotationEnabled: () => true,
    getFallbackCueTimeMs: () => 20000,
    getCueMaxLifetimeMs: () => 0,
    setVenuePostProcessing: jest.fn(),
    sendSenderError: jest.fn(),
    sendToAllWindows: jest.fn(),
    runtimeBroadcaster: noopRuntimeBroadcaster(),
    getLiveInput: () => null,
    setCueHandlerRef: jest.fn(),
    setRb3CueHandlerRef: jest.fn(),
    getRb3ProcessingMode,
  }
}

const coordinators: ListenerCoordinator[] = []

afterEach(async () => {
  for (const lc of coordinators.splice(0)) {
    await lc.disableYarg()
    await lc.disableRb3()
  }
})

function announcements(deps: { sendToAllWindows: jest.Mock }): unknown[] {
  return deps.sendToAllWindows.mock.calls
    .filter(([channel]) => channel === RENDERER_RECEIVE.LISTENER_ENABLED_CHANGED)
    .map(([, payload]) => payload)
}

describe('ListenerCoordinator listener announcements', () => {
  it('tells every window when YARG starts and stops, whatever stopped it', async () => {
    const deps = makeDeps()
    const lc = new ListenerCoordinator(deps)
    coordinators.push(lc)

    await lc.enableYarg(true, async () => {})
    await lc.disableYarg()

    expect(announcements(deps)).toEqual([
      { listener: 'yarg', enabled: true, liveInput: null },
      { listener: 'yarg', enabled: false, liveInput: null },
    ])
  })

  it('tells every window when RB3 starts and stops, with the mode its session runs', async () => {
    const deps = makeDeps()
    const lc = new ListenerCoordinator(deps)
    coordinators.push(lc)

    await lc.enableRb3(true, async () => {})
    await lc.disableRb3()

    expect(announcements(deps)).toEqual([
      { listener: 'rb3', enabled: true, mode: 'direct', liveInput: null },
      { listener: 'rb3', enabled: false, mode: 'none', liveInput: null },
    ])
  })

  it('carries the live input as it stands once the listener has changed', async () => {
    const deps = makeDeps()
    const lc: ListenerCoordinator = new ListenerCoordinator({
      ...deps,
      getLiveInput: () => (lc.getIsRb3Enabled() ? 'RB3E' : lc.getIsYargEnabled() ? 'YARG' : null),
    })
    coordinators.push(lc)

    await lc.enableYarg(true, async () => {})
    await lc.disableYarg()

    expect(announcements(deps)).toEqual([
      { listener: 'yarg', enabled: true, liveInput: 'YARG' },
      { listener: 'yarg', enabled: false, liveInput: null },
    ])
  })

  it('tells the accessory triggers each time a game listener stops', async () => {
    const onGameSessionEnded = jest.fn()
    const lc = new ListenerCoordinator({ ...makeDeps(), onGameSessionEnded })
    coordinators.push(lc)

    await lc.enableYarg(true, async () => {})
    expect(onGameSessionEnded).not.toHaveBeenCalled()
    await lc.enableRb3(true, async () => {})
    await lc.disableRb3()

    expect(onGameSessionEnded).toHaveBeenCalledTimes(2)
  })

  it('tells the accessory triggers when YARG says the game quit', async () => {
    const onGameSessionEnded = jest.fn()
    const lc = new ListenerCoordinator({ ...makeDeps(), onGameSessionEnded })
    coordinators.push(lc)
    await lc.enableYarg(true, async () => {})

    mockSockets.at(-1)?.emit('message', buildYargShutdownPacket())

    expect(onGameSessionEnded).toHaveBeenCalledTimes(1)
    expect(lc.getIsYargEnabled()).toBe(true)
  })

  it.each([
    ['the Menus game state', () => buildGameStatePacket(false)],
    [
      'the main hub screen',
      () =>
        buildRb3ePacket(Rb3ePacketType.EVENT_SCREEN_NAME, Buffer.from(`${RB3_MAIN_HUB_SCREEN}\0`)),
    ],
  ])('tells the accessory triggers fog is off when an RB3 song ends on %s', async (_, menu) => {
    const fogFeed: boolean[] = []
    const lc = new ListenerCoordinator({ ...makeDeps(), onRb3Fog: (fog) => fogFeed.push(fog) })
    coordinators.push(lc)
    await lc.enableRb3(true, async () => {})
    const socket = mockSockets.at(-1)

    socket?.emit('message', buildGameStatePacket(true))
    socket?.emit('message', buildStageKitPacket(0x00, Rb3RightChannel.FogOn))
    socket?.emit('message', menu())

    expect(fogFeed).toContain(true)
    expect(fogFeed.at(-1)).toBe(false)
  })

  it('tells every window YARG is off when RB3 takes over from it', async () => {
    const deps = makeDeps()
    const lc = new ListenerCoordinator(deps)
    coordinators.push(lc)

    await lc.enableYarg(true, async () => {})
    await lc.enableRb3(true, async () => {})

    expect(announcements(deps)).toEqual([
      { listener: 'yarg', enabled: true, liveInput: null },
      { listener: 'yarg', enabled: false, liveInput: null },
      { listener: 'rb3', enabled: true, mode: 'direct', liveInput: null },
    ])
  })

  it('tells every window RB3 is off when YARG takes over from it', async () => {
    const deps = makeDeps()
    const lc = new ListenerCoordinator(deps)
    coordinators.push(lc)

    await lc.enableRb3(true, async () => {})
    await lc.enableYarg(true, async () => {})

    expect(announcements(deps)).toEqual([
      { listener: 'rb3', enabled: true, mode: 'direct', liveInput: null },
      { listener: 'rb3', enabled: false, mode: 'none', liveInput: null },
      { listener: 'yarg', enabled: true, liveInput: null },
    ])
  })
})

describe('ListenerCoordinator YARG Max Cue Time countdown', () => {
  function countdowns(deps: { sendToAllWindows: jest.Mock }): unknown[] {
    return deps.sendToAllWindows.mock.calls
      .filter(([channel]) => channel === RENDERER_RECEIVE.YARG_CUE_LIFETIME_DEADLINE)
      .map(([, payload]) => payload)
  }

  it('tells every window the countdown of the held cue, and clears it when YARG stops', async () => {
    const deps = makeDeps()
    const lc = new ListenerCoordinator({ ...deps, getCueMaxLifetimeMs: () => 30_000 })
    coordinators.push(lc)
    await lc.enableYarg(true, async () => {})

    const heldCue = buildYargPacket({
      datagramVersion: 5,
      scene: SceneIndexByte.Gameplay,
      playerStarPower: [],
    })
    mockSockets.at(-1)?.emit('message', heldCue)
    await lc.disableYarg()

    expect(countdowns(deps)).toEqual([
      { deadlineMs: expect.any(Number), pending: false },
      { deadlineMs: null, pending: false },
    ])
  })

  it('answers the countdown it last told the windows, and none once YARG stops', async () => {
    const deps = makeDeps()
    const lc = new ListenerCoordinator({ ...deps, getCueMaxLifetimeMs: () => 30_000 })
    coordinators.push(lc)
    expect(lc.getCueLifetimeSchedule()).toEqual({ deadlineMs: null, pending: false })
    await lc.enableYarg(true, async () => {})

    const heldCue = buildYargPacket({
      datagramVersion: 5,
      scene: SceneIndexByte.Gameplay,
      playerStarPower: [],
    })
    mockSockets.at(-1)?.emit('message', heldCue)

    expect(lc.getCueLifetimeSchedule()).toEqual(countdowns(deps).at(-1))
    expect(lc.getCueLifetimeSchedule().deadlineMs).toEqual(expect.any(Number))

    await lc.disableYarg()
    expect(lc.getCueLifetimeSchedule()).toEqual({ deadlineMs: null, pending: false })
  })
})

describe('ListenerCoordinator handled-cue events', () => {
  it('forwards cues from the handlers each enable builds after the subscription', async () => {
    const deps = makeDeps()
    const lc = new ListenerCoordinator(deps)
    coordinators.push(lc)
    const heard = jest.fn()
    lc.onCueHandled(heard)

    await lc.enableYarg(true, async () => {})
    lc.getCueHandler()!.emit('cueHandled', { lightingCue: 'first' })
    await lc.disableYarg()
    await lc.enableYarg(true, async () => {})
    lc.getCueHandler()!.emit('cueHandled', { lightingCue: 'second' })

    expect(heard.mock.calls.map(([data]) => (data as { lightingCue: string }).lightingCue)).toEqual(
      ['first', 'second'],
    )
  })

  it('stops forwarding to a listener that unsubscribed', async () => {
    const deps = makeDeps()
    const lc = new ListenerCoordinator(deps)
    coordinators.push(lc)
    const heard = jest.fn()
    const stop = lc.onCueHandled(heard)

    await lc.enableYarg(true, async () => {})
    stop()
    lc.getCueHandler()!.emit('cueHandled', { lightingCue: 'after' })

    expect(heard).not.toHaveBeenCalled()
  })
})

describe('ListenerCoordinator RB3 processing mode across a cycle', () => {
  it('builds the RB3 cue handler in cue mode and shuts it down on the way back to direct', async () => {
    let mode: ProcessingMode = 'direct'
    const deps = makeDeps(() => mode)
    const lc = new ListenerCoordinator(deps)
    coordinators.push(lc)
    const chain = deps.getRigChains()[0]

    await lc.enableRb3(true, async () => {})
    expect(lc.getRb3Mode()).toBe('direct')
    expect(chain.cueHandlers.rb3).toBeNull()

    mode = 'cue'
    await lc.disableRb3()
    await lc.enableRb3(true, async () => {})
    const handler = chain.cueHandlers.rb3
    expect(lc.getRb3Mode()).toBe('cue')
    expect(handler).not.toBeNull()
    expect(deps.setRb3CueHandlerRef).toHaveBeenLastCalledWith(handler)
    expect(announcements(deps)).toEqual([
      { listener: 'rb3', enabled: true, mode: 'direct', liveInput: null },
      { listener: 'rb3', enabled: false, mode: 'none', liveInput: null },
      { listener: 'rb3', enabled: true, mode: 'cue', liveInput: null },
    ])

    const shutdown = jest.spyOn(handler!, 'shutdown')
    mode = 'direct'
    await lc.disableRb3()
    await lc.enableRb3(true, async () => {})
    expect(shutdown).toHaveBeenCalled()
    expect(chain.cueHandlers.rb3).toBeNull()
    expect(lc.getRb3Mode()).toBe('direct')
  })
})

describe('ListenerCoordinator RB3 primary group', () => {
  const rb3Group = (id: string): ICueGroup => ({
    id,
    name: id,
    cues: new Map([
      [
        CueType.RB3,
        { cueId: CueType.RB3, id: `${id}-rb3`, style: CueStyle.Primary, execute() {}, retire() {} },
      ],
    ]),
  })

  afterEach(() => {
    getCueRegistry('rb3').reset()
    getCueRegistry('rb3').setGroupWeights({})
    getCueRegistry('yarg').setGroupWeights({})
  })

  it('picks the primary group by the RB3 lighting weights', async () => {
    const rb3 = getCueRegistry('rb3')
    rb3.registerGroup(rb3Group('first'))
    rb3.registerGroup(rb3Group('second'))
    rb3.setEnabledGroups(['first', 'second'])
    rb3.setActiveGroups(['first', 'second'])
    rb3.setGroupWeights({ first: 0 })
    getCueRegistry('yarg').setGroupWeights({ second: 0 })
    const deps = makeDeps(() => 'cue')
    const lc = new ListenerCoordinator(deps)
    coordinators.push(lc)
    await lc.enableRb3(true, async () => {})

    mockSockets.at(-1)?.emit('message', buildGameStatePacket(true))
    mockSockets.at(-1)?.emit('message', buildStageKitPacket(0x00, Rb3RightChannel.FogOn))

    expect(deps.sendToAllWindows).toHaveBeenCalledWith(RENDERER_RECEIVE.RB3_GAME_MODE_CUE_CHANGE, {
      groupId: 'second',
    })
  })
})

describe('ListenerCoordinator fog accessory', () => {
  const runtimes: AccessoryRuntime[] = []

  afterEach(() => {
    jest.useRealTimers()
    for (const runtime of runtimes.splice(0)) runtime.dispose()
  })

  /** A coordinator feeding a smoke machine whose burst runs up to a minute. */
  function withFogger(mode: ProcessingMode = 'direct') {
    const output = new AccessoryOutputState()
    output.setAccessories([smokeMachine({ maxDurationMs: 60_000 })])
    const runtime = new AccessoryRuntime({
      output,
      master: new MasterOutputState(),
      liveInputEnabled: () => true,
      inputsHeld: () => false,
      consoleHoldsWire: () => false,
      onStatesChanged: () => {},
    })
    runtimes.push(runtime)
    const lc = new ListenerCoordinator({
      ...makeDeps(() => mode),
      onYargFrame: (frame) => runtime.observeCueFrame(frame),
      onRb3Fog: (fog) => runtime.observeRb3Fog(fog),
      onGameSessionEnded: () => runtime.resetGameState(),
      onGameQuiet: () => runtime.gameWentQuiet(),
    })
    coordinators.push(lc)
    return { lc, fogging: () => output.isFiring('smoke-1') }
  }

  const yargFog = (): Buffer =>
    buildYargPacket({
      datagramVersion: 5,
      scene: SceneIndexByte.Gameplay,
      fogState: true,
      playerStarPower: [],
    })

  it.each(['direct', 'cue'] as const)(
    'turns the fog off once RB3 goes quiet in %s mode',
    async (mode) => {
      jest.useFakeTimers({ doNotFake: ['setImmediate'] })
      const { lc, fogging } = withFogger(mode)
      await lc.enableRb3(true, async () => {})
      const socket = mockSockets.at(-1)
      socket?.emit('message', buildGameStatePacket(true))
      socket?.emit('message', buildStageKitPacket(0x00, Rb3RightChannel.FogOn))
      expect(fogging()).toBe(true)

      jest.advanceTimersByTime(RB3_STROBE_WATCHDOG_MS + 1000)

      expect(fogging()).toBe(false)
    },
  )

  it('turns the fog off once YARG goes quiet', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] })
    const { lc, fogging } = withFogger()
    await lc.enableYarg(true, async () => {})
    mockSockets.at(-1)?.emit('message', yargFog())
    expect(fogging()).toBe(true)

    jest.advanceTimersByTime(DEFAULT_STROBE_WATCHDOG_MS + 1000)

    expect(fogging()).toBe(false)
  })

  it('turns the fog off when the YARG listener stops', async () => {
    const { lc, fogging } = withFogger()
    await lc.enableYarg(true, async () => {})
    mockSockets.at(-1)?.emit('message', yargFog())
    expect(fogging()).toBe(true)

    await lc.disableYarg()

    expect(fogging()).toBe(false)
  })
})
