import { AudioCueType, AudioMotionCueRef } from '../types/audioCueTypes'
import type { MotionGroupSelectionMode } from '../types/nodeCueTypes'
import { IAudioCue, isStrobeStyle } from '../interfaces/IAudioCue'
import { CueGroupCatalog } from './CueGroupCatalog'
import { MotionCueAccess } from './MotionCueAccess'
import { GroupWeights } from './groupWeightRoll'
import type { CueGroupWeights } from '../../../shared/cueGroupWeights'
import { pickRandom } from '../../helpers/utils'
import {
  releaseGroupFrom,
  releaseSequencersFor,
  type MotionCueDetail,
  type MotionGroupInfo,
} from './cueRegistrySupport'
import { createLogger } from '../../../shared/logger'
const log = createLogger('AudioCueRegistry')

/**
 * Interface for an audio cue group
 */
export interface AudioCueGroup {
  id: string
  name: string
  description: string
  cues: Map<AudioCueType, IAudioCue>
  /** Audio motion programs, keyed by cue definition id (parallel to lighting). */
  motionCues?: Map<string, IAudioCue>
}

/** How an audio motion program reads in the motion-cue picker. */
function describeAudioMotionCue(cue: IAudioCue): MotionCueDetail {
  return { id: String(cue.cueType), name: cue.name, description: cue.description ?? '' }
}

/**
 * Registry for managing audio-reactive lighting cue implementations.
 *
 * The groups, the enabled set, the fallback groups and the disabled cue sets live in a
 * CueGroupCatalog, the same container the net registries hold, so the two answer questions like
 * "which groups are enabled" and "which group falls back" the same way. What stays here is what
 * audio does differently: a first-match selection over the enabled groups in place of the net
 * selection policy, and the cue-details cache the renderer reads.
 */
export class AudioCueRegistry {
  /** The singleton instance of the AudioCueRegistry */
  private static instance: AudioCueRegistry

  /** The registered groups, which of them are enabled, the default, and the disabled cue sets. */
  private readonly catalog = new CueGroupCatalog<AudioCueType, IAudioCue, AudioCueGroup>()

  private readonly motion = new MotionCueAccess(this.catalog, describeAudioMotionCue)

  /** Each lighting group's weight in Game Mode's cue picks, which a reset keeps */
  private readonly groupWeights = new GroupWeights()

  /** Cache of cue metadata for renderer requests */
  private cueDetailsCache: Map<string, Array<{ id: string; description: string }>> = new Map()

  private constructor() {}

  /**
   * Get the singleton instance of the AudioCueRegistry
   * @returns The AudioCueRegistry instance
   */
  public static getInstance(): AudioCueRegistry {
    if (!AudioCueRegistry.instance) {
      AudioCueRegistry.instance = new AudioCueRegistry()
    }
    return AudioCueRegistry.instance
  }

  /**
   * Register a new group of audio cue implementations.
   * @param group The group to register
   */
  public registerGroup(group: AudioCueGroup): void {
    this.catalog.register(group)
    this.cueDetailsCache.delete(group.id)
    this.motion.onRegisterGroup(group)
  }

  /**
   * Unregister a cue group.
   * @param groupId The group identifier
   */
  public unregisterGroup(groupId: string): boolean {
    const group = this.catalog.getGroup(groupId)
    if (!group || !this.catalog.unregister(groupId)) {
      return false
    }
    releaseGroupFrom(group)

    this.cueDetailsCache.delete(groupId)
    this.motion.onUnregisterGroup(group)
    return true
  }

  /**
   * Hand the selection held for a group that left, lighting and motion, to the id its file gives
   * it now, so a library whose group id changes keeps the state the user gave it.
   */
  public renameHeldGroup(fromId: string, toId: string): void {
    this.catalog.renameHeld(fromId, toId)
    this.motion.renameHeld(fromId, toId)
  }

