/** @jest-environment jsdom */
/**
 * Rig import, export, duplicate and delete from the Light Layout page, against the shared ipcApi
 * mock. The rig helpers run for real, so expectations about a summary come from the same helpers.
 */
import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, renderHook } from '@testing-library/react'
import { useState } from 'react'
import { resetIpcApiMock } from '@renderer/tests/helpers/ipcApiMock'
import * as ipcApi from '../../ipcApi'
import {
  ConfigStrobeType,
  FixtureTypes,
  type DmxFixture,
  type DmxLight,
  type DmxRig,
  type LightingConfiguration,
  type RgbFixture,
} from '../../../../photonics-dmx/types'
import {
  countOrphanLights,
  reconcileImportedTemplates,
  suggestUniqueName,
} from '../../../../photonics-dmx/helpers/rigImportExport'
import type { ConfirmOptions } from '../../hooks/useConfirm'
import { useRigImportExport } from './useRigImportExport'

jest.mock(
  '../../ipcApi',
  () =>
    jest.requireActual<typeof import('@renderer/tests/helpers/ipcApiMock')>(
      '@renderer/tests/helpers/ipcApiMock',
    ).ipcApiMock,
)

const TEMPLATE: RgbFixture = {
  id: 't1',
  position: 0,
  fixture: FixtureTypes.RGB,
  label: 'PAR',
  name: 'PAR',
  isStrobeEnabled: false,
  channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 },
}

const NEW_TEMPLATE: RgbFixture = {
  ...TEMPLATE,
  id: 't2',
  name: 'Wash',
  label: 'Wash',
  channels: { masterDimmer: 10, red: 11, green: 12, blue: 13 },
}

function light(id: string, fixtureId: string): DmxLight {
  return { ...TEMPLATE, id, fixtureId, position: 1, group: 'front', universe: 1, mount: 'floor' }
}

function rig(id: string, name: string, extra: Partial<DmxRig> = {}): DmxRig {
  return {
    id,
    name,
    active: true,
    config: {
      numLights: 1,
      lightLayout: { id: 'front', label: 'Front' },
      strobeType: ConfigStrobeType.None,
      frontLights: [light(`${id}-l1`, 't1')],
      backLights: [],
      strobeLights: [],
    },
    ...extra,
  }
}

const RIG_A = rig('a', 'Rig A')
const RIG_B = rig('b', 'Rig B')
const RIG_C = rig('c', 'Rig C')

interface Options {
  rigs?: DmxRig[]
  activeRigId?: string | null
  isDirty?: boolean
  proceed?: boolean
  confirmed?: boolean
  rigLoaded?: boolean
  allowMultipleActiveRigs?: boolean
}

function renderRigs(options: Options = {}) {
  const showToast = jest.fn<(message: string, type?: string, duration?: number) => void>()
  const confirm = jest.fn(async (_request: ConfirmOptions) => options.confirmed ?? true)
  const onBeforeDiscardingUnsaved = jest.fn(async () => options.proceed ?? true)
  const view = renderHook(() => {
    const [rigs, setRigs] = useState(options.rigs ?? [RIG_A, RIG_B])
    const [activeRigId, setActiveRigId] = useState<string | null>(
      options.activeRigId === undefined ? 'a' : options.activeRigId,
    )
    const [rigName, setRigName] = useState('')
    const [config, setActiveLightsConfig] = useState<LightingConfiguration | null>(null)
    const [library, setLibrary] = useState<DmxFixture[]>([TEMPLATE])
    return {
      rigs,
      activeRigId,
      rigName,
      config,
      library,
      ...useRigImportExport({
        rigs,
        setRigs,
        activeRigId,
        setActiveRigId,
        rigLoaded: options.rigLoaded ?? true,
        // The shared fixtures hold two active rigs, which only several active rigs allow.
        allowMultipleActiveRigs: options.allowMultipleActiveRigs ?? true,
        setRigName,
        setActiveLightsConfig,
        myFixtureLibrary: library,
        setMyFixtureLibrary: setLibrary,
        onBeforeDiscardingUnsaved,
        isDirty: options.isDirty ?? false,
        showToast,
        confirm,
      }),
    }
  })
  return { ...view, showToast, confirm, onBeforeDiscardingUnsaved }
}

type View = ReturnType<typeof renderRigs>

