import { CueRegistry } from '../../photonics-dmx/cues/registries/CueRegistry'
import { AudioCueRegistry } from '../../photonics-dmx/cues/registries/AudioCueRegistry'
import { getCueRegistry } from '../../photonics-dmx/cues/registries/cueRegistries'
import type { ConfigurationManager } from '../../services/configuration/ConfigurationManager'
import type { ConfigWriteOptions } from '../../services/configuration/ConfigFile'
import type { ControllerManager } from './ControllerManager'
import {
  consistencyWindowOf,
  type CueActiveRef,
  type CueDomain,
  type CueDomainPrefs,
} from '../../services/configuration/cueDomainTypes'
import type { NodeCueKind, NodeCueMode } from '../../photonics-dmx/cues/types/nodeCueTypes'
import type { HeldGroupRename } from '../../photonics-dmx/cues/node/loader/NodeCueLoader'
import type { PreferredCueEntry } from '../../photonics-dmx/cues/registries/preferredCueRoll'
import type { CueGroupWeights } from '../../shared/cueGroupWeights'
import {
  reconcileEnabledGroups,
  renameActiveCueRef,
  renameDisabledCues,
  renameGroupWeights,
  renamePreferredCueList,
  renameStoredGroup,
  sameIds,
  type ReconciledCueGroups,
} from './cueGroupReconcile'
import { RENDERER_RECEIVE } from '../../shared/ipcChannels'
import { createLogger } from '../../shared/logger'

const log = createLogger('cueDomainBindings')

/** A domain's stored group selection, however that domain happens to persist it. */
export interface StoredCueGroups {
  enabledGroups?: string[]
  knownGroups?: string[]
  disabledCues: Record<string, string[]>
}

/**
 * Everything one cue domain needs to reconcile, apply and persist its enabled groups and disabled
 * cues, bound to that domain's registry instance and lighting-vs-motion method set. One source of
 * truth for the startup reconcile (ControllerManager), the IPC group handlers, and the save-time
 * opt-in, so a new domain is added in exactly one place. Registry lookups and preference access
 * stay lazy closures so this module can be imported before the singletons are constructed, and so a
 * domain whose preferences live outside `cueDomains` can supply its own storage.
 */
export interface CueDomainRegistryBinding {
  domain: CueDomain
  getRegisteredIds: () => string[]
  setEnabled: (ids: string[]) => void
  /**
   * Hold the stored selection for each known group that is not registered, so a group whose file
   * loads later in the session takes the state the user gave it.
   */
  holdStored: (enabledIds: string[], knownIds: string[]) => void
  setDisabled: (map: Record<string, string[]>) => void
  /** Declared by the domains that roll a Preferred Cue List. */
  setPreferredCueList?: (entries: readonly PreferredCueEntry[]) => void
  /** Declared by the domains that pick groups by weight. */
  setGroupWeights?: (weights: Readonly<CueGroupWeights>) => void
  readStored: (config: ConfigurationManager) => StoredCueGroups
  persist: (
    config: ConfigurationManager,
    patch: Partial<CueDomainPrefs>,
    options?: ConfigWriteOptions,
  ) => Promise<void>
  /** Broadcast to every window when the domain's enabled groups or disabled cues change. */
  changedEvent?: (typeof RENDERER_RECEIVE)[keyof typeof RENDERER_RECEIVE]
  /**
   * Registry-wide settings applied once at startup, before the node cue loader registers any
   * groups. Enabled and disabled state is not lasting here (it would apply to an empty registry);
   * {@link reconcileAndApplyGroups} settles that once the groups exist.
   */
  applyStartupSettings?: (config: ConfigurationManager) => Promise<void> | void
  /**
   * Push this domain's consistency window into this domain's registry. Declared by the YARG
   * lighting domain alone, the one domain that stores a window, and called by startup and by the
   * preferences handler.
   */
  applyConsistencyWindow?: (windowMs: number) => void
  /**
   * Runs after the enabled groups change at runtime, from the settings page or a cue file save, so
   * a newly enabled group is selectable at once.
   */
  afterEnabledChange?: (controllerManager: ControllerManager) => void
}

