import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals'
import { copyFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CueSimulator } from '../../../photonics-dmx/sim/CueSimulator'
import { RETIRED_ALT1 } from '../../../photonics-dmx/tests/helpers/retiredLibraries'

/* eslint-disable @typescript-eslint/no-require-imports */
const {
  SETTINGS,
  SIMULATOR_OPTIONS,
  scenarioFor,
  seededRandom,
  reduceTimeline,
  fingerprintOf,
  compareFingerprints,
} = require('../../../../tools/cueSimCore.cjs')
/* eslint-enable @typescript-eslint/no-require-imports */

jest.setTimeout(60000)

const DEFAULTS = join(__dirname, '../../../../resources/defaults')
const LIBRARY_FILE = 'node-data/cues/yarg/yarg-alt1.json'
const STOMP = { key: 'yarg__yarg-alt1__Stomp', domain: 'yarg', library: 'yarg-alt1', cue: 'Stomp' }
const ORGANS_FILE = 'node-data/cues/audio/audio-70s-light-organs.json'
const BASS_CYMBAL = {
  key: 'audio__audio-70s-light-organs__audio-70s-bass-cymbal',
  domain: 'audio',
  library: 'audio-70s-light-organs',
  cue: 'audio-70s-bass-cymbal',
}

type Action = { id: string; color: { name: { value: string } } }
type Library = { cues: Array<{ cueType?: string; nodes: { actions: Action[] } }> }
type Trigger = { id: string; frequencyRange?: { minHz: number; maxHz: number } }
type AudioLibrary = { cues: Array<{ cueTypeId?: string; nodes: { events: Trigger[] } }> }
type SimCue = typeof STOMP

let scratch: string

beforeAll(() => {
  scratch = mkdtempSync(join(tmpdir(), 'cue-sim-fingerprint-'))
  cpSync(DEFAULTS, scratch, { recursive: true })
  copyFileSync(RETIRED_ALT1, join(scratch, LIBRARY_FILE))
})

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true })
})

/** Runs `cue` from the library under `baseDir` as the cue-sim check runs each cue. */
async function fingerprint(
  baseDir: string,
  { key, domain, library, cue }: SimCue,
): Promise<unknown> {
  const realRandom = Math.random
  Math.random = seededRandom(key)
  try {
    const sim = await CueSimulator.create({
      library,
      domain: domain as 'yarg' | 'audio',
      baseDir,
      ...SIMULATOR_OPTIONS,
    })
    try {
      sim.setCue(cue)
      sim.loadScenario(scenarioFor(domain, cue))
      const timeline = await sim.run(SETTINGS.durationMs)
      return fingerprintOf(reduceTimeline(timeline.samples))
    } finally {
      sim.dispose()
    }
  } finally {
    Math.random = realRandom
  }
}

describe('cue-sim fingerprint', () => {
  it("moves when the colour of a cue's one-frame flash changes", async () => {
    const path = join(scratch, LIBRARY_FILE)
    const library: Library = JSON.parse(readFileSync(path, 'utf8'))
    const flash = library.cues
      .find((cue) => cue.cueType === 'Stomp')
      ?.nodes.actions.find((action) => action.id === 'y1-stomp-a2')
    if (!flash) throw new Error('Stomp has no y1-stomp-a2 action')
    expect(flash.color.name.value).toBe('white')

    const before = await fingerprint(scratch, STOMP)
    flash.color.name.value = 'yellow'
    writeFileSync(path, JSON.stringify(library))
    const edited = await fingerprint(scratch, STOMP)

    const { key } = STOMP
    expect(compareFingerprints(new Map([[key, before]]), new Map([[key, edited]])).moved).toEqual([
      key,
    ])
  })

  it("moves when an audio trigger's range moves from the bass to the treble", async () => {
    const path = join(scratch, ORGANS_FILE)
    const library: AudioLibrary = JSON.parse(readFileSync(path, 'utf8'))
    const bass = library.cues
      .find((cue) => cue.cueTypeId === BASS_CYMBAL.cue)
      ?.nodes.events.find((event) => event.id === 'ev-70s-bc-bass')
    if (!bass) throw new Error('Bass & Cymbal has no ev-70s-bc-bass trigger')
    expect(bass.frequencyRange).toEqual({ minHz: 20, maxHz: 200 })

    const before = await fingerprint(scratch, BASS_CYMBAL)
    // As many FFT bins as the bass range covers, so only where they sit differs.
    bass.frequencyRange = { minHz: 8000, maxHz: 8190 }
    writeFileSync(path, JSON.stringify(library))
    const edited = await fingerprint(scratch, BASS_CYMBAL)

    const { key } = BASS_CYMBAL
    expect(compareFingerprints(new Map([[key, before]]), new Map([[key, edited]])).moved).toEqual([
      key,
    ])
  })
})
