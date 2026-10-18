import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { CueSimulator } from '../../sim/CueSimulator'

jest.setTimeout(60000)

const literal = (value: unknown) => ({ source: 'literal', value })

/** A set-color on the front and back lights, as the Alpha 7 action editor saves one. */
const setColor = (id: string, color: string, layer: number, waitForTime: number) => ({
  id,
  type: 'action',
  effectType: 'set-color',
  target: { groups: literal('front,back'), filter: literal('all') },
  color: {
    name: literal(color),
    brightness: literal('high'),
    blendMode: literal('replace'),
    opacity: literal(1),
  },
  timing: {
    waitForCondition: literal(waitForTime > 0 ? 'delay' : 'none'),
    waitForTime: literal(waitForTime),
    duration: literal(300),
    waitUntilCondition: literal('none'),
    waitUntilTime: literal(0),
    easing: literal('linear'),
    level: literal(1),
  },
  layer: literal(layer),
})

/** A red wash, and above it a fade to transparent at the editor's default opacity of 1. */
const userLooks = (version: number) => ({
  version,
  mode: 'yarg',
  group: { id: 'my-looks', name: 'My Looks', description: '' },
  cues: [
    {
      id: 'cue-my-verse',
      name: 'Verse',
      description: '',
      cueType: 'Verse',
      style: 'primary',
      kind: 'lighting',
      nodes: {
        events: [{ id: 'ev', type: 'event', eventType: 'cue-started' }],
        actions: [setColor('wash', 'red', 0, 0), setColor('off', 'transparent', 5, 200)],
      },
      connections: [
        { from: 'ev', to: 'wash' },
        { from: 'ev', to: 'off' },
      ],
      layout: { nodePositions: {} },
    },
  ],
})

describe('a user cue fading to transparent at opacity 1', () => {
  let baseDir = ''

  afterEach(() => {
    fs.rmSync(baseDir, { recursive: true, force: true })
  })

  /** The red level of the first light at 460 ms, as the fade above the wash nears its end. */
  async function redNearFadeEnd(version: number): Promise<number | undefined> {
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'older-user-transparent-'))
    const filePath = path.join(baseDir, 'node-data', 'cues', 'yarg', 'my-looks.json')
    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    fs.writeFileSync(filePath, JSON.stringify(userLooks(version), null, 2))
    const sim = await CueSimulator.create({
      library: 'my-looks',
      domain: 'yarg',
      baseDir,
      frontCount: 2,
      backCount: 2,
      strobeCount: 0,
      bpm: 120,
      level: 0.6,
      sampleIntervalMs: 20,
    })
    try {
      sim.setCue('Verse')
      const { samples } = await sim.run(600)
      const sample = samples.find((entry) => entry.timeMs >= 460)
      return Object.values(sample?.lights ?? {})[0]?.red
    } finally {
      sim.dispose()
    }
  }

  it('darkens the wash in a file an older release saved', async () => {
    expect(await redNearFadeEnd(1)).toBeLessThan(60)
  })

  it('leaves the wash lit in a file this version saved', async () => {
    expect(await redNearFadeEnd(2)).toBe(255)
  })
})
