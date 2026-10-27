import React, { useEffect, useState, useCallback, useRef } from 'react'
import { useAtom, useAtomValue } from 'jotai'
import { audioListenerEnabledAtom, lightingPrefsAtom, liveInputAtom } from '@renderer/atoms'
import { usePreviewRigPicker } from '@renderer/hooks/usePreviewRigPicker'
import { EffectSelector } from '../../../photonics-dmx/types'
import type { PostProcessing } from '../../../photonics-dmx/cues/types/cueTypes'
import EffectsDropdown from '../components/EffectSelector'
import CuePreviewYarg from '@renderer/components/CuePreviewYarg'
import CuePreviewAudio from '@renderer/components/CuePreviewAudio'
import StrobeChannelPreviewNotice from '@renderer/components/StrobeChannelPreviewNotice'
import {
  DockedLightsDmxPreview,
  LiveLightsDmxChannelsPreview,
} from '@renderer/components/LiveDmxPreview'
import DmxRigSelector from '@renderer/components/DmxRigSelector'
import { useTimeoutEffect } from '../utils/useTimeout'
import CueRegistrySelector from '@renderer/components/CueRegistrySelector'
import StageKitLedPanel from '@renderer/components/StageKitLedPanel'
import CueSimulationAbout from './CueSimulation/CueSimulationAbout'
import CueSimulationActions from './CueSimulation/CueSimulationActions'
import CueSimulationGameType from './CueSimulation/CueSimulationGameType'
import CueSimulationInstrument from './CueSimulation/CueSimulationInstrument'
import CueSimulationMotion from './CueSimulation/CueSimulationMotion'
import CueSimulationPostProcessing from './CueSimulation/CueSimulationPostProcessing'
import CueSimulationStarPower, {
  type StarPowerPlayer,
  useStarPowerToggles,
} from './CueSimulation/CueSimulationStarPower'
import {
  startTestEffect,
  startRb3TestEffect,
  stopTestEffect,
  getCueGroups,
  getRb3CueGroups,
  simulateBeat,
  simulateKeyframe,
  simulateMeasure,
  simulateInstrumentNote,
  simulatePostProcessing,
  simulateStarPower,
  stopMotionCueSimulation,
} from '../ipcApi'
import { useDmxPreview } from '@renderer/hooks/useDmxPreview'
import PreviewRigStatusMessage from '@renderer/components/PreviewRigStatusMessage'
import { isLifecycleBusy, useLifecyclePhase } from '@renderer/hooks/useLifecyclePhase'
import { createLogger } from '../../../shared/logger'
import {
  instrumentNotePayload,
  simulationContext,
  type SimulationContext,
} from './CueSimulation/simulationPayload'
import { useSimulationSettings, type GroupOrigin } from './CueSimulation/useSimulationSettings'

const log = createLogger('CueSimulation')

type CueRegistryType = 'YARG' | 'RB3E'

type CueGroup = {
  id: string
  name: string
  description: string
  cueTypes: string[]
}

const isYargVisualCueGroup = (g: CueGroup) => g.cueTypes.length > 0

/** Cue groups come from the YARG registry or the separate RB3 cue registry, by selected game type. */
const fetchCueGroupsForRegistry = (registryType: CueRegistryType) =>
  registryType === 'RB3E' ? getRb3CueGroups() : getCueGroups()