/** Default storage: the domain's own slot under the `cueDomains` preference. */
function cueDomainStorage(
  domain: CueDomain,
): Pick<CueDomainRegistryBinding, 'readStored' | 'persist'> {
  return {
    readStored: (config) => {
      const prefs = config.getPreference('cueDomains')[domain]
      return {
        enabledGroups: prefs.enabledGroups,
        knownGroups: prefs.knownGroups,
        disabledCues: prefs.disabledCues,
      }
    },
    persist: (config, patch, options) => config.updateCueDomain(domain, patch, options),
  }
}

/** Narrow a stored motion selection mode to the union the motion registries accept. */
function motionSelectionMode(
  stored: CueDomainPrefs['selectionMode'],
  fallback: 'perCueChange' | 'oncePerSong' | 'none',
): 'perCueChange' | 'oncePerSong' | 'none' {
  return stored === 'oncePerSong' || stored === 'none' || stored === 'perCueChange'
    ? stored
    : fallback
}

/**
 * The consistency window belongs to the YARG lighting registry. The RB3 registry keeps the
 * selection policy's built-in window, and motion and audio have no throttle.
 */
const applyYargConsistencyWindow = (windowMs: number): void =>
  CueRegistry.getInstance().setCueConsistencyWindow(windowMs)

/** Activate every enabled lighting group, so one enabled at runtime joins cue selection. */
function activateEnabledGroups(
  registry: Pick<CueRegistry, 'setActiveGroups' | 'getEnabledGroups'>,
) {
  registry.setActiveGroups(registry.getEnabledGroups())
}

