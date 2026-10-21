/**
 * Lag compensation holds wire output, never the preview.
 *
 * The rig visualiser is fed from `sendIpc`, which goes out in the frame it was computed in while
 * the fixtures wait. See {@link WireOutputDelay} for why the hold sits at that fork.
 */
import { beforeEach, describe, expect, it } from '@jest/globals'
import { DmxPublisher, type PublisherTiming } from '../../controllers/DmxPublisher'
import { OutputFaultHold } from '../../controllers/OutputFaultHold'
import { fakeSenderManager, type FakeSenderManager } from '../helpers/fakeSenderManager'
import { LightStateManager } from '../../controllers/sequencer/LightStateManager'
import { StrobeStateManager } from '../../controllers/StrobeStateManager'
import { MasterOutputState } from '../../controllers/MasterOutputState'
import { AccessoryOutputState } from '../../controllers/AccessoryOutputState'
import { fixedAccessory } from '../helpers/accessories'
import type { DmxAccessory } from '../../types/accessories'
import { ConfigStrobeType, FixtureTypes, type DmxRig, type RGBIO } from '../../types'
import type { DmxValuesPayload } from '../../../shared/ipcTypes'

type Handle = ReturnType<typeof setTimeout>

/** Deterministic, manually-advanced time + timer source. */
class FakeTiming implements PublisherTiming {
  public t = 0
  private timers: Array<{ id: number; fireAt: number; cb: () => void }> = []
  private nextId = 1

  now(): number {
    return this.t
  }
  setTimer(cb: () => void, ms: number): Handle {
    const id = this.nextId++
    this.timers.push({ id, fireAt: this.t + ms, cb })
    return id as unknown as Handle
  }
  clearTimer(handle: Handle): void {
    const id = handle as unknown as number
    this.timers = this.timers.filter((x) => x.id !== id)
  }
  advance(ms: number): void {
    this.t += ms
    const due = this.timers.filter((x) => x.fireAt <= this.t).sort((a, b) => a.fireAt - b.fireAt)
    this.timers = this.timers.filter((x) => x.fireAt > this.t)
    for (const d of due) {
      d.cb()
    }
  }
  get armed(): number {
    return this.timers.length
  }
}

function rgbio(overrides: Partial<RGBIO> = {}): RGBIO {
  return { red: 0, green: 0, blue: 0, intensity: 0, opacity: 1, blendMode: 'replace', ...overrides }
}

const LAG_MS = 200

interface Ctx {
  publisher: DmxPublisher
  send: FakeSenderManager['send']
  sendIpc: FakeSenderManager['sendIpc']
  timing: FakeTiming
  masterOutput: MasterOutputState
  publish: (light: RGBIO) => void
  setLag: (ms: number) => void
  /** Every wire frame with the time it went out, in order. */
  wire: Array<{ atMs: number; buffer: Record<number, number> }>
}

function setup(
  options: { sendResult?: boolean; outputRateHz?: number; accessories?: DmxAccessory[] } = {},
): Ctx {
  const wire: Ctx['wire'] = []
  const timing = new FakeTiming()
  const mockSenderManager = fakeSenderManager({
    send: (_wireId, buffer) => {
      wire.push({ atMs: timing.t, buffer: { ...buffer } })
      return Promise.resolve(options.sendResult ?? true)
    },
    isIpcEnabled: () => true,
  })
  const { send, sendIpc } = mockSenderManager
  const masterOutput = new MasterOutputState()
  const accessoryOutput = new AccessoryOutputState()
  accessoryOutput.setAccessories(options.accessories ?? [])
  let lagMs = 0
  const publisher = new DmxPublisher(
    mockSenderManager,
    new LightStateManager(),
    new StrobeStateManager(),
    {
      faultHold: new OutputFaultHold(),
      timing,
      masterOutput,
      accessoryOutput,
      getLagCompensationMs: () => lagMs,
      outputRateHz: options.outputRateHz,
    },
  )
  const rig: DmxRig = {
    id: 'rig-1',
    name: 'Rig',
    active: true,
    config: {
      numLights: 1,
      lightLayout: { id: 'two-rows', label: 'Two Rows (one in front of the other)' },
      strobeType: ConfigStrobeType.None,
      frontLights: [
        {
          id: 'l1',
          fixtureId: 'tpl-1',
          position: 1,
          name: 'L1',
          label: 'L1',
          fixture: FixtureTypes.RGB,
          isStrobeEnabled: false,
          group: 'front',
          universe: 1,
          mount: 'floor',
          channels: {
            masterDimmer: 1,
            red: 2,
            green: 3,
            blue: 4,
          },
        },
      ],
      backLights: [],
      strobeLights: [],
    },
  }
  publisher.updateActiveRigs([rig])
  send.mockClear()
  sendIpc.mockClear()
  wire.length = 0
  return {
    wire,
    publisher,
    send,
    sendIpc,
    timing,
    masterOutput,
    publish: (light) => publisher.publish(new Map([['l1', light]])),
    setLag: (ms) => {
      lagMs = ms
    },
  }
}