async function run(view: View, action: (current: View['result']['current']) => Promise<void>) {
  await act(async () => {
    await action(view.result.current)
  })
}

/** The rig most recently handed to saveDmxRig. */
function savedRig(): DmxRig {
  const calls = jest.mocked(ipcApi.saveDmxRig).mock.calls
  return calls[calls.length - 1]![0]
}

const PICKED = {
  success: true as const,
  sourceBasename: 'club.json',
  rig: { ...rig('x', 'Rig A'), config: { ...RIG_A.config, frontLights: [light('x-l1', 't2')] } },
  templates: [TEMPLATE, NEW_TEMPLATE],
  repairs: [] as string[],
}

beforeEach(() => {
  resetIpcApiMock()
})

describe('useRigImportExport export', () => {
  it('exports the active rig', async () => {
    jest.mocked(ipcApi.exportRig).mockResolvedValue({ success: true, path: '/rigs/a.json' })
    const view = renderRigs()
    await run(view, (h) => h.handleExport())
    expect(ipcApi.exportRig).toHaveBeenCalledWith('a')
    expect(view.showToast).toHaveBeenCalledWith('Rig exported.', 'success', 3500)
  })

  it('says unsaved edits stay out of the export', async () => {
    jest.mocked(ipcApi.exportRig).mockResolvedValue({ success: true, path: '/rigs/a.json' })
    const view = renderRigs({ isDirty: true })
    await run(view, (h) => h.handleExport())
    expect(view.showToast).toHaveBeenCalledWith(
      'Exported the last saved version (unsaved edits not included).',
      'success',
      3500,
    )
  })

  it('stays quiet when the save dialog is cancelled', async () => {
    jest.mocked(ipcApi.exportRig).mockResolvedValue({
      success: false,
      error: 'User cancelled export.',
      cancelled: true,
    })
    const view = renderRigs()
    await run(view, (h) => h.handleExport())
    expect(view.showToast).not.toHaveBeenCalled()
  })

  it('reports an export that failed', async () => {
    jest.mocked(ipcApi.exportRig).mockResolvedValue({ success: false, error: 'disk full' })
    const view = renderRigs()
    await run(view, (h) => h.handleExport())
    expect(view.showToast).toHaveBeenCalledWith('disk full', 'error', 5000)
  })

  it('does nothing without an active rig', async () => {
    const view = renderRigs({ activeRigId: null })
    await run(view, (h) => h.handleExport())
    expect(ipcApi.exportRig).not.toHaveBeenCalled()
  })
})

describe('useRigImportExport import', () => {
  it('stops when the user keeps their unsaved edits', async () => {
    const view = renderRigs({ proceed: false })
    await run(view, (h) => h.handleImport())
    expect(ipcApi.pickRigImportFile).not.toHaveBeenCalled()
  })

  it('stays quiet when the file picker is cancelled', async () => {
    jest.mocked(ipcApi.pickRigImportFile).mockResolvedValue({
      success: false,
      error: 'User cancelled import.',
      cancelled: true,
    })
    const view = renderRigs()
    await run(view, (h) => h.handleImport())
    expect(view.showToast).not.toHaveBeenCalled()
    expect(view.result.current.pendingImport).toBeNull()
  })

  it('reports a file it could not use', async () => {
    jest.mocked(ipcApi.pickRigImportFile).mockResolvedValue({ success: false, error: 'bad json' })
    const view = renderRigs()
    await run(view, (h) => h.handleImport())
    expect(view.showToast).toHaveBeenCalledWith('bad json', 'error', 5000)
  })

  it('warns about fixture values the file held that were reset', async () => {
    jest.mocked(ipcApi.pickRigImportFile).mockResolvedValue({
      ...PICKED,
      repairs: ['templates[0].channels.blue is missing'],
    })
    const view = renderRigs()
    await run(view, (h) => h.handleImport())
    expect(view.showToast).toHaveBeenCalledWith(
      expect.stringContaining('templates[0].channels.blue is missing'),
      'warning',
      8000,
    )
    expect(view.result.current.pendingImport).not.toBeNull()
  })

  it('holds a picked rig for confirmation with a summary and a free name', async () => {
    jest.mocked(ipcApi.pickRigImportFile).mockResolvedValue(PICKED)
    const view = renderRigs()
    await run(view, (h) => h.handleImport())

    const expected = reconcileImportedTemplates(PICKED.templates, [TEMPLATE])
    const pending = view.result.current.pendingImport!
    expect(pending.sourceBasename).toBe('club.json')
    expect(pending.summary).toEqual({
      templatesToAddCount: expected.templatesToAdd.length,
      templatesReusedCount: expected.reusedCount,
      orphanCount: countOrphanLights(PICKED.rig, expected.fixtureIdMap),
    })
    expect(pending.defaultName).toBe(suggestUniqueName('Rig A', new Set(['rig a', 'rig b'])))
    expect(pending.defaultName).not.toBe('Rig A')
  })

  it('forgets a held import when it is cleared', async () => {
    jest.mocked(ipcApi.pickRigImportFile).mockResolvedValue(PICKED)
    const view = renderRigs()
    await run(view, (h) => h.handleImport())
    act(() => view.result.current.clearPendingImport())
    expect(view.result.current.pendingImport).toBeNull()
  })
})

