import { describe, expect, it } from '@jest/globals'
import { closesLoopWithoutWait, isValidEditorEdge } from './edgeValidation'
import type { EditorNode, EditorNodeData } from './types'

describe('isValidEditorEdge', () => {
  it.each([
    ['event', 'action', 'cue', true],
    ['action', 'logic', 'cue', true],
    ['logic', 'event-raiser', 'cue', true],
    ['action', 'effect-raiser', 'cue', true],
    ['effect-raiser', 'action', 'cue', true],
    ['event-listener', 'action', 'cue', true],
    ['action', 'event', 'cue', false],
    ['action', 'event-listener', 'cue', false],
    ['notes', 'action', 'cue', false],
    ['action', 'notes', 'cue', false],
    ['event', 'action', 'effect', true],
    ['effect-listener', 'logic', 'effect', true],
    ['event-listener', 'event-raiser', 'effect', true],
    ['action', 'effect-raiser', 'effect', false],
    ['effect-raiser', 'action', 'effect', false],
    ['action', 'event', 'effect', false],
  ] as const)('%s to %s in %s mode is %s', (source, target, mode, expected) => {
    expect(isValidEditorEdge(source, target, mode)).toBe(expected)
  })
})

function node(id: string, kind: EditorNodeData['kind'], payload: object = {}): EditorNode {
  return {
    id,
    position: { x: 0, y: 0 },
    data: { kind, label: id, payload: { id, ...payload } as EditorNodeData['payload'] },
  }
}

const waitUntil = (value: string): object => ({
  timing: {
    waitForCondition: { source: 'literal', value: 'none' },
    waitUntilCondition: { source: 'literal', value },
  },
})

describe('closesLoopWithoutWait', () => {
  const nodes = [
    node('a', 'action', waitUntil('none')),
    node('b', 'action', waitUntil('none')),
    node('beat', 'action', waitUntil('beat')),
    node('math', 'logic', { logicType: 'math' }),
    node('delay', 'logic', { logicType: 'delay' }),
    node('raise', 'event-raiser', { eventName: 'step' }),
  ]

  it.each([
    ['an action straight back', 'a>b', 'b', 'a', true],
    ['a raiser and a logic node', 'a>raise raise>math', 'math', 'a', true],
    ['an action that waits for a beat', 'a>beat beat>b', 'b', 'a', false],
    ['a delay', 'a>delay delay>b', 'b', 'a', false],
    ['an edge that opens no loop', 'a>b', 'a', 'math', false],
  ])(
    'refuses a loop through %s (%s, then %s to %s): %s',
    (_case, links, source, target, expected) => {
      const edges = links.split(' ').map((link) => {
        const [from, to] = link.split('>')
        return { source: from, target: to }
      })
      expect(closesLoopWithoutWait(source, target, nodes, edges)).toBe(expected)
    },
  )
})
