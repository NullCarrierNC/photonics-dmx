import * as fs from 'fs'
import * as path from 'path'
import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { NodeCueLoader } from '../../../photonics-dmx/cues/node/loader/NodeCueLoader'
import { EffectLoader } from '../../../photonics-dmx/cues/node/loader/EffectLoader'
import { AudioCueRegistry } from '../../../photonics-dmx/cues/registries/AudioCueRegistry'
import { getCueRegistry } from '../../../photonics-dmx/cues/registries/cueRegistries'
import { noopRuntimeBroadcaster } from '../../../photonics-dmx/runtime/broadcaster'
import { VirtualTime } from '../../../photonics-dmx/sim/VirtualTime'
import { WireRun, type WireSend } from '../../../photonics-dmx/sim/wire/WireRun'
import { ConfigStrobeType, type DmxRig } from '../../../photonics-dmx/types'
import { rgbLight } from '../../../photonics-dmx/tests/helpers/testFixtures'
import { parseYargPacket } from '../../../photonics-dmx/listeners/YARG/yargPacketParser'
import { MIN_SUPPORTED_DATAGRAM_VERSION } from '../../../photonics-dmx/listeners/YARG/yargTypes'
import { CueType, type CueData } from '../../../photonics-dmx/cues/types/cueTypes'
import { shippedLibraries } from '../../../photonics-dmx/tests/helpers/shippedLibraries'

/* eslint-disable @typescript-eslint/no-require-imports */
const { parseCapture } = require('../../../../tools/gameCaptureCore.cjs')
/* eslint-enable @typescript-eslint/no-require-imports */

type CaptureRow = { t: number; s: number; d: Buffer } | { t: number; mark: number }

jest.setTimeout(120000)

const REPO_ROOT = path.resolve(__dirname, '../../../..')
const CAPTURE = path.join(__dirname, 'captures/yarg-song-start.ndjson')

const light = (id: string, position: number, address: number, strobe = false) =>
  rgbLight({
    id,
    position,
    isStrobeEnabled: strobe,
    channels: { masterDimmer: address, red: address + 1, green: address + 2, blue: address + 3 },
  })

const rig: DmxRig = {
  id: 'rig',
  name: 'rig',
  active: true,
  config: {
    numLights: 4,
    lightLayout: { id: 'two-rows', label: 'Two Rows (one in front of the other)' },
    strobeType: ConfigStrobeType.AllCapable,
    frontLights: [light('A', 1, 1, true), light('B', 2, 5), light('C', 3, 9), light('D', 4, 13)],
    backLights: [],
    strobeLights: [],
  },
}

const cleanups: Array<() => void> = []

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

async function loadYargLibraries(): Promise<void> {
  const baseDir = path.join(REPO_ROOT, 'resources/defaults')
  getCueRegistry('yarg').reset()
  getCueRegistry('rb3').reset()
  AudioCueRegistry.getInstance().reset()
  await new NodeCueLoader({
    shipped: shippedLibraries(),
    baseDir,
    registries: {
      yarg: getCueRegistry('yarg'),
      rb3: getCueRegistry('rb3'),
      audio: AudioCueRegistry.getInstance(),
    },
    effectLoader: new EffectLoader({ baseDir, shipped: shippedLibraries() }),
    runtimeBroadcaster: noopRuntimeBroadcaster(),
  }).loadAll()
}

/** One send at the app's 44 Hz output. */
const SEND_MS = 1000 / 44
/** How soon after its datagram a dispatch reaches the wire: a frame, a send and a datagram. */
const REACH_MS = 50

/** The capture's datagrams as the listener reads them, by recorded time. */
function decoded(rows: CaptureRow[]): Array<{ t: number; frame: CueData }> {
  return rows.flatMap((row) => {
    if (!('d' in row)) return []
    const result = parseYargPacket(row.d, MIN_SUPPORTED_DATAGRAM_VERSION)
    return result.kind === 'cue' ? [{ t: row.t, frame: result.data }] : []
  })
}

/** Plays the frames to the YARG listener on their recorded timing, timing each send the same way. */
async function replay(
  frames: Array<{ t: number; frame: CueData }>,
): Promise<Array<WireSend & { t: number }>> {
  await loadYargLibraries()
  const time = new VirtualTime({ frameStepMs: 10 })
  time.install()
  await time.advance(10_000)
  const sends: WireSend[] = []
  const run = new WireRun({
    rigs: [rig],
    clock: time,
    onSend: (send) => sends.push(send),
    outputRateHz: 44,
    yargLibrary: 'yarg-stagekit',
  })
  cleanups.push(() => {
    run.dispose()
    time.dispose()
  })
  const origin = time.getCurrentTimeMs() - frames[0].t
  const listener = run.yarg()
  for (const { t, frame } of frames) {
    const wait = origin + t - time.getCurrentTimeMs()
    if (wait > 0) await time.advance(wait)
    listener.processCueData(frame)
  }
  await time.advance(200)
  return sends.map((send) => ({ ...send, t: send.ms - origin }))
}

function found<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`The capture has no ${what}`)
  return value
}

const lit = (send: WireSend): boolean => Object.values(send.buffer).some((value) => value > 0)
/** Light A, the strobe-capable par, at full white. */
const flashes = (send: WireSend): boolean => [2, 3, 4].every((ch) => (send.buffer[ch] ?? 0) > 200)

describe('a recorded YARG song start replayed to the wire', () => {
  it('blacks out, shows the first chart cue, then gives the first slow strobe a full flash', async () => {
    const rows: CaptureRow[] = parseCapture(fs.readFileSync(CAPTURE, 'utf8')).rows
    const frames = decoded(rows)
    const gameplay = frames.filter(({ frame }) => frame.currentScene === 'Gameplay')
    const songStartMs = found(gameplay[0], 'Gameplay datagram').t
    const chartCueMs = found(
      gameplay.find(({ frame }) => frame.lightingCue !== CueType.Menu),
      'chart cue',
    ).t
    const strobeMs = found(
      gameplay.find(({ frame }) => frame.strobeState === 'Strobe_Slow'),
      'slow strobe',
    ).t
    expect(gameplay[0].frame.lightingCue).toBe(CueType.Menu)
    expect(chartCueMs).toBeLessThan(strobeMs)

    const sends = await replay(frames)

    expect(sends.filter((s) => s.t < songStartMs).some(lit)).toBe(true)
    const blackout = found(
      sends.find((s) => s.t >= songStartMs && !lit(s)),
      'blackout',
    )
    expect(blackout.t).toBeLessThan(songStartMs + REACH_MS)
    const firstLook = found(
      sends.find((s) => s.t > blackout.t && lit(s)),
      'look after the blackout',
    )
    expect(firstLook.t).toBeGreaterThanOrEqual(chartCueMs)
    expect(firstLook.t).toBeLessThan(chartCueMs + REACH_MS)

    const afterStrobe = sends.filter((s) => s.t >= strobeMs)
    const flashStart = afterStrobe.findIndex(flashes)
    const flashEnd = afterStrobe.findIndex((s, i) => i > flashStart && !flashes(s))
    expect(flashStart).toBeGreaterThanOrEqual(0)
    expect(flashEnd).toBeGreaterThan(flashStart)
    expect(afterStrobe[flashStart].t).toBeLessThan(strobeMs + REACH_MS)
    expect(afterStrobe[flashEnd].t - afterStrobe[flashStart].t).toBeGreaterThanOrEqual(2 * SEND_MS)
  })
})
