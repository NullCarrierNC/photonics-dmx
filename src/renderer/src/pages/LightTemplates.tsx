import { useState } from 'react'
import { useAtom, useAtomValue } from 'jotai'
import equal from 'fast-deep-equal'
import { FaChevronCircleDown, FaChevronCircleRight } from 'react-icons/fa'

import LightSettingsModal from '../components/LightSettingsModal'
import LightChannelsPreview from '../components/LightChannelsPreview'
import {
  anchorChannel,
  DmxFixture,
  DmxRig,
  FixtureTypes,
  isCustomFixture,
  isSavedFixture,
} from '../../../photonics-dmx/types'
import { dmxRigsAtom, myDmxLightsAtom, sortedMyDmxLightsAtom } from '@renderer/atoms'
import { templatePlacesRigLights } from '../../../photonics-dmx/helpers/rigTemplateSync'
import { saveMyLights } from '../ipcApi'
import { restartErrorOf, restartFailureMessage } from '../ipc/ipcResult'
import { useToast } from '../hooks/useToast'
import { useConfirm } from '../hooks/useConfirm'
import { useUnloadGuard } from '../hooks/useUnloadGuard'
import { createLogger } from '../../../shared/logger'

const log = createLogger('LightTemplates')

/** Whether any light in any rig is built from the template with this id. */
function placedInARig(rigs: DmxRig[], templateId: string): boolean {
  return rigs.some(({ config }) =>
    [...config.frontLights, ...config.backLights, ...config.strobeLights].some(
      (light) => light.fixtureId === templateId,
    ),
  )
}

