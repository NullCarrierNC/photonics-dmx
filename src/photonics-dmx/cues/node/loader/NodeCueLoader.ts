import * as fs from 'fs/promises'
import * as path from 'path'
import { validateNodeCueFile, validateCueFileForMode } from '../schema/validation'
import { getCueDomain } from '../../domains'
import {
  AudioNodeCueFile,
  NodeCueFile,
  NodeCueMode,
  NetNodeCueFile,
  NodeCueKind,
  NODE_FILE_VERSION,
} from '../../types/nodeCueTypes'
import { CueRegistry } from '../../registries/CueRegistry'
import { AudioCueRegistry, type AudioCueGroup } from '../../registries/AudioCueRegistry'
import { AudioCueType } from '../../types/audioCueTypes'
import type { EffectLoader } from './EffectLoader'
import { migrateLegacyBearings } from './migrateLegacyBearings'
import {
  migrateOlderNodeFile,
  type EffectFileRenames,
  type NodeFileChanges,
} from './migrateOlderNodeFile'
import { readCueFileRaisers } from './readRaisersByEffects'
import type { ShippedNodeFiles } from './shippedNodeFiles'
import { buildAudioGroup, buildNetGroup, type CueGroupBuildContext } from './cueGroupBuilders'
import type { EffectReference } from '../../types/nodeCueTypes'
import type { ICueGroup } from '../../interfaces/INetCueGroup'
import {
  buildEffectRegistry,
  readEffectFiles,
  type EffectFilesByMode,
} from './effectRegistryBuilder'
import { createLogger } from '../../../../shared/logger'
import { parseStoredJson } from '../../../../shared/storedJson'
import type { RuntimeBroadcaster } from '../../../runtime/broadcaster'
import {
  BaseNodeFileLoader,
  BaseListSummary,
  BaseLoadResult,
  type GroupIdClaim,
} from './BaseNodeFileLoader'
const log = createLogger('NodeCueLoader')

export interface NodeCueFileSummary {
  path: string
  groupId: string
  groupName: string
  cueCount: number
  lightingCueCount: number
  motionCueCount: number
  /** Cue counts contributed by registered kind strategies, keyed by kind. */
  kindCueCounts?: Record<string, number>
  mode: NodeCueMode
  updatedAt: number
  errors?: string[]
  /** Non-fatal findings from validation: the file loaded, but something in it will not do what it looks like it does. */
  warnings?: string[]
  /** What the load changed in a file an older build wrote, which it then saved. */
  migrations?: string[]
  /** What the load read differently in a file it left as it is on disk, and why it left it. */
  unsaved?: string[]
  /** Why the file wants a new name, for a name Windows cannot hold. */
  rename?: string
  bundled?: boolean
}

export type NodeCueListSummary = BaseListSummary<NodeCueMode, NodeCueFileSummary>

/**
 * A loaded file's group id changed, and the registry moved the selection held for `fromId` to
 * `toId`. The loader emits it as 'groupRenamed'.
 */
export interface HeldGroupRename {
  mode: NodeCueMode
  fromId: string
  toId: string
}

export type NodeCueLoadResult = BaseLoadResult

/** Optional host callbacks for node cue debug/error emission; used when the host provides them. */
export type NodeRuntimeCallbacks = import('../runtime/executionTypes').NodeRuntimeCallbacks
type NodeCueDebugSwitch = import('../runtime/executionTypes').NodeCueDebugSwitch

/**
 * The registry each mode loads into, keyed by mode. Audio is a different class from the net modes,
 * so this is a per-mode type map rather than one registry type.
 */
export interface CueRegistriesByMode {
  yarg: CueRegistry
  rb3: CueRegistry
  audio: AudioCueRegistry
}

interface NodeCueLoaderOptions {
  baseDir: string
  registries: CueRegistriesByMode
  effectLoader?: EffectLoader
  /** The libraries this build ships. */
  shipped: ShippedNodeFiles
  /** Injected host emit for cue/effect runtime IPC; required for production main. */
  runtimeBroadcaster: RuntimeBroadcaster
  /** When provided, passed to LightingNodeCue for debug/error emission. */
  getNodeRuntimeCallbacks?: () => NodeRuntimeCallbacks | undefined
}

