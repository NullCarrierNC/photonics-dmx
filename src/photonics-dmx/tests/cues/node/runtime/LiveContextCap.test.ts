import * as fs from 'fs'
import * as path from 'path'
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { NodeExecutionEngine } from '../../../../cues/node/runtime/NodeExecutionEngine'
import { NodeCueCompiler } from '../../../../cues/node/compiler/NodeCueCompiler'
import { EffectRegistry } from '../../../../cues/node/runtime/EffectRegistry'
import { validateYargNodeCueFile } from '../../../../cues/node/schema/validation'
import type { NetNodeCueDefinition } from '../../../../cues/types/nodeCueTypes'
import { CueType, defaultCueData, type CueData } from '../../../../cues/types/cueTypes'
import type { NodeRuntimeCallbacks } from '../../../../cues/node/runtime/executionTypes'
import { noopRuntimeBroadcaster } from '../../../../runtime/broadcaster'
import { RENDERER_RECEIVE } from '../../../../../shared/ipcChannels'
import { createSequencerHarness, type SequencerHarness } from '../../../helpers/sequencerHarness'

const PERIOD_MS = 50
/** The live runs one engine keeps at most. */
const LIVE_RUN_LIMIT = 100
const LISTENER_IDS = new Set(['l1', 'l2'])

const isNodeMessage = (payload: unknown): payload is { type: string; nodeId: string } =>
  typeof payload === 'object' && payload !== null && 'type' in payload && 'nodeId' in payload

const cueData = (): CueData => ({ ...defaultCueData, lightingCue: CueType.Default })

/** The first cue of a cue file, as the loader validates it. */
function loadedCue(file: unknown): NetNodeCueDefinition {
  const result = validateYargNodeCueFile(file)
  if (!result.valid) throw new Error(result.errors.join(', '))
  return result.data.cues[0]
}

const forkCue = (): NetNodeCueDefinition =>
  loadedCue(JSON.parse(fs.readFileSync(path.join(__dirname, 'eventForkCue.json'), 'utf-8')))

/** A cue whose one `tick` listener lights the front, waits a period and raises `tick` again. */
const loopCue = (): NetNodeCueDefinition => {
  const fork = forkCue()
  return {
    ...fork,
    nodes: {
      ...fork.nodes,
      logic: [fork.nodes.logic![0]],
      eventRaisers: fork.nodes.eventRaisers!.slice(0, 2),
      eventListeners: [fork.nodes.eventListeners![0]],
    },
    connections: [
      { from: 'start', to: 'r0' },
      { from: 'l1', to: 'a1' },
      { from: 'a1', to: 'd1' },
      { from: 'd1', to: 'r1' },
    ],
  }
}

/**
 * A cue whose start chain raises `hold` the given number of times, then `tick` for its two
 * listeners. Every listener run waits a period, so each stays live through the start chain. With
 * `nested`, the first `tick` listener raises `nest` for two listeners of its own before it waits.
 */
const holdThenPairCue = (holds: number, nested = false): NetNodeCueDefinition => {
  const fork = forkCue()
  const holdIds = Array.from({ length: holds }, (_, index) => `h${index}`)
  const chain = ['start', ...holdIds, 'r0']
  const raiser = (id: string, eventName: string) => ({
    id,
    type: 'event-raiser' as const,
    eventName,
  })
  const listener = (id: string, eventName: string) => ({
    id,
    type: 'event-listener' as const,
    eventName,
  })
  return {
    ...fork,
    nodes: {
      ...fork.nodes,
      actions: [],
      logic: [fork.nodes.logic![0]],
      eventRaisers: [
        ...holdIds.map((id) => raiser(id, 'hold')),
        raiser('r0', 'tick'),
        raiser('rn', 'nest'),
      ],
      eventListeners: [
        listener('l1', 'tick'),
        listener('l2', 'tick'),
        listener('lh', 'hold'),
        listener('n1', 'nest'),
        listener('n2', 'nest'),
      ],
    },
    connections: [
      ...chain.slice(1).map((to, index) => ({ from: chain[index], to })),
      ...(nested ? [{ from: 'l1', to: 'rn' }] : []),
      ...[nested ? 'rn' : 'l1', 'l2', 'lh', 'n1', 'n2'].map((from) => ({ from, to: 'd1' })),
    ],
    events: [{ name: 'tick' }, { name: 'hold' }, { name: 'nest' }],
  }
}

