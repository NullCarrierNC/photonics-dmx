import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { CueHandler } from '../../cueHandlers/CueHandler'
import { CueRegistry } from '../../cues/registries/CueRegistry'
import { buildNetGroup } from '../../cues/node/loader/cueGroupBuilders'
import { EffectRegistry } from '../../cues/node/runtime/EffectRegistry'
import { validateYargNodeCueFile } from '../../cues/node/schema/validation'
import { CueType, defaultCueData, type CueData } from '../../cues/types/cueTypes'
import type {
  ActionNode,
  NetEventNode,
  NetNodeCueDefinition,
  NetNodeCueFile,
} from '../../cues/types/nodeCueTypes'
import type { INetCue } from '../../cues/interfaces/INetCue'
import type { ICueGroup } from '../../cues/interfaces/INetCueGroup'
import { noopRuntimeBroadcaster } from '../../runtime/broadcaster'
import { createSequencerHarness, type SequencerHarness } from '../helpers/sequencerHarness'

const lit = <T extends string | number>(value: T) => ({ source: 'literal' as const, value })

/** A cue that paints the front lights `color` on `layer` when it starts and holds it. */
function paintCue(
  cueType: CueType,
  style: 'primary' | 'secondary',
  color: string,
  layer: number,
  filter: 'all' | 'odd' = 'all',
): NetNodeCueDefinition {
  const id = `${cueType}-${style}`
  const started: NetEventNode = { id: `${id}-start`, type: 'event', eventType: 'cue-started' }
  const paint: ActionNode = {
    id: `${id}-paint`,
    type: 'action',
    effectType: 'set-color',
    target: { groups: lit('front'), filter: lit(filter) },
    color: { name: lit(color), brightness: lit('high') },
    layer: lit(layer),
    timing: {
      waitForCondition: lit('none'),
      waitForTime: lit(0),
      duration: lit(0),
      waitUntilCondition: lit('delay'),
      waitUntilTime: lit(60_000),
    },
  }
  return {
    id,
    name: id,
    kind: 'lighting',
    cueType: cueType as never,
    style,
    nodes: { events: [started], actions: [paint], logic: [] },
    connections: [{ from: started.id, to: paint.id }],
    layout: { nodePositions: {} },
  }
}

/** A user library as the loader builds it. */
async function userGroup(id: string, cues: NetNodeCueDefinition[]): Promise<ICueGroup> {
  const file = validateYargNodeCueFile({
    version: 1,
    mode: 'yarg',
    group: { id, name: id, isStageKit: false },
    cues,
  })
  if (!file.valid) throw new Error(`${id} failed validation`)
  return buildNetGroup(file.data as NetNodeCueFile, [], {
    runtimeBroadcaster: noopRuntimeBroadcaster(),
    buildEffectRegistry: async () => new EffectRegistry(),
  })
}

function frame(lightingCue: CueType): CueData {
  return {
    ...defaultCueData,
    currentScene: 'Gameplay',
    trackMode: 'tracked',
    beatsPerMinute: 120,
    lightingCue,
  }
}

type Rig = {
  registry: CueRegistry
  handler: CueHandler
  /** Dispatches `cueType` once a frame for `frames` frames of 33 ms. */
  play: (cueType: CueType, frames?: number) => Promise<void>
  /** Each front light's colour by name, or dark. */
  colours: () => string[]
}

const rigs: { handler: CueHandler; harness: SequencerHarness }[] = []

/**
 * A handler over a real sequencer with two front lights and the groups enabled and active. A
 * fresh pick takes the first group that can serve it.
 */
async function createRig(groups: ICueGroup[]): Promise<Rig> {
  const registry = CueRegistry.create()
  for (const group of groups) registry.registerGroup(group)
  const ids = groups.map((group) => group.id)
  registry.setEnabledGroups(ids)
  registry.setActiveGroups(ids)
  jest.spyOn(registry, 'getRandomMotionCue').mockReturnValue(null)
  jest.spyOn(Math, 'random').mockReturnValue(0)
  const harness = createSequencerHarness({ frontCount: 2, backCount: 0 })
  const handler = new CueHandler(harness.lightManager, harness.sequencer, { registry })
  handler.setMotionEnabled(false)
  rigs.push({ handler, harness })
  const names: Record<string, string> = { '0,0,255': 'blue', '255,0,0': 'red' }
  return {
    registry,
    handler,
    play: async (cueType, frames = 5) => {
      for (let f = 0; f < frames; f++) {
        await handler.handleCue(cueType, frame(cueType))
        harness.advanceBy(33)
      }
    },
    colours: () =>
      harness.frontLightIds.map((id) => {
        const state = harness.getLightState(id)
        if (!state || state.intensity === 0) return 'dark'
        const rgb = `${state.red},${state.green},${state.blue}`
        return names[rgb] ?? rgb
      }),
  }
}

afterEach(() => {
  for (const { handler, harness } of rigs.splice(0)) {
    handler.shutdown()
    harness.cleanup()
  }
  jest.restoreAllMocks()
})

describe('a lifetime re-pick that lands on a user secondary', () => {
  /** Two groups' takes on Verse, a blue primary and a red secondary on the same layer. */
  async function rig(): Promise<{ rig: Rig; primary: INetCue }> {
    const first = await userGroup('user-a', [paintCue(CueType.Verse, 'primary', 'blue', 1)])
    const second = await userGroup('user-b', [paintCue(CueType.Verse, 'secondary', 'red', 1)])
    return { rig: await createRig([first, second]), primary: first.cues.get(CueType.Verse)! }
  }

  it('ends the expired primary', async () => {
    const { rig: r, primary } = await rig()
    const stopped = jest.spyOn(primary, 'onStop')
    await r.play(CueType.Verse)
    expect(r.colours()).toEqual(['blue', 'blue'])

    r.handler.expireCueSelection(CueType.Verse)
    await r.play(CueType.Verse)

    expect(r.colours()).toEqual(['red', 'red'])
    expect(stopped).toHaveBeenCalledTimes(1)
  })

  it('starts the expired primary afresh when a later pick returns to it', async () => {
    const { rig: r } = await rig()
    await r.play(CueType.Verse)
    r.handler.expireCueSelection(CueType.Verse)
    await r.play(CueType.Verse)

    r.handler.expireCueSelection(CueType.Verse)
    await r.play(CueType.Verse)

    expect(r.colours()).toEqual(['blue', 'blue'])
  })
})

describe('a user secondary on the layer of the primary it ran over', () => {
  it('leaves the primary drawn again when the chart returns to it', async () => {
    const r = await createRig([
      await userGroup('user-a', [
        paintCue(CueType.Verse, 'primary', 'blue', 1),
        paintCue(CueType.Sweep, 'secondary', 'red', 1),
      ]),
    ])
    await r.play(CueType.Verse)
    await r.play(CueType.Sweep)
    expect(r.colours()).toEqual(['red', 'red'])

    await r.play(CueType.Verse)

    expect(r.colours()).toEqual(['blue', 'blue'])
  })
})
