import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { CueSimulator } from '../../sim/CueSimulator'

jest.setTimeout(60000)

const literal = (value: unknown) => ({ source: 'literal', value })

/** A set-color on the front and back lights, as the Alpha 7 action editor saves one. */
const setColor = (id: string, name: unknown, layer: number, waitForTime: number) => ({
  id,
  type: 'action',
  effectType: 'set-color',
  target: { groups: literal('front,back'), filter: literal('all') },
  color: {
    name,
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

type Source = 'literal' | 'variable' | 'indexed'

/** Stores transparent in slot 0 of an indexed variable, then reads it into `offColor`. */
const indexedSlot = [
  {
    id: 'store',
    type: 'logic',
    logicType: 'indexed-variable',
    mode: 'set',
    varName: 'offSlot',
    index: literal(0),
    valueType: 'color',
    value: literal('transparent'),
  },
  {
    id: 'load',
    type: 'logic',
    logicType: 'indexed-variable',
    mode: 'get',
    varName: 'offSlot',
    index: literal(0),
    valueType: 'color',
    assignTo: 'offColor',
  },
]

/**
 * A red wash, and above it a fade to transparent at the editor's default opacity of 1, named as a
 * literal, read from a colour variable or read from an indexed variable slot.
 */
const userLooks = (version: number, source: Source) => ({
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
      variables: [
        {
          name: 'offColor',
          type: 'color',
          scope: 'cue',
          initialValue: source === 'variable' ? 'transparent' : 'blue',
        },
        { name: 'offSlot', type: 'color', scope: 'cue', initialValue: 'blue' },
      ],
      nodes: {
        events: [{ id: 'ev', type: 'event', eventType: 'cue-started' }],
        actions: [
          setColor('wash', literal('red'), 0, 0),
          setColor(
            'off',
            source === 'literal'
              ? literal('transparent')
              : { source: 'variable', name: 'offColor' },
            5,
            200,
          ),
        ],
        logic: source === 'indexed' ? indexedSlot : [],
      },
      connections: [
        { from: 'ev', to: 'wash' },
        ...(source === 'indexed'
          ? [
              { from: 'ev', to: 'store' },
              { from: 'store', to: 'load' },
              { from: 'load', to: 'off' },
            ]
          : [{ from: 'ev', to: 'off' }]),
      ],
      layout: { nodePositions: {} },
    },
  ],
})

describe.each<[string, Source]>([
  ['named as a literal', 'literal'],
  ['read from a colour variable', 'variable'],
  ['read from an indexed variable slot', 'indexed'],
])('a user cue fading to transparent at opacity 1, %s', (_how, source) => {
  let baseDir = ''

  afterEach(() => {
    fs.rmSync(baseDir, { recursive: true, force: true })
  })

  /** The red level of the first light at 460 ms, as the fade above the wash nears its end. */
  async function redNearFadeEnd(version: number): Promise<number | undefined> {
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'older-user-transparent-'))
    const filePath = path.join(baseDir, 'node-data', 'cues', 'yarg', 'my-looks.json')
    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    fs.writeFileSync(filePath, JSON.stringify(userLooks(version, source), null, 2))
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
