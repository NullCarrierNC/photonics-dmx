/**
 * ActionEffectFactory tests: buildEffect (set-color, blackout, invalid), resolveLights.
 */
import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import {
  ActionEffectFactory,
  resolvePositionToAbsolutePercent,
} from '../../../../cues/node/compiler/ActionEffectFactory'
import {
  ConfigStrobeType,
  DEFAULT_MOVING_HEAD_FIXTURE_CONFIG,
  type LocationGroup,
} from '../../../../types'
import type {
  ActionNode,
  ActionTimingConfig,
  NodeActionTarget,
  NodeColorSetting,
  ValueSource,
} from '../../../../cues/types/nodeCueTypes'
import { createDefaultActionTiming } from '../../../../cues/types/nodeCueTypes'
import { DmxLightManager } from '../../../../controllers/DmxLightManager'
import { resetLogConfiguration, setLogSink, type LogEntry } from '../../../../../shared/logger'
import { UnknownValueWarnings } from '../../../../cues/node/runtime/valueResolver'
import type { VariableValue } from '../../../../cues/node/runtime/executionTypes'
import {
  rgbLight,
  createMockLightingConfig,
  createMockTrackedLight,
} from '../../../helpers/testFixtures'

const unknownValues = new UnknownValueWarnings('test', true)

