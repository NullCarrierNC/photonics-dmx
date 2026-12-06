import { describe, expect, it, jest } from '@jest/globals'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  NODE_SYSTEM_EVENTS,
  RB3_SONG_EVENTS,
  YARG_SONG_EVENTS,
} from '../../../photonics-dmx/types/songEvents'
import { AUDIO_EVENT_OPTIONS } from '../../../photonics-dmx/constants/options'
import { CueSimulator } from '../../../photonics-dmx/sim/CueSimulator'

/* eslint-disable @typescript-eslint/no-require-imports */
const {
  DOMAINS,
  SCENARIOS,
  SETTINGS,
  SIMULATOR_OPTIONS,
  cuesInLibrary,
  motionCuesInLibrary,
  scenarioFor,
  seededRandom,
  unplayedEventProblems,
} = require('../../../../tools/cueSimCore.cjs')
/* eslint-enable @typescript-eslint/no-require-imports */

// Runs every bundled audio cue for the length of the fixed run.
jest.setTimeout(120000)

const NODE_DATA = join(__dirname, '../../../../resources/defaults/node-data')

const VOCABULARY: Record<string, ReadonlySet<string>> = {
  yarg: new Set<string>([...NODE_SYSTEM_EVENTS, ...YARG_SONG_EVENTS]),
  rb3: new Set<string>([...NODE_SYSTEM_EVENTS, ...RB3_SONG_EVENTS]),
  audio: new Set<string>(AUDIO_EVENT_OPTIONS),
}

/** Each bundled library of `kind` in `domain`, parsed. */
function shipped(
  kind: 'cues' | 'effects',
  domain: string,
): Array<{ file: string; library: unknown }> {
  const dir = join(NODE_DATA, kind, domain)
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((file) => file.endsWith('.json'))
    .sort()
    .map((file) => ({ file, library: JSON.parse(readFileSync(join(dir, file), 'utf8')) }))
}

type SimCue = {
  key: string
  library: string
  cue: string
  motion?: { groupId: string; cueId: string }
}

/** The nodes each cue of the audio `libraries` ran in its fixed run, by cue key. */
async function audioNodesRun(
  libraries: Array<{ file: string; library: unknown }>,
): Promise<Map<string, ReadonlySet<string>>> {
  const runs = new Map<string, ReadonlySet<string>>()
  for (const { file, library } of libraries) {
    const cues: SimCue[] = [
      ...cuesInLibrary('audio', file, library),
      ...motionCuesInLibrary('audio', file, library),
    ]
    for (const { key, library: id, cue, motion } of cues) {
      const realRandom = Math.random
      Math.random = seededRandom(key)
      try {
        const sim = await CueSimulator.create({
          library: id,
          domain: 'audio',
          ...SIMULATOR_OPTIONS,
          ...(motion ? { motion } : {}),
        })
        try {
          sim.setCue(cue)
          sim.loadScenario(scenarioFor('audio', cue))
          await sim.run(SETTINGS.durationMs)
          runs.set(key, new Set(sim.nodesRun))
        } finally {
          sim.dispose()
        }
      } finally {
        Math.random = realRandom
      }
    }
  }
  return runs
}

/** The domains whose fixed run is read from its steps, audio's being read from the run itself. */
const STEP_DOMAINS: string[] = DOMAINS.filter((domain: string) => domain !== 'audio')

describe('events the fixed run plays', () => {
  it.each(STEP_DOMAINS)(
    'covers every event the bundled %s cues and effects listen for',
    (domain) => {
      expect(
        unplayedEventProblems({
          domain,
          cues: shipped('cues', domain),
          effects: shipped('effects', domain),
          vocabulary: VOCABULARY[domain],
        }),
      ).toEqual([])
    },
  )

  it('starts every event node of the bundled audio cues and covers what their effects wait for', async () => {
    const cues = shipped('cues', 'audio')
    expect(
      unplayedEventProblems({
        domain: 'audio',
        cues,
        effects: shipped('effects', 'audio'),
        vocabulary: VOCABULARY.audio,
        nodesRun: await audioNodesRun(cues),
      }),
    ).toEqual([])
  })

  it('names the band triggers and HFC gates an audio run without sound never starts', async () => {
    const cues = shipped('cues', 'audio').filter(({ file }) => file === 'audio-disco.json')
    const steps = SCENARIOS.audio
    SCENARIOS.audio = steps.map((step: { level?: number }) =>
      step.level === undefined ? step : { ...step, level: 0 },
    )
    let nodesRun: Map<string, ReadonlySet<string>>
    try {
      nodesRun = await audioNodesRun(cues)
    } finally {
      SCENARIOS.audio = steps
    }

    expect(
      unplayedEventProblems({
        domain: 'audio',
        cues,
        effects: [],
        vocabulary: VOCABULARY.audio,
        nodesRun,
      }),
    ).toEqual([
      'audio__audio-disco__audio-disco-hustle-wash listens for audio-trigger at ev-disco-hw-bass, which its fixed run never starts',
      'audio__audio-disco__audio-disco-hustle-wash listens for audio-trigger at ev-disco-hw-mid, which its fixed run never starts',
      'audio__audio-disco__audio-disco-funky-bass listens for audio-trigger at ev-disco-fb-sub, which its fixed run never starts',
      'audio__audio-disco__audio-disco-funky-bass listens for audio-trigger at ev-disco-fb-bass, which its fixed run never starts',
      'audio__audio-disco__audio-disco-funky-bass listens for audio-hfc at ev-disco-fb-hfc, which its fixed run never starts',
    ])
  })

  it('names each event a cue or effect listens for that its fixed run never plays', () => {
    const library = {
      group: { id: 'audio-glow' },
      cues: [
        {
          cueTypeId: 'audio-glow-centroid',
          nodes: {
            events: [{ id: 'e1', type: 'event', eventType: 'audio-centroid' }],
            actions: [
              {
                id: 'a1',
                type: 'action',
                timing: { waitForCondition: { source: 'literal', value: 'audio-flatness' } },
              },
            ],
          },
        },
      ],
    }
    const effects = {
      effects: [
        {
          id: 'effect-glow-swell',
          nodes: {
            actions: [
              {
                id: 'a1',
                type: 'action',
                timing: { waitUntilCondition: { source: 'literal', value: 'audio-energy' } },
              },
            ],
          },
        },
      ],
    }

    expect(
      unplayedEventProblems({
        domain: 'audio',
        cues: [{ file: 'audio-glow.json', library }],
        effects: [{ file: 'audio-glow-effects.json', library: effects }],
        vocabulary: VOCABULARY.audio,
        nodesRun: new Map(),
      }),
    ).toEqual([
      'audio__audio-glow__audio-glow-centroid listens for audio-centroid at e1, which its fixed run never starts',
      'audio__audio-glow__audio-glow-centroid listens for audio-flatness, which its fixed run never plays',
      'audio-glow-effects.json effect effect-glow-swell listens for audio-energy, which the audio fixed run never plays',
    ])
  })
})