describe('useRigImportExport commit', () => {
  async function pickedView(): Promise<View> {
    jest.mocked(ipcApi.pickRigImportFile).mockResolvedValue(PICKED)
    const view = renderRigs()
    await run(view, (h) => h.handleImport())
    return view
  }

  it('imports one rig when the import is confirmed twice while it saves', async () => {
    const view = await pickedView()
    let answerSave: (value: unknown) => void = () => {}
    jest.mocked(ipcApi.saveDmxRig).mockReturnValue(
      new Promise((resolve) => {
        answerSave = resolve
      }) as never,
    )

    await act(async () => {
      void view.result.current.commitPendingImport('Club')
      void view.result.current.commitPendingImport('Club')
    })
    await act(async () => {
      answerSave({ success: true })
    })

    expect(ipcApi.saveMyLights).toHaveBeenCalledTimes(1)
    expect(ipcApi.saveDmxRig).toHaveBeenCalledTimes(1)
  })

  it('saves new templates before the rig, then selects the saved rig', async () => {
    const view = await pickedView()
    jest.mocked(ipcApi.getDmxRigs).mockImplementation(async () => [RIG_A, RIG_B, savedRig()])
    await run(view, (h) => h.commitPendingImport('Club'))

    const templatesSave = jest.mocked(ipcApi.saveMyLights).mock
    expect(templatesSave.calls[0]![0].map((t) => t.name)).toEqual(['PAR', 'Wash'])
    expect(templatesSave.invocationCallOrder[0]!).toBeLessThan(
      jest.mocked(ipcApi.saveDmxRig).mock.invocationCallOrder[0]!,
    )
    expect(savedRig().name).toBe('Club')
    expect(view.result.current.activeRigId).toBe(savedRig().id)
    expect(view.result.current.rigName).toBe('Club')
    expect(view.result.current.pendingImport).toBeNull()
    expect(view.showToast).toHaveBeenCalledWith('Layout imported: Club', 'success', 4000)
  })

  it('keeps the import when its templates cannot be saved', async () => {
    const view = await pickedView()
    jest.mocked(ipcApi.saveMyLights).mockResolvedValue({ success: false, error: 'no space' })
    await run(view, (h) => h.commitPendingImport('Club'))

    expect(view.showToast).toHaveBeenCalledWith('no space', 'error', 5000)
    expect(ipcApi.saveDmxRig).not.toHaveBeenCalled()
    expect(view.result.current.pendingImport).not.toBeNull()
  })

  it('keeps the import when the rig cannot be saved', async () => {
    const view = await pickedView()
    jest.mocked(ipcApi.saveDmxRig).mockResolvedValue({ success: false, error: 'bad rig' })
    await run(view, (h) => h.commitPendingImport('Club'))

    expect(view.showToast).toHaveBeenCalledWith('bad rig', 'error', 5000)
    expect(view.result.current.pendingImport).not.toBeNull()
  })

  it('adds the new templates once when the import is retried after a refused rig save', async () => {
    const view = await pickedView()
    jest.mocked(ipcApi.saveDmxRig).mockResolvedValueOnce({ success: false, error: 'locked' })
    await run(view, (h) => h.commitPendingImport('Club'))
    await run(view, (h) => h.commitPendingImport('Club'))

    expect(
      jest.mocked(ipcApi.saveMyLights).mock.calls.map(([lib]) => lib.map((t) => t.id)),
    ).toEqual([['t1', 't2']])
    expect(view.result.current.library.map((t) => t.id)).toEqual(['t1', 't2'])
    expect(view.result.current.pendingImport).toBeNull()
  })

  it('selects the local copy when the saved rigs cannot be read back', async () => {
    const view = await pickedView()
    jest.mocked(ipcApi.getDmxRigs).mockRejectedValue(new Error('offline'))
    await run(view, (h) => h.commitPendingImport('Club'))

    expect(view.result.current.rigs.map((r) => r.name)).toEqual(['Rig A', 'Rig B', 'Club'])
    expect(view.result.current.activeRigId).toBe(savedRig().id)
  })
})

