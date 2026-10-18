import { atom, getDefaultStore } from 'jotai'
import { atomWithStorage, createJSONStorage } from 'jotai/utils'
import type { AppPreferences } from '../../services/configuration/configurationDefaults'
import {
  DmxFixture,
  DmxRig,
  isSavedFixture,
  normalizeFixtureConfig,
} from '../../photonics-dmx/types'
import type { AudioLightingData } from '../../photonics-dmx/listeners/Audio/AudioTypes'
import type { Rb3RunningMode } from '../../shared/ipc/listenerTypes'
import { Pages } from './types'
import {
  clampDmxOutputRefreshRateHz,
  DMX_OUTPUT_REFRESH_RATE_HZ_DEFAULT,
} from '../../shared/dmxOutputRefresh'

/**
 * Atom for tracking current page in navigation
 */
export const currentPageAtom = atom<Pages>(Pages.Status)

export type DmxSetupTab = 'templates' | 'layout' | 'accessories' | 'console'

/** The DMX Setup page's open tab, kept while the user visits other pages. */
export const dmxSetupTabAtom = atom<DmxSetupTab>('templates')

/**
 * Atom for storing available DmxLight fixture types
 */
export const dmxLightsLibraryAtom = atom<DmxFixture[]>([])

/**
 * Atom for storing user's configured DmxLights
 */
export const myDmxLightsAtom = atom<DmxFixture[]>([])

// Derived atom to sort MyDmxLightsAtom in descending alphabetical order by name
export const sortedMyDmxLightsAtom = atom((get) =>
  [...get(myDmxLightsAtom)].sort((a, b) => a.name.localeCompare(b.name)),
)

export const myValidDmxLightsAtom = atom((get) => {
  // Get the list of DmxLights from myDmxLightsAtom
  const myDmxLights = get(myDmxLightsAtom)

  // Saved templates whose channel values are all greater than 0
  const validDmxLights = myDmxLights.filter(isSavedFixture).filter((DmxLight: DmxFixture) => {
    const { channels } = DmxLight

    // Check if all channel values in the channels object are greater than 0
    const areChannelsValid = Object.values(channels).every((value) => value > 0)

    // Added channels count too: an unassigned (channel 0) extra makes the light unusable in a rig,
    // matching the base-channel rule (a fixed channel's *value* of 0 is fine — only the number).
    const areExtraChannelsValid = (DmxLight.extraChannels ?? []).every((ec) => ec.channel > 0)
    if (!areExtraChannelsValid) {
      return false
    }

    // Include configChannels if they exist and ensure their values are valid
    if (DmxLight.config) {
      const cfg = normalizeFixtureConfig(DmxLight.config)
      const areConfigChannelsValid =
        cfg.panHome >= 0 && cfg.panHome <= 100 && cfg.tiltHome >= 0 && cfg.tiltHome <= 100

      return areChannelsValid && areConfigChannelsValid
    }

    return areChannelsValid
  })

  // Sort the filtered list alphabetically by DmxLight name
  return validDmxLights.sort((a, b) => a.name.localeCompare(b.name))
})

export type ConfirmRequest = {
  title: string
  message: string
  confirmLabel?: string
  cancelLabel?: string
  danger?: boolean
  resolve: (ok: boolean) => void
}

/**
 * When set, `ConfirmModalHost` shows a global confirmation dialog.
 */
export const confirmRequestAtom = atom<ConfirmRequest | null>(null)

/**
 * Atom for storing all DMX rigs
 */
export const dmxRigsAtom = atom<DmxRig[]>([])

/**
 * Whether the rigs have been read from main, so an empty {@link dmxRigsAtom} means there are
 * none.
 */
export const dmxRigsLoadedAtom = atom(false)

/** Whether reading the rigs from main failed and no later read has loaded them. */
export const dmxRigsLoadFailedAtom = atom(false)

/**
 * Atom for tracking the currently selected rig ID for editing
 */
