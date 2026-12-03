/**
 * Level-mode audio cues walk to the first action through the shared logic evaluator, so
 * light-deriving logic (config-data, lights-from-index) drives the action target, the level
 * intensity is readable via event-raw-value, and an uninitialized-variable error surfaces to the
 * renderer instead of throwing out of execute().
 */
import { beforeEach, describe, expect, it, jest } from '@jest/globals'

import { NodeCueCompiler } from '../../../../cues/node/compiler/NodeCueCompiler'
import { ActionEffectFactory } from '../../../../cues/node/compiler/ActionEffectFactory'
import { AudioNodeCue } from '../../../../cues/node/runtime/AudioNodeCue'
import type {
  ActionNode,
  AudioEventNode,
  AudioLightingNodeCueDefinition,
  LogicNode,
  AudioEventNodeUnion,
} from '../../../../cues/types/nodeCueTypes'
import type { ILightingController } from '../../../../controllers/sequencer/interfaces'
import { DmxLightManager } from '../../../../controllers/DmxLightManager'
import { rgbLight, createMockLightingConfig } from '../../../helpers/testFixtures'
import type { AudioCueData } from '../../../../cues/types/audioCueTypes'
import type { RuntimeBroadcaster } from '../../../../runtime/broadcaster'
import { RENDERER_RECEIVE } from '../../../../../shared/ipcChannels'
import { DEFAULT_AUDIO_CONFIG } from '../../../../listeners/Audio/AudioConfig'
import type { Effect, TrackedLight } from '../../../../types'
import { fakeLightingController } from '../../../helpers/fakeLightingController'
import { createSequencerHarness } from '../../../helpers/sequencerHarness'
import { shortestShownMs } from '../../../../controllers/outputPacing'
import { CLOCK_RATE_MS_DEFAULT } from '../../../../../shared/clockRate'

function makeSequencerStub(): ILightingController {
  return fakeLightingController()
}

function fourFrontLightManager(): DmxLightManager {
  const frontLights = Array.from({ length: 4 }, (_, index) =>
    rgbLight({ id: `front-${index + 1}`, group: 'front', position: index + 1 }),
  )
  return new DmxLightManager(
    createMockLightingConfig({ numLights: 4, frontLights, backLights: [] }),
  )
}

function audioCueData(energy: number): AudioCueData {
  return {
    timestamp: 0,
    executionCount: 1,
    audioData: {
      timestamp: 0,
      overallLevel: energy,
      bpm: 120,
      beatDetected: false,
      energy,
    },
    config: DEFAULT_AUDIO_CONFIG,
    enabledBandCount: 0,
  }
}

function levelEnergyEvent(threshold: number): AudioEventNode {
  return {
    id: 'ev-energy',
    type: 'event',
    eventType: 'audio-energy',
    threshold,
    triggerMode: 'level',
  } as AudioEventNode
}

function setColor(
  id: string,
  groups: ActionNode['target']['groups'],
  layer = 0,
  colour = 'red',
): ActionNode {
  return {
    id,
    type: 'action',
    effectType: 'set-color',
    target: {
      groups,
      filter: { source: 'literal', value: 'all' },
    },
    color: {
      name: { source: 'literal', value: colour },
      brightness: { source: 'literal', value: 'high' },
      blendMode: { source: 'literal', value: 'replace' },
      opacity: { source: 'literal', value: 1 },
    },
    timing: {
      waitForCondition: { source: 'literal', value: 'none' },
      waitForTime: { source: 'literal', value: 0 },
      duration: { source: 'literal', value: 100 },
      waitUntilCondition: { source: 'literal', value: 'none' },
      waitUntilTime: { source: 'literal', value: 0 },
    },
    layer: { source: 'literal', value: layer },
  } as unknown as ActionNode
}