  /**
   * Swap a rebuilt group in for the registered group with the same id, keeping its place, its
   * enabled state and its motion state. An id not yet registered is registered.
   */
  public replaceGroup(group: AudioCueGroup): void {
    const previous = this.catalog.getGroup(group.id)
    if (!previous || !this.catalog.replace(group)) {
      this.registerGroup(group)
      return
    }
    releaseGroupFrom(previous)
    this.cueDetailsCache.delete(group.id)
    this.motion.onReplaceGroup(previous, group)
  }

  /**
   * Flag the group serving fallback lighting cues. Leaves the enabled groups alone, since a
   * fallback serves whether or not its group is enabled.
   * @param groupId The ID of the group to set as default
   * @throws Error if the group doesn't exist
   */
  public setDefaultGroup(groupId: string): void {
    this.catalog.setDefaultGroup(groupId)
  }

  /**
   * Apply a cue file's group designations to a registered group. See
   * CueGroupCatalog.designateDefaults for how a default claim is routed.
   */
  public applyGroupDesignations(
    meta: { isDefault?: boolean; isStageKit?: boolean },
    group: AudioCueGroup,
  ): void {
    this.catalog.designateDefaults(meta, group.id)
  }

  /**
   * Get a cue implementation from enabled groups.
   * Falls back to the default group if none of the enabled groups contain the cue.
   */
  public getCueImplementation(cueType: AudioCueType): IAudioCue | null {
    for (const groupId of this.catalog.getEnabledGroups()) {
      const cue = this.catalog.cueFrom(groupId, cueType)
      if (cue) {
        return cue
      }
    }

    const fallbackId = this.catalog.getDefaultGroupId()
    return fallbackId ? this.catalog.cueFrom(fallbackId, cueType) : null
  }

  /**
   * The enabled groups that carry `cueType`, in the order {@link getCueImplementation} tries them.
   */
  public getEnabledGroupsProviding(cueType: AudioCueType): string[] {
    return this.catalog
      .getEnabledGroups()
      .filter((groupId) => this.catalog.cueFrom(groupId, cueType) !== null)
  }

  /** Replace each lighting group's weight in Game Mode's cue picks from preferences. */
  public setGroupWeights(weights: Readonly<CueGroupWeights>): void {
    this.groupWeights.set(weights)
  }

  /**
   * One of the cue types, picked by the weight of the group each resolves from and then at random
   * within that group, or undefined when there are none.
   */
  public pickCueByGroupWeight(cueTypes: readonly AudioCueType[]): AudioCueType | undefined {
    const byGroup = new Map<string, AudioCueType[]>()
    const defaultId = this.catalog.getDefaultGroupId()
    for (const cueType of cueTypes) {
      const groupId = this.getEnabledGroupsProviding(cueType)[0] ?? defaultId
      if (groupId === null) continue
      const list = byGroup.get(groupId)
      if (list) list.push(cueType)
      else byGroup.set(groupId, [cueType])
    }
    const groupId = this.groupWeights.pick([...byGroup.keys()])?.groupId
    return groupId === undefined ? undefined : pickRandom(byGroup.get(groupId)!)
  }

  /**
   * Get all cue types available within enabled groups (or across all groups if includeAll=true)
   */
  public getAvailableCueTypes(includeAll = false): AudioCueType[] {
    const cueTypes = new Set<AudioCueType>()
    const groupIds = includeAll ? this.catalog.getAllGroups() : this.getEnabledGroups()

    for (const groupId of groupIds) {
      this.collectCueTypes(groupId, cueTypes)
    }

    // Fallback to default group if none collected
    const defaultId = this.catalog.getDefaultGroupId()
    if (cueTypes.size === 0 && defaultId) {
      this.collectCueTypes(defaultId, cueTypes)
    }

    return Array.from(cueTypes)
  }

  /** The cue types the default group carries and has not disabled, all of which resolve. */
  public getDefaultGroupCueTypes(): AudioCueType[] {
    const cueTypes = new Set<AudioCueType>()
    const defaultId = this.catalog.getDefaultGroupId()
    if (defaultId) {
      this.collectCueTypes(defaultId, cueTypes)
    }
    return Array.from(cueTypes)
  }