const bindings: CueDomainRegistryBinding[] = [
  {
    domain: 'yarg',
    getRegisteredIds: () => CueRegistry.getInstance().getAllGroups(),
    setEnabled: (ids) => CueRegistry.getInstance().setEnabledGroups(ids),
    holdStored: (enabled, known) => CueRegistry.getInstance().holdStoredGroups(enabled, known),
    setDisabled: (map) => CueRegistry.getInstance().setDisabledCues(map),
    setPreferredCueList: (entries) => CueRegistry.getInstance().setPreferredCueList(entries),
    setGroupWeights: (weights) => CueRegistry.getInstance().setGroupWeights(weights),
    ...cueDomainStorage('yarg'),
    changedEvent: RENDERER_RECEIVE.YARG_CUE_GROUPS_CHANGED,
    applyConsistencyWindow: applyYargConsistencyWindow,
    afterEnabledChange: () => activateEnabledGroups(CueRegistry.getInstance()),
    applyStartupSettings: (config) => {
      const registry = CueRegistry.getInstance()
      const enabledGroupIds = config.getPreference('cueDomains').yarg.enabledGroups ?? []
      if (enabledGroupIds.length > 0) {
        registry.setEnabledGroups(enabledGroupIds)
        log.info('CueRegistry initialized with enabled groups:', enabledGroupIds)
      } else {
        const allGroups = registry.getAllGroups()
        registry.setEnabledGroups(allGroups)
        log.info('CueRegistry initialized with all groups (no preference set):', allGroups)
      }
      applyYargConsistencyWindow(consistencyWindowOf(config.getPreference('cueDomains').yarg))
      registry.setCueGroupSelectionMode(config.getCueGroupSelectionMode())
      registry.setDisabledCues(config.getPreference('cueDomains').yarg.disabledCues)
      registry.setPreferredCueList(config.getPreference('cueDomains').yarg.preferredCueList ?? [])
      registry.setStageKitPriority(config.getPreference('stageKitPrefs')?.yargPriority ?? 'random')
    },
  },
  {
    domain: 'yargMotion',
    getRegisteredIds: () => CueRegistry.getInstance().getRegisteredMotionGroupIds(),
    setEnabled: (ids) => CueRegistry.getInstance().setEnabledMotionGroups(ids),
    holdStored: (enabled, known) =>
      CueRegistry.getInstance().holdStoredMotionGroups(enabled, known),
    setDisabled: (map) => CueRegistry.getInstance().setDisabledMotionCues(map),
    setGroupWeights: (weights) => CueRegistry.getInstance().setMotionGroupWeights(weights),
    ...cueDomainStorage('yargMotion'),
    changedEvent: RENDERER_RECEIVE.YARG_MOTION_CUE_GROUPS_CHANGED,
    applyStartupSettings: (config) => {
      const registry = CueRegistry.getInstance()
      registry.setMotionSelectionMode(config.getMotionGroupSelectionMode())
      registry.setDisabledMotionCues(config.getPreference('cueDomains').yargMotion.disabledCues)
    },
  },
  {
    domain: 'audio',
    getRegisteredIds: () => AudioCueRegistry.getInstance().getAllGroups(),
    setEnabled: (ids) => AudioCueRegistry.getInstance().setEnabledGroups(ids),
    holdStored: (enabled, known) => AudioCueRegistry.getInstance().holdStoredGroups(enabled, known),
    setDisabled: (map) => AudioCueRegistry.getInstance().setDisabledCues(map),
    setGroupWeights: (weights) => AudioCueRegistry.getInstance().setGroupWeights(weights),
    ...cueDomainStorage('audio'),
    changedEvent: RENDERER_RECEIVE.AUDIO_CUE_GROUPS_CHANGED,
    afterEnabledChange: (controllerManager) => controllerManager.refreshAudioCueSelection(),
    applyStartupSettings: (config) => {
      const registry = AudioCueRegistry.getInstance()
      // An empty selection is one the user chose, so it is applied as it is. First-run defaults
      // come from the reconcile, which enables every group it has not seen before.
      const enabledGroupIds = config.getPreference('cueDomains').audio.enabledGroups ?? []
      registry.setEnabledGroups(enabledGroupIds)
      log.info('AudioCueRegistry initialized with enabled groups:', enabledGroupIds)
      registry.setDisabledCues(config.getPreference('cueDomains').audio.disabledCues)
    },
  },
  {
    domain: 'audioMotion',
    getRegisteredIds: () => AudioCueRegistry.getInstance().getRegisteredMotionGroupIds(),
    setEnabled: (ids) => AudioCueRegistry.getInstance().setEnabledMotionGroups(ids),
    holdStored: (enabled, known) =>
      AudioCueRegistry.getInstance().holdStoredMotionGroups(enabled, known),
    setDisabled: (map) => AudioCueRegistry.getInstance().setDisabledMotionCues(map),
    setGroupWeights: (weights) => AudioCueRegistry.getInstance().setMotionGroupWeights(weights),
    ...cueDomainStorage('audioMotion'),
    changedEvent: RENDERER_RECEIVE.AUDIO_MOTION_CUE_GROUPS_CHANGED,
    applyStartupSettings: (config) => {
      const registry = AudioCueRegistry.getInstance()
      registry.setMotionSelectionMode(config.getAudioMotionGroupSelectionMode())
      registry.setDisabledMotionCues(config.getPreference('cueDomains').audioMotion.disabledCues)
    },
  },
  {
    // RB3 cue mode reuses the YARG registry API against its own registry instance.
    domain: 'rb3',
    getRegisteredIds: () => getCueRegistry('rb3').getAllGroups(),
    setEnabled: (ids) => getCueRegistry('rb3').setEnabledGroups(ids),
    holdStored: (enabled, known) => getCueRegistry('rb3').holdStoredGroups(enabled, known),
    setDisabled: (map) => getCueRegistry('rb3').setDisabledCues(map),
    setGroupWeights: (weights) => getCueRegistry('rb3').setGroupWeights(weights),
    ...cueDomainStorage('rb3'),
    changedEvent: RENDERER_RECEIVE.RB3_CUE_GROUPS_CHANGED,
    afterEnabledChange: (controllerManager) => {
      activateEnabledGroups(getCueRegistry('rb3'))
      controllerManager.refreshRb3CueSelection()
    },
    applyStartupSettings: (config) => {
      const registry = getCueRegistry('rb3')
      registry.setCueGroupSelectionMode(config.getRb3CueGroupSelectionMode())
      // RB3E carries no autogen track, so every RB3 dispatch is 'tracked' and stage kit priority
      // has nothing to discriminate on. Group choice belongs to the game-mode rotation, which
      // forces its own group, so 'never' leaves the pre-song and strobe fallback selecting across
      // active groups the same way the rotation does.
      registry.setStageKitPriority('never')
    },
  },
  {
    domain: 'rb3Motion',
    getRegisteredIds: () => getCueRegistry('rb3').getRegisteredMotionGroupIds(),
    setEnabled: (ids) => getCueRegistry('rb3').setEnabledMotionGroups(ids),
    holdStored: (enabled, known) => getCueRegistry('rb3').holdStoredMotionGroups(enabled, known),
    setDisabled: (map) => getCueRegistry('rb3').setDisabledMotionCues(map),
    setGroupWeights: (weights) => getCueRegistry('rb3').setMotionGroupWeights(weights),
    ...cueDomainStorage('rb3Motion'),
    changedEvent: RENDERER_RECEIVE.RB3_MOTION_CUE_GROUPS_CHANGED,
    applyStartupSettings: (config) => {
      const registry = getCueRegistry('rb3')
      registry.setMotionSelectionMode(
        motionSelectionMode(
          config.getPreference('cueDomains').rb3Motion.selectionMode,
          'perCueChange',
        ),
      )
      registry.setDisabledMotionCues(config.getPreference('cueDomains').rb3Motion.disabledCues)
    },
  },
]