export const activeRigIdAtom = atom<string | null>(null)

const LAST_USED_RIG_STORAGE_KEY = 'photonics.dmx.lastUsedRigId'

const rigIdLocalStorage = createJSONStorage<string | null>(() => localStorage)

/**
 * Picks `current` if it appears in `orderedIds`, otherwise the first id, or null if the list is empty.
 */
export function resolveLastUsedRigId(
  current: string | null,
  orderedIds: readonly string[],
): string | null {
  if (orderedIds.length === 0) {
    return null
  }
  if (current != null && orderedIds.includes(current)) {
    return current
  }
  return orderedIds[0]
}

/**
 * Selected rig ID for DMX Preview and Cue Simulation, persisted in localStorage.
 * useActivePreviewRigs holds it to an active rig.
 */
export const previewRigIdAtom = atomWithStorage<string | null>(
  LAST_USED_RIG_STORAGE_KEY,
  null,
  rigIdLocalStorage,
)

/**
 * The rig the DMX Console's own picker chose, persisted in localStorage. The console lists
 * inactive rigs too, so its choice is kept apart from the preview rig the other pages hold to an
 * active one.
 */
export const consoleRigIdAtom = atomWithStorage<string | null>(
  'photonics.dmx.consoleRigId',
  null,
  rigIdLocalStorage,
)

export const CONSOLE_PREVIEW_RIG_STORAGE_KEY = 'photonics.dmx.consolePreviewRigId'

/**
 * The rig the DMX Console page shows, set while that page is open and null otherwise. The pop-out
 * DMX preview window draws this rig, as the console draws it, whenever it is set.
 */
export const consolePreviewRigIdAtom = atomWithStorage<string | null>(
  CONSOLE_PREVIEW_RIG_STORAGE_KEY,
  null,
  rigIdLocalStorage,
)

/**
 * The rig the DMX Console shows: its own choice while that rig exists, otherwise the preview rig
 * the other pages settled on, otherwise the first rig.
 */
export function consoleRigIdFor(
  consoleChoice: string | null,
  previewRigId: string | null,
  rigIds: readonly string[],
): string | null {
  if (consoleChoice != null && rigIds.includes(consoleChoice)) {
    return consoleChoice
  }
  return resolveLastUsedRigId(previewRigId, rigIds)
}

const PREVIEW_DIMENSION_STORAGE_KEY = 'photonics.dmx.previewDimension'

const previewDimensionLocalStorage = createJSONStorage<'2d' | '3d'>(() => localStorage)

/**
 * DMX preview card: 2D disc vs 3D stage. Persisted so the choice survives navigation and app restarts.
 */
export const dmxPreviewDimensionAtom = atomWithStorage<'2d' | '3d'>(
  PREVIEW_DIMENSION_STORAGE_KEY,
  '2d',
  previewDimensionLocalStorage,
)

/**
 * DMX preview: draw each fixture's brightness scaling. Not persisted, since it is a demonstration
 * mode rather than a display preference.
 */
export const previewBrightnessScalingAtom = atom<boolean>(false)

/**
 * Atom for last-known DMX values (channel -> value).
 * Persists across page navigation so persistent cues (e.g. YARG menu) remain visible in preview.
 */
export const dmxValuesAtom = atom<Record<number, number>>({})

export const senderSacnEnabledAtom = atom<boolean>(false)

export const yargListenerEnabledAtom = atom<boolean>(false)

export const rb3eListenerEnabledAtom = atom<boolean>(false)

/** The processing mode of the RB3 session main is running, kept beside rb3eListenerEnabledAtom. */
export const rb3RunningModeAtom = atom<Rb3RunningMode>('none')

export const audioListenerEnabledAtom = atom<boolean>(false)

/**
 * Atom for storing live audio analysis data
 * Updated by AudioCaptureManager, consumed by CuePreviewAudio
 */