describe('useRigImportExport new rig', () => {
  it('adds and selects the rig main lists after the save', async () => {
    jest.mocked(ipcApi.getDmxRigs).mockImplementation(async () => [RIG_A, savedRig()])
    const view = renderRigs()
    await run(view, (h) => h.handleNewRig())

    expect(view.result.current.rigs).toEqual([RIG_A, savedRig()])
    expect(view.result.current.activeRigId).toBe(savedRig().id)
    expect(view.result.current.rigName).toBe(savedRig().name)
  })

  it('adds nothing and reports a refused save', async () => {
    jest.mocked(ipcApi.saveDmxRig).mockResolvedValue({ success: false, error: 'disk full' })
    const view = renderRigs()
    await run(view, (h) => h.handleNewRig())

    expect(view.result.current.rigs).toEqual([RIG_A, RIG_B])
    expect(view.result.current.activeRigId).toBe('a')
    expect(view.showToast).toHaveBeenCalledWith('disk full', 'error', 5000)
  })

  it('reports a save that failed', async () => {
    jest.mocked(ipcApi.saveDmxRig).mockRejectedValue(new Error('channel closed'))
    const view = renderRigs()
    await run(view, (h) => h.handleNewRig())

    expect(view.result.current.rigs).toEqual([RIG_A, RIG_B])
    expect(view.showToast).toHaveBeenCalledWith('Failed to create rig.', 'error', 5000)
  })

  it('names the rig after the numbers already taken', async () => {
    const view = renderRigs({ rigs: [rig('one', 'Rig 1'), rig('three', 'rig 3')] })
    await run(view, (h) => h.handleNewRig())
    expect(savedRig().name).toBe('Rig 4')
  })

  it('stops when the user keeps their unsaved edits', async () => {
    const view = renderRigs({ proceed: false })
    await run(view, (h) => h.handleNewRig())
    expect(ipcApi.saveDmxRig).not.toHaveBeenCalled()
  })
})

describe('useRigImportExport rig write hold', () => {
  it('turns every rig write away until the rig has loaded', async () => {
    const view = renderRigs({ rigLoaded: false })
    const save = jest.fn(async () => {})

    expect(view.result.current.writesHeld).toBe(true)
    await run(view, async (h) => {
      await h.handleNewRig()
      await h.handleDuplicate()
      await h.handleDelete()
      await h.holdRigWrite(save)
    })

    expect(ipcApi.saveDmxRig).not.toHaveBeenCalled()
    expect(view.confirm).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
  })

  it('turns every other rig write away while one saves', async () => {
    let answerSave!: () => void
    jest.mocked(ipcApi.saveDmxRig).mockImplementation(
      () =>
        new Promise((resolve) => {
          answerSave = () => resolve({ success: true })
        }),
    )
    const view = renderRigs()
    const save = jest.fn(async () => {})

    await act(async () => {
      void view.result.current.handleNewRig()
    })
    expect(view.result.current.writesHeld).toBe(true)
    await act(async () => {
      void view.result.current.handleNewRig()
      void view.result.current.handleDuplicate()
      void view.result.current.handleDelete()
      void view.result.current.holdRigWrite(save)
    })
    await act(async () => answerSave())

    expect(ipcApi.saveDmxRig).toHaveBeenCalledTimes(1)
    expect(ipcApi.deleteDmxRig).not.toHaveBeenCalled()
    expect(view.confirm).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
    expect(view.result.current.writesHeld).toBe(false)
  })
})