describe('ActionEffectFactory', () => {
  let lightManager: DmxLightManager
  const lights = [
    createMockTrackedLight({ id: 'l1', position: 0 }),
    createMockTrackedLight({ id: 'l2', position: 1 }),
  ]

  beforeEach(() => {
    lightManager = new DmxLightManager(createMockLightingConfig())
  })

  it('set-color action produces expected Effect with transitions', () => {
    const action: ActionNode = {
      id: 'a1',
      type: 'action',
      effectType: 'set-color',
      target: {
        groups: { source: 'literal', value: 'front' },
        filter: { source: 'literal', value: 'all' },
      },
      color: {
        name: { source: 'literal', value: 'red' },
        brightness: { source: 'literal', value: 'medium' },
        blendMode: { source: 'literal', value: 'replace' },
      },
      timing: createDefaultActionTiming(),
    }
    const effect = ActionEffectFactory.buildEffect({
      action,
      lights,
      resolvedTiming: {
        waitForCondition: 'none',
        waitForTime: 0,
        duration: 200,
        waitUntilCondition: 'none',
        waitUntilTime: 0,
      },
      resolvedLayer: 0,
    })
    expect(effect).not.toBeNull()
    expect(effect!.transitions.length).toBeGreaterThan(0)
  })

  it('blackout action returns null', () => {
    const action: ActionNode = {
      id: 'a1',
      type: 'action',
      effectType: 'blackout',
      target: {
        groups: { source: 'literal', value: 'front' },
        filter: { source: 'literal', value: 'all' },
      },
      color: {
        name: { source: 'literal', value: 'black' },
        brightness: { source: 'literal', value: 'low' },
        blendMode: { source: 'literal', value: 'replace' },
      },
      timing: createDefaultActionTiming(),
    }
    const effect = ActionEffectFactory.buildEffect({ action, lights })
    expect(effect).toBeNull()
  })

  it('invalid action type returns null', () => {
    const action = {
      id: 'a1',
      type: 'action',
      effectType: 'invalid-type',
      target: {
        groups: { source: 'literal', value: 'front' },
        filter: { source: 'literal', value: 'all' },
      },
      color: {
        name: { source: 'literal', value: 'blue' },
        brightness: { source: 'literal', value: 'medium' },
        blendMode: { source: 'literal', value: 'replace' },
      },
      timing: createDefaultActionTiming(),
    } as unknown as ActionNode
    const effect = ActionEffectFactory.buildEffect({ action, lights })
    expect(effect).toBeNull()
  })

  it('coerces delay + waitUntilTime 0 to none + 0 in built transition', () => {
    const action: ActionNode = {
      id: 'a1',
      type: 'action',
      effectType: 'set-color',
      target: {
        groups: { source: 'literal', value: 'front' },
        filter: { source: 'literal', value: 'all' },
      },
      color: {
        name: { source: 'literal', value: 'blue' },
        brightness: { source: 'literal', value: 'medium' },
        blendMode: { source: 'literal', value: 'replace' },
      },
      timing: createDefaultActionTiming(),
    }
    const effect = ActionEffectFactory.buildEffect({
      action,
      lights,
      resolvedTiming: {
        waitForCondition: 'none',
        waitForTime: 0,
        duration: 200,
        waitUntilCondition: 'delay',
        waitUntilTime: 0,
      },
      resolvedLayer: 0,
    })
    expect(effect).not.toBeNull()
    expect(effect!.transitions.length).toBe(1)
    expect(effect!.transitions[0].waitUntilCondition).toBe('none')
    expect(effect!.transitions[0].waitUntilTime).toBe(0)
  })

  it('reads literal wait conditions off an action it was given unresolved', () => {
    const action: ActionNode = {
      id: 'a1',
      type: 'action',
      effectType: 'set-color',
      target: {
        groups: { source: 'literal', value: 'front' },
        filter: { source: 'literal', value: 'all' },
      },
      color: {
        name: { source: 'literal', value: 'red' },
        brightness: { source: 'literal', value: 'high' },
        blendMode: { source: 'literal', value: 'replace' },
      },
      timing: {
        waitForCondition: { source: 'literal', value: 'none' },
        waitForTime: { source: 'literal', value: 0 },
        duration: { source: 'literal', value: 100 },
        waitUntilCondition: { source: 'literal', value: 'none' },
        waitUntilTime: { source: 'literal', value: 0 },
      },
    }

    const transition = ActionEffectFactory.buildEffect({ action, lights })!.transitions[0]

    expect(transition.waitForCondition).toBe('none')
    expect(transition.waitUntilCondition).toBe('none')
  })

  it('buildEffect returns null when lights array is empty', () => {
    const action: ActionNode = {
      id: 'a1',
      type: 'action',
      effectType: 'set-color',
      target: {
        groups: { source: 'literal', value: 'front' },
        filter: { source: 'literal', value: 'all' },
      },
      color: {
        name: { source: 'literal', value: 'blue' },
        brightness: { source: 'literal', value: 'medium' },
        blendMode: { source: 'literal', value: 'replace' },
      },
      timing: createDefaultActionTiming(),
    }
    const effect = ActionEffectFactory.buildEffect({ action, lights: [] })
    expect(effect).toBeNull()
  })

  it('floors a silent-frame intensityScale of 0 to a faint glow, not full black', () => {
    // intensityScale carries the audio-reactive level; a silent frame (0) keeps a faint floor so
    // the rig does not fully extinguish between beats.
    const action: ActionNode = {
      id: 'a1',
      type: 'action',
      effectType: 'set-color',
      target: {
        groups: { source: 'literal', value: 'front' },
        filter: { source: 'literal', value: 'all' },
      },
      color: {
        name: { source: 'literal', value: 'red' },
        brightness: { source: 'literal', value: 'high' },
        blendMode: { source: 'literal', value: 'replace' },
      },
      timing: createDefaultActionTiming(),
    }
    const full = ActionEffectFactory.buildEffect({ action, lights, intensityScale: 1 })
    const silent = ActionEffectFactory.buildEffect({ action, lights, intensityScale: 0 })
    const fullIntensity = full!.transitions[0].transform.color.intensity
    const silentIntensity = silent!.transitions[0].transform.color.intensity
    expect(silentIntensity).toBeGreaterThan(0)
    expect(silentIntensity).toBeLessThan(fullIntensity)
  })

  it('falls back to a finite intensity when intensityScale is NaN', () => {
    const action: ActionNode = {
      id: 'a1',
      type: 'action',
      effectType: 'set-color',
      target: {
        groups: { source: 'literal', value: 'front' },
        filter: { source: 'literal', value: 'all' },
      },
      color: {
        name: { source: 'literal', value: 'red' },
        brightness: { source: 'literal', value: 'high' },
        blendMode: { source: 'literal', value: 'replace' },
      },
      timing: createDefaultActionTiming(),
    }
    const effect = ActionEffectFactory.buildEffect({ action, lights, intensityScale: NaN })
    expect(effect).not.toBeNull()
    expect(Number.isFinite(effect!.transitions[0].transform.color.intensity)).toBe(true)
  })

  it('resolves a non-numeric count literal to undefined, never NaN', () => {
    const timing = createDefaultActionTiming()
    ;(timing as unknown as { waitForConditionCount: unknown }).waitForConditionCount = {
      source: 'literal',
      value: 'not-a-number',
    }
    const action: ActionNode = {
      id: 'a1',
      type: 'action',
      effectType: 'set-color',
      target: {
        groups: { source: 'literal', value: 'front' },
        filter: { source: 'literal', value: 'all' },
      },
      color: {
        name: { source: 'literal', value: 'blue' },
        brightness: { source: 'literal', value: 'medium' },
        blendMode: { source: 'literal', value: 'replace' },
      },
      timing,
    }
    // No resolvedTiming, so buildEffect runs resolveTiming internally.
    const effect = ActionEffectFactory.buildEffect({ action, lights })
    expect(effect).not.toBeNull()
    expect(effect!.transitions[0].waitForConditionCount).toBeUndefined()
  })

  it('resolveLights maps target groups to TrackedLight array', () => {
    const target: NodeActionTarget = {
      groups: { source: 'literal', value: 'front' },
      filter: { source: 'literal', value: 'all' },
    }
    const result = ActionEffectFactory.resolveLights(lightManager, target, unknownValues)
    expect(Array.isArray(result)).toBe(true)
    expect(result.length).toBeGreaterThanOrEqual(0)
  })

  it('resolveLights uses light-array variable when variableResolver provides one', () => {
    const customLights = [createMockTrackedLight({ id: 'v1', position: 0 })]
    const target: NodeActionTarget = {
      groups: { source: 'variable', name: 'myLights' },
      filter: { source: 'literal', value: 'all' },
    }
    const variableResolver = jest.fn((name: string) =>
      name === 'myLights' ? { type: 'light-array' as const, value: customLights } : undefined,
    )
    const result = ActionEffectFactory.resolveLights(
      lightManager,
      target,
      unknownValues,
      variableResolver,
    )
    expect(result).toEqual(customLights)
    expect(variableResolver).toHaveBeenCalledWith('myLights')
  })

  describe('a filter on a light-array variable', () => {
    // Rig positions out of array order, so a place-in-array pick differs from a position pick.
    const heldLights = [
      createMockTrackedLight({ id: 'a', position: 3 }),
      createMockTrackedLight({ id: 'b', position: 1 }),
      createMockTrackedLight({ id: 'c', position: 4 }),
      createMockTrackedLight({ id: 'd', position: 2 }),
      createMockTrackedLight({ id: 'e', position: 5 }),
    ]
    const resolveWith = (filter: ValueSource, vars: Record<string, VariableValue> = {}): string[] =>
      ActionEffectFactory.resolveLights(
        lightManager,
        { groups: { source: 'variable', name: 'held' }, filter },
        unknownValues,
        (name) => (name === 'held' ? { type: 'light-array', value: heldLights } : vars[name]),
      ).map((light) => light.id)

    it.each([
      ['all', ['a', 'b', 'c', 'd', 'e']],
      ['even', ['b', 'd']],
      ['odd', ['a', 'c', 'e']],
      ['half-1', ['a', 'b']],
      ['half-2', ['d', 'e']],
      ['linear', ['a', 'b', 'c', 'd', 'e']],
      ['inverse-linear', ['e', 'd', 'c', 'b', 'a']],
    ])('%s picks by place in the array', (filter, expected) => {
      expect(resolveWith({ source: 'literal', value: filter })).toEqual(expected)
    })

    it('reads a filter held in a variable', () => {
      const vars: Record<string, VariableValue> = { pick: { type: 'string', value: 'even' } }
      expect(resolveWith({ source: 'variable', name: 'pick' }, vars)).toEqual(['b', 'd'])
    })
  })
})