export const CUE_DOMAIN_BINDINGS: readonly CueDomainRegistryBinding[] = bindings

/** Add a domain that lives outside this module, e.g. one contributed by an optional feature. */
export function registerCueDomainBinding(binding: CueDomainRegistryBinding): void {
  const existing = bindings.findIndex((b) => b.domain === binding.domain)
  if (existing >= 0) {
    bindings[existing] = binding
    return
  }
  bindings.push(binding)
}

/** Lookup one domain's binding, e.g. for the IPC registrar's per-domain spec. */
export function cueDomainBinding(domain: CueDomain): CueDomainRegistryBinding {
  const binding = bindings.find((b) => b.domain === domain)
  if (!binding) {
    throw new Error(`No cue-domain registry binding for '${domain}'`)
  }
  return binding
}

/** The cue domain each mode selects a file's cues in, by the kind of cue. */
export const CUE_DOMAINS_BY_MODE: Record<NodeCueMode, Record<NodeCueKind, CueDomain>> = {
  yarg: { lighting: 'yarg', motion: 'yargMotion' },
  rb3: { lighting: 'rb3', motion: 'rb3Motion' },
  audio: { lighting: 'audio', motion: 'audioMotion' },
}

const domainQueues = new Map<CueDomain, Promise<unknown>>()

/**
 * Run one read-reconcile-persist-apply operation on a domain's groups after the ones already
 * queued for it, so the settings handlers and a cue file save never apply a stale snapshot over
 * each other. A failed operation does not block the next.
 */
export function serializeCueDomainOp<T>(domain: CueDomain, op: () => Promise<T>): Promise<T> {
  const previous = domainQueues.get(domain) ?? Promise.resolve()
  const run = previous.then(op, op)
  domainQueues.set(
    domain,
    run.then(
      () => undefined,
      () => undefined,
    ),
  )
  return run
}

/**
 * Reconcile a domain's stored group selection against its registry, apply enabled plus disabled
 * state, and persist the result as one automatic write (skipped when it already matches). The
 * registry holds the reconciled state whether or not the write lands. `seedEnabled` opts extra ids
 * in before reconciling, which is how saving a cue file enables its group.
 */
export async function reconcileAndApplyGroups(
  binding: CueDomainRegistryBinding,
  config: ConfigurationManager,
  seedEnabled: readonly string[] = [],
): Promise<ReconciledCueGroups> {
  const stored = binding.readStored(config)
  const reconciled = reconcileEnabledGroups(
    [...(stored.enabledGroups ?? []), ...seedEnabled],
    stored.knownGroups,
    binding.getRegisteredIds(),
  )
  binding.setEnabled(reconciled.active)
  binding.holdStored(reconciled.enabled, reconciled.known)
  binding.setDisabled(stored.disabledCues)
  const unchanged =
    sameIds(reconciled.enabled, stored.enabledGroups ?? []) &&
    sameIds(reconciled.known, stored.knownGroups ?? [])
  if (!unchanged) {
    await binding.persist(
      config,
      { enabledGroups: reconciled.enabled, knownGroups: reconciled.known },
      { automatic: true },
    )
  }
  return reconciled
}