describe('useRigImportExport duplicate', () => {
  it('duplicates once when Duplicate is clicked twice while it saves', async () => {
    const view = renderRigs()
    let answerSave: (value: unknown) => void = () => {}
    jest.mocked(ipcApi.saveDmxRig).mockReturnValue(
      new Promise((resolve) => {
        answerSave = resolve
      }) as never,
    )

    await act(async () => {
      void view.result.current.handleDuplicate()
      void view.result.current.handleDuplicate()
    })
    await act(async () => {
      answerSave({ success: true })
    })

    expect(ipcApi.saveDmxRig).toHaveBeenCalledTimes(1)
  })

  it('duplicates the active rig and selects the copy', async () => {
    jest.mocked(ipcApi.getDmxRigs).mockImplementation(async () => [RIG_A, RIG_B, savedRig()])
    const view = renderRigs()
    await run(view, (h) => h.handleDuplicate())

    const copy = savedRig()
    expect(copy.id).not.toBe('a')
    expect(view.result.current.activeRigId).toBe(copy.id)
    expect(view.showToast).toHaveBeenCalledWith(`Rig duplicated: ${copy.name}`, 'success', 4000)
  })

  it('reports a copy that could not be saved', async () => {
    jest.mocked(ipcApi.saveDmxRig).mockResolvedValue({ success: false, error: 'bad rig' })
    const view = renderRigs()
    await run(view, (h) => h.handleDuplicate())
    expect(view.showToast).toHaveBeenCalledWith('bad rig', 'error', 5000)
  })

  it('reports having nothing to duplicate', async () => {
    const view = renderRigs({ activeRigId: 'missing' })
    await run(view, (h) => h.handleDuplicate())
    expect(view.showToast).toHaveBeenCalledWith('No rig selected to duplicate.', 'error', 4000)
  })

  it('stops when the user keeps their unsaved edits', async () => {
    const view = renderRigs({ proceed: false })
    await run(view, (h) => h.handleDuplicate())
    expect(ipcApi.saveDmxRig).not.toHaveBeenCalled()
  })
})