interface FileRegistration {
  mode: NodeCueMode
  groupId: string
  /** Which strategy owns this registration, so the same one tears it down. */
  kind?: string
  /** The effect files the file's cues reference, so a change to one loads the file again. */
  effectFileIds: string[]
}

const effectFileIdsOf = (file: NodeCueFile): string[] => [
  ...new Set(
    file.cues.flatMap((cue: { effects?: EffectReference[] }) =>
      (cue.effects ?? []).map((ref) => ref.effectFileId),
    ),
  ),
]

/**
 * Handles cue files of a kind the loader does not build itself.
 *
 * A build that ships its own cue kind registers one of these instead of adding a branch to the
 * loader's register, unregister, cue-type and summary paths. The lighting and motion kinds are built
 * in, so a strategy is consulted only for files it claims.
 */
export interface NodeCueKindStrategy {
  kind: string
  /** Whether this strategy owns the file, decided from the cues it declares. */
  claimsFile(file: NodeCueFile): boolean
  /** Build and register the file's group, collecting per-cue compile failures. */
  registerFile(file: NodeCueFile, mode: NodeCueMode, compileErrors: string[]): Promise<void>
  unregisterFile(mode: NodeCueMode, groupId: string): void
  /** Cue types this kind offers for a mode, when the editor asks for this kind. */
  cueTypesFor?(mode: NodeCueMode): readonly string[]
  /** Cues of this kind in the file, surfaced on its summary. */
  countCues?(file: NodeCueFile): number
  /** Why a save of the file is refused. Checked on save only, since what a kind's cues may be keyed
   *  to can come from files that load after them. */
  saveRefusals?(file: NodeCueFile, mode: NodeCueMode): string[]
}

const kindStrategies: NodeCueKindStrategy[] = []

/** Register a cue-kind handler. Call from an import-time module, before any file is loaded. */
export function registerNodeCueKindStrategy(strategy: NodeCueKindStrategy): void {
  kindStrategies.push(strategy)
}

/** Drops every registered strategy. Tests only, so each case starts from the built-in kinds. */
export function __resetNodeCueKindStrategiesForTests(): void {
  kindStrategies.length = 0
}

const strategyForFile = (file: NodeCueFile): NodeCueKindStrategy | undefined =>
  kindStrategies.find((s) => s.claimsFile(file))

/**
 * A file brought forward and validated, with what its build finds collected beside it. `parsed` is
 * what a load writes back, and `file` what the group builds from.
 */
interface CheckedCueFile {
  parsed: unknown
  changes: NodeFileChanges
  file: NodeCueFile
  /** What the raisers pass that the effects read differently, which is never written back. */
  raisedReads: string[]
  warnings: string[]
  compileErrors: string[]
  compileWarnings: string[]
}

/** A file's group built and not yet registered, or the kind strategy that builds it. */
type BuiltGroup =
  | { strategy: NodeCueKindStrategy }
  | { audio: AudioNodeCueFile; group: AudioCueGroup }
  | { net: 'yarg' | 'rb3'; group: ICueGroup }

export class NodeCueLoader extends BaseNodeFileLoader<NodeCueMode, NodeCueFileSummary> {
  private fileRegistrations: Map<string, FileRegistration> = new Map()
  /** Files whose latest version did not build, with the effect files its cues raise, by path. */
  private unbuiltFiles: Map<string, Pick<FileRegistration, 'mode' | 'effectFileIds'>> = new Map()
  private customAudioCueTypes: Set<AudioCueType> = new Set()

  /** The debug switch every cue this loader builds hands to its engines. */
  private readonly nodeCueDebug: NodeCueDebugSwitch = { enabled: false }

  /** The effect files read for the load pass in progress, or null outside one. */
  private effectFilesPass: EffectFilesByMode | null = null