/** The DMX Setup tab where each kind of fixture gets its channel template. */
const LightTemplates = () => {
  const { showToast } = useToast()
  const confirm = useConfirm()
  const [myLights, setMyLights] = useAtom(myDmxLightsAtom)
  const [myLightsSorted] = useAtom(sortedMyDmxLightsAtom)
  const rigs = useAtomValue(dmxRigsAtom)

  const [currentLight, setCurrentLight] = useState<DmxFixture | null>(null)
  /**
   * The light as it was when the editor opened. Dismissing a modal is easy enough to do by accident
   * that discarding a channel map on a stray backdrop click would be a real loss, so this is what
   * "has anything changed?" is measured against. One baseline serves both a new light (its seed) and
   * an existing one (its saved state).
   */
  const [editorBaseline, setEditorBaseline] = useState<DmxFixture | null>(null)
  const [saving, setSaving] = useState(false)
  const [strobeNoteOpen, setStrobeNoteOpen] = useState(false)
  const hasUnsavedChanges = !equal(currentLight, editorBaseline)
  useUnloadGuard(hasUnsavedChanges)

  const openEditor = (light: DmxFixture) => {
    setCurrentLight(light)
    setEditorBaseline(light)
  }

  const closeEditor = () => {
    setCurrentLight(null)
    setEditorBaseline(null)
  }

  const createNewLight = () => {
    openEditor({
      id: null, // Set id to null for new light
      fixture: FixtureTypes.RGB,
      name: 'RGB',
      position: -1,
      label: 'An RGB Light',
      isStrobeEnabled: false,
      channels: { red: 0, green: 0, blue: 0, masterDimmer: 0 },
    })
  }

  /**
   * Writes the library, putting `previous` back and saying so if the write is refused or throws.
   * The caller has already applied the new library optimistically. A write that landed and whose
   * controller restart failed counts as saved, and says the lights did not restart.
   */
  const persistLibrary = async (next: DmxFixture[], previous: DmxFixture[]): Promise<boolean> => {
    try {
      const result = await saveMyLights(next)
      if (result.success) {
        const restartError = restartErrorOf(result)
        if (restartError !== undefined) {
          log.error('The restart after saving the light library failed:', restartError)
          showToast(restartFailureMessage(restartError), 'error', 8000)
        }
        return true
      }
      showToast(result.error, 'error', 5000)
    } catch (error) {
      log.error('Failed to save the light library', error)
      showToast('Failed to save the light library.', 'error', 5000)
    }
    setMyLights(previous)
    return false
  }

  /**
   * Asks before saving a light that rigs use while it has no channel to address them by: a master
   * dimmer, or a first channel on a custom light. The rig lights built from it are placed by that
   * channel, so they stay dark without one. The user can still save it.
   */
  const confirmNoAddressChannel = async (light: DmxFixture): Promise<boolean> => {
    if (templatePlacesRigLights(light) || !light.id || !placedInARig(rigs, light.id)) return true
    return confirm({
      title: 'Channel not set',
      message: isCustomFixture(light)
        ? `${light.name} has no first channel yet. Lights in your rigs that use ${light.name} ` +
          `stay dark until it has one.`
        : `Master Dimmer has no DMX channel yet. Lights in your rigs that use ${light.name} stay ` +
          `dark until ${light.name} has a Master Dimmer.`,
      confirmLabel: 'Save anyway',
      cancelLabel: 'Keep editing',
    })
  }

  /**
   * Asks before saving a custom light that rigs use once its first channel is on another channel
   * number. The rig lights built from it keep their address, which is that channel's, so each of
   * their other channels lands on a different DMX channel.
   */
  const confirmAddressChannelMoved = async (light: DmxFixture): Promise<boolean> => {
    if (!isCustomFixture(light) || !light.id || !placedInARig(rigs, light.id)) return true
    const saved = myLights.find((l) => l.id === light.id)
    const before = saved ? anchorChannel(saved) : 0
    const after = anchorChannel(light)
    if (before === 0 || after === 0 || before === after) return true
    return confirm({
      title: 'First channel moved',
      message:
        `Lights in your rigs that use ${light.name} are addressed by its first channel, which ` +
        `moved from channel ${before} to channel ${after}. They keep their address, so their ` +
        `other channels move to different DMX channels.`,
      confirmLabel: 'Save anyway',
      cancelLabel: 'Keep editing',
    })
  }

  const handleSave = async () => {
    if (!currentLight || saving) return
    if (!(await confirmNoAddressChannel(currentLight))) return
    if (!(await confirmAddressChannelMoved(currentLight))) return
    const lightToSave: DmxFixture = {
      ...currentLight,
      id: isSavedFixture(currentLight) ? currentLight.id : crypto.randomUUID(),
    }
    // Kept on the working copy, so a save retried after a refusal writes the same light.
    setCurrentLight(lightToSave)

    const existingIndex = myLights.findIndex((light) => light.id === lightToSave.id)
    const nextLibrary =
      existingIndex >= 0
        ? (() => {
            const u = [...myLights]
            u[existingIndex] = lightToSave
            return u
          })()
        : [...myLights, lightToSave]

    // Optimistic update with rollback: if the persist fails, restore the previous library so the UI
    // doesn't keep showing an unsaved state that isn't on disk.
    const previousLibrary = myLights
    setMyLights(nextLibrary)
    setSaving(true)
    const saved = await persistLibrary(nextLibrary, previousLibrary).finally(() => setSaving(false))
    if (!saved) return
    closeEditor()
  }

  const handleDelete = async () => {
    if (!currentLight?.id || saving) return
    const confirmed = await confirm({
      title: 'Confirm Delete',
      message: 'Are you sure you want to delete this light?',
      confirmLabel: 'Delete',
      danger: true,
    })
    if (!confirmed) return

    const previousLibrary = myLights
    const updatedMyLights = myLights.filter((light) => light.id !== currentLight.id)
    setMyLights(updatedMyLights)
    setSaving(true)
    const deleted = await persistLibrary(updatedMyLights, previousLibrary).finally(() =>
      setSaving(false),
    )
    if (!deleted) return
    closeEditor()
  }

  const handleCancel = async () => {
    if (hasUnsavedChanges) {
      const discard = await confirm({
        title: 'Discard changes?',
        message: 'This light has unsaved changes. Closing the editor will lose them.',
        confirmLabel: 'Discard',
        danger: true,
      })
      if (!discard) return
    }
    closeEditor()
  }

  const isExistingLight =
    currentLight && currentLight.id && myLights.some((light) => light.id === currentLight.id)

  return (
    <div>
      {/* prettier-ignore */}
      <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
        Here you define the types of lights in your setup and map their DMX channels. Create{' '}
        <em>one</em> light for each unique type of fixture in your setup. Follow your light's manual
        to assign the channels. The light templates you create here will be available in the{' '}
        <em>Light Layout</em> tab, where you assign the actual starting channel for each light in your rig.
      </p>

      <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
        You <em>must</em> assign a channel value to all channels for a light to be valid. Invalid
        lights will have a red background and won't be usable in Light Layout.
      </p>
      <p className="mb-6 italic font-bold text-orange-400  text-[9pt]">
        Gobo (colour wheel) based lights are not supported.
      </p>

      <h3 className="text-lg font-medium mb-3 text-gray-800 dark:text-gray-200">
        Assigning Channels
      </h3>
      <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
        Refer to your light's manual to get the DMX channel map and apply it here. E.g. if your
        light's manual says that the Master Dimmer is on channel 1, the Red channel is 2, the Green
        channel is 3, and the Blue channel is 4, then you would assign 1 to Master Dimmer, 2 to Red,
        3 to Green, and 4 to Blue in your template.
      </p>
      <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
        Don't assign the same light twice here: in Light Layout you can assign this template to as
        many different physical lights as you want. This is for defining the channel relationships.
      </p>
      <p className="text-sm text-gray-600 dark:text-gray-400 mb-6">
        If your light has additional colour channels like White, Amber, etc, pick RGB as the base
        and then you can add the additional channels to the base RGB ones.
      </p>

      <div className="text-sm text-gray-600 dark:text-gray-400 mb-6">
        <button
          type="button"
          className="flex flex-row gap-2 items-center text-left mb-2"
          aria-expanded={strobeNoteOpen}
          onClick={() => setStrobeNoteOpen(!strobeNoteOpen)}>
          <span>
            <strong>Note on Strobes:</strong> there are four possible strobe configurations
          </span>
          {strobeNoteOpen ? <FaChevronCircleDown size={16} /> : <FaChevronCircleRight size={16} />}
        </button>
        {strobeNoteOpen && (
          <ol className="mt-0 mb-0 ml-6 list-decimal list-outside space-y-2 pl-2 marker:font-normal marker:text-gray-700 dark:marker:text-gray-300">
            <li className="pl-1">No strobes: strobe effects are just ignored.</li>
            <li className="pl-1">
              <span className="font-medium">Physical Strobe</span>: DMX fixtures specifically
              designed as a strobe light. They flash on strobe cues in a rig set to Dedicated Strobe
              Lights or Strobe Enabled Lights.
            </li>
            <li className="pl-1">
              <span className="font-medium text-green-600 dark:text-green-400">
                Strobe Enabled Lights
              </span>
              : Regular RGB PAR lights that also act as strobes. The flashing is achieved by
              manually flashing the DMX colour channels. This works for most lights, but the speed
              of the strobe is limited by your hardware and DMX refresh speeds. This is the
              recommended mode.
            </li>
            <li className="pl-1">
              <span className="font-medium text-orange-600 dark:text-orange-400">
                Strobe Channels
              </span>
              : Regular RGB PAR lights that have a dedicated strobe channel. The flashing is
              achieved by the light's hardware itself. This generally provides the fastest strobe
              speeds, but is difficult to exactly match in-game. No two lights use the same speed
              values, so you will have to experiment with the values to get the best result. If you
              have a mix of makes/models of lights, this is even more difficult to sync up. We
              recommend using Strobe Enabled Lights.
            </li>
          </ol>
        )}
      </div>

      <h2 className="text-xl font-semibold mb-2 text-gray-800 dark:text-gray-200">
        Current Lights
      </h2>

      {myLightsSorted.length > 0 ? (
        <div
          className="grid gap-4 mb-6"
          style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))' }}>
          {myLightsSorted.map((light, index) => (
            <LightChannelsPreview
              key={light.id || index}
              light={light}
              onSelect={() => openEditor(light)}
              isHighlighted={false}
            />
          ))}
        </div>
      ) : (
        <div className="flex flex-col items-start">
          <p className="text-sm text-gray-500 mb-4">No lights configured</p>
        </div>
      )}

      <button
        onClick={createNewLight}
        className="px-4 py-2 bg-blue-500 text-white rounded-sm hover:bg-blue-600">
        + Light
      </button>

      <LightSettingsModal
        isOpen={currentLight !== null}
        light={currentLight}
        onChange={setCurrentLight}
        onSave={() => void handleSave()}
        saving={saving}
        onCancel={() => void handleCancel()}
        onDelete={isExistingLight ? () => void handleDelete() : undefined}
      />
    </div>
  )
}

export default LightTemplates