describe('useRigImportExport delete', () => {
  it('keeps the last layout', async () => {
    const view = renderRigs({ rigs: [RIG_A] })
    await run(view, (h) => h.handleDelete())
    expect(view.showToast).toHaveBeenCalledWith('You need at least one layout.', 'info', 4000)
    expect(view.confirm).not.toHaveBeenCalled()
  })

  it('deletes nothing when the prompt is declined', async () => {
    const view = renderRigs({ confirmed: false })
    await run(view, (h) => h.handleDelete())
    expect(view.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Delete rig', danger: true }),
    )
    expect(ipcApi.deleteDmxRig).not.toHaveBeenCalled()
  })

  it('deletes the rig and selects a survivor from the saved list', async () => {
    jest.mocked(ipcApi.getDmxRigs).mockResolvedValue([RIG_B, RIG_C])
    const view = renderRigs({ rigs: [RIG_A, RIG_B, RIG_C] })
    await run(view, (h) => h.handleDelete())

    expect(ipcApi.deleteDmxRig).toHaveBeenCalledWith('a')
    expect(ipcApi.saveDmxRig).not.toHaveBeenCalled()
    expect(view.result.current.rigs).toEqual([RIG_B, RIG_C])
    expect(view.result.current.activeRigId).toBe('b')
    expect(view.showToast).toHaveBeenCalledWith('Rig deleted: Rig A', 'success', 4000)
  })

  it('clears the routing of the only rig left', async () => {
    const routed = rig('b', 'Rig B', { outputs: ['sacn'] })
    jest.mocked(ipcApi.getDmxRigs).mockResolvedValue([routed])
    const view = renderRigs({ rigs: [RIG_A, routed] })
    await run(view, (h) => h.handleDelete())
    expect(savedRig()).toEqual(RIG_B)
    expect(view.result.current.rigs).toEqual([RIG_B])
  })

  it('keeps the routing of a rig left beside a rig created during the delete', async () => {
    const routed = rig('b', 'Rig B', { outputs: ['sacn'] })
    jest.mocked(ipcApi.getDmxRigs).mockResolvedValue([routed, RIG_C])
    const view = renderRigs({ rigs: [RIG_A, routed] })
    await run(view, (h) => h.handleDelete())

    expect(ipcApi.saveDmxRig).not.toHaveBeenCalled()
    expect(view.result.current.rigs).toEqual([routed, RIG_C])
    expect(view.showToast).toHaveBeenCalledWith('Rig deleted: Rig A', 'success', 4000)
  })

  it('leaves an unrouted survivor as it is', async () => {
    const view = renderRigs()
    await run(view, (h) => h.handleDelete())
    expect(ipcApi.saveDmxRig).not.toHaveBeenCalled()
  })

  it('falls back to the local list when the saved rigs cannot be read back', async () => {
    jest.mocked(ipcApi.getDmxRigs).mockRejectedValue(new Error('offline'))
    const view = renderRigs()
    await run(view, (h) => h.handleDelete())
    expect(view.result.current.rigs).toEqual([RIG_B])
    expect(view.result.current.activeRigId).toBe('b')
  })

  it('says the routing of the rig left stays when the saved rigs cannot be read back', async () => {
    const routed = rig('b', 'Rig B', { outputs: ['sacn'] })
    jest.mocked(ipcApi.getDmxRigs).mockRejectedValue(new Error('offline'))
    const view = renderRigs({ rigs: [RIG_A, routed] })
    await run(view, (h) => h.handleDelete())

    expect(ipcApi.saveDmxRig).not.toHaveBeenCalled()
    expect(view.result.current.rigs).toEqual([routed])
    expect(view.showToast).toHaveBeenCalledWith(
      'Rig deleted: Rig A, but the output routing of Rig B could not be cleared. offline',
      'error',
      8000,
    )
  })

  it.each([
    ['is refused', () => Promise.resolve({ success: false as const, error: 'locked' })],
    ['throws', () => Promise.reject(new Error('locked'))],
  ])(
    'selects the rig left and says its routing stays when clearing it %s',
    async (_how, answer) => {
      const routed = rig('b', 'Rig B', { outputs: ['sacn'] })
      jest.mocked(ipcApi.getDmxRigs).mockResolvedValue([routed])
      jest.mocked(ipcApi.saveDmxRig).mockImplementation(answer)
      const view = renderRigs({ rigs: [RIG_A, routed] })
      await run(view, (h) => h.handleDelete())

      expect(view.result.current.rigs).toEqual([routed])
      expect(view.result.current.activeRigId).toBe('b')
      expect(view.showToast).toHaveBeenCalledWith(
        'Rig deleted: Rig A, but the output routing of Rig B could not be cleared. locked',
        'error',
        8000,
      )
      expect(view.showToast).toHaveBeenCalledTimes(1)
    },
  )

  it('reports a refused delete and keeps the rigs', async () => {
    jest.mocked(ipcApi.deleteDmxRig).mockResolvedValue({ success: false, error: 'locked' })
    const view = renderRigs()
    await run(view, (h) => h.handleDelete())
    expect(view.showToast).toHaveBeenCalledWith('locked', 'error', 5000)
    expect(view.result.current.rigs).toEqual([RIG_A, RIG_B])
  })
})

