import { EventEmitter } from 'events'
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'

let mockSocket: FakeSocket | null = null

jest.mock('dgram', () => ({
  createSocket: () => mockSocket,
}))

import { Rb3eNetworkListener } from '../../listeners/RB3/Rb3eNetworkListener'
import { resetLogConfiguration, setLogSink } from '../../../shared/logger'
import { Rb3ePacketType, Rb3RightChannel } from '../../listeners/RB3/rb3eTypes'
import type { StageKitData } from '../../listeners/RB3/rb3eTypes'
import type { CueData } from '../../cues/types/cueTypes'
import { buildGameStatePacket, buildRb3ePacket, buildStageKitPacket } from '../helpers/rb3ePacket'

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

  describe('unrecognised packet format', () => {
    function badMagic(i: number): Buffer {
      return Buffer.from(`XXXX${String(i).padStart(4, '0')}`)
    }

    it('warns once after a run of rejected datagrams', () => {
      const onFormat = jest.fn()
      listener.on('packet-format-unrecognised', onFormat)

      for (let i = 0; i < 40; i++) sock.emit('message', badMagic(i))

      expect(onFormat).toHaveBeenCalledTimes(1)
    })

    it('logs each rejection reason once', () => {
      const warnings: string[] = []
      setLogSink((entry) => {
        if (entry.level === 'warn') warnings.push(entry.message)
      })
      try {
        for (let i = 0; i < 30; i++) sock.emit('message', badMagic(i))
      } finally {
        resetLogConfiguration()
      }

      expect(warnings).toHaveLength(1)
    })

    it('does not count event types this build does not know', () => {
      const onFormat = jest.fn()
      listener.on('packet-format-unrecognised', onFormat)

      for (let i = 0; i < 40; i++) sock.emit('message', buildRb3ePacket(250))

      expect(onFormat).not.toHaveBeenCalled()
    })

    it('warns after a run of datagrams on a protocol version this build does not read', () => {
      const onFormat = jest.fn()
      const stageKit: StageKitData[] = []
      listener.on('packet-format-unrecognised', onFormat)
      listener.on('stagekit:data', (data: StageKitData) => stageKit.push(data))
      const payload = Buffer.from([0xff, Rb3RightChannel.RedLeds, 0, 0])

      for (let i = 0; i < 40; i++) {
        sock.emit(
          'message',
          buildRb3ePacket(Rb3ePacketType.EVENT_STAGEKIT, payload, { protocolVersion: 99 }),
        )
      }

      expect(onFormat).toHaveBeenCalledTimes(1)
      expect(stageKit).toEqual([])
    })

    it('announces the stream readable on the first accepted datagram after a warning', () => {
      const onReadable = jest.fn()
      listener.on('packet-format-readable', onReadable)

      for (let i = 0; i < 40; i++) sock.emit('message', badMagic(i))
      expect(onReadable).not.toHaveBeenCalled()
      sock.emit('message', buildGameStatePacket(false))
      sock.emit('message', buildGameStatePacket(false))

      expect(onReadable).toHaveBeenCalledTimes(1)
    })

    it('stays quiet while datagrams are accepted', () => {
      const onFormat = jest.fn()
      listener.on('packet-format-unrecognised', onFormat)

      sock.emit('message', buildGameStatePacket(false))
      for (let i = 0; i < 40; i++) sock.emit('message', badMagic(i))

      expect(onFormat).not.toHaveBeenCalled()
    })
  })
})