describe('live contexts of one cue run', () => {
  let h: SequencerHarness | null = null
  let stop: (() => void) | null = null
  let warn: jest.SpiedFunction<typeof console.warn>

  beforeEach(() => {
    jest.useFakeTimers()
    warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    stop?.()
    stop = null
    h?.cleanup()
    h = null
    warn.mockRestore()
    jest.useRealTimers()
  })

  function start(definition: NetNodeCueDefinition) {
    h = createSequencerHarness({ frontCount: 4, backCount: 0 })
    const listenerRuns = { count: 0, mostLive: 0 }
    let liveContexts = (): number => 0
    const callbacks: NodeRuntimeCallbacks = {
      emit: (channel, payload) => {
        if (channel !== RENDERER_RECEIVE.NODE_EXECUTION || !isNodeMessage(payload)) return
        if (payload.type !== 'activated' || !LISTENER_IDS.has(payload.nodeId)) return
        listenerRuns.count++
        listenerRuns.mostLive = Math.max(listenerRuns.mostLive, liveContexts())
      },
    }
    const compiled = NodeCueCompiler.compileCue(definition, 'yarg')
    const engine = new NodeExecutionEngine(
      compiled,
      'event-fork:fork-default',
      h.sequencer,
      h.lightManager,
      noopRuntimeBroadcaster(),
      new Map(),
      new Map(),
      new EffectRegistry(),
      [],
      { runtimeCallbacks: callbacks },
    )
    stop = () => engine.cancelAll()
    liveContexts = () => engine.getExecutionState().activeContexts.length
    engine.startExecution(compiled.eventMap.get('start')!, cueData())
    return { liveContexts, listenerRuns }
  }

  const limitWarnings = () =>
    warn.mock.calls.filter((call) => String(call[0]).includes('runs live'))

  it('holds two listeners that each raise their event again at the limit for a second', () => {
    const run = start(forkCue())

    for (let elapsed = 0; elapsed < 1000; elapsed += PERIOD_MS) {
      jest.advanceTimersByTime(PERIOD_MS)
      expect(jest.getTimerCount()).toBeLessThanOrEqual(LIVE_RUN_LIMIT)
    }

    expect(run.listenerRuns.mostLive).toBe(LIVE_RUN_LIMIT)
    expect(run.liveContexts()).toBeGreaterThan(0)
    expect(limitWarnings()).toHaveLength(1)
  })

  it('runs one listener that raises its event again for as long as the cue runs', () => {
    const run = start(loopCue())
    const periods = LIVE_RUN_LIMIT * 3

    for (let period = 0; period < periods; period++) jest.advanceTimersByTime(PERIOD_MS)

    expect(run.listenerRuns.count).toBe(periods + 1)
    expect(run.liveContexts()).toBe(1)
    expect(limitWarnings()).toEqual([])
  })

  it('starts neither listener of a raise made one run below the limit', () => {
    const run = start(holdThenPairCue(LIVE_RUN_LIMIT - 2))

    expect(run.liveContexts()).toBe(LIVE_RUN_LIMIT - 2)
    expect(run.listenerRuns.count).toBe(0)
    expect(limitWarnings()).toHaveLength(1)
  })

  it('starts both listeners of a raise made two runs below the limit', () => {
    const run = start(holdThenPairCue(LIVE_RUN_LIMIT - 3))

    expect(run.listenerRuns.count).toBe(2)
    expect(run.listenerRuns.mostLive).toBe(LIVE_RUN_LIMIT)
    expect(limitWarnings()).toEqual([])
  })

  it('keeps room for the rest of a raise while its first listener raises again', () => {
    const run = start(holdThenPairCue(LIVE_RUN_LIMIT - 4, true))

    expect(run.listenerRuns.count).toBe(2)
    expect(run.listenerRuns.mostLive).toBeLessThanOrEqual(LIVE_RUN_LIMIT)
    expect(limitWarnings()).toHaveLength(1)
  })
})