describe('resolvePositionToAbsolutePercent', () => {
  const base = { ...DEFAULT_MOVING_HEAD_FIXTURE_CONFIG, panHome: 50 }

  it('direction mode: panDirectionCW false negates bearing offset relative to CW', () => {
    const cw = resolvePositionToAbsolutePercent(
      { mode: 'direction', bearingDeg: 90, angleFromVerticalDeg: 0 },
      { ...base, panDirectionCW: true },
    )
    const ccw = resolvePositionToAbsolutePercent(
      { mode: 'direction', bearingDeg: 90, angleFromVerticalDeg: 0 },
      { ...base, panDirectionCW: false },
    )
    const offset = (90 / base.panRangeDeg) * 100
    expect(cw.pan).toBeCloseTo(50 + offset, 5)
    expect(ccw.pan).toBeCloseTo(50 - offset, 5)
  })

  it('offset mode: panDirectionCW false negates pan offset degrees', () => {
    const cw = resolvePositionToAbsolutePercent(
      { mode: 'offset', panOffsetDeg: 45, tiltOffsetDeg: 0 },
      { ...base, panDirectionCW: true },
    )
    const ccw = resolvePositionToAbsolutePercent(
      { mode: 'offset', panOffsetDeg: 45, tiltOffsetDeg: 0 },
      { ...base, panDirectionCW: false },
    )
    const d = (45 / base.panRangeDeg) * 100
    expect(cw.pan).toBeCloseTo(50 + d, 5)
    expect(ccw.pan).toBeCloseTo(50 - d, 5)
  })

  it('direction mode: bearing 0 picks pan alias closest to home when stage-zero has multiple motor equivalents', () => {
    const cfg = { ...base, panHome: 30, panStageDeg: 360, panRangeDeg: 540 }
    const result = resolvePositionToAbsolutePercent(
      { mode: 'direction', bearingDeg: 0, angleFromVerticalDeg: 0 },
      cfg,
    )
    // Same beam as panStageDeg (360° motor); 0° alias is closer to home at 162° than 360°.
    expect(result.pan).toBeCloseTo(0, 5)
  })

  it('direction mode anchors tilt to tiltStageDeg, not tiltHome', () => {
    const cfg = { ...base, tiltHome: 30, tiltStageDeg: 120, tiltRangeDeg: 180 }
    const tiltStageZeroPct = (120 / 180) * 100
    const result = resolvePositionToAbsolutePercent(
      { mode: 'direction', bearingDeg: 0, angleFromVerticalDeg: 0 },
      cfg,
    )
    expect(result.tilt).toBeCloseTo(tiltStageZeroPct, 5)
  })

  it('offset mode still anchors to panHome (not panStageDeg)', () => {
    const cfg = { ...base, panHome: 30, panStageDeg: 360, panRangeDeg: 540 }
    const result = resolvePositionToAbsolutePercent(
      { mode: 'offset', panOffsetDeg: 0, tiltOffsetDeg: 0 },
      cfg,
    )
    expect(result.pan).toBeCloseTo(30, 5)
  })

  it('offset mode: panHome 0 uses 360° alias instead of negative percent when offset goes negative', () => {
    const cfg = {
      ...base,
      panHome: 0,
      panRangeDeg: 540,
      panDirectionCW: false,
      panStageDeg: 0,
    }
    const result = resolvePositionToAbsolutePercent(
      { mode: 'offset', panOffsetDeg: 60, tiltOffsetDeg: 0 },
      cfg,
    )
    expect(result.pan).toBeCloseTo((300 / 540) * 100, 4)
  })

  it('direction mode: 540° fixture with home on second revolution does not pick far pan alias for bearing 0', () => {
    const panMotorDeg450Pct = (450 / 540) * 100
    const cfg = {
      ...base,
      panHome: panMotorDeg450Pct,
      panStageDeg: 90,
      panRangeDeg: 540,
      panDirectionCW: true,
    }
    const result = resolvePositionToAbsolutePercent(
      { mode: 'direction', bearingDeg: 0, angleFromVerticalDeg: 0 },
      cfg,
    )
    expect(result.pan).toBeCloseTo(panMotorDeg450Pct, 5)
    expect(result.pan).not.toBeCloseTo((90 / 540) * 100, 2)
  })

  it('direction mode: invertPan=true with panDirectionCW=true behaves like panDirectionCW=false (logicalPanDir XOR)', () => {
    // logicalPanDir XOR: CW=true + invert=true → -1, same as CW=false + invert=false → -1
    const withInvert = resolvePositionToAbsolutePercent(
      { mode: 'direction', bearingDeg: 90, angleFromVerticalDeg: 0 },
      { ...base, panDirectionCW: true, invertPan: true },
    )
    const withCCW = resolvePositionToAbsolutePercent(
      { mode: 'direction', bearingDeg: 90, angleFromVerticalDeg: 0 },
      { ...base, panDirectionCW: false, invertPan: false },
    )
    expect(withInvert.pan).toBeCloseTo(withCCW.pan!, 5)
  })

  it('offset mode: invertPan=true flips effective pan direction', () => {
    const withInvert = resolvePositionToAbsolutePercent(
      { mode: 'offset', panOffsetDeg: 45, tiltOffsetDeg: 0 },
      { ...base, panDirectionCW: true, invertPan: true },
    )
    const withoutInvert = resolvePositionToAbsolutePercent(
      { mode: 'offset', panOffsetDeg: 45, tiltOffsetDeg: 0 },
      { ...base, panDirectionCW: true, invertPan: false },
    )
    // Inverted pan should move in the opposite direction
    const center = base.panHome
    expect(withInvert.pan! - center).toBeCloseTo(-(withoutInvert.pan! - center), 5)
  })

  it('direction mode: invertPan=true + panDirectionCW=false behaves like panDirectionCW=true (double negation)', () => {
    // logicalPanDir XOR: CW=false + invert=true → 1, same as CW=true + invert=false → 1
    const doubleNeg = resolvePositionToAbsolutePercent(
      { mode: 'direction', bearingDeg: 90, angleFromVerticalDeg: 0 },
      { ...base, panDirectionCW: false, invertPan: true },
    )
    const cwNormal = resolvePositionToAbsolutePercent(
      { mode: 'direction', bearingDeg: 90, angleFromVerticalDeg: 0 },
      { ...base, panDirectionCW: true, invertPan: false },
    )
    expect(doubleNeg.pan).toBeCloseTo(cwNormal.pan!, 5)
  })

  it('offset mode: invertTilt with mid-stage reference keeps zero offset anchored at tiltHome', () => {
    const cfg = { ...base, invertTilt: true, tiltHome: 25, tiltStageDeg: 90, tiltRangeDeg: 180 }
    const result = resolvePositionToAbsolutePercent(
      { mode: 'offset', panOffsetDeg: 0, tiltOffsetDeg: 0 },
      cfg,
    )
    expect(result.tilt).toBeCloseTo(25, 5)
  })

  it('direction mode: invertTilt keeps tilt anchored to calibrated stage vertical', () => {
    const cfg = { ...base, invertTilt: true, tiltHome: 25, tiltStageDeg: 90, tiltRangeDeg: 180 }
    const result = resolvePositionToAbsolutePercent(
      { mode: 'direction', bearingDeg: 180, angleFromVerticalDeg: 20 },
      cfg,
    )
    expect(result.tilt).toBeCloseTo(50 + (20 / 180) * 100, 5)
  })

  it('direction mode: bearingIsFlipped maps DS to same pan as unflipped US (180° -> 0°)', () => {
    const down = resolvePositionToAbsolutePercent(
      { mode: 'direction', bearingDeg: 180, angleFromVerticalDeg: 0 },
      base,
    )
    const flipped = resolvePositionToAbsolutePercent(
      { mode: 'direction', bearingDeg: 180, angleFromVerticalDeg: 0 },
      base,
      true,
    )
    const up = resolvePositionToAbsolutePercent(
      { mode: 'direction', bearingDeg: 0, angleFromVerticalDeg: 0 },
      base,
    )
    expect(flipped.pan).toBeCloseTo(up.pan!, 5)
    expect(flipped.tilt).toBeCloseTo(up.tilt!, 5)
    expect(flipped.pan).not.toBeCloseTo(down.pan!, 3)
  })

  it('direction mode: bearingIsFlipped leaves stage-right (90°) unchanged', () => {
    const sr = resolvePositionToAbsolutePercent(
      { mode: 'direction', bearingDeg: 90, angleFromVerticalDeg: 0 },
      base,
    )
    const srFlipped = resolvePositionToAbsolutePercent(
      { mode: 'direction', bearingDeg: 90, angleFromVerticalDeg: 0 },
      base,
      true,
    )
    expect(srFlipped.pan).toBeCloseTo(sr.pan!, 5)
    expect(srFlipped.tilt).toBeCloseTo(sr.tilt!, 5)
  })

  it('offset mode: bearingIsFlipped does not change pan/tilt', () => {
    const o = resolvePositionToAbsolutePercent(
      { mode: 'offset', panOffsetDeg: 30, tiltOffsetDeg: 10 },
      base,
    )
    const of = resolvePositionToAbsolutePercent(
      { mode: 'offset', panOffsetDeg: 30, tiltOffsetDeg: 10 },
      base,
      true,
    )
    expect(of.pan).toBeCloseTo(o.pan!, 5)
    expect(of.tilt).toBeCloseTo(o.tilt!, 5)
  })
})

