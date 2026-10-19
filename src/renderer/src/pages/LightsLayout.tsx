import { useState, useMemo, useEffect, useCallback, useLayoutEffect, useRef } from 'react'
import LightLayoutPreview from '../components/LightLayoutPreview'
import { findSharedChannelNumbers } from '../components/lightChannelDisplay'
import { useAtom, useAtomValue, useStore } from 'jotai'
import { accessoriesAtom } from '../state/accessories'
import { rigAccessoryConflicts } from '../components/accessories/accessoryChannelConflicts'

import {
  ConfigStrobeType,
  DmxLight,
  DmxRig,
  LightingConfiguration,
} from '../../../photonics-dmx/types'
import {
  myValidDmxLightsAtom,
  myDmxLightsAtom,
  dmxRigsAtom,
  activeRigIdAtom,
  lightingPrefsAtom,
} from '@renderer/atoms'
import LightsLayoutRigSection, { ImportRigButton } from './LightsLayout/LightsLayoutRigSection'
import LightsLayoutForm from './LightsLayout/LightsLayoutForm'
import LightsLayoutIntro from './LightsLayout/LightsLayoutIntro'
import ImportRigModal from './LightsLayout/components/ImportRigModal'
import { useRigImportExport } from './LightsLayout/useRigImportExport'
import { getDmxRigs, saveDmxRig } from '../ipcApi'
import { restartErrorOf, restartFailureMessage } from '../ipc/ipcResult'
import {
  LIGHT_LAYOUTS,
  splitLights,
  createDmxLightInstance,
  buildRigConfigForSave,
  lightingConfigsEqual,
  strobeLightsForMode,
  lightsSavedForMode,
} from './LightsLayout/lightsLayoutHelpers'
import {
  reassignNonStrobeGroups,
  mapDedicatedStrobeGroupRows,
  dropHighestStrobes,
} from './LightsLayout/lightsLayoutState'
import { useLightsLayoutRig } from './LightsLayout/useLightsLayoutRig'
import { useLightsLayoutDrag } from './LightsLayout/useLightsLayoutDrag'
import LightsLayoutCanvas from './LightsLayout/LightsLayoutCanvas'
import { useSeedLightsLayoutForm } from './LightsLayout/useSeedLightsLayoutForm'
import { useToast } from '../hooks/useToast'
import { useTimeout } from '../utils/useTimeout'
import { useConfirm } from '../hooks/useConfirm'
import { useUnloadGuard } from '../hooks/useUnloadGuard'
import { DISCARD_UNSAVED_CHANGES } from '../hooks/useGuardedNavigate'
import { createLogger } from '../../../shared/logger'
const log = createLogger('LightsLayout')

/**
 * Handles the light layout and channel configuration.
 * @returns React component
 */
