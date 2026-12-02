/** @jest-environment jsdom */
import { createElement } from 'react'
import { act, render, renderHook, screen } from '@testing-library/react'
import { describe, expect, it, jest } from '@jest/globals'
import { useCueRegistryPanel } from './useCueRegistryPanel'
import VariableSelect from '../components/node-editors/logic/VariableSelect'
import type { EditorDocument } from '../lib/types'
import type { VariableDefinition } from '../../../../../photonics-dmx/cues/types/nodeCueTypes'

type Args = Parameters<typeof useCueRegistryPanel>[0]

/**
 * A cue document whose selected cue declares `cueVars`. A second cue with `otherLogic` follows it
 * when that logic is given.
 */
const cueDoc = (
  cueVars: Record<string, unknown>[] = [
    { name: 'cvar', type: 'string', scope: 'cue', validValues: ['a'] },
  ],
  otherLogic?: Record<string, unknown>[],
): EditorDocument =>
  ({
    mode: 'cue',
    path: '/cues/file.json',
    file: {
      mode: 'yarg',
      group: {
        id: 'g',
        name: 'Group',
        variables: [{ name: 'gvar', type: 'number', scope: 'cue-group' }],
      },
      cues: [
        {
          id: 'cue-1',
          kind: 'lighting',
          variables: cueVars,
          events: [{ name: 'evt' }],
          effects: [{ effectId: 'fx-1', name: 'Pulse', effectFileId: 'effects-a' }],
          nodes: { logic: [] },
        },
        ...(otherLogic ? [{ id: 'cue-2', kind: 'lighting', nodes: { logic: otherLogic } }] : []),
      ],
    },
  }) as unknown as EditorDocument

const effectDoc = (): EditorDocument =>
  ({
    mode: 'effect',
    path: '/effects/file.json',
    file: { mode: 'yarg', effects: [{ id: 'fx-1' }] },
  }) as unknown as EditorDocument

const setup = (overrides: Partial<Args> = {}) => {
  const updateGroupMeta = jest.fn()
  const updateCueMetadata = jest.fn()
  const updateEffectMetadata = jest.fn()

  const args: Args = {
    editorDoc: cueDoc(),
    selectedCueId: 'cue-1',
    activeMode: 'yarg',
    nodes: [],
    currentEffectDefinition: null,
    loadedEffectDefinitions: new Map(),
    updateGroupMeta,
    updateCueMetadata,
    updateEffectMetadata,
    ...overrides,
  }

  const rendered = renderHook(() => useCueRegistryPanel(args))
  return { rendered, updateGroupMeta, updateCueMetadata, updateEffectMetadata }
}

