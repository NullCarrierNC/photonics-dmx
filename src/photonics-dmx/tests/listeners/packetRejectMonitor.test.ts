import { describe, expect, it, jest } from '@jest/globals'
import {
  PACKET_REJECT_THRESHOLD,
  PACKET_REJECT_WINDOW_MS,
  PacketRejectMonitor,
} from '../../listeners/packetRejectMonitor'

function monitorAt(start = 100_000) {
  let now = start
  const onUnrecognised = jest.fn((_datagramVersion: number | undefined) => {})
  const onReadable = jest.fn(() => {})
  const monitor = new PacketRejectMonitor({ onUnrecognised, onReadable }, () => now)
  return {
    monitor,
    onUnrecognised,
    onReadable,
    advance: (ms: number) => {
      now += ms
    },
  }
}

/** Rejections spaced `gapMs` apart, each carrying `version`. */
function reject(
  { monitor, advance }: ReturnType<typeof monitorAt>,
  count: number,
  { gapMs = 10, version }: { gapMs?: number; version?: number } = {},
): void {
  for (let i = 0; i < count; i += 1) {
    monitor.rejected(version)
    advance(gapMs)
  }
}

describe('PacketRejectMonitor', () => {
  it('announces on the rejection that reaches the threshold inside the window', () => {
    const clock = monitorAt()

    reject(clock, PACKET_REJECT_THRESHOLD - 1)
    expect(clock.onUnrecognised).not.toHaveBeenCalled()
    reject(clock, 1)
    expect(clock.onUnrecognised).toHaveBeenCalledTimes(1)
  })

  it('announces once until it is reset', () => {
    const clock = monitorAt()

    reject(clock, PACKET_REJECT_THRESHOLD * 5)
    expect(clock.onUnrecognised).toHaveBeenCalledTimes(1)

    clock.monitor.reset()
    reject(clock, PACKET_REJECT_THRESHOLD)
    expect(clock.onUnrecognised).toHaveBeenCalledTimes(2)
  })

  it('announces the latest datagram version a rejection carried', () => {
    const clock = monitorAt()

    reject(clock, 5, { version: 6 })
    reject(clock, PACKET_REJECT_THRESHOLD - 5)

    expect(clock.onUnrecognised).toHaveBeenCalledWith(6)
  })

  it('announces no version when no rejection carried one', () => {
    const clock = monitorAt()

    reject(clock, PACKET_REJECT_THRESHOLD)

    expect(clock.onUnrecognised).toHaveBeenCalledWith(undefined)
  })

  it('ignores rejections spread wider than the window', () => {
    const clock = monitorAt()

    reject(clock, PACKET_REJECT_THRESHOLD * 3, {
      gapMs: PACKET_REJECT_WINDOW_MS / (PACKET_REJECT_THRESHOLD - 1) + 1,
    })

    expect(clock.onUnrecognised).not.toHaveBeenCalled()
  })

  it('stays quiet while datagrams are accepted inside the window', () => {
    const clock = monitorAt()
    clock.monitor.accepted()
    clock.advance(1)

    reject(clock, PACKET_REJECT_THRESHOLD)

    expect(clock.onUnrecognised).not.toHaveBeenCalled()
  })

  it('announces the stream readable on the first accepted datagram after announcing', () => {
    const clock = monitorAt()
    clock.monitor.accepted()
    expect(clock.onReadable).not.toHaveBeenCalled()
    clock.advance(PACKET_REJECT_WINDOW_MS)
    reject(clock, PACKET_REJECT_THRESHOLD)
    expect(clock.onUnrecognised).toHaveBeenCalledTimes(1)

    clock.monitor.accepted()
    clock.monitor.accepted()

    expect(clock.onReadable).toHaveBeenCalledTimes(1)
  })

  it('announces a new run of rejections after the stream was readable again', () => {
    const clock = monitorAt()
    reject(clock, PACKET_REJECT_THRESHOLD)
    clock.monitor.accepted()
    clock.advance(PACKET_REJECT_WINDOW_MS)

    reject(clock, PACKET_REJECT_THRESHOLD - 1)
    expect(clock.onUnrecognised).toHaveBeenCalledTimes(1)
    reject(clock, 1)

    expect(clock.onUnrecognised).toHaveBeenCalledTimes(2)
  })

  it('reports each rejection reason as new once until it is reset', () => {
    const { monitor } = monitorAt()

    expect(monitor.firstOfReason('too-short')).toBe(true)
    expect(monitor.firstOfReason('too-short')).toBe(false)
    expect(monitor.firstOfReason('header')).toBe(true)
    monitor.reset()
    expect(monitor.firstOfReason('too-short')).toBe(true)
  })

  it('announces once the last accepted datagram falls out of the window', () => {
    const clock = monitorAt()
    clock.monitor.accepted()
    clock.advance(PACKET_REJECT_WINDOW_MS)

    reject(clock, PACKET_REJECT_THRESHOLD)

    expect(clock.onUnrecognised).toHaveBeenCalledTimes(1)
  })
})
