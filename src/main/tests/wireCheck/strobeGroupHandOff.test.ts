import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { describe, expect, it, jest } from '@jest/globals'
import type { WireScenario } from '../../wireCheck/wireScenario'
import { runWireScenario } from '../../wireCheck/runWireScenario'
import type { NetNodeCueDefinition } from '../../../photonics-dmx/cues/types/nodeCueTypes'

let mockAppData = ''

jest.mock('electron', () => ({
  app: { getPath: () => mockAppData, isPackaged: false },
}))

jest.setTimeout(120000)

const BUNDLED_YARG = path.resolve(
  __dirname,
  '../../../../resources/defaults/node-data/cues/yarg/yarg-stagekit.json',
)

type Json = Record<string, unknown>
const literal = (value: unknown): Json => ({ source: 'literal', value })
const held = (name: string): Json => ({ source: 'variable', name })
const handed = { name: 'strobeLights', type: 'light-array', scope: 'cue-group', initialValue: [] }
const white = { name: literal('white'), brightness: literal('max'), blendMode: literal('replace') }
const heldTiming = {
  waitForCondition: literal('none'),
  waitForTime: literal(0),
  duration: literal(0),
  waitUntilCondition: literal('delay'),
  waitUntilTime: literal(100000),
  easing: literal('linear'),
  level: literal(1),
}

/** The bundled Strobe Fast, sharing the strobe row it reads through the cue group. */
function strobeHandingOverItsLights(): NetNodeCueDefinition {
  const bundled = JSON.parse(fs.readFileSync(BUNDLED_YARG, 'utf-8'))
  const strobe = bundled.cues.find((cue: NetNodeCueDefinition) => cue.id === 'cue-skv2-strobe-fast')
  const cue = JSON.parse(JSON.stringify(strobe).split('cue-skv2-strobe-fast').join('user-strobe'))
  for (const variable of cue.variables) {
    if (variable.name === 'strobeLights') variable.scope = 'cue-group'
  }
  return cue
}

/** A Default look that holds the front row blue, for the strobe to play under. */
function idleLook(): Json {
  return {
    id: 'user-idle-look',
    name: 'Idle Look',
    kind: 'lighting',
    cueType: 'Default',
    style: 'primary',
    nodes: {
      events: [{ id: 'idle-start', type: 'event', eventType: 'cue-started' }],
      actions: [
        {
          id: 'idle-blue',
          type: 'action',
          effectType: 'set-color',
          target: { groups: literal('front'), filter: literal('all') },
          color: { ...white, name: literal('blue') },
          timing: heldTiming,
          layer: literal(5),
        },
      ],
    },
    connections: [{ from: 'idle-start', to: 'idle-blue' }],
  }
}

/** A Dischord look that holds every handed light white. */
function actionLook(): Json {
  return {
    id: 'user-action-look',
    name: 'Action Look',
    kind: 'lighting',
    cueType: 'Dischord',
    style: 'primary',
    variables: [handed],
    nodes: {
      events: [{ id: 'action-start', type: 'event', eventType: 'cue-started' }],
      actions: [
        {
          id: 'action-white',
          type: 'action',
          effectType: 'set-color',
          target: { groups: held('strobeLights'), filter: literal('all') },
          color: white,
          timing: heldTiming,
          layer: literal(5),
        },
      ],
    },
    connections: [{ from: 'action-start', to: 'action-white' }],
  }
}

/** A Sweep look that holds each handed light white from a for-each-light loop. */
function loopLook(): Json {
  return {
    id: 'user-loop-look',
    name: 'Loop Look',
    kind: 'lighting',
    cueType: 'Sweep',
    style: 'primary',
    variables: [
      handed,
      { name: 'current', type: 'light-array', scope: 'cue', initialValue: [] },
      { name: 'index', type: 'number', scope: 'cue', initialValue: 0 },
    ],
    nodes: {
      events: [{ id: 'loop-start', type: 'event', eventType: 'cue-started' }],
      actions: [
        {
          id: 'loop-white',
          type: 'action',
          effectType: 'set-color',
          target: { groups: held('current'), filter: literal('all') },
          color: white,
          timing: heldTiming,
          layer: literal(5),
        },
      ],
      logic: [
        {
          id: 'loop-each',
          type: 'logic',
          logicType: 'for-each-light',
          sourceVariable: 'strobeLights',
          currentLightVariable: 'current',
          currentIndexVariable: 'index',
        },
      ],
    },
    connections: [
      { from: 'loop-start', to: 'loop-each' },
      { from: 'loop-each', to: 'loop-white', fromPort: 'each' },
    ],
  }
}

