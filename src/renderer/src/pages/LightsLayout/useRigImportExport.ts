import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import {
  ConfigStrobeType,
  type DmxFixture,
  type DmxRig,
  type LightingConfiguration,
} from '../../../../photonics-dmx/types'
import {
  reconcileImportedTemplates,
  prepareImportedRig,
  duplicateRig,
  countOrphanLights,
  suggestUniqueName,
} from '../../../../photonics-dmx/helpers/rigImportExport'
import {
  exportRig,
  pickRigImportFile,
  saveDmxRig,
  saveMyLights,
  getDmxRigs,
  deleteDmxRig,
} from '../../ipcApi'
import type { ImportRigSummary } from './components/ImportRigModal'
import { restartErrorOf, restartFailureMessage, wasCancelled } from '../../ipc/ipcResult'
import { newRigName } from './lightsLayoutHelpers'
import { reportRoutingNotCleared, rigsLeftAfterDelete } from '../../utils/rigRouting'
import type { ToastType } from '../../hooks/useToast'
import type { ConfirmOptions } from '../../hooks/useConfirm'
import { createLogger } from '../../../../shared/logger'

const log = createLogger('useRigImportExport')

type ShowToast = (message: string, type?: ToastType, duration?: number) => void

/** A parsed, validated import awaiting the user's confirmation in the modal. */
export type PendingRigImport = {
  sourceBasename: string
  /** The validated rig from the file (not yet re-linked / renamed). */
  rig: DmxRig
  /** New templates to persist to Light Templates on commit. */
  templatesToAdd: DmxFixture[]
  /** Imported template id → final template id, for re-linking the rig's `fixtureId`s. */
  fixtureIdMap: Record<string, string>
  summary: ImportRigSummary
  defaultName: string
}

interface UseRigImportExportParams {
  rigs: DmxRig[]
  setRigs: Dispatch<SetStateAction<DmxRig[]>>
  activeRigId: string | null
  setActiveRigId: (id: string) => void
  /** Whether the selected rig's read has answered. Every rig write is held until it has. */
  rigLoaded: boolean
  /** With one active rig allowed, main deactivates the others whenever a rig is saved active. */
  allowMultipleActiveRigs: boolean
  setRigName: (name: string) => void
  setActiveLightsConfig: (config: LightingConfiguration) => void
  myFixtureLibrary: DmxFixture[]
  setMyFixtureLibrary: (lights: DmxFixture[]) => void
  /** Confirm-discard guard; return false to abort when there are unsaved editor edits. */
  onBeforeDiscardingUnsaved: () => Promise<boolean>
  /** Whether the editor has unsaved edits (export uses the last saved rig, so we note this). */
  isDirty: boolean
  showToast: ShowToast
  /** Programmatic confirm dialog, used for the destructive delete. */
  confirm: (options: ConfirmOptions) => Promise<boolean>
}

/**
 * Shows the success message of a create or delete, or in its place that the lights did not restart
 * when a controller restart after any of its saves failed.
 */
function reportLanded(showToast: ShowToast, results: unknown[], success: string): void {
  const restartError = results.map(restartErrorOf).find((error) => error !== undefined)
  if (restartError === undefined) {
    showToast(success, 'success', 4000)
    return
  }
  log.error('The restart after a rig write failed:', restartError)
  showToast(restartFailureMessage(restartError), 'error', 8000)
}

/**
 * The rig that stops driving the lights when `incoming` is saved, or undefined when none does.
 * With one active rig allowed, main deactivates every other rig when an active one is saved.
 */
function rigTakenOver(
  rigs: readonly DmxRig[],
  incoming: DmxRig,
  allowMultipleActiveRigs: boolean,
): DmxRig | undefined {
  if (allowMultipleActiveRigs || !incoming.active) return undefined
  return rigs.find((rig) => rig.active && rig.id !== incoming.id)
}