  constructor(private readonly options: NodeCueLoaderOptions) {
    super(options.baseDir, 'cues', ['yarg', 'audio', 'rb3'], 'cue', options.shipped)
  }

  protected override onBeforeLoadAll(): void {
    this.customAudioCueTypes.clear()
  }

  public override async loadAll(): Promise<NodeCueLoadResult> {
    return this.withEffectFilesPass(() => super.loadAll())
  }

  /**
   * Load again every cue file whose registered group, or latest version that did not build,
   * references one of the given effect files, and report the new summary. Cue files that use none
   * of them keep the groups they have.
   */
  public async reloadFilesUsingEffects(effectFileIds: ReadonlySet<string>): Promise<void> {
    const affected = new Map<string, NodeCueMode>()
    for (const [filePath, file] of [...this.unbuiltFiles, ...this.fileRegistrations]) {
      if (file.effectFileIds.some((id) => effectFileIds.has(id))) affected.set(filePath, file.mode)
    }
    if (affected.size === 0) {
      return
    }
    await this.withEffectFilesPass(async () => {
      for (const [filePath, mode] of affected) {
        await this.loadFileRecordingErrors(mode, filePath)
      }
    })
    await this.publishChanges()
  }

  /** Run a load pass that reads each effect file once, however many cue files reference it. */
  private async withEffectFilesPass<T>(load: () => Promise<T>): Promise<T> {
    const pass: EffectFilesByMode = new Map()
    this.effectFilesPass = pass
    try {
      return await load()
    } finally {
      if (this.effectFilesPass === pass) {
        this.effectFilesPass = null
      }
    }
  }

  public async readFile(filePath: string): Promise<NodeCueFile> {
    const { filePath: resolvedPath, mode } = this.resolveExistingCueFilePath(filePath)
    const data = await fs.readFile(resolvedPath, 'utf-8')
    const parsed = parseStoredJson(data)
    this.migrateOlderFile(parsed, mode)
    migrateLegacyBearings(parsed)
    const validation = validateCueFileForMode(mode, parsed)

    if (!validation.valid) {
      throw new Error(`Invalid node cue file: ${validation.errors.join(', ')}`)
    }

    return validation.data
  }

  /**
   * Rewrite a parsed cue file in place onto what this build reads, renaming its raisers' parameters
   * as the effect files they raise from were renamed. The mode is the file's own when the caller
   * gives none. Returns the notes of what changed.
   */
  public migrateOlderFile(parsed: unknown, mode?: NodeCueMode): NodeFileChanges {
    const declared = typeof parsed === 'object' && parsed !== null && 'mode' in parsed
    const fileMode = mode ?? this.getModes().find((m) => declared && parsed.mode === m)
    const effectFileRenames =
      this.options.effectLoader && fileMode ? this.effectFileRenames(fileMode) : undefined
    return migrateOlderNodeFile(parsed, { kind: 'cues', effectFileRenames })
  }

  /**
   * Resolves a renderer-supplied path to an absolute path inside one of the cue roots, or throws.
   * Use this when an IPC handler needs the rooted path (e.g. for fs.copyFile during export) and must
   * not trust the raw IPC string.
   */
  public resolveCueFilePathForIpc(filePath: string): string {
    return this.resolveExistingCueFilePath(filePath).filePath
  }

