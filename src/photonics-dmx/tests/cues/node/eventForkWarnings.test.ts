import * as fs from 'fs'
import * as path from 'path'
import { describe, expect, it } from '@jest/globals'
import {
  __resetCueSemanticChecksForTests,
  validateCueFileForMode,
  validateEffectFileByEffect,
  validateYargEffectFile,
  validateYargNodeCueFile,
} from '../../../cues/node/schema/validation'
import type { Connection, NodeCueMode } from '../../../cues/types/nodeCueTypes'

const NODE_DATA = path.resolve(__dirname, '../../../../../resources/defaults/node-data')
const CUE_MODES: NodeCueMode[] = ['yarg', 'rb3', 'audio']

const forkCue = (): unknown =>
  JSON.parse(fs.readFileSync(path.join(__dirname, 'runtime', 'eventForkCue.json'), 'utf-8'))

const warningsOf = (result: { valid: boolean; warnings?: string[] }): string[] =>
  result.valid ? result.warnings ?? [] : ['invalid']

const forkWarnings = (result: { valid: boolean; warnings?: string[] }): string[] =>
  warningsOf(result).filter((warning) => warning.includes('raised again more than once'))

const delay = (id: string) => ({
  id,
  type: 'logic',
  logicType: 'delay',
  delayTime: { source: 'literal', value: 50 },
})

/** Reads the front lights into `fl` and runs its `each` port once per light. */
const forEachFrontLight = {
  logic: [
    {
      id: 'front',
      type: 'logic',
      logicType: 'config-data',
      dataProperty: 'front-lights-array',
      assignTo: 'fl',
    },
    {
      id: 'per-light',
      type: 'logic',
      logicType: 'for-each-light',
      sourceVariable: 'fl',
      currentLightVariable: 'cur',
      currentIndexVariable: 'idx',
    },
  ],
  variables: [
    { name: 'fl', type: 'light-array', scope: 'cue', initialValue: [], isParameter: false },
    { name: 'cur', type: 'light-array', scope: 'cue', initialValue: [], isParameter: false },
    { name: 'idx', type: 'number', scope: 'cue', initialValue: 0, isParameter: false },
  ],
}

/** Takes its `true` port when 1 equals 1 and its `false` port otherwise. */
const oneEqualsOne = {
  logic: [
    {
      id: 'test',
      type: 'logic',
      logicType: 'conditional',
      comparator: '==',
      left: { source: 'literal', value: 1 },
      right: { source: 'literal', value: 1 },
    },
  ],
}

/** A cue raising `kick` from cue-started, with the listeners, raisers, delays and logic given. */
function cueFile(
  listeners: [string, string][],
  raisers: [string, string][],
  delays: string[],
  connections: Connection[],
  extra: { logic?: object[]; variables?: object[] } = {},
) {
  const names = [...new Set([...listeners, ...raisers].map(([, name]) => name))]
  return {
    version: 2,
    mode: 'yarg',
    group: { id: 'user', name: 'User' },
    cues: [
      {
        id: 'loop',
        name: 'Loop',
        cueType: 'Default',
        style: 'primary',
        kind: 'lighting',
        nodes: {
          events: [{ id: 'start', type: 'event', eventType: 'cue-started' }],
          actions: [],
          logic: [...delays.map(delay), ...(extra.logic ?? [])],
          eventRaisers: raisers.map(([id, eventName]) => ({ id, type: 'event-raiser', eventName })),
          eventListeners: listeners.map(([id, eventName]) => ({
            id,
            type: 'event-listener',
            eventName,
          })),
          effectRaisers: [],
        },
        connections,
        variables: extra.variables ?? [],
        events: names.map((name) => ({ name })),
        effects: [],
      },
    ],
  }
}