export function useRigImportExport({
  rigs,
  setRigs,
  activeRigId,
  setActiveRigId,
  rigLoaded,
  allowMultipleActiveRigs,
  setRigName,
  setActiveLightsConfig,
  myFixtureLibrary,
  setMyFixtureLibrary,
  onBeforeDiscardingUnsaved,
  isDirty,
  showToast,
  confirm,
}: UseRigImportExportParams) {
  const [pendingImport, setPendingImport] = useState<PendingRigImport | null>(null)

  // Adopt the backend-canonical rig shape after a save (migration + template sync materialize
  // derived fields), then select it. This mirrors LightsLayout.handleSaveChanges so the new rig is
  // selected and the unsaved indicator stays clean. Falls back to the local rig if the re-read fails.
  const selectSavedRig = useCallback(
    async (newRig: DmxRig) => {
      try {
        const freshRigs = await getDmxRigs()
        const fresh = freshRigs.find((r) => r.id === newRig.id)
        if (fresh) {
          setRigs(freshRigs)
          setActiveRigId(fresh.id)
          setRigName(fresh.name)
          setActiveLightsConfig(fresh.config)
          return
        }
      } catch (err) {
        log.error('Failed to refresh rigs after save; using local rig', err)
      }
      setRigs((prev) => (prev.some((r) => r.id === newRig.id) ? prev : [...prev, newRig]))
      setActiveRigId(newRig.id)
      setRigName(newRig.name)
      setActiveLightsConfig(newRig.config)
    },
    [setRigs, setActiveRigId, setRigName, setActiveLightsConfig],
  )

  const handleExport = useCallback(async () => {
    if (!activeRigId) return
    try {
      const result = await exportRig(activeRigId)
      if (!result.success) {
        if (!wasCancelled(result)) {
          showToast(result.error, 'error', 5000)
        }
        return
      }
      showToast(
        isDirty ? 'Exported the last saved version (unsaved edits not included).' : 'Rig exported.',
        'success',
        3500,
      )
    } catch (error) {
      log.error('Failed to export layout:', error)
      showToast('Failed to export layout.', 'error', 5000)
    }
  }, [activeRigId, isDirty, showToast])

  const handleImport = useCallback(async () => {
    if (!(await onBeforeDiscardingUnsaved())) return
    try {
      const result = await pickRigImportFile()
      if (!result.success) {
        if (!wasCancelled(result)) {
          showToast(result.error, 'error', 5000)
        }
        return
      }
      if (result.repairs.length > 0) {
        showToast(
          `Some fixture values in ${result.sourceBasename} could not be used as stored and were reset or dropped: ${result.repairs.join(', ')}`,
          'warning',
          8000,
        )
      }

      // Preview the de-dup against the current light templates so the modal can summarize it.
      const { templatesToAdd, fixtureIdMap, reusedCount } = reconcileImportedTemplates(
        result.templates,
        myFixtureLibrary,
      )
      const orphanCount = countOrphanLights(result.rig, fixtureIdMap)
      const takenNames = new Set(rigs.map((r) => r.name.trim().toLowerCase()))

      setPendingImport({
        sourceBasename: result.sourceBasename,
        rig: result.rig,
        templatesToAdd,
        fixtureIdMap,
        summary: {
          templatesToAddCount: templatesToAdd.length,
          templatesReusedCount: reusedCount,
          orphanCount,
        },
        defaultName: suggestUniqueName(result.rig.name, takenNames),
      })
    } catch (error) {
      log.error('Failed to read rig import file:', error)
      showToast('Failed to read rig file.', 'error', 5000)
    }
  }, [onBeforeDiscardingUnsaved, myFixtureLibrary, rigs, showToast])

  const clearPendingImport = useCallback(() => setPendingImport(null), [])

  const commitImport = useCallback(
    async (rigName: string) => {
      if (!pendingImport) return
      const pending = pendingImport
      try {
        // Persist new templates first so the rig's fixtureIds resolve when the rig is saved. A
        // retry after a refused rig save finds them in the library already.
        const missing = pending.templatesToAdd.filter(
          (template) => !myFixtureLibrary.some((held) => held.id === template.id),
        )
        let templatesRes: unknown
        if (missing.length > 0) {
          const nextLibrary = [...myFixtureLibrary, ...missing]
          const res = await saveMyLights(nextLibrary)
          if (!res.success) {
            showToast(res.error || 'Failed to import light templates.', 'error', 5000)
            return
          }
          templatesRes = res
          setMyFixtureLibrary(nextLibrary)
        }

        const newRig = prepareImportedRig(
          { ...pending.rig, name: rigName },
          pending.fixtureIdMap,
          rigs.map((r) => r.name),
        )
        const rigRes = await saveDmxRig(newRig)
        if (!rigRes.success) {
          showToast(rigRes.error || 'Failed to import layout.', 'error', 5000)
          return
        }

        await selectSavedRig(newRig)
        setPendingImport(null)
        reportLanded(showToast, [templatesRes, rigRes], `Layout imported: ${newRig.name}`)
      } catch (error) {
        log.error('Failed to import layout:', error)
        showToast('Failed to import layout.', 'error', 5000)
      }
    },
    [pendingImport, myFixtureLibrary, rigs, setMyFixtureLibrary, selectSavedRig, showToast],
  )

  // Every rig write on the page (Save Changes, Delete, New Rig, Duplicate, Import) restarts the
  // controllers or rewrites the rigs file, so one runs at a time, and none runs before the selected
  // rig has loaded. A write asked for while held is turned away, and `writesHeld` greys every rig
  // write button.
  const writingRef = useRef(false)
  const [writing, setWriting] = useState(false)
  const holdRigWrite = useCallback(
    async (write: () => Promise<void>) => {
      if (writingRef.current || !rigLoaded) return
      writingRef.current = true
      setWriting(true)
      await write().finally(() => {
        writingRef.current = false
        setWriting(false)
      })
    },
    [rigLoaded],
  )

  const commitPendingImport = useCallback(
    (rigName: string) => holdRigWrite(() => commitImport(rigName)),
    [holdRigWrite, commitImport],
  )

  // Asks before `incoming` takes output over from the rig driving the lights. True when nothing is
  // taken over or the user agreed.
  const confirmTakeover = useCallback(
    async (incoming: DmxRig, lead: string, title: string, confirmLabel: string) => {
      const taken = rigTakenOver(rigs, incoming, allowMultipleActiveRigs)
      if (!taken) return true
      return confirm({
        title,
        message: `${lead} "${taken.name}" stops driving your lights.`,
        confirmLabel,
      })
    },
    [rigs, allowMultipleActiveRigs, confirm],
  )

  const createRig = useCallback(async () => {
    if (!(await onBeforeDiscardingUnsaved())) return
    const newRig: DmxRig = {
      id: crypto.randomUUID(),
      name: newRigName(rigs.map((rig) => rig.name)),
      active: true,
      config: {
        numLights: 0,
        lightLayout: { id: 'front', label: 'Front only' },
        strobeType: ConfigStrobeType.None,
        frontLights: [],
        backLights: [],
        strobeLights: [],
      },
    }
    const lead = `"${newRig.name}" starts with no lights and becomes the active rig.`
    if (!(await confirmTakeover(newRig, lead, 'New Rig', 'Create rig'))) return
    try {
      const res = await saveDmxRig(newRig)
      if (!res.success) {
        log.error('Failed to create new rig:', res.error)
        showToast(res.error || 'Failed to create rig.', 'error', 5000)
        return
      }
      await selectSavedRig(newRig)
      const restartError = restartErrorOf(res)
      if (restartError !== undefined) {
        log.error('The restart after creating the rig failed:', restartError)
        showToast(restartFailureMessage(restartError), 'error', 8000)
      }
    } catch (error) {
      log.error('Failed to create new rig:', error)
      showToast('Failed to create rig.', 'error', 5000)
    }
  }, [onBeforeDiscardingUnsaved, rigs, confirmTakeover, selectSavedRig, showToast])

  const handleNewRig = useCallback(() => holdRigWrite(createRig), [holdRigWrite, createRig])

  const duplicateActiveRig = useCallback(async () => {
    if (!(await onBeforeDiscardingUnsaved())) return
    const source = rigs.find((r) => r.id === activeRigId)
    if (!source) {
      showToast('No rig selected to duplicate.', 'error', 4000)
      return
    }
    try {
      const newRig = duplicateRig(
        source,
        rigs.map((r) => r.name),
      )
      const lead = `"${newRig.name}" becomes the active rig.`
      if (!(await confirmTakeover(newRig, lead, 'Duplicate rig', 'Duplicate'))) return
      const res = await saveDmxRig(newRig)
      if (!res.success) {
        showToast(res.error || 'Failed to duplicate layout.', 'error', 5000)
        return
      }
      await selectSavedRig(newRig)
      reportLanded(showToast, [res], `Rig duplicated: ${newRig.name}`)
    } catch (error) {
      log.error('Failed to duplicate rig:', error)
      showToast('Failed to duplicate layout.', 'error', 5000)
    }
  }, [onBeforeDiscardingUnsaved, rigs, activeRigId, confirmTakeover, selectSavedRig, showToast])

  const handleDuplicate = useCallback(
    () => holdRigWrite(duplicateActiveRig),
    [holdRigWrite, duplicateActiveRig],
  )

  const deleteActiveRig = useCallback(async () => {
    if (!activeRigId) return
    if (rigs.length <= 1) {
      showToast('You need at least one layout.', 'info', 4000)
      return
    }
    const target = rigs.find((r) => r.id === activeRigId)
    if (!target) return

    const confirmed = await confirm({
      title: 'Delete rig',
      message: `Delete "${target.name}"? This permanently removes the rig. Your light templates are not affected.`,
      confirmLabel: 'Delete rig',
      danger: true,
    })
    if (!confirmed) return

    try {
      const res = await deleteDmxRig(activeRigId)
      if (!res.success) {
        showToast(res.error || 'Failed to delete rig.', 'error', 5000)
        return
      }

      const routing = await rigsLeftAfterDelete(rigs.filter((r) => r.id !== activeRigId))
      const { listed } = routing
      setRigs(listed)
      if (listed.length > 0) {
        setActiveRigId(listed[0].id)
        setRigName(listed[0].name)
        setActiveLightsConfig(listed[0].config)
      }

      if (routing.failure !== undefined) {
        reportRoutingNotCleared(showToast, target.name, listed[0], routing.failure)
        return
      }
      reportLanded(showToast, [res, routing.result], `Rig deleted: ${target.name}`)
    } catch (error) {
      log.error('Failed to delete rig:', error)
      showToast('Failed to delete rig.', 'error', 5000)
    }
  }, [
    activeRigId,
    rigs,
    confirm,
    showToast,
    setRigs,
    setActiveRigId,
    setRigName,
    setActiveLightsConfig,
  ])

  const handleDelete = useCallback(
    () => holdRigWrite(deleteActiveRig),
    [holdRigWrite, deleteActiveRig],
  )

  // An imported rig is always saved active.
  const importTakesOverFrom = allowMultipleActiveRigs
    ? null
    : rigs.find((rig) => rig.active)?.name ?? null

  return {
    pendingImport,
    importTakesOverFrom,
    writesHeld: writing || !rigLoaded,
    holdRigWrite,
    handleExport,
    handleImport,
    handleNewRig,
    handleDuplicate,
    handleDelete,
    commitPendingImport,
    clearPendingImport,
  }
}