const CueSimulation: React.FC = () => {
  const [isAudioReactiveEnabled] = useAtom(audioListenerEnabledAtom)
  // A live input owns the rig chains, and main refuses every simulation while one runs.
  const liveInput = useAtomValue(liveInputAtom)
  // Main refuses a simulation outside a running graph too, so the actions hold until it runs.
  const controllersBusy = isLifecycleBusy(useLifecyclePhase())
  const locked = liveInput !== null || controllersBusy
  const [startRefusal, setStartRefusal] = useState<string | null>(null)
  const [lightingPrefs] = useAtom(lightingPrefsAtom)
  const advancedModeEnabled = lightingPrefs.advancedModeEnabled ?? false
  const venuePostProcessingEnabled = lightingPrefs.venuePostProcessingEnabled ?? true
  const [selectedEffect, setSelectedEffect] = useState<EffectSelector | null>(null)
  const [selectedRegistryType, setSelectedRegistryType] = useState<CueRegistryType>('YARG')
  const [selectedGroup, setSelectedGroup] = useState<string>('Select')
  const [selectedGroupId, setSelectedGroupId] = useState<string>('')
  const [currentGroup, setCurrentGroup] = useState<CueGroup | null>(null)
  const [isAboutOpen, setIsAboutOpen] = useState(false)
  const rigPicker = usePreviewRigPicker()
  const { selectedRig, rigConfig, status: previewRigStatus } = useDmxPreview()
  const [selectedVenueSize, setSelectedVenueSize] = useState<'NoVenue' | 'Small' | 'Large'>('Large')
  const [selectedBpm, setSelectedBpm] = useState<number>(120)

  // State for instrument simulation
  const [selectedInstrument, setSelectedInstrument] = useState<
    'guitar' | 'bass' | 'keys' | 'drums'
  >('guitar')

  const [selectedPostProcessing, setSelectedPostProcessing] = useState<PostProcessing>('Default')

  // State for manual simulation indicators
  const [showBeatIndicator, setShowBeatIndicator] = useState(false)
  const [showMeasureIndicator, setShowMeasureIndicator] = useState(false)
  const [showKeyframeIndicator, setShowKeyframeIndicator] = useState(false)

  // Reset indicators after timeout
  const resetBeatIndicator = useCallback(() => setShowBeatIndicator(false), [])
  const resetMeasureIndicator = useCallback(() => setShowMeasureIndicator(false), [])
  const resetKeyframeIndicator = useCallback(() => setShowKeyframeIndicator(false), [])

  // Set up auto-reset timeouts for indicators
  // The delay is null when indicator is off, and set to 200ms when indicator is turned on
  useTimeoutEffect(resetBeatIndicator, showBeatIndicator ? 200 : null)
  useTimeoutEffect(resetMeasureIndicator, showMeasureIndicator ? 200 : null)
  useTimeoutEffect(resetKeyframeIndicator, showKeyframeIndicator ? 200 : null)

  const postProcessingSimulationActiveRef = useRef(false)
  // Whether a cue this page started or simulated may still run in main, until a stop. Each start,
  // simulated cue and stop bumps the generation, so a refused start puts back what it found only
  // while nothing has happened since.
  const testCueRunningRef = useRef(false)
  const testCueGenerationRef = useRef(0)
  const [testCueStops, setTestCueStops] = useState(0)

  const advancedModeWasEnabledRef = useRef(advancedModeEnabled)
  useEffect(() => {
    const wasEnabled = advancedModeWasEnabledRef.current
    advancedModeWasEnabledRef.current = advancedModeEnabled
    if (wasEnabled && !advancedModeEnabled) {
      stopMotionCueSimulation().catch((error) => {
        log.error('Error stopping motion cue simulation when Advanced Mode is disabled', error)
      })
    }
  }, [advancedModeEnabled])

  // With the preference off the publisher stops applying the effect but keeps the one YARG last
  // reported, so clear the picker rather than leave it naming an effect nothing is showing.
  useEffect(() => {
    if (venuePostProcessingEnabled) return
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reset when the preference turns off
    setSelectedPostProcessing('Default')
  }, [venuePostProcessingEnabled])

  // Main returns a simulated look to Default when an input takes the rig, and the picker follows.
  const anyInputLive = liveInput !== null
  useEffect(() => {
    if (!anyInputLive) return
    postProcessingSimulationActiveRef.current = false
    // eslint-disable-next-line react-hooks/set-state-in-effect -- main reset the simulated look
    setSelectedPostProcessing('Default')
  }, [anyInputLive])

  // Cleanup effect: stop any running test effects when component unmounts
  useEffect(() => {
    return () => {
      // Stop any running test effects when leaving the page
      stopTestEffect().catch((error) => {
        log.error('Error stopping test effect on unmount:', error)
      })
      stopMotionCueSimulation().catch((error) => {
        log.error('Error stopping motion cue simulation on unmount:', error)
      })
      // Only release a simulated effect this page successfully applied.
      if (postProcessingSimulationActiveRef.current) {
        simulatePostProcessing('Default').catch((error) => {
          log.error('Error clearing simulated post-processing on unmount:', error)
        })
      }
    }
  }, [])

  // The page remembers what was last simulated.
  const settings = useSimulationSettings(
    {
      registryType: selectedRegistryType,
      groupId: selectedGroupId,
      effect: selectedEffect,
      venueSize: selectedVenueSize,
      bpm: selectedBpm,
      instrument: selectedInstrument,
    },
    {
      setRegistryType: setSelectedRegistryType,
      setVenueSize: setSelectedVenueSize,
      setBpm: setSelectedBpm,
      setInstrument: setSelectedInstrument,
      setEffect: setSelectedEffect,
    },
  )
  const { groupShown, releaseHeldGroup } = settings

  const handleEffectSelect = useCallback(
    async (effect: EffectSelector) => {
      log.info('Effect selected:', effect)
      releaseHeldGroup()
      setSelectedEffect(effect)
    },
    [releaseHeldGroup],
  )

  const handleTestEffect = async () => {
    if (!selectedEffect) {
      log.info('No effect selected')
      return
    }

    const runningBefore = testCueRunningRef.current
    const generation = ++testCueGenerationRef.current
    testCueRunningRef.current = true
    const refused = (): void => {
      if (testCueGenerationRef.current === generation) testCueRunningRef.current = runningBefore
    }
    try {
      const fire = selectedRegistryType === 'RB3E' ? startRb3TestEffect : startTestEffect
      const result = await fire(
        selectedEffect.id,
        selectedVenueSize,
        selectedBpm,
        selectedGroupId || undefined,
      )
      if (!result.success) {
        log.error('Failed to start test effect:', result.error)
        refused()
        setStartRefusal(result.error ?? 'Main refused it')
      } else {
        setStartRefusal(null)
      }
    } catch (error) {
      log.error('Error starting test effect:', error)
      refused()
      setStartRefusal(error instanceof Error ? error.message : String(error))
    }
  }

  const handleStopTestEffect = useCallback(async () => {
    try {
      if (await stopTestEffect()) {
        testCueRunningRef.current = false
        testCueGenerationRef.current += 1
        setTestCueStops((stops) => stops + 1)
      }
    } catch (error) {
      log.error('Error stopping test effect:', error)
    }
  }, [])

  /** A test cue belongs to the group and game type it started under, so a change stops it. */
  const stopTestCueForSelection = useCallback(() => {
    if (testCueRunningRef.current) void handleStopTestEffect()
  }, [handleStopTestEffect])

  const handlePostProcessingChange = async (state: PostProcessing) => {
    const previous = selectedPostProcessing
    setSelectedPostProcessing(state)
    try {
      const applied = await simulatePostProcessing(state)
      if (applied === true) {
        postProcessingSimulationActiveRef.current = state !== 'Default'
      } else {
        setSelectedPostProcessing(previous)
        log.warn('Post-processing simulation refused while live input owns the lights')
      }
    } catch (error) {
      setSelectedPostProcessing(previous)
      log.error('Error simulating post-processing:', error)
    }
  }

  const simulationContextNow = (): SimulationContext =>
    simulationContext(selectedVenueSize, selectedBpm, selectedGroupId, selectedEffect)

  /** A simulated event main ran with an effect leaves that cue running there until a stop. */
  const simulatedCueDispatched = (context: SimulationContext): void => {
    if (!context.effectId) return
    testCueGenerationRef.current += 1
    testCueRunningRef.current = true
  }

  // A lamp lights only for an event main ran, and its useTimeoutEffect turns it off again.
  const simulateSongEvent = async (
    kind: string,
    simulate: (context: SimulationContext) => Promise<boolean>,
    lightLamp: (on: boolean) => void,
  ) => {
    try {
      const context = simulationContextNow()
      if ((await simulate(context)) === true) {
        simulatedCueDispatched(context)
        lightLamp(true)
      } else log.warn(`Main refused the simulated ${kind}`)
    } catch (error) {
      log.error(`Error simulating a ${kind}:`, error)
    }
  }
  const handleSimulateBeat = () => simulateSongEvent('beat', simulateBeat, setShowBeatIndicator)
  const handleSimulateKeyframe = () =>
    simulateSongEvent('keyframe', simulateKeyframe, setShowKeyframeIndicator)
  const handleSimulateMeasure = () =>
    simulateSongEvent('measure', simulateMeasure, setShowMeasureIndicator)

  const handleSimulateInstrumentNote = async (noteType: string) => {
    try {
      const context = simulationContextNow()
      const result = await simulateInstrumentNote(
        instrumentNotePayload(context, selectedInstrument, noteType),
      )
      if (result.success) simulatedCueDispatched(context)
    } catch (error) {
      log.error('Error simulating instrument note:', error)
    }
  }

  // Star power stays on in main until a stop, so a switch main took leaves a cue for it to end.
  const handleSimulateStarPower = async (
    player: StarPowerPlayer,
    active: boolean,
    players: StarPowerPlayer,
  ): Promise<boolean> => {
    const result = await simulateStarPower({ ...simulationContextNow(), player, active, players })
    if (!result.success) {
      log.warn(`Main refused the simulated star power: ${result.error ?? 'no reason given'}`)
      return false
    }
    testCueGenerationRef.current += 1
    testCueRunningRef.current = true
    return true
  }
  const starPower = useStarPowerToggles(handleSimulateStarPower, `${testCueStops}:${locked}`)

  const handleRegistryChange = (type: CueRegistryType) => {
    if (type === selectedRegistryType) return
    releaseHeldGroup()
    stopTestCueForSelection()
    // Switching registry invalidates the current group/effect (different registries, different
    // group ids); clear so the selector re-inits against the newly chosen registry.
    setSelectedRegistryType(type)
    setSelectedGroup('')
    setSelectedGroupId('')
    setSelectedEffect(null)
    // RB3 mode hides the post-processing control, so clear the effect it was holding.
    if (selectedPostProcessing !== 'Default') {
      void handlePostProcessingChange('Default')
    }
  }

  // Memoize handleGroupChange to prevent unnecessary re-renders/calls from CueRegistrySelector
  const handleGroupChange = useCallback(
    async (groupIds: string[], origin: GroupOrigin) => {
      // Handle group selection - only single groups are supported
      if (groupIds.length === 1) {
        const groupId = groupIds[0]
        if (groupId !== selectedGroupId) stopTestCueForSelection()
        // Clear selected effect when group changes so EffectsDropdown will show "- Select -"
        setSelectedEffect(null)

        try {
          const allGroups = await fetchCueGroupsForRegistry(selectedRegistryType)
          const group = allGroups.find((g: CueGroup) => g.id === groupId && isYargVisualCueGroup(g))
          if (!group) {
            setSelectedGroup('')
            setSelectedGroupId('')
            return
          }
          groupShown(groupId, origin)
          setSelectedGroupId(groupId)
          const displayName = group.name
          // Only update state if the selection actually changed
          setSelectedGroup((prevSelectedGroup) => {
            if (prevSelectedGroup !== displayName) {
              return displayName
            }
            return prevSelectedGroup
          })
        } catch (error) {
          log.error('Error fetching group details:', error)
          setSelectedGroup('')
          setSelectedGroupId('')
        }
      } else {
        // No group selected - reset to empty state
        stopTestCueForSelection()
        setSelectedGroup('')
        setSelectedGroupId('')
        setSelectedEffect(null)
      }
    },
    [setSelectedGroup, selectedRegistryType, selectedGroupId, groupShown, stopTestCueForSelection],
  )

  // Fetch current group info when selected group changes
  useEffect(() => {
    const fetchGroupInfo = async () => {
      try {
        if (!selectedGroupId) {
          // For no group selected state, show a synthetic group description
          setCurrentGroup({
            id: 'none',
            name: 'No Group Selected',
            description: 'Please select a cue group to view its effects.',
            cueTypes: [],
          })
          setSelectedEffect(null) // Clear selected effect when no group is selected
        } else {
          // Single group selection
          const groups = await fetchCueGroupsForRegistry(selectedRegistryType)
          const group = groups.find(
            (g: CueGroup) => g.id === selectedGroupId && isYargVisualCueGroup(g),
          )
          if (group) {
            setCurrentGroup(group)

            // Don't fetch effects here - let the EffectsDropdown handle it
          } else {
            setSelectedGroupId('')
            setSelectedGroup('')
            setSelectedEffect(null)
            setCurrentGroup({
              id: 'none',
              name: 'No Group Selected',
              description: 'Please select a cue group to view its effects.',
              cueTypes: [],
            })
          }
        }
      } catch (error) {
        log.error('Error fetching group info:', error)
      }
    }

    if (selectedGroup) {
      void fetchGroupInfo()
    }
  }, [selectedGroup, selectedGroupId, selectedRegistryType])

  // Post-processing is a YARG venue signal, so RB3 mode has nothing to drive it, and the preference
  // being off means output would ignore whatever was picked.
  const showPostProcessing = selectedRegistryType !== 'RB3E' && venuePostProcessingEnabled

  return (
    <div className="p-6 w-full mx-auto bg-gray-100 dark:bg-gray-800 text-gray-900 dark:text-gray-200">
      <h1 className="text-2xl font-bold mb-4 text-gray-800 dark:text-gray-200">Cue Simulation</h1>

      {settings.saveError && (
        <p className="mb-4 text-sm text-red-600 dark:text-red-400" role="alert">
          {settings.saveError}
        </p>
      )}

      <CueSimulationAbout isOpen={isAboutOpen} onToggle={() => setIsAboutOpen(!isAboutOpen)} />

      {rigPicker.offered && <DmxRigSelector {...rigPicker} />}

      <div className="my-6">
        <h2 className="text-xl font-bold mb-2 text-gray-800 dark:text-gray-200">
          Simulation Settings
        </h2>
        {isAudioReactiveEnabled ? (
          <div className="text-sm text-gray-700 dark:text-gray-300 mb-1">
            <p className="mb-2">
              Reactive Audio mode is enabled. Cue Simulation does not apply when using
              audio-reactive lighting.
            </p>
            <p>
              To choose which audio-reactive cue drives the DMX output and view live preview, use{' '}
              <strong>DMX Preview</strong>. Lighting will follow real-time audio analysis from your
              microphone or system audio input.
            </p>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-end gap-4">
              <div>
                <CueRegistrySelector
                  onRegistryChange={handleRegistryChange}
                  onGroupChange={(groupIds, origin) => void handleGroupChange(groupIds, origin)}
                  selectedVenueSize={selectedVenueSize}
                  onVenueSizeChange={setSelectedVenueSize}
                  selectedBpm={selectedBpm}
                  onBpmChange={setSelectedBpm}
                  selectedGroupId={selectedGroupId}
                  preferredGroupId={settings.heldGroupId}
                  selectedRegistryType={selectedRegistryType}
                  ready={settings.restored}
                  leading={
                    <CueSimulationGameType
                      value={selectedRegistryType}
                      onChange={handleRegistryChange}
                    />
                  }
                />
              </div>
              <div className="w-64 max-w-full">
                <EffectsDropdown
                  onSelect={(effect) => void handleEffectSelect(effect)}
                  groupId={selectedGroupId}
                  value={selectedEffect?.id}
                  disabled={!selectedGroupId}
                  registryType={selectedRegistryType}
                />
              </div>
            </div>

            {currentGroup && (
              <div className="mt-2 text-sm text-gray-600 dark:text-gray-400">
                <strong>Group Description:</strong> {currentGroup.description}
              </div>
            )}

            {selectedEffect &&
              selectedEffect.yargDescription &&
              selectedEffect.yargDescription !== 'No description available' && (
                <div className="mt-2 text-sm text-gray-600 dark:text-gray-400">
                  <strong>Effect Description:</strong> {selectedEffect.yargDescription}
                </div>
              )}
          </>
        )}
      </div>

      {!isAudioReactiveEnabled && (
        <>
          {liveInput && (
            <div className="mb-4 p-3 rounded-sm border border-amber-300 dark:border-amber-600 bg-amber-50 dark:bg-amber-900/30 text-sm text-amber-800 dark:text-amber-300">
              {liveInput} is enabled and owns the lights. Disable {liveInput} to simulate cues.
            </div>
          )}
          {startRefusal && (
            <p className="mt-4 text-sm text-red-600 dark:text-red-400" role="alert">
              Could not start the test cue: {startRefusal}
            </p>
          )}
          <CueSimulationActions
            disabled={!selectedEffect || !selectedGroupId || locked}
            stopDisabled={locked}
            onTestEffect={() => void handleTestEffect()}
            onStopTestEffect={() => void handleStopTestEffect()}
            onSimulateBeat={() => void handleSimulateBeat()}
            onSimulateMeasure={() => void handleSimulateMeasure()}
            onSimulateKeyframe={() => void handleSimulateKeyframe()}
            showSongSimulation={selectedRegistryType !== 'RB3E'}
          />
          {/* Main resets the simulated LEDs on every stop and whenever the controllers go down, so
              the panel starts dark again after either. */}
          {selectedRegistryType === 'RB3E' && !liveInput && (
            <StageKitLedPanel
              key={`${testCueStops}:${controllersBusy}`}
              disabled={controllersBusy}
            />
          )}
          {/* RB3 mode has no instrument-note song events: LED state drives it. Main switches every
              player's star power off on each stop and whenever an input or a restart takes the rig,
              so the toggles show off again after any of them. */}
          {selectedRegistryType !== 'RB3E' && (
            <CueSimulationInstrument
              selectedInstrument={selectedInstrument}
              onInstrumentChange={setSelectedInstrument}
              onSimulateNote={(noteType) => void handleSimulateInstrumentNote(noteType)}
              disabled={!selectedGroupId || locked}>
              <CueSimulationStarPower
                active={starPower.active}
                onToggle={starPower.toggle}
                players={starPower.players}
                onPlayersChange={starPower.setPlayers}
                disabled={!selectedGroupId || locked}
              />
            </CueSimulationInstrument>
          )}
          {(showPostProcessing || advancedModeEnabled) && (
            <div className="mt-6 flex flex-col lg:flex-row lg:items-start gap-6">
              {showPostProcessing && (
                <CueSimulationPostProcessing
                  selectedState={selectedPostProcessing}
                  onStateChange={(state) => void handlePostProcessingChange(state)}
                  disabled={locked}
                />
              )}
              {advancedModeEnabled && (
                <CueSimulationMotion
                  platform={selectedRegistryType === 'RB3E' ? 'rb3' : 'yarg'}
                  disabled={locked}
                />
              )}
            </div>
          )}
        </>
      )}

      {selectedRig !== null && rigConfig !== null && (
        <>
          <StrobeChannelPreviewNotice lightingConfig={rigConfig} className="mb-3" />
          <DockedLightsDmxPreview lightingConfig={rigConfig} />
        </>
      )}

      <hr className="my-6 border-gray-200 dark:border-gray-600" />

      {isAudioReactiveEnabled ? (
        <CuePreviewAudio className="mb-0" canPopOut />
      ) : (
        <CuePreviewYarg
          className="mb-0"
          showBeatIndicator={showBeatIndicator}
          showMeasureIndicator={showMeasureIndicator}
          showKeyframeIndicator={showKeyframeIndicator}
          manualBeatType="Manual Beat"
          manualMeasureType="Manual Measure"
          manualKeyframeType="Manual Keyframe"
          simulationMode={true}
        />
      )}

      <hr className="my-6 border-gray-200 dark:border-gray-600" />

      {selectedRig !== null && rigConfig !== null && (
        <>
          <LiveLightsDmxChannelsPreview lightingConfig={rigConfig} />
        </>
      )}
      <PreviewRigStatusMessage
        status={previewRigStatus}
        rigModePrefs={lightingPrefs}
        className="mt-4"
      />
    </div>
  )
}

export default CueSimulation