/** A Frenzy look that raises the bundled Flash Colour effect on the handed lights, held white. */
function raiserLook(): Json {
  return {
    id: 'user-raiser-look',
    name: 'Raiser Look',
    kind: 'lighting',
    cueType: 'Frenzy',
    style: 'primary',
    variables: [handed],
    effects: [
      { effectId: 'effect-flash-color', effectFileId: 'yarg-core-effects', name: 'Flash Colour' },
    ],
    nodes: {
      events: [{ id: 'raiser-start', type: 'event', eventType: 'cue-started' }],
      actions: [],
      effectRaisers: [
        {
          id: 'raiser-flash',
          type: 'effect-raiser',
          effectId: 'effect-flash-color',
          parameterValues: {
            lights: held('strobeLights'),
            layer: literal(5),
            color: literal('white'),
            brightness: literal('max'),
            blendMode: literal('replace'),
            startCondition: literal('none'),
            startDelay: literal(0),
            holdTime: literal(100000),
            durationIn: literal(0),
            durationOut: literal(0),
            endWaitCondition: literal('none'),
            endWait: literal(0),
          },
        },
      ],
    },
    connections: [{ from: 'raiser-start', to: 'raiser-flash' }],
  }
}

/** U is the Dedicated strobe row, N2 a front PAR. */
const rig: WireScenario['rig'] = {
  strobeType: 'Dedicated',
  templates: [
    { id: 'par', fixture: 'rgb', channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 } },
  ],
  lights: [
    { id: 'U', template: 'par', group: 'strobe', address: 1 },
    { id: 'N2', template: 'par', group: 'front', address: 5 },
  ],
}

type Sends = Array<{ ms: number; buffer: Readonly<Record<number, number>> }>

/** How long in [from, to) the wire showed U white, sampled every 10 ms. */
function whiteMs(sends: Sends, from: number, to: number): number {
  let ms = 0
  let shown: Sends[number] | undefined
  let next = 0
  for (let t = from; t < to; t += 10) {
    while (next < sends.length && sends[next].ms <= t) shown = sends[next++]
    const buffer = shown?.buffer ?? {}
    if (Math.min(buffer[2] ?? 0, buffer[3] ?? 0, buffer[4] ?? 0) >= 200) ms += 10
  }
  return ms
}

describe('a strobe cue handing the strobe row to a look through a cue-group variable', () => {
  it.each([
    ['an action', 'Dischord'],
    ['a for-each-light loop', 'Sweep'],
    ['an effect raiser', 'Frenzy'],
  ])('keeps the strobe row dark under a look that targets it from %s', async (_, look) => {
    mockAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'strobe-hand-off-'))
    const bundled = JSON.parse(fs.readFileSync(BUNDLED_YARG, 'utf-8'))
    const run = await runWireScenario(
      {
        name: `strobe row handed to a ${look} look`,
        rig,
        yargLibrary: 'user-hand-off',
        cueFiles: {
          'cues/yarg/user-hand-off.json': {
            version: bundled.version,
            mode: 'yarg',
            group: { id: 'user-hand-off', name: 'User Hand-off', description: 'A user library' },
            cues: [
              strobeHandingOverItsLights(),
              idleLook(),
              actionLook(),
              loopLook(),
              raiserLook(),
            ],
          },
        },
        steps: [
          { type: 'yarg', cue: 'Default', strobe: 'Strobe_Fast', bpm: 120, durationMs: 1000 },
          { type: 'yarg', cue: look, bpm: 120, durationMs: 1000, mark: 'look' },
          { type: 'master', strobeOutputEnabled: false, mark: 'off' },
          { type: 'yarg', cue: 'Default', bpm: 120, durationMs: 300 },
          { type: 'yarg', cue: look, bpm: 120, durationMs: 1000 },
        ],
      },
      mockAppData,
    )
    const sends = run.sends.filter((send) => send.wireId === 'sacn')

    expect(whiteMs(sends, 0, run.marks.look)).toBeGreaterThan(0)
    expect({
      enabled: whiteMs(sends, run.marks.look + 200, run.marks.off),
      disabled: whiteMs(sends, run.marks.off, run.endMs),
    }).toEqual({ enabled: 0, disabled: 0 })
  })
})