describe('useCueRegistryPanel', () => {
  it('starts on the variables tab and switches', () => {
    const { rendered } = setup()
    expect(rendered.result.current.registryTab).toBe('variables')

    act(() => rendered.result.current.setRegistryTab('events'))
    expect(rendered.result.current.registryTab).toBe('events')
  })

  describe('derivation in cue mode', () => {
    it('combines group and cue variables with their scopes', () => {
      const { rendered } = setup()

      expect(rendered.result.current.availableVariables).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: 'gvar', scope: 'cue-group' }),
          expect.objectContaining({ name: 'cvar', scope: 'cue', validValues: ['a'] }),
        ]),
      )
    })

    it('carries the scope each cue variable declares', () => {
      const { rendered } = setup({
        editorDoc: cueDoc([
          { name: 'own', type: 'number', scope: 'cue' },
          { name: 'shared', type: 'number', scope: 'cue-group' },
          { name: 'phase', type: 'number', scope: 'cross-group' },
        ]),
      })

      expect(rendered.result.current.availableVariables).toEqual([
        expect.objectContaining({ name: 'gvar', scope: 'cue-group' }),
        expect.objectContaining({ name: 'own', scope: 'cue' }),
        expect.objectContaining({ name: 'shared', scope: 'cue-group' }),
        expect.objectContaining({ name: 'phase', scope: 'cross-group' }),
      ])
    })

    it('shows a cross-group cue variable as cross-group in a variable picker', () => {
      const { rendered } = setup({
        editorDoc: cueDoc([{ name: 'phase', type: 'number', scope: 'cross-group' }]),
      })

      render(
        createElement(VariableSelect, {
          label: 'Variable',
          value: '',
          onChange: jest.fn(),
          variables: rendered.result.current.availableVariables,
        }),
      )

      expect(screen.getByRole('option', { name: /^phase/ })).toHaveTextContent(
        'phase (cross-group)',
      )
    })

    it('lists the cue events and effects, resolving loaded definitions', () => {
      const definition = { id: 'fx-1', name: 'Pulse' }
      const { rendered } = setup({
        loadedEffectDefinitions: new Map([['fx-1', definition]]) as Args['loadedEffectDefinitions'],
      })

      expect(rendered.result.current.availableEvents).toEqual(['evt'])
      expect(rendered.result.current.availableEffects).toEqual([
        { id: 'fx-1', name: 'Pulse', definition },
      ])
    })

    it('leaves an effect without a loaded definition undefined rather than dropping it', () => {
      const { rendered } = setup()
      expect(rendered.result.current.availableEffects).toEqual([
        { id: 'fx-1', name: 'Pulse', definition: undefined },
      ])
    })

    it('derives nothing without a document or selection', () => {
      const { rendered } = setup({ editorDoc: null })
      expect(rendered.result.current.availableVariables).toEqual([])
      expect(rendered.result.current.availableEvents).toEqual([])
      expect(rendered.result.current.availableEffects).toEqual([])
    })
  })

  describe('light array groups', () => {
    const allLights = {
      id: 'all',
      type: 'logic',
      logicType: 'config-data',
      dataProperty: 'all-lights-array',
      assignTo: 'allLights',
    }
    const firstLight = {
      id: 'pick',
      type: 'logic',
      logicType: 'lights-from-index',
      sourceVariable: 'allLights',
      index: { source: 'literal', value: 0 },
      assignTo: 'allLights',
    }
    const onCanvas = (payload: { id: string; logicType: string }) => ({
      id: payload.id,
      type: 'logic',
      position: { x: 0, y: 0 },
      data: { kind: 'logic', label: payload.logicType, payload },
    })

    it('reads the groups a cue variable holds from the logic on the canvas', () => {
      const { rendered } = setup({ nodes: [onCanvas(allLights)] })

      const groups = rendered.result.current.lightArrayGroups({ name: 'allLights', scope: 'cue' })
      expect(groups).toEqual(['front', 'back'])
    })

    it('reads no groups when a write on the canvas holds anything but whole groups', () => {
      const { rendered } = setup({ nodes: [onCanvas(allLights), onCanvas(firstLight)] })

      expect(rendered.result.current.lightArrayGroups({ name: 'allLights', scope: 'cue' })).toBe(
        null,
      )
    })

    it('reads a group variable from the writes in every cue of the file', () => {
      const doc = cueDoc()
      if (doc.mode !== 'cue') throw new Error('expected a cue document')
      const other = { ...doc.file.cues[0], id: 'cue-2', nodes: { logic: [allLights] } }
      const editorDoc = { ...doc, file: { ...doc.file, cues: [...doc.file.cues, other] } }
      const { rendered } = setup({ editorDoc: editorDoc as EditorDocument })

      const groups = rendered.result.current.lightArrayGroups({
        name: 'allLights',
        scope: 'cue-group',
      })
      expect(groups).toEqual(['front', 'back'])
    })

    it('reads a cross-group cue variable, as the pickers list it, from every cue of the file', () => {
      const { rendered } = setup({
        editorDoc: cueDoc(
          [{ name: 'allLights', type: 'light-array', scope: 'cross-group' }],
          [allLights],
        ),
      })

      const listed = rendered.result.current.availableVariables.find((v) => v.name === 'allLights')
      if (!listed) throw new Error('expected the variable in the picker list')
      expect(rendered.result.current.lightArrayGroups(listed)).toEqual(['front', 'back'])
    })
  })

  describe('derivation in effect mode', () => {
    it('treats the effect variables as cue-scoped and exposes no events or effects', () => {
      const { rendered } = setup({
        editorDoc: effectDoc(),
        currentEffectDefinition: {
          id: 'fx-1',
          variables: [{ name: 'evar', type: 'number' }],
          nodes: { logic: [] },
        } as unknown as Args['currentEffectDefinition'],
      })

      expect(rendered.result.current.availableVariables).toEqual([
        expect.objectContaining({ name: 'evar', scope: 'cue' }),
      ])
      expect(rendered.result.current.availableEvents).toEqual([])
      expect(rendered.result.current.availableEffects).toEqual([])
    })
  })

  describe('mutations', () => {
    it('writes group and cue variables separately in cue mode', () => {
      const { rendered, updateGroupMeta, updateCueMetadata } = setup()
      const groupVars = [
        { name: 'gvar', type: 'number', scope: 'cue-group', initialValue: 0 },
      ] as VariableDefinition[]
      const cueVars = [
        { name: 'cvar', type: 'string', scope: 'cue', initialValue: '' },
      ] as VariableDefinition[]

      act(() => rendered.result.current.handleVariablesChange(groupVars, cueVars))

      expect(updateGroupMeta).toHaveBeenCalledWith({ variables: groupVars })
      expect(updateCueMetadata).toHaveBeenCalledWith({ variables: cueVars })
    })

    it('writes only effect variables in effect mode', () => {
      const { rendered, updateGroupMeta, updateEffectMetadata } = setup({ editorDoc: effectDoc() })
      const cueVars = [
        { name: 'evar', type: 'number', scope: 'cue', initialValue: 0 },
      ] as VariableDefinition[]

      act(() => rendered.result.current.handleVariablesChange([], cueVars))

      expect(updateGroupMeta).not.toHaveBeenCalled()
      expect(updateEffectMetadata).toHaveBeenCalledWith({ variables: cueVars })
    })

    it('syncs valid values onto the matching variable in its scope', () => {
      const { rendered, updateGroupMeta, updateCueMetadata } = setup()

      act(() => rendered.result.current.handleSyncVariableValidValues('gvar', 'cue-group', ['x']))
      expect(updateGroupMeta).toHaveBeenCalledWith({
        variables: [expect.objectContaining({ name: 'gvar', validValues: ['x'] })],
      })

      act(() => rendered.result.current.handleSyncVariableValidValues('cvar', 'cue', ['y']))
      expect(updateCueMetadata).toHaveBeenCalledWith({
        variables: [expect.objectContaining({ name: 'cvar', validValues: ['y'] })],
      })
    })

    it.each(['cue-group', 'cross-group'] as const)(
      'syncs valid values onto a cue variable declared %s in the cue that declares it',
      (scope) => {
        const { rendered, updateGroupMeta, updateCueMetadata } = setup({
          editorDoc: cueDoc([{ name: 'part', type: 'string', scope }]),
        })

        act(() => rendered.result.current.handleSyncVariableValidValues('part', scope, ['x']))

        expect(updateGroupMeta).not.toHaveBeenCalled()
        expect(updateCueMetadata).toHaveBeenCalledWith({
          variables: [expect.objectContaining({ name: 'part', validValues: ['x'] })],
        })
      },
    )

    it('writes events and effects onto the cue', () => {
      const { rendered, updateCueMetadata } = setup()
      const events = [{ name: 'evt2' }] as Parameters<
        typeof rendered.result.current.handleEventsChange
      >[0]
      const effects = [{ effectId: 'fx-2', name: 'Sweep' }] as Parameters<
        typeof rendered.result.current.handleEffectsChange
      >[0]

      act(() => rendered.result.current.handleEventsChange(events))
      act(() => rendered.result.current.handleEffectsChange(effects))

      expect(updateCueMetadata).toHaveBeenCalledWith({ events })
      expect(updateCueMetadata).toHaveBeenCalledWith({ effects })
    })

    it('ignores mutations without a document', () => {
      const { rendered, updateCueMetadata, updateGroupMeta } = setup({ editorDoc: null })

      act(() => rendered.result.current.handleVariablesChange([], []))
      act(() => rendered.result.current.handleSyncVariableValidValues('gvar', 'cue-group', ['x']))

      expect(updateGroupMeta).not.toHaveBeenCalled()
      expect(updateCueMetadata).not.toHaveBeenCalled()
    })
  })

  describe('reference helpers', () => {
    it('finds unsaved event references from live flow nodes', () => {
      const raiser = { id: 'r-live', eventName: 'drop', label: 'Live Drop' }
      const { rendered } = setup({
        nodes: [
          {
            id: 'r-live',
            position: { x: 0, y: 0 },
            data: { kind: 'event-raiser', label: 'Live Drop', payload: raiser },
          },
        ] as Args['nodes'],
      })

      expect(rendered.result.current.getEventReferences('drop')).toEqual([
        'Event Raiser: Live Drop',
      ])
    })

    it('returns no event references outside cue mode', () => {
      const { rendered } = setup({ editorDoc: effectDoc() })
      expect(rendered.result.current.getEventReferences('drop')).toEqual([])
    })

    it('returns no event references without a selected cue', () => {
      const raiser = { id: 'r-live', eventName: 'drop', label: 'Live Drop' }
      const { rendered } = setup({
        selectedCueId: null,
        nodes: [
          {
            id: 'r-live',
            position: { x: 0, y: 0 },
            data: { kind: 'event-raiser', label: 'Live Drop', payload: raiser },
          },
        ] as Args['nodes'],
      })

      expect(rendered.result.current.getEventReferences('drop')).toEqual([])
    })

    it('finds live listener references even when the persisted graph has no event nodes', () => {
      const listener = { id: 'l-live', eventName: 'drop' }
      const docWithoutPersistedEvents = (): EditorDocument =>
        ({
          mode: 'cue',
          path: '/cues/file.json',
          file: {
            mode: 'yarg',
            group: { id: 'g', name: 'Group' },
            cues: [{ id: 'cue-1', kind: 'lighting', nodes: {} }],
          },
        }) as unknown as EditorDocument

      const { rendered } = setup({
        editorDoc: docWithoutPersistedEvents(),
        nodes: [
          {
            id: 'l-live',
            position: { x: 0, y: 0 },
            data: { kind: 'event-listener', payload: listener },
          },
        ] as Args['nodes'],
      })

      expect(rendered.result.current.getEventReferences('drop')).toEqual(['Event Listener: l-live'])
    })
  })
})
