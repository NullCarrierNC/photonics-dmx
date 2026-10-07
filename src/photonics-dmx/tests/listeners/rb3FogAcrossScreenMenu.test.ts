import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { FakeUdpSocket } from '../helpers/fakeUdpSocket'

let mockSocket: FakeUdpSocket | null = null
jest.mock('dgram', () => ({ createSocket: () => mockSocket }))

import type { CueRuntime } from '../../cueHandlers/CueRuntime'
import type { CueData } from '../../cues/types/cueTypes'
import { Rb3eNetworkListener } from '../../listeners/RB3/Rb3eNetworkListener'
import {
  RB3_MAIN_HUB_SCREEN,
  RB3_SONG_SELECT_SCREEN,
  Rb3ePacketType,
  Rb3RightChannel,
} from '../../listeners/RB3/rb3eTypes'
import { Rb3StageKitCueProcessor } from '../../processors/Rb3StageKitCueProcessor'
import { buildGameStatePacket, buildRb3ePacket, buildStageKitPacket } from '../helpers/rb3ePacket'

function recordingRuntime(events: string[]): CueRuntime {
  return {
    notifySongStart: jest.fn(),
    notifySongEnd: jest.fn(),
    handleBeat: jest.fn(),
    handleMeasure: jest.fn(),
    handleKeyframeFirst: jest.fn(),
    handleKeyframeNext: jest.fn(),
    handleKeyframePrevious: jest.fn(),
    handleCue: async () => {},
    handleDrumNote: jest.fn(),
    handleGuitarNote: jest.fn(),
    handleBassNote: jest.fn(),
    handleKeysNote: jest.fn(),
    handleVocalNote: jest.fn(),
    stopActiveStrobe: jest.fn(),
    resetSessionState: jest.fn(),
    handleSongEvent: (condition) => {
      events.push(condition)
    },
    requestMotionRepick: jest.fn(),
  }
}

function screenPacket(name: string): Buffer {
  return buildRb3ePacket(Rb3ePacketType.EVENT_SCREEN_NAME, Buffer.from(`${name}\0`))
}

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup()
})

/** Plays a song that ends with fog and a strobe on, enters the menu, and opens a second song. */
async function songAfterMenu(menuEntry: Buffer): Promise<{ events: string[]; frame: CueData }> {
  const sock = new FakeUdpSocket()
  sock.bind.mockImplementation(() => sock.emit('listening'))
  mockSocket = sock
  const listener = new Rb3eNetworkListener()
  await listener.start()
  const events: string[] = []
  const processor = new Rb3StageKitCueProcessor(recordingRuntime(events), { keepaliveMs: null })
  processor.startListening(listener)
  cleanups.push(async () => {
    processor.destroy()
    await listener.stop()
  })
  const frames: CueData[] = []
  listener.on('rb3eData', (data: CueData) => frames.push(data))

  sock.emit('message', buildGameStatePacket(true))
  sock.emit('message', buildStageKitPacket(0x00, Rb3RightChannel.FogOn))
  sock.emit('message', buildStageKitPacket(0x00, Rb3RightChannel.StrobeFast))
  sock.emit('message', buildStageKitPacket(0x01, Rb3RightChannel.RedLeds))
  sock.emit('message', menuEntry)
  events.length = 0
  sock.emit('message', buildStageKitPacket(0x02, Rb3RightChannel.RedLeds))

  return { events, frame: frames[frames.length - 1] }
}

describe('RB3 fog and strobe across a menu', () => {
  it.each([
    ['the Menus game state', buildGameStatePacket(false)],
    ['the main hub screen', screenPacket(RB3_MAIN_HUB_SCREEN)],
    ['the song select screen', screenPacket(RB3_SONG_SELECT_SCREEN)],
  ])('opens the next song with fog and strobe off after %s', async (_entry, menuEntry) => {
    const { events, frame } = await songAfterMenu(menuEntry)

    expect(events).toEqual(['led-2'])
    expect(frame.fogState).toBe(false)
    expect(frame.strobeState).toBe('Strobe_Off')
  })

  it('keeps fog and strobe across a screen outside the menu', async () => {
    const { frame } = await songAfterMenu(screenPacket('band_select_screen'))

    expect(frame.fogState).toBe(true)
    expect(frame.strobeState).toBe('Strobe_Fast')
  })
})
