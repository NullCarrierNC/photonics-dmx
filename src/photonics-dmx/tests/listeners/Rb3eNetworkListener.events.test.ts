import { EventEmitter } from 'events'
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'

let mockSocket: FakeSocket | null = null

jest.mock('dgram', () => ({
  createSocket: () => mockSocket,
}))

import { Rb3eNetworkListener } from '../../listeners/RB3/Rb3eNetworkListener'
import { Rb3RightChannel } from '../../listeners/RB3/rb3eTypes'
import type { StageKitData } from '../../listeners/RB3/rb3eTypes'
import type { CueData } from '../../cues/types/cueTypes'
import { buildGameStatePacket, buildStageKitPacket } from '../helpers/rb3ePacket'

class FakeSocket extends EventEmitter {
  bind = jest.fn(() => this.emit('listening'))
  close = jest.fn((cb?: () => void) => cb?.())
  address = jest.fn(() => ({ address: '0.0.0.0', port: 21070 }))
}

describe('Rb3eNetworkListener events', () => {
  let sock: FakeSocket
  let listener: Rb3eNetworkListener

  beforeEach(async () => {
    sock = new FakeSocket()
    mockSocket = sock
    listener = new Rb3eNetworkListener()
    await listener.start()
  })

  afterEach(async () => {
    await listener.stop()
  })

  it('emits every event of a datagram each time it arrives', () => {
    const counts: Record<string, number> = { 'stagekit:data': 0, 'rb3eData': 0 }
    for (const event of Object.keys(counts)) {
      listener.on(event, () => {
        counts[event]++
      })
    }
    const packet = buildStageKitPacket(0x0f, Rb3RightChannel.RedLeds)

    sock.emit('message', packet)
    sock.emit('message', packet)

    expect(counts).toEqual({ 'stagekit:data': 2, 'rb3eData': 2 })
  })

  it('starts the song after a menu with the fog and strobe off', () => {
    const stageKit: StageKitData[] = []
    const frames: CueData[] = []
    listener.on('stagekit:data', (data: StageKitData) => stageKit.push(data))
    listener.on('rb3eData', (data: CueData) => frames.push(data))
    sock.emit('message', buildStageKitPacket(0, Rb3RightChannel.FogOn))
    sock.emit('message', buildStageKitPacket(0, Rb3RightChannel.StrobeFast))

    sock.emit('message', buildGameStatePacket(false))
    sock.emit('message', buildStageKitPacket(0x0f, Rb3RightChannel.RedLeds))

    expect(stageKit.at(-1)?.fog).toBe(false)
    expect(frames.at(-1)?.fogState).toBe(false)
    expect(frames.at(-1)?.strobeState).toBe('Strobe_Off')
  })
})