describe('useRigImportExport saves whose restart fails', () => {
  const RESTART_FAILED = 'Saved, but the lights did not restart. sender failed'

  beforeEach(() => {
    jest
      .mocked(ipcApi.saveDmxRig)
      .mockResolvedValue({ success: true, restartError: 'sender failed' })
    jest
      .mocked(ipcApi.deleteDmxRig)
      .mockResolvedValue({ success: true, restartError: 'sender failed' })
  })

  it('selects the imported rig and says the lights did not restart', async () => {
    jest.mocked(ipcApi.pickRigImportFile).mockResolvedValue(PICKED)
    const view = renderRigs()
    await run(view, (h) => h.handleImport())
    await run(view, (h) => h.commitPendingImport('Club'))

    expect(view.result.current.activeRigId).toBe(savedRig().id)
    expect(view.showToast).toHaveBeenCalledWith(RESTART_FAILED, 'error', 8000)
    expect(view.showToast).not.toHaveBeenCalledWith('Layout imported: Club', 'success', 4000)
  })

  it('says the lights did not restart after saving the imported templates', async () => {
    jest.mocked(ipcApi.saveDmxRig).mockResolvedValue({ success: true })
    jest
      .mocked(ipcApi.saveMyLights)
      .mockResolvedValue({ success: true, restartError: 'sender failed' })
    jest.mocked(ipcApi.pickRigImportFile).mockResolvedValue(PICKED)
    const view = renderRigs()
    await run(view, (h) => h.handleImport())
    await run(view, (h) => h.commitPendingImport('Club'))

    expect(view.showToast).toHaveBeenCalledWith(RESTART_FAILED, 'error', 8000)
  })

  it('selects the new rig and says the lights did not restart', async () => {
    const view = renderRigs()
    await run(view, (h) => h.handleNewRig())

    expect(view.result.current.activeRigId).toBe(savedRig().id)
    expect(view.showToast).toHaveBeenCalledWith(RESTART_FAILED, 'error', 8000)
  })

  it('selects the duplicate and says the lights did not restart', async () => {
    const view = renderRigs()
    await run(view, (h) => h.handleDuplicate())

    expect(view.result.current.activeRigId).toBe(savedRig().id)
    expect(view.showToast).toHaveBeenCalledWith(RESTART_FAILED, 'error', 8000)
  })

  it('selects a survivor of a delete and says the lights did not restart', async () => {
    jest.mocked(ipcApi.getDmxRigs).mockResolvedValue([RIG_B])
    const view = renderRigs()
    await run(view, (h) => h.handleDelete())

    expect(view.result.current.activeRigId).toBe('b')
    expect(view.showToast).toHaveBeenCalledWith(RESTART_FAILED, 'error', 8000)
  })

  it('says the lights did not restart after clearing the routing of the rig left', async () => {
    jest.mocked(ipcApi.deleteDmxRig).mockResolvedValue({ success: true })
    const routed = rig('b', 'Rig B', { outputs: ['sacn'] })
    jest.mocked(ipcApi.getDmxRigs).mockResolvedValue([routed])
    const view = renderRigs({ rigs: [RIG_A, routed] })
    await run(view, (h) => h.handleDelete())

    expect(view.showToast).toHaveBeenCalledWith(RESTART_FAILED, 'error', 8000)
  })
})

describe('useRigImportExport with one active rig allowed', () => {
  const SPARE = rig('s', 'Spare', { active: false })
  const confirmMessage = (view: View) => view.confirm.mock.calls[0]![0].message

  it('asks before a new rig takes over from the active rig', async () => {
    const view = renderRigs({
      rigs: [RIG_A, SPARE],
      allowMultipleActiveRigs: false,
      confirmed: false,
    })
    await run(view, (h) => h.handleNewRig())

    expect(confirmMessage(view)).toBe(
      '"Rig 3" starts with no lights and becomes the active rig. "Rig A" stops driving your lights.',
    )
    expect(ipcApi.saveDmxRig).not.toHaveBeenCalled()
  })

  it('creates the new rig once the takeover is confirmed', async () => {
    const view = renderRigs({
      rigs: [RIG_A, SPARE],
      allowMultipleActiveRigs: false,
      confirmed: true,
    })
    await run(view, (h) => h.handleNewRig())

    expect(savedRig().active).toBe(true)
  })

  it('asks before a copy of the active rig takes over from it', async () => {
    const view = renderRigs({
      rigs: [RIG_A, SPARE],
      allowMultipleActiveRigs: false,
      confirmed: false,
    })
    await run(view, (h) => h.handleDuplicate())

    expect(confirmMessage(view)).toBe(
      '"Rig A (Copy)" becomes the active rig. "Rig A" stops driving your lights.',
    )
    expect(ipcApi.saveDmxRig).not.toHaveBeenCalled()
  })

  it('duplicates a rig that is not active without asking', async () => {
    const view = renderRigs({
      rigs: [RIG_A, SPARE],
      allowMultipleActiveRigs: false,
      activeRigId: 's',
    })
    await run(view, (h) => h.handleDuplicate())

    expect(view.confirm).not.toHaveBeenCalled()
    expect(ipcApi.saveDmxRig).toHaveBeenCalledTimes(1)
  })

  it('names the active rig an import takes over from', () => {
    const view = renderRigs({ rigs: [SPARE, RIG_A], allowMultipleActiveRigs: false })

    expect(view.result.current.importTakesOverFrom).toBe('Rig A')
  })

  it('asks nothing while several rigs may be active', async () => {
    const view = renderRigs({ rigs: [RIG_A, SPARE], allowMultipleActiveRigs: true })
    await run(view, (h) => h.handleNewRig())
    await run(view, (h) => h.handleDuplicate())

    expect(view.confirm).not.toHaveBeenCalled()
    expect(view.result.current.importTakesOverFrom).toBeNull()
  })
})