  /**
   * Get a cue implementation from a specific group, falling back to the default group when that
   * group cannot serve the cue.
   */
  public getCueImplementationFromGroup(cueType: AudioCueType, groupId: string): IAudioCue | null {
    const cue = this.catalog.cueFrom(groupId, cueType)
    if (cue) {
      return cue
    }
    const fallbackId = this.catalog.getDefaultGroupId()
    return fallbackId ? this.catalog.cueFrom(fallbackId, cueType) : null
  }

  /** Add every cue type the group carries and has not disabled. */
  private collectCueTypes(groupId: string, into: Set<AudioCueType>): void {
    const group = this.catalog.getGroup(groupId)
    group?.cues.forEach((_cue, cueType) => {
      if (!this.catalog.isCueDisabled(groupId, cueType)) {
        into.add(cueType)
      }
    })
  }

  /**
   * Get all registered group IDs.
   */
  public getAllGroups(): string[] {
    return this.catalog.getAllGroups()
  }

  /**
   * Get a specific group definition.
   */
  public getGroup(groupId: string): AudioCueGroup | undefined {
    return this.catalog.getGroup(groupId)
  }

  /**
   * Notifies every registered audio cue (lighting and motion) that the given sequencer is
   * going away so the cue impl can drop its per-sequencer runtime state. Called by
   * `RigChain.dispose` to keep cue instances from accumulating stale entries across
   * `restartControllers` cycles.
   */
  public releaseSequencerFromAllCues(
    sequencer: import('../../controllers/sequencer/interfaces').ILightingController,
  ): void {
    releaseSequencersFor(this.catalog.groupsIterable(), sequencer)
  }

  /**
   * Get full group definitions.
   */
  public getGroups(): AudioCueGroup[] {
    return Array.from(this.catalog.groupsIterable())
  }

  /**
   * Summaries of the groups with lighting cues, for the renderer. `hasGameModeCue` says whether
   * the group has a cue left on that is not a strobe, the cues Game Mode rotates through.
   */
  public getGroupSummaries(): Array<{
    id: string
    name: string
    description: string
    hasGameModeCue: boolean
  }> {
    return Array.from(this.catalog.groupsIterable())
      .filter((group) => group.cues.size > 0)
      .map((group) => ({
        id: group.id,
        name: group.name,
        description: group.description,
        hasGameModeCue: [...group.cues].some(
          ([cueType, cue]) => !isStrobeStyle(cue) && !this.catalog.isCueDisabled(group.id, cueType),
        ),
      }))
  }

  /**
   * Get enabled group IDs. Defaults to the default group if nothing has been set yet.
   */
  public getEnabledGroups(): string[] {
    return this.catalog.getEnabledGroups()
  }

  /**
   * Enable a specific group.
   */
  public enableGroup(groupId: string): boolean {
    return this.catalog.enableGroup(groupId)
  }

  /**
   * Disable a specific group.
   */
  public disableGroup(groupId: string): boolean {
    return this.catalog.disableGroup(groupId)
  }

  /**
   * Replace the enabled group set with the provided list.
   */
  public setEnabledGroups(groupIds: string[]): void {
    this.catalog.setEnabledGroups(groupIds)
  }

  /**
   * Hold the stored selection for each known group that is not registered, so one that registers
   * later takes the state the user gave it.
   */
  public holdStoredGroups(enabledIds: readonly string[], knownIds: readonly string[]): void {
    this.catalog.holdStoredGroups(enabledIds, knownIds)
  }

  /**
   * Replace per-group disabled cue sets from preferences.
   */
  public setDisabledCues(disabled: Record<string, string[]>): void {
    this.catalog.setDisabledCues(disabled)
    // Audio-specific: the cue-details cache is keyed by group and does not track disabled state, so
    // clear it here to stay consistent. This is the one line that differs from the net registry.
    this.cueDetailsCache.clear()
  }

  /**
   * Whether this cue type is disabled for the given group in preferences.
   */
  public isCueDisabled(groupId: string, cueType: AudioCueType): boolean {
    return this.catalog.isCueDisabled(groupId, cueType)
  }