describe('DmxPublisher lag compensation', () => {
  let ctx: Ctx

  beforeEach(() => {
    ctx = setup()
  })

  describe('turned off', () => {
    it('sends on the wire in the publishing frame, arming nothing', () => {
      ctx.publish(rgbio({ red: 255, intensity: 255 }))

      expect(ctx.send).toHaveBeenCalledTimes(1)
      expect(ctx.timing.armed).toBe(0)
    })
  })

  describe('turned on', () => {
    beforeEach(() => {
      ctx.setLag(LAG_MS)
    })

    it('holds the wire frame while the preview goes out at once', () => {
      ctx.publish(rgbio({ red: 255, intensity: 255 }))

      expect(ctx.send).not.toHaveBeenCalled()
      expect(ctx.sendIpc).toHaveBeenCalledTimes(1)

      ctx.timing.advance(LAG_MS)
      expect(ctx.send).toHaveBeenCalledTimes(1)
    })

    it('holds for the delay and no longer', () => {
      ctx.publish(rgbio({ red: 255, intensity: 255 }))

      ctx.timing.advance(LAG_MS - 1)
      expect(ctx.send).not.toHaveBeenCalled()

      ctx.timing.advance(1)
      expect(ctx.send).toHaveBeenCalledTimes(1)
    })

    it('sends what was published, not what the buffer became later', () => {
      // The governor reuses and mutates one buffer per slot, so the queue has to hold a copy.
      ctx.publish(rgbio({ red: 255, intensity: 255 }))
      ctx.publish(rgbio({ red: 0, green: 255, intensity: 255 }))

      ctx.timing.advance(LAG_MS * 2)

      const first = ctx.send.mock.calls[0]![1]
      expect(first[2]).toBe(255)
      expect(first[3]).toBe(0)
    })

    it('keeps frames in the order they were published', () => {
      ctx.publish(rgbio({ red: 10, intensity: 255 }))
      ctx.timing.advance(10)
      ctx.publish(rgbio({ red: 20, intensity: 255 }))

      ctx.timing.advance(LAG_MS * 2)

      const reds = ctx.send.mock.calls.map((call) => call[1][2])
      expect(reds).toEqual([10, 20])
    })

    it('sends the held look to a sender that restarts, after the delay', () => {
      ctx = setup({ outputRateHz: 44 })
      ctx.setLag(LAG_MS)
      ctx.publish(rgbio({ red: 255, intensity: 255 }))
      ctx.timing.advance(LAG_MS)
      ctx.send.mockClear()

      ctx.publisher.onWireSenderStarted('sacn')
      expect(ctx.send).not.toHaveBeenCalled()
      ctx.timing.advance(LAG_MS)

      expect(ctx.send).toHaveBeenCalledWith('sacn', expect.objectContaining({ 1: 255, 2: 255 }))
    })

    it('leaves no timer armed once the queue drains', () => {
      ctx.publish(rgbio({ red: 255, intensity: 255 }))
      ctx.timing.advance(LAG_MS)

      expect(ctx.timing.armed).toBe(0)
    })
  })

  describe('controls the operator expects to act now', () => {
    beforeEach(() => {
      ctx.setLag(LAG_MS)
    })

    it('blacks out the frame on the wire at once, and each held frame as it leaves', () => {
      ctx.publish(rgbio({ red: 255, intensity: 255 }))
      ctx.timing.advance(LAG_MS)
      ctx.publish(rgbio({ red: 200, intensity: 255 }))
      ctx.send.mockClear()

      ctx.masterOutput.setBlackout(true)

      expect(ctx.send).toHaveBeenCalledTimes(1)
      expect(ctx.send.mock.calls[0]![1]).toEqual({ 1: 0, 2: 0, 3: 0, 4: 0 })

      ctx.timing.advance(LAG_MS)
      expect(ctx.send).toHaveBeenCalledTimes(2)
      expect(ctx.send.mock.calls[1]![1]).toEqual({ 1: 0, 2: 0, 3: 0, 4: 0 })
    })

    it('applies a master dimmer change without waiting out the delay', () => {
      ctx.publish(rgbio({ red: 255, intensity: 255 }))
      ctx.timing.advance(LAG_MS)
      ctx.send.mockClear()

      ctx.masterOutput.setDimmerPercent(50)

      expect(ctx.send).toHaveBeenCalledTimes(1)
    })
  })

  describe('a master control moved while frames are held', () => {
    beforeEach(() => {
      ctx.setLag(LAG_MS)
    })

    /**
     * Publishes a frame every 10 ms for 600 ms, red counting up, running each control move at its
     * time. Returns the reds published, and the wire frames split into the ones a move sent itself
     * and the stream the delay delivered.
     */
    function runWithMoves(moves: Record<number, () => void>): {
      published: number[]
      atMoves: Ctx['wire']
      delivered: Ctx['wire']
    } {
      const published: number[] = []
      const moveSends = new Set<number>()
      for (let t = 0; t < 600; t += 10) {
        const move = moves[t]
        if (move) {
          const before = ctx.wire.length
          move()
          for (let i = before; i < ctx.wire.length; i++) moveSends.add(i)
        }
        const red = t / 10 + 1
        ctx.publish(rgbio({ red, intensity: 255 }))
        published.push(red)
        ctx.timing.advance(10)
      }
      for (let t = 0; t < LAG_MS; t += 10) ctx.timing.advance(10)
      return {
        published,
        atMoves: ctx.wire.filter((_, i) => moveSends.has(i)),
        delivered: ctx.wire.filter((_, i) => !moveSends.has(i)),
      }
    }

    it('applies a fader move to the next frame out and delivers every held frame on time', () => {
      const { published, atMoves, delivered } = runWithMoves({
        300: () => ctx.masterOutput.setDimmerPercent(50),
      })

      // The frame on the wire when the fader moved goes out again at the new level.
      const onWire = delivered.filter((frame) => frame.atMs <= 300).pop()!
      expect(atMoves).toEqual([{ atMs: 300, buffer: { ...onWire.buffer, 1: 128 } }])

      expect(delivered.map((frame) => frame.buffer[2])).toEqual(published)
      delivered.forEach((frame, i) => {
        expect(frame.atMs).toBe(i * 10 + LAG_MS)
        expect(frame.buffer[1]).toBe(frame.atMs <= 300 ? 255 : 128)
      })
    })

    it('blacks out and releases on the next frame out and delivers every held frame on time', () => {
      const { published, atMoves, delivered } = runWithMoves({
        300: () => ctx.masterOutput.setBlackout(true),
        400: () => ctx.masterOutput.setBlackout(false),
      })

      expect(atMoves.map((frame) => [frame.atMs, frame.buffer[1]])).toEqual([
        [300, 0],
        [400, 255],
      ])
      expect(delivered).toHaveLength(published.length)
      delivered.forEach((frame, i) => {
        expect(frame.atMs).toBe(i * 10 + LAG_MS)
        const dark = frame.atMs > 300 && frame.atMs <= 400
        expect(frame.buffer[1]).toBe(dark ? 0 : 255)
        expect(frame.buffer[2]).toBe(dark ? 0 : published[i])
      })
    })

    it('switches accessories off and on at the next frame out and delivers every held frame on time', () => {
      ctx = setup({ accessories: [fixedAccessory()] })
      ctx.setLag(LAG_MS)
      const { published, atMoves, delivered } = runWithMoves({
        300: () => ctx.masterOutput.setAccessoriesOutputEnabled(false),
        400: () => ctx.masterOutput.setAccessoriesOutputEnabled(true),
      })

      expect(atMoves.map((frame) => [frame.atMs, frame.buffer[101]])).toEqual([
        [300, 0],
        [400, 40],
      ])
      expect(delivered).toHaveLength(published.length)
      delivered.forEach((frame, i) => {
        expect(frame.atMs).toBe(i * 10 + LAG_MS)
        expect(frame.buffer[2]).toBe(published[i])
        expect(frame.buffer[101]).toBe(frame.atMs > 300 && frame.atMs <= 400 ? 0 : 40)
      })
    })

    it('blacks out console output at once and each held console frame as it leaves', () => {
      ctx.publisher.setManualBuffer({ 1: 200, 2: 100 }, { outputs: undefined })
      ctx.timing.advance(LAG_MS)
      ctx.publisher.setManualBuffer({ 1: 150, 2: 50 }, { outputs: undefined })
      ctx.send.mockClear()

      ctx.masterOutput.setBlackout(true)
      ctx.timing.advance(LAG_MS)

      expect(ctx.send).toHaveBeenCalledTimes(2)
      for (const [, buffer] of ctx.send.mock.calls) {
        expect(Object.values(buffer).every((value) => value === 0)).toBe(true)
      }
    })

    it('shows a fader move on the preview at once', () => {
      ctx.publish(rgbio({ red: 255, intensity: 255 }))

      ctx.masterOutput.setDimmerPercent(50)

      const calls = ctx.sendIpc.mock.calls
      const last = calls[calls.length - 1]![0] as DmxValuesPayload
      expect(last.kind === 'rigs' && last.rigBuffers['rig-1']).toEqual({
        1: 128,
        2: 255,
        3: 0,
        4: 0,
      })
    })

    it('drops held frames and sends at once when the strobe gate changes', () => {
      ctx.publish(rgbio({ red: 255, intensity: 255 }))

      ctx.masterOutput.setStrobeOutputEnabled(false)

      expect(ctx.send).toHaveBeenCalledTimes(1)
      ctx.timing.advance(LAG_MS * 2)
      expect(ctx.send).toHaveBeenCalledTimes(1)
    })
  })

  describe('shutdown', () => {
    it('blacks out even with frames still held, and leaves no timer armed', () => {
      ctx.setLag(LAG_MS)
      ctx.publish(rgbio({ red: 255, intensity: 255 }))
      expect(ctx.send).not.toHaveBeenCalled()

      ctx.publisher.shutdown()

      expect(ctx.send).toHaveBeenCalledTimes(1)
      const buffer = ctx.send.mock.calls[0]![1]
      expect(Object.values(buffer).every((value) => value === 0)).toBe(true)

      ctx.timing.advance(LAG_MS * 5)
      expect(ctx.send).toHaveBeenCalledTimes(1)
      expect(ctx.timing.armed).toBe(0)
    })
  })

  it('reports a failed send back to the governor once the held frame goes out', async () => {
    const failing = setup({ sendResult: false })
    failing.setLag(LAG_MS)

    failing.publish(rgbio({ red: 255, intensity: 255 }))
    failing.timing.advance(LAG_MS)

    // The governor drops its dirty-skip cache on a failure, so an unchanged scene sends again.
    await Promise.resolve()
    failing.send.mockClear()
    failing.publish(rgbio({ red: 255, intensity: 255 }))
    failing.timing.advance(LAG_MS)

    expect(failing.send).toHaveBeenCalledTimes(1)
  })
})
