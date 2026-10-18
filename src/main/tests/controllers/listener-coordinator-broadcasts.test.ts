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
import { buildYargShutdownPacket } from '../../../photonics-dmx/tests/helpers/yargPacket'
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
    getRb3RotationEnabled: () => true,
    getFallbackCueTimeMs: () => 20000,
    getCueMaxLifetimeMs: () => 0,
    setVenuePostProcessing: jest.fn(),
    sendSenderError: jest.fn(),
    sendToAllWindows: jest.fn(),
    runtimeBroadcaster: noopRuntimeBroadcaster(),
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
      { listener: 'yarg', enabled: true },
      { listener: 'yarg', enabled: false },
    ])
  })

  it('tells every window when RB3 starts and stops, with the mode its session runs', async () => {
    const deps = makeDeps()
    const lc = new ListenerCoordinator(deps)
    coordinators.push(lc)

    await lc.enableRb3(true, async () => {})
    await lc.disableRb3()

    expect(announcements(deps)).toEqual([
      { listener: 'rb3', enabled: true, mode: 'direct' },
      { listener: 'rb3', enabled: false, mode: 'none' },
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
      { listener: 'yarg', enabled: true },
      { listener: 'yarg', enabled: false },
      { listener: 'rb3', enabled: true, mode: 'direct' },
    ])
  })

  it('tells every window RB3 is off when YARG takes over from it', async () => {
    const deps = makeDeps()
    const lc = new ListenerCoordinator(deps)
    coordinators.push(lc)

    await lc.enableRb3(true, async () => {})
    await lc.enableYarg(true, async () => {})

    expect(announcements(deps)).toEqual([
      { listener: 'rb3', enabled: true, mode: 'direct' },
      { listener: 'rb3', enabled: false, mode: 'none' },
      { listener: 'yarg', enabled: true },
    ])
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
      { listener: 'rb3', enabled: true, mode: 'direct' },
      { listener: 'rb3', enabled: false, mode: 'none' },
      { listener: 'rb3', enabled: true, mode: 'cue' },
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