describe('AudioNodeCue level mode', () => {
  let lightManager: DmxLightManager
  let sequencer: ILightingController

  beforeEach(() => {
    lightManager = fourFrontLightManager()
    sequencer = makeSequencerStub()
  })

  it('derives the action target lights from config-data + lights-from-index', async () => {
    const def: AudioLightingNodeCueDefinition = {
      kind: 'lighting',
      id: 'level-derived-target',
      cueTypeId: 'level-derived-target',
      name: 'Level derived target',
      style: 'secondary',
      variables: [
        { name: 'allLights', type: 'light-array', scope: 'cue', initialValue: [] },
        { name: 'selectedLights', type: 'light-array', scope: 'cue', initialValue: [] },
      ],
      nodes: {
        events: [levelEnergyEvent(0.3)],
        actions: [setColor('sc1', { source: 'variable', name: 'selectedLights' })],
        logic: [
          {
            id: 'cd1',
            type: 'logic',
            logicType: 'config-data',
            dataProperty: 'front-lights-array',
            assignTo: 'allLights',
          } as LogicNode,
          {
            id: 'lfi1',
            type: 'logic',
            logicType: 'lights-from-index',
            sourceVariable: 'allLights',
            index: { source: 'literal', value: 1 },
            assignTo: 'selectedLights',
          } as LogicNode,
        ],
      },
      connections: [
        { from: 'ev-energy', to: 'cd1' },
        { from: 'cd1', to: 'lfi1' },
        { from: 'lfi1', to: 'sc1' },
      ],
      layout: { nodePositions: {} },
    } as unknown as AudioLightingNodeCueDefinition

    const compiled = NodeCueCompiler.compileCue<AudioEventNodeUnion>(def, 'audio')
    const cue = new AudioNodeCue('g1', compiled)
    const buildEffectSpy = jest.spyOn(ActionEffectFactory, 'buildEffect')

    await cue.execute(audioCueData(0.5), sequencer, lightManager)

    expect(sequencer.addEffect).toHaveBeenCalledTimes(1)
    expect(buildEffectSpy).toHaveBeenCalledTimes(1)
    const lightsArg = buildEffectSpy.mock.calls[0][0].lights as TrackedLight[]
    const frontLights = lightManager.getLights(['front'], ['all'])
    expect(lightsArg.map((light) => light.id)).toEqual([frontLights[1].id])

    buildEffectSpy.mockRestore()
  })

  it('adds a level effect while active and removes it when the level drops below threshold', async () => {
    const def: AudioLightingNodeCueDefinition = {
      kind: 'lighting',
      id: 'level-hold',
      cueTypeId: 'level-hold',
      name: 'Level hold',
      style: 'secondary',
      variables: [],
      nodes: {
        events: [levelEnergyEvent(0.3)],
        actions: [setColor('sc1', { source: 'literal', value: 'front' })],
        logic: [],
      },
      connections: [{ from: 'ev-energy', to: 'sc1' }],
      layout: { nodePositions: {} },
    } as unknown as AudioLightingNodeCueDefinition

    const compiled = NodeCueCompiler.compileCue<AudioEventNodeUnion>(def, 'audio')
    const cue = new AudioNodeCue('g1', compiled)

    await cue.execute(audioCueData(0.5), sequencer, lightManager)
    expect(sequencer.addEffect).toHaveBeenCalledTimes(1)
    ;(sequencer.removeEffect as jest.Mock).mockClear()

    await cue.execute(audioCueData(0.0), sequencer, lightManager)
    // No new submission once inactive, and the held level effect is removed.
    expect(sequencer.addEffect).toHaveBeenCalledTimes(1)
    expect(sequencer.removeEffect).toHaveBeenCalled()
  })

  it('exposes the level intensity to the graph via event-raw-value', async () => {
    const def: AudioLightingNodeCueDefinition = {
      kind: 'lighting',
      id: 'level-raw-value',
      cueTypeId: 'level-raw-value',
      name: 'Level raw value',
      style: 'secondary',
      variables: [{ name: 'lvl', type: 'number', scope: 'cue', initialValue: 0 }],
      nodes: {
        events: [levelEnergyEvent(0.1)],
        actions: [setColor('sc1', { source: 'literal', value: 'front' })],
        logic: [
          {
            id: 'cd-lvl',
            type: 'logic',
            logicType: 'cue-data',
            dataProperty: 'event-raw-value',
            assignTo: 'lvl',
          } as LogicNode,
          {
            id: 'cond1',
            type: 'logic',
            logicType: 'conditional',
            comparator: '>=',
            left: { source: 'variable', name: 'lvl' },
            right: { source: 'literal', value: 0.05 },
          } as LogicNode,
        ],
      },
      connections: [
        { from: 'ev-energy', to: 'cd-lvl' },
        { from: 'cd-lvl', to: 'cond1' },
        // The action is only reachable when the level intensity (event-raw-value) clears the gate.
        { from: 'cond1', to: 'sc1', fromPort: 'true' },
      ],
      layout: { nodePositions: {} },
    } as unknown as AudioLightingNodeCueDefinition

    const compiled = NodeCueCompiler.compileCue<AudioEventNodeUnion>(def, 'audio')
    const cue = new AudioNodeCue('g1', compiled)

    await cue.execute(audioCueData(0.5), sequencer, lightManager)

    expect(sequencer.addEffect).toHaveBeenCalledTimes(1)
  })

  it('surfaces an uninitialized-variable error to the renderer without throwing out of execute', async () => {
    const emit = jest.fn()
    const broadcaster = { emit } as unknown as RuntimeBroadcaster
    const def: AudioLightingNodeCueDefinition = {
      kind: 'lighting',
      id: 'level-error',
      cueTypeId: 'level-error',
      name: 'Level error',
      style: 'secondary',
      variables: [],
      nodes: {
        events: [levelEnergyEvent(0.1)],
        actions: [setColor('sc1', { source: 'literal', value: 'front' })],
        logic: [
          {
            id: 'math1',
            type: 'logic',
            logicType: 'math',
            operator: 'add',
            left: { source: 'variable', name: 'missing' },
            right: { source: 'literal', value: 1 },
            assignTo: 'sum',
          } as LogicNode,
        ],
      },
      connections: [
        { from: 'ev-energy', to: 'math1' },
        { from: 'math1', to: 'sc1' },
      ],
      layout: { nodePositions: {} },
    } as unknown as AudioLightingNodeCueDefinition

    const compiled = NodeCueCompiler.compileCue<AudioEventNodeUnion>(def, 'audio')
    const cue = new AudioNodeCue('g1', compiled, undefined, broadcaster)

    await expect(cue.execute(audioCueData(0.5), sequencer, lightManager)).resolves.toBeUndefined()
    expect(emit).toHaveBeenCalledWith(
      RENDERER_RECEIVE.NODE_CUE_RUNTIME_ERROR,
      expect.objectContaining({ nodeId: 'ev-energy' }),
    )
    expect(sequencer.addEffect).not.toHaveBeenCalled()
  })

  it('takes a primary level effect off its own layer when the look ends', async () => {
    // Level effects go straight to the sequencer rather than through the engine, and bundled audio
    // libraries author well above the band layers, so ending the look has to remove them by the
    // layer each was recorded against.
    const def: AudioLightingNodeCueDefinition = {
      kind: 'lighting',
      id: 'level-high-layer',
      cueTypeId: 'level-high-layer',
      name: 'Level high layer',
      style: 'primary',
      variables: [],
      nodes: {
        events: [levelEnergyEvent(0.3)],
        actions: [setColor('sc1', { source: 'literal', value: 'front' }, 120)],
        logic: [],
      },
      connections: [{ from: 'ev-energy', to: 'sc1' }],
      layout: { nodePositions: {} },
    } as unknown as AudioLightingNodeCueDefinition

    const compiled = NodeCueCompiler.compileCue<AudioEventNodeUnion>(def, 'audio')
    const cue = new AudioNodeCue('g1', compiled)

    await cue.execute(audioCueData(0.5), sequencer, lightManager)
    expect(sequencer.setEffect).toHaveBeenCalledTimes(1)
    const effectKey = (sequencer.setEffect as jest.Mock).mock.calls[0][0] as string
    ;(sequencer.removeEffect as jest.Mock).mockClear()

    cue.stopAndClearEffects()
    expect(sequencer.removeEffect).toHaveBeenCalledWith(effectKey, 120)
  })

  it('draws a primary level effect and leaves motion running', async () => {
    const def = {
      kind: 'lighting',
      id: 'level-primary',
      cueTypeId: 'level-primary',
      name: 'Level primary',
      style: 'primary',
      variables: [],
      nodes: {
        events: [levelEnergyEvent(0.3)],
        actions: [setColor('sc1', { source: 'literal', value: 'front' }, 10)],
        logic: [],
      },
      connections: [{ from: 'ev-energy', to: 'sc1' }],
      layout: { nodePositions: {} },
    } as unknown as AudioLightingNodeCueDefinition
    const h = createSequencerHarness({ frontCount: 2, backCount: 0 })
    const motionWiped = jest.fn()
    h.sequencer.onMotionPatternsCleared(motionWiped)
    const cue = new AudioNodeCue(
      'g1',
      NodeCueCompiler.compileCue<AudioEventNodeUnion>(def, 'audio'),
    )

    try {
      await cue.execute(audioCueData(0.5), h.sequencer, h.lightManager)
      h.advanceBy(20)

      expect(motionWiped).not.toHaveBeenCalled()
      expect(h.getLightState(h.frontLightIds[0])?.red ?? 0).toBeGreaterThan(0)
    } finally {
      cue.stopAndClearEffects()
      h.cleanup()
    }
  })

  it('keeps a secondary level effect lit through a new primary look', async () => {
    const levelCue = (style: 'primary' | 'secondary', colour: string, layer: number) => {
      const def: AudioLightingNodeCueDefinition = {
        kind: 'lighting',
        id: `level-${style}`,
        cueTypeId: `level-${style}`,
        name: `Level ${style}`,
        style,
        variables: [],
        nodes: {
          events: [levelEnergyEvent(0.3)],
          actions: [setColor('sc1', { source: 'literal', value: 'front' }, layer, colour)],
          logic: [],
        },
        connections: [{ from: 'ev-energy', to: 'sc1' }],
        layout: { nodePositions: {} },
      }
      return new AudioNodeCue('g1', NodeCueCompiler.compileCue<AudioEventNodeUnion>(def, 'audio'))
    }
    const h = createSequencerHarness({ frontCount: 1, backCount: 0 })
    const secondary = levelCue('secondary', 'red', 20)
    const primary = levelCue('primary', 'blue', 0)

    try {
      await secondary.execute(audioCueData(0.5), h.sequencer, h.lightManager)
      h.advanceBy(200)
      await primary.execute(audioCueData(0.5), h.sequencer, h.lightManager)
      h.advanceBy(200)

      expect(h.getLightState(h.frontLightIds[0])).toMatchObject({ red: 255, blue: 0 })
    } finally {
      secondary.stopAndClearEffects()
      primary.stopAndClearEffects()
      h.cleanup()
    }
  })

  it('takes a secondary level effect off when the cue is replaced', async () => {
    // A replaced secondary is stopped through plain onStop. Its level effect is keyed by group, cue
    // and event id, so no later cue ever reuses the key: leaving it on the sequencer here stranded
    // it lit for the rest of the session with nothing holding a reference to it.
    const def: AudioLightingNodeCueDefinition = {
      kind: 'lighting',
      id: 'level-secondary',
      cueTypeId: 'level-secondary',
      name: 'Level secondary',
      style: 'secondary',
      variables: [],
      nodes: {
        events: [levelEnergyEvent(0.3)],
        actions: [setColor('sc1', { source: 'literal', value: 'front' }, 20)],
        logic: [],
      },
      connections: [{ from: 'ev-energy', to: 'sc1' }],
      layout: { nodePositions: {} },
    } as unknown as AudioLightingNodeCueDefinition

    const compiled = NodeCueCompiler.compileCue<AudioEventNodeUnion>(def, 'audio')
    const cue = new AudioNodeCue('g1', compiled)

    await cue.execute(audioCueData(0.5), sequencer, lightManager)
    const effectKey = (sequencer.addEffect as jest.Mock).mock.calls[0][0] as string
    ;(sequencer.removeEffect as jest.Mock).mockClear()

    cue.onStopEveryRig()
    expect(sequencer.removeEffect).toHaveBeenCalledWith(effectKey, 20)
  })

  it('reads a cue-group variable the cue declares before any node writes it', async () => {
    const def: AudioLightingNodeCueDefinition = {
      kind: 'lighting',
      id: 'level-group-var',
      cueTypeId: 'level-group-var',
      name: 'Level group var',
      style: 'primary',
      variables: [{ name: 'gate', type: 'number', scope: 'cue-group', initialValue: 1 }],
      nodes: {
        events: [levelEnergyEvent(0.3)],
        actions: [setColor('sc1', { source: 'literal', value: 'front' })],
        logic: [
          {
            id: 'cond-gate',
            type: 'logic',
            logicType: 'conditional',
            comparator: '>=',
            left: { source: 'variable', name: 'gate' },
            right: { source: 'literal', value: 1 },
          },
        ],
      },
      connections: [
        { from: 'ev-energy', to: 'cond-gate' },
        { from: 'cond-gate', to: 'sc1', fromPort: 'true' },
      ],
      layout: { nodePositions: {} },
    }
    const h = createSequencerHarness({ frontCount: 2, backCount: 0 })
    const cue = new AudioNodeCue(
      'g1',
      NodeCueCompiler.compileCue<AudioEventNodeUnion>(def, 'audio'),
    )

    try {
      await cue.execute(audioCueData(0.8), h.sequencer, h.lightManager)
      h.advanceBy(20)

      expect(h.getLightState(h.frontLightIds[0])?.red ?? 0).toBeGreaterThan(0)
    } finally {
      cue.stopAndClearEffects()
      h.cleanup()
    }
  })

  it('draws the colour a variable holds', async () => {
    const action = setColor('sc1', { source: 'literal', value: 'front' })
    const def: AudioLightingNodeCueDefinition = {
      kind: 'lighting',
      id: 'level-var-colour',
      cueTypeId: 'level-var-colour',
      name: 'Level var colour',
      style: 'primary',
      variables: [{ name: 'shade', type: 'color', scope: 'cue', initialValue: 'green' }],
      nodes: {
        events: [levelEnergyEvent(0.3)],
        actions: [
          {
            ...action,
            color: { ...action.color, name: { source: 'variable', name: 'shade' } },
          } as ActionNode,
        ],
        logic: [],
      },
      connections: [{ from: 'ev-energy', to: 'sc1' }],
      layout: { nodePositions: {} },
    }
    const h = createSequencerHarness({ frontCount: 2, backCount: 0 })
    const cue = new AudioNodeCue(
      'g1',
      NodeCueCompiler.compileCue<AudioEventNodeUnion>(def, 'audio'),
    )

    try {
      await cue.execute(audioCueData(0.8), h.sequencer, h.lightManager)
      for (let t = 0; t < 300; t += 10) h.advanceBy(10)

      const state = h.getLightState(h.frontLightIds[0])
      expect(state?.green ?? 0).toBeGreaterThan(0)
      expect(state?.blue ?? 0).toBe(0)
    } finally {
      cue.stopAndClearEffects()
      h.cleanup()
    }
  })

  it('submits on the layer and with the duration variables hold', async () => {
    const action = setColor('sc1', { source: 'literal', value: 'front' })
    const def: AudioLightingNodeCueDefinition = {
      kind: 'lighting',
      id: 'level-var-layer',
      cueTypeId: 'level-var-layer',
      name: 'Level var layer',
      style: 'secondary',
      variables: [
        { name: 'onLayer', type: 'number', scope: 'cue', initialValue: 30 },
        { name: 'fade', type: 'number', scope: 'cue', initialValue: 750 },
      ],
      nodes: {
        events: [levelEnergyEvent(0.3)],
        actions: [
          {
            ...action,
            layer: { source: 'variable', name: 'onLayer' },
            timing: { ...action.timing, duration: { source: 'variable', name: 'fade' } },
          } as ActionNode,
        ],
        logic: [],
      },
      connections: [{ from: 'ev-energy', to: 'sc1' }],
      layout: { nodePositions: {} },
    }
    const cue = new AudioNodeCue(
      'g1',
      NodeCueCompiler.compileCue<AudioEventNodeUnion>(def, 'audio'),
    )

    await cue.execute(audioCueData(0.8), sequencer, lightManager)

    const effect = (sequencer.addEffect as jest.Mock).mock.calls[0][1] as Effect
    expect(effect.transitions.map((t) => [t.layer, t.transform.duration])).toEqual(
      effect.transitions.map(() => [30, 750]),
    )
    expect(effect.transitions.length).toBeGreaterThan(0)
  })

  it('sizes a flash from the pacing of the rig it runs on', async () => {
    const action = setColor('sc1', { source: 'literal', value: 'front' })
    const def: AudioLightingNodeCueDefinition = {
      kind: 'lighting',
      id: 'level-flash-size',
      cueTypeId: 'level-flash-size',
      name: 'Level flash size',
      style: 'secondary',
      variables: [{ name: 'flash', type: 'number', scope: 'cue', initialValue: 0 }],
      nodes: {
        events: [levelEnergyEvent(0.3)],
        actions: [
          {
            ...action,
            timing: { ...action.timing, duration: { source: 'variable', name: 'flash' } },
          } as ActionNode,
        ],
        logic: [
          {
            id: 'cd-flash',
            type: 'logic',
            logicType: 'config-data',
            dataProperty: 'shortest-flash-ms',
            assignTo: 'flash',
          } as LogicNode,
        ],
      },
      connections: [
        { from: 'ev-energy', to: 'cd-flash' },
        { from: 'cd-flash', to: 'sc1' },
      ],
      layout: { nodePositions: {} },
    }
    const frameMs = 25
    const outputRateHz = 20
    const rig = fakeLightingController({
      getFrameIntervalMs: () => frameMs,
      getOutputRateHz: () => outputRateHz,
    })
    const cue = new AudioNodeCue(
      'g1',
      NodeCueCompiler.compileCue<AudioEventNodeUnion>(def, 'audio'),
    )

    await cue.execute(audioCueData(0.8), rig, lightManager)

    const expected = shortestShownMs(frameMs, outputRateHz)
    expect(expected).not.toBe(shortestShownMs(CLOCK_RATE_MS_DEFAULT, 0))
    const [, effect] = rig.addEffect.mock.calls[0]!
    expect(effect.transitions.length).toBeGreaterThan(0)
    expect(effect.transitions.map((t) => t.transform.duration)).toEqual(
      effect.transitions.map(() => expected),
    )
  })

  it.each([
    ['on layer 0', 0],
    ['with no layer', undefined],
  ] as const)('goes dark when the level drops and when the look ends, %s', async (_, layer) => {
    const action = setColor('sc1', { source: 'literal', value: 'front' })
    const def: AudioLightingNodeCueDefinition = {
      kind: 'lighting',
      id: 'level-base',
      cueTypeId: 'level-base',
      name: 'Level base',
      style: 'primary',
      variables: [],
      nodes: {
        events: [levelEnergyEvent(0.3)],
        actions: [layer === undefined ? { ...action, layer: undefined } : action],
        logic: [],
      },
      connections: [{ from: 'ev-energy', to: 'sc1' }],
      layout: { nodePositions: {} },
    }
    const h = createSequencerHarness({ frontCount: 2, backCount: 0 })
    const cue = new AudioNodeCue(
      'g1',
      NodeCueCompiler.compileCue<AudioEventNodeUnion>(def, 'audio'),
    )
    const red = (): number => h.getLightState(h.frontLightIds[0])?.red ?? 0
    const advance = (ms: number): void => {
      for (let t = 0; t < ms; t += 10) h.advanceBy(10)
    }

    try {
      await cue.execute(audioCueData(0.8), h.sequencer, h.lightManager)
      advance(50)
      await cue.execute(audioCueData(0.8), h.sequencer, h.lightManager)
      advance(50)
      expect(red()).toBeGreaterThan(0)

      await cue.execute(audioCueData(0), h.sequencer, h.lightManager)
      advance(300)
      expect(red()).toBe(0)

      await cue.execute(audioCueData(0.8), h.sequencer, h.lightManager)
      advance(50)
      expect(red()).toBeGreaterThan(0)
      cue.stopAndClearEffects()
      advance(300)
      expect(red()).toBe(0)
    } finally {
      cue.stopAndClearEffects()
      h.cleanup()
    }
  })

  it.each([
    ['a steady level', (): number => 0.8],
    ['a level rising every frame', (frame: number): number => 0.4 + frame * 0.05],
  ] as const)('builds a 100 ms fade across 20 ms frames at %s', async (_, energyAt) => {
    const def: AudioLightingNodeCueDefinition = {
      kind: 'lighting',
      id: 'level-fade',
      cueTypeId: 'level-fade',
      name: 'Level fade',
      style: 'secondary',
      variables: [],
      nodes: {
        events: [levelEnergyEvent(0.3)],
        actions: [setColor('sc1', { source: 'literal', value: 'front' }, 1)],
        logic: [],
      },
      connections: [{ from: 'ev-energy', to: 'sc1' }],
      layout: { nodePositions: {} },
    }
    const h = createSequencerHarness({ frontCount: 2, backCount: 0 })
    const cue = new AudioNodeCue(
      'g1',
      NodeCueCompiler.compileCue<AudioEventNodeUnion>(def, 'audio'),
    )

    try {
      const reds: number[] = []
      for (let frame = 0; frame < 12; frame++) {
        await cue.execute(audioCueData(energyAt(frame)), h.sequencer, h.lightManager)
        h.advanceBy(10)
        h.advanceBy(10)
        reds.push(h.getLightState(h.frontLightIds[0])?.red ?? 0)
      }

      expect(reds[6]).toBe(255)
      expect(reds.every((red, index) => index === 0 || red >= reds[index - 1])).toBe(true)
    } finally {
      cue.stopAndClearEffects()
      h.cleanup()
    }
  })
})