/**
 * Persist a group id change the loader moved the held selection for, in each domain of its mode,
 * so the next reconcile reads the new id as the group the user already set. The old id's group
 * weight, disabled cues, Preferred Cue List entries and manual motion pick move to the new id as
 * well, in one automatic write per domain, and the registries and running handlers take them at
 * once. Disabled cues or a preferred entry the new id already has are kept, and the old id's stay
 * where they are. `notify` gets the change event of each domain that moved anything, so an open
 * panel reads the domain again.
 */
export async function persistHeldGroupRename(
  config: ConfigurationManager,
  rename: HeldGroupRename,
  notify: (changedEvent: NonNullable<CueDomainRegistryBinding['changedEvent']>) => void,
  applyManualMotionRef?: (mode: HeldGroupRename['mode'], ref: CueActiveRef) => void,
): Promise<void> {
  const { fromId, toId } = rename
  for (const domain of Object.values(CUE_DOMAINS_BY_MODE[rename.mode])) {
    const binding = cueDomainBinding(domain)
    await serializeCueDomainOp(domain, async () => {
      const stored = binding.readStored(config)
      const prefs = config.getPreference('cueDomains')[domain]
      const renamed = renameStoredGroup(stored.enabledGroups, stored.knownGroups, fromId, toId)
      const weights = renameGroupWeights(prefs.groupWeights, fromId, toId)
      const disabled = renameDisabledCues(stored.disabledCues, fromId, toId)
      const preferred = renamePreferredCueList(prefs.preferredCueList, fromId, toId)
      const motionRef = renameActiveCueRef(prefs.activeCueRef, fromId, toId)
      const patch: Partial<CueDomainPrefs> = {
        ...(renamed && { enabledGroups: renamed.enabled, knownGroups: renamed.known }),
        ...(weights && { groupWeights: weights }),
        ...(disabled && { disabledCues: disabled }),
        ...(preferred && { preferredCueList: preferred }),
        ...(motionRef && { activeCueRef: motionRef }),
      }
      if (Object.keys(patch).length === 0) {
        return
      }
      await binding.persist(config, patch, { automatic: true })
      if (weights) binding.setGroupWeights?.(weights)
      if (disabled) binding.setDisabled(disabled)
      if (preferred) binding.setPreferredCueList?.(preferred)
      if (motionRef) applyManualMotionRef?.(rename.mode, motionRef)
      if (binding.changedEvent) {
        notify(binding.changedEvent)
      }
    })
  }
}

/**
 * Re-apply every cue domain's enabled groups and disabled cues from configuration after all groups
 * are registered. Node cue groups are registered in initializeNodeCueLoader(), and each
 * registerGroup() adds the group to enabled by default, which would overwrite a saved "disabled"
 * preference; running this after the loader ensures the persisted preference wins. Auto-enables
 * groups never seen before (vs the known set). User-disabled groups stay disabled because they
 * remain in the known set, including through a launch where their file fails to load.
 * @param refreshAudioCueSelection Called once at the end: audio selection reads the freshly-applied
 *   enabled/disabled state
 */
export async function applyAllEnabledGroupsFromConfig(
  config: ConfigurationManager,
  refreshAudioCueSelection: () => void,
): Promise<void> {
  for (const binding of CUE_DOMAIN_BINDINGS) {
    try {
      // On the domain's queue, so a group selection save already under way lands before the
      // reconcile reads the stored selection.
      const reconciled = await serializeCueDomainOp(binding.domain, () =>
        reconcileAndApplyGroups(binding, config),
      )
      log.info(`${binding.domain} enabled groups re-applied from config:`, reconciled.enabled)
    } catch (error) {
      // A refused save leaves the reconciled groups applied, and the next reconcile retries it, so
      // the init carries on.
      log.error(`${binding.domain} enabled groups failed to reconcile or save:`, error)
    }
  }
  refreshAudioCueSelection()
}