  /**
   * Build a file's group, then write the file into a mode's folder and register the group. A file
   * whose group does not build is refused with nothing written or unregistered, unless it replaces
   * a file whose group did not build either and serves none, which it then stands in for. A
   * create-only save refuses a filename that is already taken, and any other save replaces the file
   * at that path.
   */
  public async saveFile(
    mode: NodeCueMode,
    filename: string,
    content: NodeCueFile,
    options: { createOnly?: boolean } = {},
  ): Promise<{ success: boolean; path: string }> {
    if (content.mode !== mode) {
      throw new Error('File mode does not match payload mode.')
    }

    const validation = validateNodeCueFile(content)
    if (!validation.valid) {
      throw new Error(validation.errors.join(', '))
    }
    const refusals = strategyForFile(content)?.saveRefusals?.(content, mode) ?? []
    if (refusals.length > 0) {
      throw new Error(refusals.join(', '))
    }

    const targetDir = this.dirs[mode]
    const sanitizedName = this.sanitizeFilename(filename)
    const filePath = this.resolveInDir(targetDir, sanitizedName)

    await this.queueForFile(filePath, async () => {
      this.assertGroupIdFree(filePath, mode, content.group.id, 'Choose a different group ID.')

      const contents = JSON.stringify({ ...content, version: NODE_FILE_VERSION }, null, 2)
      const effectFiles: EffectFilesByMode = new Map()
      const checked = await this.checkFile(mode, parseStoredJson(contents), effectFiles)
      const createOnly = options.createOnly ?? false
      const built = await this.buildGroup(mode, checked, effectFiles).catch((error: unknown) => {
        if (createOnly || !this.isUnbuilt(filePath)) throw error
        return error instanceof Error ? error : new Error(String(error))
      })
      await this.writeSavedFile(filePath, contents, createOnly, async () => {
        if (built instanceof Error) {
          this.unbuiltFiles.set(filePath, { mode, effectFileIds: effectFileIdsOf(checked.file) })
          this.updateSummary(this.makeErrorSummary(mode, filePath, built.message))
          return
        }
        const displaced = this.claimGroupId(filePath, mode, checked.file.group.id)
        await this.installFile(filePath, mode, checked, built, displaced)
      })
    })
    await this.publishChanges()
    return { success: true, path: filePath }
  }

  public async deleteFile(filePath: string): Promise<{ success: boolean }> {
    const { filePath: resolvedPath } = this.resolveExistingCueFilePath(filePath)
    await this.queueForFile(resolvedPath, async () => {
      await fs.rm(resolvedPath, { force: true })
      this.forgetFile(resolvedPath)
    })
    await this.publishChanges()
    return { success: true }
  }

  public getAvailableCueTypes(
    mode: NodeCueMode,
    kind: NodeCueKind | string = 'lighting',
  ): string[] {
    const strategy = kindStrategies.find((s) => s.kind === kind)
    if (strategy) {
      return [...(strategy.cueTypesFor?.(mode) ?? [])]
    }
    // Audio learns cue types at runtime from its registry and from files loaded this session, so it
    // is the only mode with types to contribute beyond its own enum.
    const registryTypes = new Set(this.options.registries.audio.getAvailableCueTypes(true))
    this.customAudioCueTypes.forEach((type) => registryTypes.add(type))
    return [
      ...getCueDomain(mode).cueTypesFor(kind as NodeCueKind, {
        extraTypes: Array.from(registryTypes),
      }),
    ]
  }

  protected async readAndRegister(
    mode: NodeCueMode,
    filePath: string,
  ): Promise<NodeCueFileSummary> {
    const contents = await fs.readFile(filePath, 'utf-8')
    const effectFiles = this.effectFilesPass ?? new Map()
    const checked = await this.checkFile(mode, parseStoredJson(contents), effectFiles)
    const displaced = this.claimGroupId(filePath, mode, checked.file.group.id)
    const built = await this.buildOrKeep(filePath, mode, checked, effectFiles)
    return this.installFile(filePath, mode, checked, built, displaced)
  }

  /** Bring a parsed file forward onto this build's rules and validate it for its mode. */
  protected async checkFile(
    mode: NodeCueMode,
    parsed: unknown,
    effectFiles: EffectFilesByMode,
  ): Promise<CheckedCueFile> {
    const changes = this.migrateOlderFile(parsed, mode)
    migrateLegacyBearings(parsed)
    const validation = validateCueFileForMode(mode, parsed)
    if (!validation.valid) {
      throw new Error(validation.errors.join(', '))
    }
    const { effectLoader } = this.options
    const effects = effectLoader ? await readEffectFiles(effectLoader, mode, effectFiles) : null
    const raised = readCueFileRaisers(mode, validation.data, (effectFileId, effectId) =>
      effects?.get(effectFileId)?.effects.find((effect) => effect.id === effectId),
    )
    // Per-cue compile failures go on the file's summary, where the cue editor lists them.
    return {
      parsed,
      changes,
      file: raised.file,
      raisedReads: raised.notes,
      warnings: validation.warnings,
      compileErrors: [],
      compileWarnings: [],
    }
  }

