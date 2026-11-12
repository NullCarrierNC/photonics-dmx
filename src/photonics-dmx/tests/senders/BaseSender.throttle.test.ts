/**
 * The trailing-edge throttle the network senders share: the first frame of a burst goes out, later
 * ones inside the interval are held, and one timer flushes the newest held frame.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { BaseSender } from '../../senders/BaseSender'

const INTERVAL_MS = 25

/** Records every frame that gets past the throttle, copied at the moment it goes out. */
class RecordingSender extends BaseSender {
  readonly sent: Array<Record<number, number>> = []
  /** Whether the next frame that goes out fails. */
  failNext = false

  constructor(minIntervalMs: number) {
    super()
    this.minIntervalMs = minIntervalMs
  }

  public async start(): Promise<void> {
    return Promise.resolve()
  }

  public async stop(): Promise<void> {
    this.cancelThrottledSend()
    return Promise.resolve()
  }

  public async send(universeBuffer: Record<number, number>): Promise<boolean> {
    const held = this.throttleSend(universeBuffer)
    if (held) {
      return held
    }
    this.sent.push({ ...universeBuffer })
    const delivered = !this.failNext
    this.failNext = false
    return delivered
  }

  public getUniverse(): number {
    return 1
  }

  protected verifySenderStarted(): void {
    return
  }
}

// The throttle reads performance.now, so the clock moves by hand and the flush timer runs on its
// own. That lets the clock pass the interval before the timer has fired.
let now = 0

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['performance'] })
  // The throttle reads 0 as never sent, so the clock starts elsewhere.
  now = 1000
  jest.spyOn(performance, 'now').mockImplementation(() => now)
})

afterEach(() => {
  jest.restoreAllMocks()
  jest.useRealTimers()
})

describe('BaseSender send throttle', () => {
  it('never holds a frame when no interval is set', async () => {
    const sender = new RecordingSender(0)
    await sender.send({ 1: 10 })
    await sender.send({ 1: 20 })
    expect(sender.sent).toEqual([{ 1: 10 }, { 1: 20 }])
    expect(jest.getTimerCount()).toBe(0)
  })

  it('sends the first frame and holds the next one inside the interval', async () => {
    const sender = new RecordingSender(INTERVAL_MS)
    await sender.send({ 1: 10 })
    now += 10
    void sender.send({ 1: 20 })
    expect(sender.sent).toEqual([{ 1: 10 }])
  })

  it('flushes only the newest held frame, once, when the interval ends', async () => {
    const sender = new RecordingSender(INTERVAL_MS)
    await sender.send({ 1: 10 })
    now += 10
    void sender.send({ 1: 20 })
    void sender.send({ 1: 30 })
    now += 15
    jest.advanceTimersByTime(15)
    expect(sender.sent).toEqual([{ 1: 10 }, { 1: 30 }])

    now += 100
    jest.advanceTimersByTime(100)
    expect(sender.sent).toHaveLength(2)
  })

  it('flushes a held frame as it was when held, not as the caller later changed it', async () => {
    const sender = new RecordingSender(INTERVAL_MS)
    await sender.send({ 1: 10 })
    now += 10
    const frame = { 1: 20 }
    void sender.send(frame)
    frame[1] = 99
    now += 15
    jest.advanceTimersByTime(15)
    expect(sender.sent).toEqual([{ 1: 10 }, { 1: 20 }])
  })

  it('drops a held frame once a newer one goes out after the interval', async () => {
    const sender = new RecordingSender(INTERVAL_MS)
    await sender.send({ 1: 10 })
    now += 10
    void sender.send({ 1: 20 })
    // Past the interval, with the flush timer still pending.
    now += 30
    await sender.send({ 1: 40 })
    jest.advanceTimersByTime(15)
    expect(sender.sent).toEqual([{ 1: 10 }, { 1: 40 }])
  })

  it('forgets the held frame and the last send time on stop', async () => {
    const sender = new RecordingSender(INTERVAL_MS)
    await sender.send({ 1: 10 })
    now += 10
    void sender.send({ 1: 20 })
    await sender.stop()
    expect(jest.getTimerCount()).toBe(0)

    now += 1
    await sender.send({ 1: 30 })
    expect(sender.sent).toEqual([{ 1: 10 }, { 1: 30 }])
  })
})

describe('a frame sent at once', () => {
  it('goes out while a frame is held, and the held frame never follows it', async () => {
    const sender = new RecordingSender(INTERVAL_MS)
    await sender.send({ 1: 10 })
    now += 10
    jest.advanceTimersByTime(10)
    const held = sender.send({ 1: 20 })

    now += 5
    jest.advanceTimersByTime(5)
    await sender.sendAtOnce({ 1: 0 })
    expect(sender.sent).toEqual([{ 1: 10 }, { 1: 0 }])
    await expect(held).resolves.toBe(true)

    now += 100
    jest.advanceTimersByTime(100)
    expect(sender.sent).toEqual([{ 1: 10 }, { 1: 0 }])
  })

  it('holds the next frame until one interval after it', async () => {
    const sender = new RecordingSender(INTERVAL_MS)
    await sender.send({ 1: 10 })
    now += 10
    jest.advanceTimersByTime(10)
    void sender.send({ 1: 20 })
    now += 5
    jest.advanceTimersByTime(5)
    await sender.sendAtOnce({ 1: 0 })

    now += 1
    jest.advanceTimersByTime(1)
    void sender.send({ 1: 30 })
    now += INTERVAL_MS - 2
    jest.advanceTimersByTime(INTERVAL_MS - 2)
    expect(sender.sent).toEqual([{ 1: 10 }, { 1: 0 }])

    now += 1
    jest.advanceTimersByTime(1)
    expect(sender.sent).toEqual([{ 1: 10 }, { 1: 0 }, { 1: 30 }])
  })
})

describe('what a held frame answers', () => {
  it.each([true, false])('answers with its flush, which delivered: %s', async (delivered) => {
    const sender = new RecordingSender(INTERVAL_MS)
    await sender.send({ 1: 10 })
    now += 10
    const held = sender.send({ 1: 20 })

    sender.failNext = !delivered
    now += 15
    await jest.advanceTimersByTimeAsync(15)

    await expect(held).resolves.toBe(delivered)
  })

  it('answers every frame the flush replaced with the flush', async () => {
    const sender = new RecordingSender(INTERVAL_MS)
    await sender.send({ 1: 10 })
    now += 10
    const older = sender.send({ 1: 20 })
    const newer = sender.send({ 1: 30 })

    sender.failNext = true
    now += 15
    await jest.advanceTimersByTimeAsync(15)

    await expect(Promise.all([older, newer])).resolves.toEqual([false, false])
  })

  it('answers delivered once a newer frame goes out in its place', async () => {
    const sender = new RecordingSender(INTERVAL_MS)
    await sender.send({ 1: 10 })
    now += 10
    const held = sender.send({ 1: 20 })

    now += 30
    await sender.send({ 1: 40 })

    await expect(held).resolves.toBe(true)
  })

  it('answers undelivered when a stop drops it', async () => {
    const sender = new RecordingSender(INTERVAL_MS)
    await sender.send({ 1: 10 })
    now += 10
    const held = sender.send({ 1: 20 })

    await sender.stop()

    await expect(held).resolves.toBe(false)
  })
})