const LightsLayout = () => {
  const { showToast } = useToast()
  const confirm = useConfirm()
  const [myFixtures] = useAtom(myValidDmxLightsAtom)
  const [myFixtureLibrary, setMyFixtureLibrary] = useAtom(myDmxLightsAtom)
  const [rigs, setRigs] = useAtom(dmxRigsAtom)
  const [activeRigId, setActiveRigId] = useAtom(activeRigIdAtom)
  const [prefs] = useAtom(lightingPrefsAtom)
  const accessories = useAtomValue(accessoriesAtom)
  const advancedModeEnabled = prefs.advancedModeEnabled ?? false

  const [selectedCount, setSelectedCount] = useState<number | null>(null)
  const [selectedLayout, setSelectedLayout] = useState<string>('front')
  const [assignedToBack, setAssignedToBack] = useState<number | 'None'>('None')
  const [selectedStrobe, setSelectedStrobe] = useState<ConfigStrobeType>(ConfigStrobeType.None)
  // Dedicated strobe count, 0 unless the strobe type is Dedicated.
  const [dedicatedStrobeCount, setDedicatedStrobeCount] = useState<number>(0)

  const [highlightedLight, setHighlightedLight] = useState<number | null>(null)
  const [showSuccessMessage, setShowSuccessMessage] = useState(false)
  const store = useStore()
  const hideSuccessMessage = useTimeout(() => setShowSuccessMessage(false), 3000)

  const [allPrimaryLights, setAllPrimaryLights] = useState<DmxLight[]>([])

  const seedForm = useSeedLightsLayoutForm(
    setSelectedCount,
    setSelectedLayout,
    setAssignedToBack,
    setSelectedStrobe,
    setDedicatedStrobeCount,
    setAllPrimaryLights,
  )

  // Without Advanced Mode there is no rig picker here, so the page edits the active rig. The form
  // stays locked until the read of the open rig answers.
  const { rigName, setRigName, rigLoaded, rigReadFailed } = useLightsLayoutRig(
    activeRigId,
    setRigs,
    setActiveRigId,
    seedForm,
    { followActiveRig: !advancedModeEnabled },
  )

  //  Available Layouts
  const availableLayouts = useMemo(() => {
    return LIGHT_LAYOUTS.filter((layout) => {
      if (layout.id === 'front') return true
      if (layout.id === 'two-rows' || layout.id === 'front-back' || layout.id === 'stacked')
        return (selectedCount || 0) >= 2
      return false
    })
  }, [selectedCount])

  /**
   * Adds one light addressed clear of `placed` and `others`. Callers pass the list they are
   * building, so several lights added in a single pass each land on their own channels. Reports
   * back when the universe ran out of room, which the caller surfaces once.
   */
  const createLightInstance = useCallback(
    (
      group: 'front' | 'back' | 'strobe',
      placed: DmxLight[],
      others: DmxLight[] = [],
      fixtures: typeof myFixtures = myFixtures,
    ) => {
      return createDmxLightInstance(group, placed, fixtures, others)
    },
    [myFixtures],
  )

  /**
   * Addresses claimed by more than one light the rig being edited saves. Checked across the whole
   * rig because that is the scope the publisher shares a channel buffer over, and because a
   * per-fixture check cannot see two lights overlapping each other.
   */
  const sharedRigChannels = useMemo(
    () => findSharedChannelNumbers(lightsSavedForMode(allPrimaryLights, selectedStrobe)),
    [allPrimaryLights, selectedStrobe],
  )

  /**
   * Raised by the light-adding effects when a fixture would not fit before the end of the universe.
   * Those effects run inside state updaters, which React may invoke more than once, so the toast
   * waits for the render after them and reports the flag exactly once.
   */
  const universeFullRef = useRef(false)
  useEffect(() => {
    if (!universeFullRef.current) return
    universeFullRef.current = false
    showToast(
      'No room left in the universe for another fixture. It shares channels with an existing light until you re-address it.',
      'error',
      6000,
    )
  })

  useEffect(() => {
    setAllPrimaryLights((prev) => {
      // Separate non-strobe lights and strobe lights.
      const nonStrobeLights = prev.filter((l) => l.group !== 'strobe')
      const strobeLights = prev.filter((l) => l.group === 'strobe')
      // New lights stay clear of the strobe group only while the rig saves it.
      const savedStrobes = lightsSavedForMode(strobeLights, selectedStrobe)

      const updated = [...nonStrobeLights]
      if (updated.length === 0) {
        // Bootstrap the first rig from the first fixture template, using footprint-aware placement.
        if (myFixtures.length > 0 && selectedCount) {
          const firstFixture = myFixtures[0]
          for (let i = 0; i < selectedCount; i++) {
            const { light, addressCapped } = createLightInstance('front', updated, savedStrobes, [
              firstFixture,
            ])
            if (addressCapped) universeFullRef.current = true
            updated.push(light)
          }
        }
      } else {
        // Adjust the count only for non-strobe lights.
        if (selectedCount) {
          while (updated.length < selectedCount) {
            const { light, addressCapped } = createLightInstance('front', updated, savedStrobes)
            if (addressCapped) universeFullRef.current = true
            updated.push(light)
          }
          while (updated.length > selectedCount) {
            updated.pop()
          }
        }
      }
      // Recombine the non-strobe lights with the dedicated strobe lights.
      return [...updated, ...strobeLights]
    })
  }, [selectedCount, selectedStrobe, createLightInstance, myFixtures])

  //  Front/Back Assignment
  useEffect(() => {
    const { frontCount, backCount } = splitLights(selectedCount || 0, assignedToBack)

    // eslint-disable-next-line react-hooks/set-state-in-effect -- regroup rows on a new split
    setAllPrimaryLights((prev) => {
      const nonStrobeLights = prev.filter((l) => l.group !== 'strobe')
      const strobeLights = prev.filter((l) => l.group === 'strobe')
      const sorted = [...nonStrobeLights].sort((a, b) => a.position - b.position)
      const reordered = reassignNonStrobeGroups(sorted, frontCount, backCount)
      return [...reordered, ...strobeLights]
    })
  }, [assignedToBack, selectedLayout, selectedCount])

  // Handle Dedicated Strobe (using dedicatedStrobeCount)
  useEffect(() => {
    if (selectedStrobe !== ConfigStrobeType.Dedicated) {
      return
    }

    setAllPrimaryLights((prev) => {
      let updated = [...prev]

      // Count current dedicated strobe lights
      const currentStrobes = updated.filter((l) => l.group === 'strobe')
      const currentCount = currentStrobes.length

      if (currentCount < dedicatedStrobeCount) {
        // Add the missing strobe lights
        const numToAdd = dedicatedStrobeCount - currentCount
        for (let i = 0; i < numToAdd; i++) {
          const { light: newStrobe, addressCapped } = createLightInstance('strobe', updated)
          if (addressCapped) universeFullRef.current = true
          newStrobe.isStrobeEnabled = true
          newStrobe.group = 'strobe'
          newStrobe.position = updated.length + 1
          updated.push(newStrobe)
        }
      } else if (currentCount > dedicatedStrobeCount) {
        updated = dropHighestStrobes(updated, dedicatedStrobeCount)
      }

      return mapDedicatedStrobeGroupRows(updated)
    })
  }, [selectedStrobe, dedicatedStrobeCount, createLightInstance])

  // Validate selectedLayout
  useEffect(() => {
    const isLayoutAvailable = availableLayouts.some((layout) => layout.id === selectedLayout)
    if (!isLayoutAvailable) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- fall back from an unfit layout
      setSelectedLayout('front')
      setAssignedToBack('None')
    }
  }, [availableLayouts, selectedLayout])

  /** Working rig config for previews (matches save shape). */
  const currentLightingConfig = useMemo<LightingConfiguration>(() => {
    const lightLayout =
      LIGHT_LAYOUTS.find((layout) => layout.id === selectedLayout) || LIGHT_LAYOUTS[0]
    const finalFront = allPrimaryLights.filter((l) => l.group === 'front')
    const finalBack = allPrimaryLights.filter((l) => l.group === 'back')
    return {
      numLights: selectedCount || 0,
      lightLayout,
      strobeType: selectedStrobe,
      frontLights: finalFront,
      backLights: finalBack,
      strobeLights: strobeLightsForMode(allPrimaryLights, selectedStrobe),
    }
  }, [allPrimaryLights, selectedCount, selectedLayout, selectedStrobe])

  // The working rig as last rendered, which a save compares against when main answers.
  const workingRigRef = useRef({ config: currentLightingConfig, name: rigName })
  useLayoutEffect(() => {
    workingRigRef.current = { config: currentLightingConfig, name: rigName }
  }, [currentLightingConfig, rigName])

  const savedRig = useMemo(
    () => (activeRigId ? rigs.find((r) => r.id === activeRigId) : undefined),
    [rigs, activeRigId],
  )

  const accessoryConflicts = useMemo(
    () =>
      savedRig
        ? rigAccessoryConflicts({ ...savedRig, config: currentLightingConfig }, accessories)
        : [],
    [savedRig, currentLightingConfig, accessories],
  )

  const isDirty = useMemo(() => {
    if (!savedRig || !rigLoaded) return false
    return (
      !lightingConfigsEqual(currentLightingConfig, savedRig.config) || rigName !== savedRig.name
    )
  }, [savedRig, rigLoaded, currentLightingConfig, rigName])

  useUnloadGuard(isDirty)

  const tryConfirmUnsaved = useCallback(async () => {
    if (!isDirty) return true
    return confirm(DISCARD_UNSAVED_CHANGES)
  }, [isDirty, confirm])

  const {
    pendingImport,
    importTakesOverFrom,
    writesHeld,
    holdRigWrite,
    handleExport,
    handleImport,
    handleNewRig,
    handleDuplicate,
    handleDelete,
    commitPendingImport,
    clearPendingImport,
  } = useRigImportExport({
    rigs,
    setRigs,
    activeRigId,
    setActiveRigId,
    rigLoaded,
    allowMultipleActiveRigs: prefs.allowMultipleActiveRigs ?? false,
    setRigName,
    setActiveLightsConfig: seedForm,
    myFixtureLibrary,
    setMyFixtureLibrary,
    onBeforeDiscardingUnsaved: tryConfirmUnsaved,
    isDirty,
    showToast,
    confirm,
  })

  //  Handlers for Updating Lights
  const handleLightChange = (updatedLight: DmxLight) => {
    setAllPrimaryLights((prev) =>
      prev.map((l) => (l.id === updatedLight.id ? { ...updatedLight } : l)),
    )
  }

  const drag = useLightsLayoutDrag(allPrimaryLights, setAllPrimaryLights)

  const handleLightClick = (lightPosition: number) => {
    setHighlightedLight(lightPosition)
  }

  const handleSaveChanges = async () => {
    if (!activeRigId) {
      log.error('No rig selected')
      return
    }

    const sentWorkingConfig = currentLightingConfig
    const sentName = rigName
    const updatedConfig = buildRigConfigForSave(
      allPrimaryLights,
      selectedStrobe,
      selectedCount,
      selectedLayout,
    )

    const currentRig = rigs.find((r) => r.id === activeRigId)
    if (!currentRig) {
      showToast('No rig selected to save.', 'error', 4000)
      return
    }

    // Trimmed here as main trims it, so a fallback to this rig stores the name main stored.
    const updatedRig: DmxRig = {
      ...currentRig,
      name: rigName.trim(),
      config: updatedConfig,
    }

    try {
      const result = await saveDmxRig(updatedRig)
      if (!result.success) {
        showToast(result.error, 'error', 5000)
        return
      }

      // getDmxRigs() returns the backend-canonical rigs: migration + template-sync run on every
      // rig write and materialize defaults (e.g. config) and recomputed channels that the
      // editor's raw config omits, and main trims the name. Adopt that shape for both atoms so
      // the editor baseline and the saved rig the dirty check compares stay identical. The
      // unsaved indicator then reflects real edits only. Fall back to the local objects if the
      // re-read fails or the rig is gone.
      // The editor takes the answer only while it still shows the saved rig unedited, since the
      // user can pick another rig or keep editing while main restarts. An edit made meanwhile
      // stays in the editor and the page stays unsaved against the rig that landed.
      const applyToEditor = ({ name, config }: DmxRig): void => {
        if (store.get(activeRigIdAtom) !== updatedRig.id) return
        const working = workingRigRef.current
        if (working.name !== sentName) return
        if (!lightingConfigsEqual(working.config, sentWorkingConfig)) return
        seedForm(config)
        setRigName(name)
      }
      try {
        const freshRigs = await getDmxRigs()
        const freshRig = freshRigs.find((r) => r.id === updatedRig.id)
        if (freshRig) {
          setRigs(freshRigs)
          applyToEditor(freshRig)
        } else {
          applyToEditor(updatedRig)
          setRigs((prev) => prev.map((r) => (r.id === updatedRig.id ? updatedRig : r)))
        }
      } catch (err) {
        log.error('Failed to refresh rigs after save, using local config', err)
        applyToEditor(updatedRig)
        setRigs((prev) => prev.map((r) => (r.id === updatedRig.id ? updatedRig : r)))
      }

      const restartError = restartErrorOf(result)
      if (restartError !== undefined) {
        log.error('The restart after saving the rig failed:', restartError)
        showToast(restartFailureMessage(restartError), 'error', 8000)
        return
      }
      setShowSuccessMessage(true)
      hideSuccessMessage.set()
    } catch (error) {
      log.error('Failed to save rig:', error)
      showToast('Failed to save rig.', 'error', 5000)
    }
  }

  // Build Dropdown Options for Assigned to Back
  const assignedToBackOptions = useMemo(() => {
    const opts = [{ value: 'None', label: 'None' }]
    for (let i = 1; i < (selectedCount || 0); i++) {
      opts.push({ value: i.toString(), label: `${i} Light${i > 1 ? 's' : ''}` })
    }
    return opts
  }, [selectedCount])

  const { frontCount, backCount } = splitLights(selectedCount || 0, assignedToBack)

  return (
    <div>
      {pendingImport !== null && (
        <ImportRigModal
          key={pendingImport.sourceBasename}
          isOpen
          sourceBasename={pendingImport.sourceBasename}
          defaultName={pendingImport.defaultName}
          existingRigNamesLower={new Set(rigs.map((r) => r.name.trim().toLowerCase()))}
          summary={pendingImport.summary}
          takesOverFrom={importTakesOverFrom}
          onCancel={clearPendingImport}
          onSave={(name) => void commitPendingImport(name)}
        />
      )}
      <LightsLayoutIntro />

      {/* Check if any lights are configured at all */}
      {myFixtureLibrary.length === 0 || myFixtures.length === 0 ? (
        <>
          {advancedModeEnabled && (
            <div className="mb-6 p-4 bg-gray-50 dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700">
              <ImportRigButton onImport={() => void handleImport()} writesHeld={writesHeld} />
            </div>
          )}
          {myFixtureLibrary.length === 0 ? (
            <div className="mt-8 text-center text-lg font-semibold text-red-600">
              You need to configure some lights first.
            </div>
          ) : (
            <div className="mt-8 text-center text-lg font-semibold text-orange-600">
              You have configured lights, but they need valid channel assignments. <br />
              Please go to Light Templates and assign channel values greater than 0 to all channels
              for your lights.
            </div>
          )}
        </>
      ) : (
        <>
          {advancedModeEnabled && (
            <LightsLayoutRigSection
              rigs={rigs}
              activeRigId={activeRigId}
              setActiveRigId={setActiveRigId}
              rigName={rigName}
              setRigName={setRigName}
              onBeforeDiscardingUnsaved={tryConfirmUnsaved}
              onNewRig={() => void handleNewRig()}
              onDuplicate={() => void handleDuplicate()}
              onDelete={() => void handleDelete()}
              onImport={() => void handleImport()}
              onExport={() => void handleExport()}
              writesHeld={writesHeld}
              rigLoaded={rigLoaded}
            />
          )}

          {!rigLoaded && (
            <p role="status" className="mb-4 text-sm text-gray-600 dark:text-gray-400">
              {rigReadFailed ? 'Could not load the rig.' : 'Loading the rig…'}
            </p>
          )}
          <fieldset disabled={!rigLoaded} aria-busy={!rigLoaded} className="min-w-0">
            <LightsLayoutForm
              selectedCount={selectedCount}
              setSelectedCount={setSelectedCount}
              selectedLayout={selectedLayout}
              setSelectedLayout={setSelectedLayout}
              assignedToBack={assignedToBack}
              setAssignedToBack={setAssignedToBack}
              assignedToBackOptions={assignedToBackOptions}
              availableLayouts={availableLayouts}
              allPrimaryLightsCountBack={allPrimaryLights.filter((l) => l.group === 'back').length}
              selectedStrobe={selectedStrobe}
              setSelectedStrobe={setSelectedStrobe}
              dedicatedStrobeCount={dedicatedStrobeCount}
              setDedicatedStrobeCount={setDedicatedStrobeCount}
            />
          </fieldset>

          {rigLoaded && (
            <>
              <LightLayoutPreview
                layoutId={selectedLayout}
                frontCount={frontCount}
                backCount={backCount}
                highlightedLight={highlightedLight}
                selectedStrobe={selectedStrobe}
              />

              <LightsLayoutCanvas
                drag={drag}
                sharedRigChannels={sharedRigChannels}
                accessoryConflicts={accessoryConflicts}
                rigName={rigName}
                selectedLayout={selectedLayout}
                selectedStrobe={selectedStrobe}
                allPrimaryLights={allPrimaryLights}
                currentLightingConfig={currentLightingConfig}
                myFixtures={myFixtures}
                fixtureLibrary={myFixtureLibrary}
                activeRigId={activeRigId}
                highlightedLight={highlightedLight}
                onLightClick={handleLightClick}
                onLightChange={handleLightChange}
              />
            </>
          )}

          {/* Success Message */}
          {showSuccessMessage && (
            <div className="mb-4 p-3 bg-green-100 border border-green-400 text-green-800 rounded-sm">
              Changes saved successfully!
            </div>
          )}

          {/* Save Button */}
          <button
            onClick={() => void holdRigWrite(handleSaveChanges)}
            disabled={writesHeld || !rigLoaded}
            className="px-4 py-2 bg-blue-500 text-white rounded-sm hover:bg-blue-600 disabled:opacity-50 mt-4 mb-10">
            Save Changes
          </button>
        </>
      )}
    </div>
  )
}

export default LightsLayout