  /**
   * Register a checked file's built group and summarize it. `displaced` is the later-named file the
   * group id is taken from.
   */
  private async installFile(
    filePath: string,
    mode: NodeCueMode,
    checked: CheckedCueFile,
    built: BuiltGroup,
    displaced?: string,
  ): Promise<NodeCueFileSummary> {
    const { parsed, changes, file, raisedReads, compileErrors, compileWarnings } = checked
    this.unbuiltFiles.delete(filePath)
    await this.registerFile(filePath, mode, file, built, displaced, compileErrors)
    const saved = await this.writeMigratedFile(filePath, parsed, changes)
    const reads = `Reads raiser values by the effects as they are now and is left as it is on disk: ${raisedReads.join(' ')}`
    const unsaved = [...(saved.unsaved ?? []), ...(raisedReads.length > 0 ? [reads] : [])]

    const lightingCueCount = file.cues.filter((c) => c.kind === 'lighting').length
    const motionCueCount = file.cues.filter((c) => c.kind === 'motion').length
    const kindCueCounts: Record<string, number> = {}
    for (const strategy of kindStrategies) {
      const count = strategy.countCues?.(file)
      if (count !== undefined) kindCueCounts[strategy.kind] = count
    }

    const warnings = [...checked.warnings, ...compileWarnings]
    for (const warning of warnings) {
      log.warn(`${filePath}: ${warning}`)
    }

    const summary: NodeCueFileSummary = {
      path: filePath,
      groupId: file.group.id,
      groupName: file.group.name,
      cueCount: file.cues.length,
      lightingCueCount,
      motionCueCount,
      kindCueCounts,
      mode,
      updatedAt: Date.now(),
      bundled: this.isShippedFile(mode, filePath, file),
      errors: compileErrors.length > 0 ? compileErrors : undefined,
      warnings: warnings.length > 0 ? warnings : undefined,
      migrations: saved.migrations,
      unsaved: unsaved.length > 0 ? unsaved : undefined,
    }

    this.updateSummary(summary)
    return summary
  }

  /**
   * Build a file's group without registering it. The group a kind strategy owns is built as the
   * strategy registers it.
   */
  private async buildGroup(
    mode: NodeCueMode,
    checked: CheckedCueFile,
    effectFiles: EffectFilesByMode,
  ): Promise<BuiltGroup> {
    const { file, compileErrors, compileWarnings } = checked
    const strategy = strategyForFile(file)
    if (strategy) return { strategy }
    const context = this.buildContext(effectFiles)
    if (mode === 'audio') {
      // `mode` decides the file shape, but it is a separate parameter, so nothing here narrows
      // `file` off the union.
      const audio = file as AudioNodeCueFile
      return { audio, group: await buildAudioGroup(audio, compileErrors, context, compileWarnings) }
    }
    return {
      net: mode,
      group: await buildNetGroup(file as NetNodeCueFile, compileErrors, context, compileWarnings),
    }
  }