describe('an event whose listeners raise it again', () => {
  it('loads two listeners that each raise their event after a wait, with a warning', () => {
    const result = validateYargNodeCueFile(forkCue())

    expect(result.valid).toBe(true)
    expect(forkWarnings(result)).toEqual([
      "cue 'Default': event 'tick' is raised again more than once for each time it is raised, so the runs its listeners start multiply on every pass.",
    ])
  })

  it('loads one listener that raises its event once after a wait, with no warning', () => {
    const file = cueFile(
      [['on-tick', 'tick']],
      [
        ['kick', 'tick'],
        ['again', 'tick'],
      ],
      ['wait'],
      [
        { from: 'start', to: 'kick' },
        { from: 'on-tick', to: 'wait' },
        { from: 'wait', to: 'again' },
      ],
    )

    expect(warningsOf(validateYargNodeCueFile(file))).toEqual([])
  })

  it('warns about one listener that raises its event twice', () => {
    const file = cueFile(
      [['on-tick', 'tick']],
      [
        ['kick', 'tick'],
        ['first', 'tick'],
        ['second', 'tick'],
      ],
      ['wait'],
      [
        { from: 'start', to: 'kick' },
        { from: 'on-tick', to: 'wait' },
        { from: 'wait', to: 'first' },
        { from: 'wait', to: 'second' },
      ],
    )

    expect(forkWarnings(validateYargNodeCueFile(file))).toHaveLength(1)
  })

  it('warns about a fork that goes through a second event', () => {
    const file = cueFile(
      [
        ['on-ping', 'ping'],
        ['on-pong-a', 'pong'],
        ['on-pong-b', 'pong'],
      ],
      [
        ['kick', 'ping'],
        ['to-pong', 'pong'],
        ['back-a', 'ping'],
        ['back-b', 'ping'],
      ],
      ['wait-a', 'wait-b'],
      [
        { from: 'start', to: 'kick' },
        { from: 'on-ping', to: 'to-pong' },
        { from: 'on-pong-a', to: 'wait-a' },
        { from: 'wait-a', to: 'back-a' },
        { from: 'on-pong-b', to: 'wait-b' },
        { from: 'wait-b', to: 'back-b' },
      ],
    )

    expect(forkWarnings(validateYargNodeCueFile(file))).toEqual([
      "cue 'Loop': event 'pong' is raised again more than once for each time it is raised, so the runs its listeners start multiply on every pass.",
    ])
  })

  it('loads two events that raise each other once, with no warning', () => {
    const file = cueFile(
      [
        ['on-ping', 'ping'],
        ['on-pong', 'pong'],
      ],
      [
        ['kick', 'ping'],
        ['to-pong', 'pong'],
        ['to-ping', 'ping'],
      ],
      ['wait'],
      [
        { from: 'start', to: 'kick' },
        { from: 'on-ping', to: 'wait' },
        { from: 'wait', to: 'to-pong' },
        { from: 'on-pong', to: 'to-ping' },
      ],
    )

    expect(warningsOf(validateYargNodeCueFile(file))).toEqual([])
  })

  it('warns about a fork through three events', () => {
    const file = cueFile(
      [
        ['on-a', 'a'],
        ['on-b', 'b'],
        ['on-c-1', 'c'],
        ['on-c-2', 'c'],
      ],
      [
        ['kick', 'a'],
        ['to-b', 'b'],
        ['to-c', 'c'],
        ['back-1', 'a'],
        ['back-2', 'a'],
      ],
      ['wait-1', 'wait-2'],
      [
        { from: 'start', to: 'kick' },
        { from: 'on-a', to: 'to-b' },
        { from: 'on-b', to: 'to-c' },
        { from: 'on-c-1', to: 'wait-1' },
        { from: 'wait-1', to: 'back-1' },
        { from: 'on-c-2', to: 'wait-2' },
        { from: 'wait-2', to: 'back-2' },
      ],
    )

    expect(forkWarnings(validateYargNodeCueFile(file))).toEqual([
      "cue 'Loop': event 'c' is raised again more than once for each time it is raised, so the runs its listeners start multiply on every pass.",
    ])
  })

  it('warns about one listener that raises its event once per light', () => {
    const file = cueFile(
      [['on-tick', 'tick']],
      [
        ['kick', 'tick'],
        ['again', 'tick'],
      ],
      ['wait'],
      [
        { from: 'start', to: 'kick' },
        { from: 'on-tick', to: 'wait' },
        { from: 'wait', to: 'front' },
        { from: 'front', to: 'per-light' },
        { from: 'per-light', to: 'again', fromPort: 'each' },
      ],
      forEachFrontLight,
    )

    expect(forkWarnings(validateYargNodeCueFile(file))).toHaveLength(1)
  })

  it('loads one listener that raises its event after a for-each, with no warning', () => {
    const file = cueFile(
      [['on-tick', 'tick']],
      [
        ['kick', 'tick'],
        ['again', 'tick'],
      ],
      ['wait'],
      [
        { from: 'start', to: 'kick' },
        { from: 'on-tick', to: 'wait' },
        { from: 'wait', to: 'front' },
        { from: 'front', to: 'per-light' },
        { from: 'per-light', to: 'again', fromPort: 'done' },
      ],
      forEachFrontLight,
    )

    expect(warningsOf(validateYargNodeCueFile(file))).toEqual([])
  })

  it('loads one listener that raises its event on either branch of a test, with no warning', () => {
    const file = cueFile(
      [['on-tick', 'tick']],
      [
        ['kick', 'tick'],
        ['if-true', 'tick'],
        ['if-false', 'tick'],
      ],
      ['wait'],
      [
        { from: 'start', to: 'kick' },
        { from: 'on-tick', to: 'wait' },
        { from: 'wait', to: 'test' },
        { from: 'test', to: 'if-true', fromPort: 'true' },
        { from: 'test', to: 'if-false', fromPort: 'false' },
      ],
      oneEqualsOne,
    )

    expect(warningsOf(validateYargNodeCueFile(file))).toEqual([])
  })

  it('warns about one listener that raises its event on a branch of a test and beside it', () => {
    const file = cueFile(
      [['on-tick', 'tick']],
      [
        ['kick', 'tick'],
        ['if-true', 'tick'],
        ['beside', 'tick'],
      ],
      ['wait'],
      [
        { from: 'start', to: 'kick' },
        { from: 'on-tick', to: 'wait' },
        { from: 'wait', to: 'test' },
        { from: 'wait', to: 'beside' },
        { from: 'test', to: 'if-true', fromPort: 'true' },
      ],
      oneEqualsOne,
    )

    expect(forkWarnings(validateYargNodeCueFile(file))).toHaveLength(1)
  })

  it('loads one raiser reached from both branches of a test and beside it, with no warning', () => {
    const file = cueFile(
      [['on-tick', 'tick']],
      [
        ['kick', 'tick'],
        ['again', 'tick'],
      ],
      ['wait'],
      [
        { from: 'start', to: 'kick' },
        { from: 'on-tick', to: 'wait' },
        { from: 'wait', to: 'test' },
        { from: 'wait', to: 'again' },
        { from: 'test', to: 'again', fromPort: 'true' },
        { from: 'test', to: 'again', fromPort: 'false' },
      ],
      oneEqualsOne,
    )

    expect(warningsOf(validateYargNodeCueFile(file))).toEqual([])
  })

  it('warns about the same fork in an effect', () => {
    const file = {
      version: 1,
      mode: 'yarg',
      group: { id: 'user-effects', name: 'User Effects' },
      effects: [
        {
          id: 'fork-effect',
          name: 'Fork',
          mode: 'yarg',
          nodes: {
            events: [],
            actions: [],
            logic: [delay('wait-a'), delay('wait-b')],
            eventRaisers: [
              { id: 'kick', type: 'event-raiser', eventName: 'tick' },
              { id: 'again-a', type: 'event-raiser', eventName: 'tick' },
              { id: 'again-b', type: 'event-raiser', eventName: 'tick' },
            ],
            eventListeners: [
              { id: 'on-tick-a', type: 'event-listener', eventName: 'tick' },
              { id: 'on-tick-b', type: 'event-listener', eventName: 'tick' },
            ],
            effectListeners: [{ id: 'entry', type: 'effect-listener' }],
          },
          connections: [
            { from: 'entry', to: 'kick' },
            { from: 'on-tick-a', to: 'wait-a' },
            { from: 'wait-a', to: 'again-a' },
            { from: 'on-tick-b', to: 'wait-b' },
            { from: 'wait-b', to: 'again-b' },
          ],
          variables: [],
          events: [{ name: 'tick' }],
        },
      ],
    }

    const result = validateYargEffectFile(file)
    expect(result.errors).toEqual([])
    expect(forkWarnings(result)).toEqual([
      "effect 'Fork': event 'tick' is raised again more than once for each time it is raised, so the runs its listeners start multiply on every pass.",
    ])
  })

  it('finds no bundled cue or effect that forks', () => {
    const found: string[] = []
    for (const mode of CUE_MODES) {
      const dir = path.join(NODE_DATA, 'cues', mode)
      for (const file of fs.readdirSync(dir).filter((name) => name.endsWith('.json'))) {
        const content = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf-8'))
        found.push(...forkWarnings(validateCueFileForMode(mode, content)))
      }
    }
    for (const mode of ['yarg', 'audio'] as const) {
      const dir = path.join(NODE_DATA, 'effects', mode)
      for (const file of fs.readdirSync(dir).filter((name) => name.endsWith('.json'))) {
        const content = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf-8'))
        found.push(...forkWarnings(validateEffectFileByEffect(mode, content)))
      }
    }

    expect(found).toEqual([])
  })

  it('warns about a fork after the cue checks are reset', () => {
    __resetCueSemanticChecksForTests()

    expect(forkWarnings(validateYargNodeCueFile(forkCue()))).toHaveLength(1)
  })
})