export const audioDataAtom = atom<AudioLightingData | null>(null)

export const isSenderErrorAtom = atom<boolean>(false)
export const senderErrorAtom = atom<string>('')

export const senderEnttecProEnabledAtom = atom<boolean>(false)
export const enttecProComPortAtom = atom<string>('')
export const senderOpenDmxEnabledAtom = atom<boolean>(false)
export const openDmxComPortAtom = atom<string>('')

export const senderArtNetEnabledAtom = atom<boolean>(false)

/**
 * Sync all output sender toggle atoms from a main-process sender status snapshot.
 * Call this after CONTROLLERS_RESTARTED so that the UI reflects the actual runtime
 * sender state (which may have been auto-restored from persisted preferences).
 */
export function syncOutputSenderAtoms(senderStatus: {
  sacn: boolean
  artnet: boolean
  enttecpro: boolean
  opendmx: boolean
}): void {
  const store = getDefaultStore()
  store.set(senderSacnEnabledAtom, senderStatus.sacn)
  store.set(senderArtNetEnabledAtom, senderStatus.artnet)
  store.set(senderEnttecProEnabledAtom, senderStatus.enttecpro)
  store.set(senderOpenDmxEnabledAtom, senderStatus.opendmx)
}

// ArtNet config derived from preferences with fallback defaults
export const artNetConfigAtom = atom((get) => {
  const prefs = get(lightingPrefsAtom)
  const rawHz = prefs.artNetConfig?.refreshRateHz
  const refreshRateHz =
    typeof rawHz === 'number' && Number.isFinite(rawHz)
      ? clampDmxOutputRefreshRateHz(rawHz)
      : DMX_OUTPUT_REFRESH_RATE_HZ_DEFAULT
  return {
    host: prefs.artNetConfig?.host || '127.0.0.1',
    universe: prefs.artNetConfig?.universe || 0,
    net: prefs.artNetConfig?.net || 0,
    subnet: prefs.artNetConfig?.subnet || 0,
    port: prefs.artNetConfig?.port || 6454,
    refreshRateHz,
  }
})

// sACN config derived from preferences with fallback defaults
export const sacnConfigAtom = atom((get) => {
  const prefs = get(lightingPrefsAtom)
  const rawHz = prefs.sacnConfig?.refreshRateHz
  const refreshRateHz =
    typeof rawHz === 'number' && Number.isFinite(rawHz)
      ? clampDmxOutputRefreshRateHz(rawHz)
      : DMX_OUTPUT_REFRESH_RATE_HZ_DEFAULT
  return {
    universe: prefs.sacnConfig?.universe ?? 1,
    networkInterface: prefs.sacnConfig?.networkInterface || '',
    unicastDestination: prefs.sacnConfig?.unicastDestination || '',
    useUnicast: prefs.sacnConfig?.useUnicast || false,
    refreshRateHz,
  }
})

/**
 * Loaded preferences as the renderer holds them: the backend shape, all-optional because the atom
 * starts empty and is filled once GET_PREFS resolves. An alias, so a preference added to
 * AppPreferences is visible here with no second declaration to keep in step.
 */
export type LightingPreferences = Partial<AppPreferences>

export const lightingPrefsAtom = atom<LightingPreferences>({})

/**
 * When true, show node IDs in the Cue Editor graph and Selected Node inspector.
 */
export const showNodeIdsAtom = atom<boolean>(false)

/**
 * Atoms for tracking current cue state (pushed from backend)
 */
export interface CueStateInfo {
  cueType: string | null
  groupId: string | null
  groupName: string | null
  isFallback: boolean
  cueStyle: 'primary' | 'secondary' | null
  counter: number
  limit: number
}

export const currentCueStateAtom = atom<CueStateInfo>({
  cueType: null,
  groupId: null,
  groupName: null,
  isFallback: false,
  cueStyle: null,
  counter: 0,
  limit: 0,
})