  /**
   * Register a file's built group. `displaced` is the later-named file the group id is taken from,
   * whose group this one replaces.
   */
  private async registerFile(
    filePath: string,
    mode: NodeCueMode,
    file: NodeCueFile,
    built: BuiltGroup,
    displaced: string | undefined,
    compileErrors: string[],
  ): Promise<void> {
    const effectFileIds = effectFileIdsOf(file)
    if ('strategy' in built) {
      const { strategy } = built
      this.unregisterFile(filePath)
      if (displaced !== undefined) {
        this.takeGroupFrom(displaced, filePath, { mode, groupId: file.group.id, builtIn: false })
      }
      await strategy.registerFile(file, mode, compileErrors)
      this.fileRegistrations.set(filePath, {
        mode,
        groupId: file.group.id,
        kind: strategy.kind,
        effectFileIds,
      })
      return
    }

    // The group was built while the previous one kept serving, and is swapped in without an await
    // between taking the old group out and putting the new one in, so no cue resolves against a
    // registry that is missing it.
    const { group } = built
    if (displaced !== undefined) {
      this.takeGroupFrom(displaced, filePath, { mode, groupId: group.id, builtIn: true })
    }
    if ('audio' in built) {
      this.registerAudioGroup(filePath, built.audio, built.group)
    } else {
      const registry = this.options.registries[built.net]
      if (this.holdsGroup(filePath, mode, group.id)) {
        registry.replaceGroup(built.group)
      } else {
        this.unregisterFile(filePath, { mode, groupId: group.id })
        registry.registerGroup(built.group)
      }
      registry.applyGroupDesignations(this.designationsOf(mode, filePath, file), built.group)
    }

    this.fileRegistrations.set(filePath, { mode, groupId: file.group.id, effectFileIds })
  }

  /**
   * Build a file's group. When the build fails, the file's last good group keeps serving, and the
   * effect files the new version's cues raise are noted, so a change to one loads it again.
   */
  private async buildOrKeep(
    filePath: string,
    mode: NodeCueMode,
    checked: CheckedCueFile,
    effectFiles: EffectFilesByMode,
  ): Promise<BuiltGroup> {
    try {
      return await this.buildGroup(mode, checked, effectFiles)
    } catch (error) {
      this.unbuiltFiles.set(filePath, { mode, effectFileIds: effectFileIdsOf(checked.file) })
      throw error
    }
  }

  /**
   * Hand a file the group id of the later-named file it takes it from. When both groups are built
   * in, the registration moves to the file, so the file's rebuilt group swaps in where that one
   * served.
   */
  private takeGroupFrom(
    displaced: string,
    filePath: string,
    claim: { mode: NodeCueMode; groupId: string; builtIn: boolean },
  ): void {
    const { mode, groupId } = claim
    const registration = this.fileRegistrations.get(displaced)
    if (!registration) return
    if (claim.builtIn && this.holdsGroup(displaced, mode, groupId)) {
      this.unregisterFile(filePath)
      this.fileRegistrations.delete(displaced)
      this.fileRegistrations.set(filePath, registration)
    } else {
      this.unregisterFile(displaced)
    }
    this.refuseGroupId(displaced, mode, groupId, filePath)
  }

  /** The Stage Kit and default designations a file holds. Only a shipped file holds them. */
  private designationsOf(
    mode: NodeCueMode,
    filePath: string,
    file: NodeCueFile,
  ): { isDefault?: boolean; isStageKit?: boolean } {
    return this.isShippedFile(mode, filePath, file) ? file.group : {}
  }

  /** Whether the latest version of a file did not build and the file serves no group. */
  private isUnbuilt(filePath: string): boolean {
    return this.unbuiltFiles.has(filePath) && !this.fileRegistrations.has(filePath)
  }

  /** Whether the file's current registration is a built-in group with this id and mode. */
  private holdsGroup(filePath: string, mode: NodeCueMode, groupId: string): boolean {
    const registration = this.fileRegistrations.get(filePath)
    return (
      registration !== undefined &&
      registration.kind === undefined &&
      registration.mode === mode &&
      registration.groupId === groupId
    )
  }

  private registerAudioGroup(
    filePath: string,
    audioFile: AudioNodeCueFile,
    group: AudioCueGroup,
  ): void {
    const registry = this.options.registries.audio
    if (this.holdsGroup(filePath, 'audio', group.id)) {
      registry.replaceGroup(group)
    } else {
      this.unregisterFile(filePath, { mode: 'audio', groupId: group.id })
      registry.registerGroup(group)
    }
    registry.applyGroupDesignations(this.designationsOf('audio', filePath, audioFile), group)

    audioFile.cues.forEach((cue) => {
      if (cue.kind === 'lighting') {
        this.customAudioCueTypes.add(cue.cueTypeId)
        this.warnIfCueIdShared(cue.cueTypeId)
      }
    })
  }