describe('ActionEffectFactory resolving an authored action', () => {
  const lights = [createMockTrackedLight({ id: 'l1', position: 0 })]
  const literal = (value: string | number): ValueSource => ({ source: 'literal', value })
  const variable = (name: string): ValueSource => ({ source: 'variable', name })

  const target: NodeActionTarget = { groups: literal('front'), filter: literal('all') }
  const color = (overrides: Partial<NodeColorSetting> = {}): NodeColorSetting => ({
    name: literal('red'),
    brightness: literal('high'),
    blendMode: literal('replace'),
    ...overrides,
  })
  const setColor = (
    colorSetting: NodeColorSetting,
    timing: ActionTimingConfig = createDefaultActionTiming(),
  ): ActionNode => ({
    id: 'a1',
    type: 'action',
    effectType: 'set-color',
    target,
    color: colorSetting,
    timing,
  })
  const firstTransition = (action: ActionNode) =>
    ActionEffectFactory.buildEffect({ action, lights })!.transitions[0]

  it('resolves groups and filter literals, splitting a group list', () => {
    const lightManager = new DmxLightManager(createMockLightingConfig())
    const getLights = jest.spyOn(lightManager, 'getLights')

    ActionEffectFactory.resolveLights(
      lightManager,
      {
        groups: literal('front, back'),
        filter: literal('even'),
      },
      unknownValues,
    )

    expect(getLights).toHaveBeenCalledWith(['front', 'back'], 'even')
  })

  it('reads the group name and the filter from string variables', () => {
    const lightManager = new DmxLightManager(createMockLightingConfig())
    const getLights = jest.spyOn(lightManager, 'getLights')
    const values: Record<string, string> = { groupVar: 'back', filterVar: 'odd' }

    ActionEffectFactory.resolveLights(
      lightManager,
      { groups: variable('groupVar'), filter: variable('filterVar') },
      unknownValues,
      (name) => ({ type: 'string', value: values[name] }),
    )

    expect(getLights).toHaveBeenCalledWith(['back'], 'odd')
  })

  it('keeps the strobe group in a strobe cue', () => {
    const lightManager = new DmxLightManager(createMockLightingConfig())
    const getLights = jest.spyOn(lightManager, 'getLights')

    ActionEffectFactory.resolveLights(
      lightManager,
      { groups: literal('front,strobe'), filter: literal('all') },
      unknownValues,
    )

    expect(getLights).toHaveBeenCalledWith(['front', 'strobe'], 'all')
  })

  it('drops the strobe group from the groups a cue that is not a strobe cue names', () => {
    const lightManager = new DmxLightManager(createMockLightingConfig())
    const getLights = jest.spyOn(lightManager, 'getLights')
    const lookValues = new UnknownValueWarnings('look', false)

    ActionEffectFactory.resolveLights(
      lightManager,
      { groups: literal('front,strobe'), filter: literal('all') },
      lookValues,
    )
    const strobeOnly = ActionEffectFactory.resolveLights(
      lightManager,
      { groups: variable('groupVar'), filter: literal('all') },
      lookValues,
      () => ({ type: 'string', value: 'strobe' }),
    )

    expect(getLights.mock.calls).toEqual([[['front'], 'all']])
    expect(strobeOnly).toEqual([])
  })

  describe('a light-array variable holding the strobe row', () => {
    const rig = (strobeType: ConfigStrobeType): DmxLightManager =>
      new DmxLightManager(
        createMockLightingConfig({
          strobeType,
          frontLights: [
            rgbLight({ id: 'f1', position: 1 }),
            rgbLight({ id: 'f2', position: 2, isStrobeEnabled: true }),
          ],
          strobeLights: [rgbLight({ id: 's1', position: 3, group: 'strobe' })],
        }),
      )
    const resolveHeld = (
      lightManager: DmxLightManager,
      warnings: UnknownValueWarnings,
      heldGroups: LocationGroup[] = ['front', 'strobe'],
    ) =>
      ActionEffectFactory.resolveLights(
        lightManager,
        { groups: variable('handed'), filter: literal('all') },
        warnings,
        () => ({ type: 'light-array', value: lightManager.getLights(heldGroups, 'all') }),
      ).map((light) => light.id)

    it('targets every held light in a strobe cue', () => {
      expect(resolveHeld(rig(ConfigStrobeType.Dedicated), unknownValues)).toEqual([
        'f1',
        'f2',
        's1',
      ])
    })

    it('targets the held lights outside the strobe row in a cue that is not a strobe cue, and warns once', () => {
      const entries: LogEntry[] = []
      setLogSink((entry) => entries.push(entry))
      try {
        const lightManager = rig(ConfigStrobeType.Dedicated)
        const lookValues = new UnknownValueWarnings('look', false)

        expect(resolveHeld(lightManager, lookValues)).toEqual(['f1', 'f2'])
        expect(resolveHeld(lightManager, lookValues)).toEqual(['f1', 'f2'])
        expect(entries.filter((entry) => entry.level === 'warn').map((e) => e.message)).toEqual([
          'Cue look is not a strobe cue, so it lights nothing on the strobe group',
        ])
      } finally {
        resetLogConfiguration()
      }
    })

    it('targets a held front light that strobes in a cue that is not a strobe cue', () => {
      const lightManager = rig(ConfigStrobeType.AllCapable)

      expect(
        resolveHeld(lightManager, new UnknownValueWarnings('look', false), ['strobe']),
      ).toEqual(['f2'])
    })
  })

  it('targets no lights for group and filter variables it cannot read', () => {
    const resolved = ActionEffectFactory.resolveLights(
      new DmxLightManager(createMockLightingConfig()),
      { groups: variable('groupVar'), filter: variable('filterVar') },
      unknownValues,
    )

    expect(resolved).toEqual([])
  })

  it('reads a colour off its literals', () => {
    const red = firstTransition(setColor(color()))
    const blue = firstTransition(setColor(color({ name: literal('blue') })))

    expect(red.transform.color).not.toEqual(blue.transform.color)
    expect(red.transform.color.red).toBeGreaterThan(0)
  })

  it('uses blue at medium, replacing, for colour fields held in variables', () => {
    const fromVariables = firstTransition(
      setColor({
        name: variable('c'),
        brightness: variable('b'),
        blendMode: variable('m'),
      }),
    )
    const defaults = firstTransition(
      setColor({
        name: literal('blue'),
        brightness: literal('medium'),
        blendMode: literal('replace'),
      }),
    )

    expect(fromVariables.transform.color).toEqual(defaults.transform.color)
  })

  it('clamps a literal opacity into 0 to 1', () => {
    const over = firstTransition(setColor(color({ opacity: literal(2) })))
    const one = firstTransition(setColor(color({ opacity: literal(1) })))

    expect(over.transform.color).toEqual(one.transform.color)
  })

  it.each([undefined, 1, 0.5])('draws transparent at opacity 0 for an opacity of %s', (opacity) => {
    const transparent = firstTransition(
      setColor(
        color({
          name: literal('transparent'),
          blendMode: literal('mix'),
          ...(opacity === undefined ? {} : { opacity: literal(opacity) }),
        }),
      ),
    )

    expect(transparent.transform.color).toMatchObject({
      red: 0,
      green: 0,
      blue: 0,
      intensity: 0,
      opacity: 0,
    })
  })

  it('draws black opaque at the default opacity', () => {
    const black = firstTransition(setColor(color({ name: literal('black'), opacity: literal(1) })))

    expect(black.transform.color).toMatchObject({ red: 0, intensity: 0, opacity: 1 })
  })

  it('reads timing literals, and falls back for variables and non-numeric values', () => {
    const literalTiming = firstTransition(
      setColor(color(), {
        ...createDefaultActionTiming(),
        duration: literal(350),
        waitForCondition: literal('beat'),
        easing: literal('linear'),
      }),
    )
    const fallbackTiming = firstTransition(
      setColor(color(), {
        ...createDefaultActionTiming(),
        duration: variable('d'),
        waitForCondition: variable('w'),
        waitForTime: literal('soon'),
        easing: variable('e'),
      }),
    )

    expect(literalTiming.transform.duration).toBe(350)
    expect(literalTiming.waitForCondition).toBe('beat')
    expect(fallbackTiming.transform.duration).toBe(200)
    expect(fallbackTiming.waitForCondition).toBe('none')
    expect(fallbackTiming.waitForTime).toBe(0)
    expect(literalTiming.transform.easing).toBe('linear')
    expect(fallbackTiming.transform.easing).toBe('sinInOut')
  })

  describe('with values outside their lists', () => {
    const rig = () =>
      new DmxLightManager(
        createMockLightingConfig({
          frontLights: [rgbLight({ id: 'f1', position: 0 }), rgbLight({ id: 'f2', position: 1 })],
          backLights: [rgbLight({ id: 'b1', position: 2, group: 'back' })],
        }),
      )
    const ids = (resolved: { id: string }[]) => resolved.map((light) => light.id)
    const stringVariables =
      (values: Record<string, string>) =>
      (name: string): VariableValue => ({ type: 'string', value: values[name] })

    it('targets no lights for a literal group it does not know', () => {
      const resolved = ActionEffectFactory.resolveLights(
        rig(),
        {
          groups: literal('frnt'),
          filter: literal('all'),
        },
        unknownValues,
      )

      expect(ids(resolved)).toEqual([])
    })

    it('keeps the known groups of a list and drops the unknown one', () => {
      const resolved = ActionEffectFactory.resolveLights(
        rig(),
        {
          groups: literal('back, bak'),
          filter: literal('all'),
        },
        unknownValues,
      )

      expect(ids(resolved)).toEqual(['b1'])
    })

    it('targets all of the lights for a literal filter it does not know', () => {
      const resolved = ActionEffectFactory.resolveLights(
        rig(),
        {
          groups: literal('front'),
          filter: literal('evens'),
        },
        unknownValues,
      )

      expect(ids(resolved)).toEqual(['f1', 'f2'])
    })

    it('targets no lights for a group held in a string variable it does not know', () => {
      const resolved = ActionEffectFactory.resolveLights(
        rig(),
        { groups: variable('groupVar'), filter: variable('filterVar') },
        unknownValues,
        stringVariables({ groupVar: 'frnt', filterVar: 'all' }),
      )

      expect(ids(resolved)).toEqual([])
    })

    it('targets all of the lights for a filter held in a string variable it does not know', () => {
      const resolved = ActionEffectFactory.resolveLights(
        rig(),
        { groups: variable('groupVar'), filter: variable('filterVar') },
        unknownValues,
        stringVariables({ groupVar: 'front', filterVar: 'evens' }),
      )

      expect(ids(resolved)).toEqual(['f1', 'f2'])
    })

    it('filters literal groups by a filter held in a string variable', () => {
      const resolved = ActionEffectFactory.resolveLights(
        rig(),
        { groups: literal('front'), filter: variable('filterVar') },
        unknownValues,
        stringVariables({ filterVar: 'odd' }),
      )

      expect(ids(resolved)).toEqual(['f2'])
    })

    it('uses blue at medium, replacing, for colour literals it does not know', () => {
      const unknown = firstTransition(
        setColor({
          name: literal('bleu'),
          brightness: literal('bright'),
          blendMode: literal('multiply'),
        }),
      )
      const defaults = firstTransition(
        setColor({
          name: literal('blue'),
          brightness: literal('medium'),
          blendMode: literal('replace'),
        }),
      )

      expect(unknown.transform.color).toEqual(defaults.transform.color)
    })

    it('waits for nothing on a wait condition literal it does not know', () => {
      const transition = firstTransition(
        setColor(color(), {
          ...createDefaultActionTiming(),
          waitForCondition: literal('beet'),
          waitUntilCondition: literal('dealy'),
        }),
      )

      expect(transition.waitForCondition).toBe('none')
      expect(transition.waitUntilCondition).toBe('none')
    })
  })
})
