import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import type { WireScenario } from '../../wireCheck/wireScenario'
import { runWireScenario } from '../../wireCheck/runWireScenario'
import { Rb3StageKitRigProcessor } from '../../../photonics-dmx/processors/Rb3StageKitRigProcessor'

let mockAppData = ''
let mockTimerSeed = 1

jest.mock('electron', () => ({
  app: { getPath: () => mockAppData, isPackaged: false },
}))

/**
 * Moves every timeout armed from now on by a seeded -2 to +2 ms, as a busy event loop does.
 * Returns the undo.
 */
function mockJitterTimeouts(seed: number): () => void {
  const realSetTimeout = globalThis.setTimeout
  let state = seed
  const jitter = (): number => {
    state = (Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) | 0
    return (Math.abs(state) % 5) - 2
  }
  const jittered = <TArgs extends unknown[]>(
    callback: (...args: TArgs) => void,
    ms?: number,
    ...args: TArgs
  ): NodeJS.Timeout => realSetTimeout(callback, Math.max(0, (ms ?? 0) + jitter()), ...args)
  const place = (value: unknown): void => {
    Object.defineProperty(globalThis, 'setTimeout', { value, configurable: true, writable: true })
  }
  place(jittered)
  return () => place(realSetTimeout)
}

/** The scenario clock on a 25 ms frame, with its timeouts jittered. */
jest.mock('../../../photonics-dmx/sim/VirtualTime', () => {
  const actual = jest.requireActual<typeof import('../../../photonics-dmx/sim/VirtualTime')>(
    '../../../photonics-dmx/sim/VirtualTime',
  )
  class VirtualTime extends actual.VirtualTime {
    private undoJitter: (() => void) | null = null

    constructor(options: ConstructorParameters<typeof actual.VirtualTime>[0] = {}) {
      super({ ...options, frameStepMs: 25 })
    }

    public override install(): void {
      super.install()
      this.undoJitter = mockJitterTimeouts(mockTimerSeed)
    }

    public override dispose(): void {
      this.undoJitter?.()
      this.undoJitter = null
      super.dispose()
    }
  }
  return { ...actual, VirtualTime }
})

jest.setTimeout(300000)

/** Four front PARs, as direct mode maps four or eight, the first marked "Use as strobe". */
const rig: WireScenario['rig'] = {
  strobeType: 'AllCapable',
  templates: [
    { id: 'par', fixture: 'rgb', channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 } },
  ],
  lights: [
    { id: 'A', template: 'par', group: 'front', address: 1, strobe: true },
    { id: 'B', template: 'par', group: 'front', address: 5 },
    { id: 'C', template: 'par', group: 'front', address: 9 },
    { id: 'D', template: 'par', group: 'front', address: 13 },
  ],
}

type Speed = 'fast' | 'fastest'

/** One send at the 40 Hz output. */
const SEND_MS = 1000 / 40

/** How long each of light A's flashes that begin after the stop stays white on the wire. */
async function flashesAfterStop(strobe: Speed, stopMs: number): Promise<number[]> {
  const recording = await runWireScenario(
    {
      name: `direct-${strobe}-stop-${stopMs}`,
      rig,
      rb3Mode: 'direct',
      outputRateHz: 40,
      steps: [
        { type: 'rb3', stageKit: [{ atMs: 0, bank: 'blue', leds: 255 }], durationMs: 300 },
        {
          type: 'rb3',
          stageKit: [
            { atMs: 0, strobe },
            { atMs: stopMs, strobe: 'off' },
          ],
          durationMs: stopMs + 400,
          mark: 'strobe',
        },
      ],
    },
    mockAppData,
  )
  const stopAt = recording.marks.strobe + stopMs
  const flashes: number[] = []
  let litAt: number | null = null
  for (const send of recording.sends) {
    const white = [2, 3, 4].every((channel) => (send.buffer[channel] ?? 0) > 200)
    if (white && litAt === null) litAt = send.ms
    if (!white && litAt !== null) {
      if (litAt > stopAt) flashes.push(send.ms - litAt)
      litAt = null
    }
  }
  return flashes
}

/**
 * Every flash under two sends that begins after a stop, across stop times and timer seeds, or with
 * `first` set the first such flash of each stop alone.
 */
async function shortFlashes(strobe: Speed, first = false): Promise<string[]> {
  const short: string[] = []
  for (let seed = 1; seed <= 5; seed++) {
    for (let stopMs = 300; stopMs < 500; stopMs += 25) {
      mockTimerSeed = seed * 1000 + stopMs
      const flashes = await flashesAfterStop(strobe, stopMs)
      for (const litMs of first ? flashes.slice(0, 1) : flashes) {
        if (litMs < 2 * SEND_MS) short.push(`seed ${seed}, stop at ${stopMs} ms: lit ${litMs} ms`)
      }
    }
  }
  return short
}

describe('an RB3 direct mode strobe stopped on a jittery event loop', () => {
  beforeEach(() => {
    mockAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'rb3-stop-jitter-'))
  })

  afterEach(() => {
    jest.restoreAllMocks()
    fs.rmSync(mockAppData, { recursive: true, force: true })
  })

  it.each<Speed>(['fast', 'fastest'])(
    'shows any %s flash that begins after the stop for two sends',
    async (strobe) => {
      expect(await shortFlashes(strobe)).toEqual([])
    },
  )

  it('shows a flash that begins while the stop waits for two sends', async () => {
    // The stop holds past the end of the flash it lands in, as a timer that runs late does.
    jest.spyOn(Rb3StageKitRigProcessor.prototype, 'litUntil').mockReturnValue(null)
    expect(await shortFlashes('fastest', true)).toEqual([])
  })
})