  /**
   * Audio selection plays the first enabled group that carries a cue id, so a second group with the
   * same id never plays that cue. Said once per load, naming the group that wins.
   */
  private warnIfCueIdShared(cueTypeId: string): void {
    const providers = this.options.registries.audio.getEnabledGroupsProviding(cueTypeId)
    if (providers.length > 1) {
      log.warn(
        `Audio cue id '${cueTypeId}' is in several enabled groups (${providers.join(', ')}). Only ${providers[0]} plays it. Give each cue its own id.`,
      )
    }
  }

  /** Take a file's group out, handing its held selection to `next` when that is in its mode. */
  private unregisterFile(filePath: string, next?: { mode: NodeCueMode; groupId: string }): void {
    const registration = this.fileRegistrations.get(filePath)
    if (!registration) {
      return
    }

    const owner = registration.kind
      ? kindStrategies.find((s) => s.kind === registration.kind)
      : undefined
    if (owner) {
      owner.unregisterFile(registration.mode, registration.groupId)
    } else {
      const registry = this.options.registries[registration.mode]
      registry.unregisterGroup(registration.groupId)
      if (next?.mode === registration.mode) {
        registry.renameHeldGroup(registration.groupId, next.groupId)
        const rename: HeldGroupRename = {
          mode: registration.mode,
          fromId: registration.groupId,
          toId: next.groupId,
        }
        this.emit('groupRenamed', rename)
      }
    }
    this.summaries[registration.mode] = this.summaries[registration.mode].filter(
      (summary) => summary.path !== filePath,
    )

    this.fileRegistrations.delete(filePath)
    this.releaseGroupId(registration.mode, registration.groupId)
  }

  /** Two files sharing a group id would overwrite each other in the registry (see registerFile). */
  protected heldGroupIds(): Iterable<[string, GroupIdClaim<NodeCueMode>]> {
    return this.fileRegistrations
  }

  protected removeRegistration(filePath: string): void {
    this.unbuiltFiles.delete(filePath)
    this.unregisterFile(filePath)
  }

  protected makeErrorSummary(
    mode: NodeCueMode,
    filePath: string,
    message: string,
  ): NodeCueFileSummary {
    return {
      path: filePath,
      groupId: path.basename(filePath, '.json'),
      groupName: path.basename(filePath, '.json'),
      cueCount: 0,
      lightingCueCount: 0,
      motionCueCount: 0,
      mode,
      updatedAt: Date.now(),
      errors: [message],
    }
  }

  protected onFileChangeError(filePath: string, error: unknown): void {
    log.error('Failed to reload node cue file', filePath, error)
  }

  private resolveExistingCueFilePath(userPath: string): { filePath: string; mode: NodeCueMode } {
    return this.resolveExistingFilePath(
      userPath,
      'Node cue path',
      'Node cue file path must be under one of the cue directories.',
    )
  }

  /** Turn debug logging on or off for every cue this loader built, running or not. */
  public setDebugEnabled(enabled: boolean): void {
    this.nodeCueDebug.enabled = enabled
  }

  public isDebugEnabled(): boolean {
    return this.nodeCueDebug.enabled
  }

  /** The renames a load gave the variable names of the effect files a cue of this mode raises. */
  private effectFileRenames(mode: NodeCueMode): EffectFileRenames {
    const effectMode = getCueDomain(mode).effectMode
    return (effectFileId) => this.options.effectLoader?.variableRenamesFor(effectMode, effectFileId)
  }

  /** What the group builders need from this loader, reading effect files through `effectFiles`. */
  private buildContext(effectFiles: EffectFilesByMode): CueGroupBuildContext {
    return {
      runtimeBroadcaster: this.options.runtimeBroadcaster,
      nodeCueDebug: this.nodeCueDebug,
      getNodeRuntimeCallbacks: this.options.getNodeRuntimeCallbacks,
      buildEffectRegistry: (effects, mode) =>
        buildEffectRegistry(this.options.effectLoader, effects, mode, effectFiles),
    }
  }
}