  /**
   * Get cue metadata for a group (id + description).
   */
  public getCueDetails(groupId: string): Array<{ id: string; description: string }> {
    if (this.cueDetailsCache.has(groupId)) {
      return this.cueDetailsCache.get(groupId)!
    }

    const group = this.catalog.getGroup(groupId)
    if (!group) {
      return []
    }

    const cues = Array.from(group.cues.values()).map((cue) => ({
      id: String(cue.cueType),
      description: cue.description ?? '',
    }))

    this.cueDetailsCache.set(groupId, cues)
    return cues
  }

  /**
   * Get the default group ID.
   */
  public getDefaultGroupId(): string | null {
    return this.catalog.getDefaultGroupId()
  }

  /** Get the group serving fallback motion programs. */
  public getDefaultMotionGroupId(): string | null {
    return this.catalog.getDefaultMotionGroupId()
  }

  /**
   * Reset the registry to its initial state.
   */
  public reset(): void {
    this.catalog.clear()
    this.motion.reset()
    this.cueDetailsCache.clear()
    log.info('AudioCueRegistry reset to initial state')
  }

  public setMotionSelectionMode(mode: MotionGroupSelectionMode): void {
    this.motion.setMotionSelectionMode(mode)
  }

  public getMotionSelectionMode(): MotionGroupSelectionMode {
    return this.motion.getMotionSelectionMode()
  }

  public onMotionSongStart(): void {
    this.motion.onMotionSongStart()
  }

  public onMotionSongEnd(): void {
    this.motion.onMotionSongEnd()
  }

  public getRandomMotionCue(): IAudioCue | null {
    return this.motion.getRandomMotionCue()
  }

  /** Replace each motion group's weight in the random motion pick from preferences. */
  public setMotionGroupWeights(weights: Readonly<CueGroupWeights>): void {
    this.motion.setMotionGroupWeights(weights)
  }

  public noteMotionPlaying(ref: AudioMotionCueRef | null): void {
    this.motion.noteMotionPlaying(ref)
  }

  /**
   * Resolve a specific motion program when manual selection is active.
   * Returns null if the group is not motion-enabled, the cue is disabled, or the id is unknown.
   */
  public getMotionCueImplementation(ref: AudioMotionCueRef): IAudioCue | null {
    return this.motion.getMotionCueImplementation(ref)
  }

  /** Locate group/cue ids for a motion cue instance (for UI / IPC metadata). */
  public findMotionCueRef(cue: IAudioCue): AudioMotionCueRef | null {
    return this.motion.findMotionCueRef(cue)
  }

  public getMotionGroupsInfo(): MotionGroupInfo[] {
    return this.motion.getMotionGroupsInfo()
  }

  public getMotionCueDetails(groupId: string): MotionCueDetail[] {
    return this.motion.getMotionCueDetails(groupId)
  }

  public setDisabledMotionCues(map: Record<string, string[]>): void {
    this.motion.setDisabledMotionCues(map)
  }

  public isMotionCueDisabled(groupId: string, cueId: string): boolean {
    return this.motion.isMotionCueDisabled(groupId, cueId)
  }

  public setEnabledMotionGroups(groupIds: string[]): void {
    this.motion.setEnabledMotionGroups(groupIds)
  }

  /**
   * Hold the stored motion selection for each known motion group that is not registered, so one
   * that registers later takes the state the user gave it.
   */
  public holdStoredMotionGroups(enabledIds: readonly string[], knownIds: readonly string[]): void {
    this.motion.holdStoredMotionGroups(enabledIds, knownIds)
  }

  public getEnabledMotionGroups(): string[] {
    return this.motion.getEnabledMotionGroups()
  }

  public getRegisteredMotionGroupIds(): string[] {
    return this.motion.getRegisteredMotionGroupIds()
  }

  public enableMotionGroup(groupId: string): void {
    this.motion.enableMotionGroup(groupId)
  }
}
