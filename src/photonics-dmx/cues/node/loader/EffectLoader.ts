import * as fs from 'fs/promises'
import * as path from 'path'
import {
  validateEffectFile,
  validateEffectFileByEffect,
  type EffectValidationResult,
  type RefusedEffect,
} from '../schema/validation'
import { EffectCompiler } from '../compiler/EffectCompiler'
import { newerFormatRefusal } from './fileFormatVersions'
import {
  migrateOlderNodeFile,
  variableRenamesOf,
  type NodeFileChanges,
} from './migrateOlderNodeFile'
import type { ShippedNodeFiles } from './shippedNodeFiles'
import { EffectFile, EffectMode, NODE_FILE_VERSION } from '../../types/nodeCueTypes'
import { createLogger } from '../../../../shared/logger'
import { parseStoredJson } from '../../../../shared/storedJson'
import { errorCode } from '../../../helpers/atomicFileWrite'
import {
  BaseNodeFileLoader,
  BaseListSummary,
  BaseLoadResult,
  isJsonFile,
  type GroupIdClaim,
} from './BaseNodeFileLoader'
const log = createLogger('EffectLoader')

export interface EffectFileSummary {
  path: string
  groupId: string
  groupName: string
  effectCount: number
  mode: EffectMode
  updatedAt: number
  errors?: string[]
  /**
   * Non-fatal findings from validation: the file loaded, but something in it will not do what it
   * looks like it does.
   */
  warnings?: string[]
  /** What the load changed in a file an older build wrote, which it then saved. */
  migrations?: string[]
  /** What the load read differently in a file it left as it is on disk, and why it left it. */
  unsaved?: string[]
  /** Why the file wants a new name, for a name Windows cannot hold. */
  rename?: string
  bundled?: boolean
}

export type EffectListSummary = BaseListSummary<EffectMode, EffectFileSummary>

export type EffectLoadResult = BaseLoadResult

interface EffectLoaderOptions {
  baseDir: string
  /** The libraries this build ships. */
  shipped: ShippedNodeFiles
}

/** A version of a file that loaded, with the ids of its effects that compile. */
interface LoadedEffectFile {
  file: EffectFile
  compiledIds: ReadonlySet<string>
}

/** The compile error of each effect in a file that does not compile, by effect id. */
function compileErrorsOf(file: EffectFile): Map<string, string> {
  const errors = new Map<string, string>()
  for (const effect of file.effects) {
    try {
      EffectCompiler.compile(effect)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      errors.set(effect.id, `Effect '${effect.name ?? effect.id}': ${message}`)
    }
  }
  return errors
}

/**
 * The error of each effect of a file that does not load, by effect id: those a check by effect
 * refused, and those of `compileErrors`. A refused effect with no id is listed under its reason.
 */
const effectErrorsOf = (
  refused: readonly RefusedEffect[],
  compileErrors: ReadonlyMap<string, string>,
): Map<string, string> =>
  new Map([
    ...refused.map((effect) => [effect.id ?? effect.reason, effect.reason] as const),
    ...compileErrors,
  ])

/** Checks a parsed effect file effect by effect, refusing it whole when no effect passes. */
function checkServed(mode: EffectMode, parsed: unknown): EffectValidationResult {
  const validation = validateEffectFileByEffect(mode, parsed)
  if (!validation.valid || !validation.data || validation.data.effects.length > 0) {
    return validation
  }
  const refused = validation.refused ?? []
  return { valid: false, errors: refused.map((effect) => effect.reason), mode, refused }
}

/** The `effects` list of a parsed effect file, empty when it has none. */
function effectsOf(parsed: unknown): unknown[] {
  const effects = typeof parsed === 'object' && parsed !== null && 'effects' in parsed
  return effects && Array.isArray(parsed.effects) ? parsed.effects : []
}

/** The JSON value `text` holds, or undefined when it is not JSON. */
function parsedOrUndefined(text: string): unknown {
  try {
    return parseStoredJson(text)
  } catch {
    return undefined
  }
}

export class EffectLoader extends BaseNodeFileLoader<EffectMode, EffectFileSummary> {
  /** The group id each loaded effect file holds, by path. A file that never loaded holds none. */
  private readonly groupHolders = new Map<string, GroupIdClaim<EffectMode>>()

  /** The renames a load gave each loaded file's variable names, by path. */
  private readonly variableRenames = new Map<string, ReadonlyMap<string, string>>()

  /** The last good version of each loaded file, by resolved path. */
  private readonly loadedFiles = new Map<string, LoadedEffectFile>()

  constructor(options: EffectLoaderOptions) {
    super(options.baseDir, 'effects', ['yarg', 'audio'], 'effect', options.shipped)
  }

  /** Rewrites a parsed effect file in place onto what this build reads. Returns what changed. */
  public migrateOlderFile(parsed: unknown): NodeFileChanges {
    return migrateOlderNodeFile(parsed, { kind: 'effects' })
  }

  /** Reads an effect file as the loader serves it, with the effects a check by effect keeps. */
  public async readFile(filePath: string): Promise<EffectFile> {
    const { mode, parsed } = await this.readParsedFile(filePath)
    const validation = checkServed(mode, parsed)
    if (!validation.valid || !validation.data) {
      throw new Error(`Invalid effect file: ${validation.errors.join(', ')}`)
    }
    return validation.data
  }

  /**
   * Reads an effect file as the loader serves it: the effects a check by effect keeps, with those
   * it refused beside them.
   */
  private async readServedFile(
    filePath: string,
  ): Promise<{ file: EffectFile; refused: RefusedEffect[] }> {
    const { mode, parsed } = await this.readParsedFile(filePath)
    return this.checkByEffect(mode, parsed)
  }

  /** Reads and parses an effect file in an effect folder, migrated onto what this build reads. */
  private async readParsedFile(filePath: string): Promise<{ mode: EffectMode; parsed: unknown }> {
    const { filePath: resolvedPath, mode } = this.resolveExistingEffectFilePath(filePath)
    const parsed = parseStoredJson(await fs.readFile(resolvedPath, 'utf-8'))
    this.migrateOlderFile(parsed)
    return { mode, parsed }
  }

  /** Checks a parsed file as {@link checkServed} does, throwing its errors when it refuses it. */
  private checkByEffect(
    mode: EffectMode,
    parsed: unknown,
  ): { file: EffectFile; refused: RefusedEffect[]; warnings: string[] } {
    const validation = checkServed(mode, parsed)
    if (!validation.valid || !validation.data) throw new Error(validation.errors.join(', '))
    return {
      file: validation.data,
      refused: validation.refused ?? [],
      warnings: validation.warnings ?? [],
    }
  }

  /**
   * Resolves a renderer-supplied path to an absolute path inside the YARG/audio effect roots,
   * or throws. Use this when an IPC handler needs the rooted path (e.g. for fs.copyFile during
   * export) and must not trust the raw IPC string.
   */
  public resolveEffectFilePathForIpc(filePath: string): string {
    return this.resolveExistingEffectFilePath(filePath).filePath
  }

  /**
   * Write a file into a mode's folder and load it. A create-only save refuses a filename that is
   * already taken, and any other save replaces the file at that path.
   */
  public async saveFile(
    mode: EffectMode,
    filename: string,
    content: EffectFile,
    options: { createOnly?: boolean } = {},
  ): Promise<{ success: boolean; path: string }> {
    if (content.mode !== mode) {
      throw new Error('File mode does not match payload mode.')
    }

    const validation = validateEffectFile(content)
    if (!validation.valid) {
      throw new Error(validation.errors.join(', '))
    }

    const targetDir = this.dirs[mode]
    const sanitizedName = this.sanitizeFilename(filename)
    const filePath = this.resolveInDir(targetDir, sanitizedName)

    await this.queueForFile(filePath, async () => {
      this.assertGroupIdFree(filePath, mode, content.group.id, 'Choose a different group ID.')
      this.assertKeepsCompiledEffects(filePath, compileErrorsOf(content))
      const effects = options.createOnly
        ? content.effects
        : await this.withRefusedEffects(mode, filePath, content.effects)

      await this.writeSavedFile(
        filePath,
        JSON.stringify({ ...content, effects, version: NODE_FILE_VERSION }, null, 2),
        options.createOnly ?? false,
        () => this.loadFile(mode, filePath),
      )
    })
    await this.publishChanges()
    return { success: true, path: filePath }
  }

  /**
   * `effects` with the effects a check by effect refuses in the file at `filePath` put back as they
   * are on disk, each at its index in the file where the list reaches it. The editor never holds
   * those effects, so a save leaves them as they were. A missing or unparsable file, or one of a
   * newer format version, has none.
   */
  private async withRefusedEffects(
    mode: EffectMode,
    filePath: string,
    effects: readonly unknown[],
  ): Promise<unknown[]> {
    const raw = await fs.readFile(filePath, 'utf-8').catch((error: unknown) => {
      if (errorCode(error) === 'ENOENT') return null
      throw error
    })
    const onDisk = raw === null ? undefined : parsedOrUndefined(raw)
    if (onDisk === undefined || newerFormatRefusal(onDisk) !== null) return [...effects]
    const checked = structuredClone(onDisk)
    this.migrateOlderFile(checked)
    const refused = validateEffectFileByEffect(mode, checked).refused ?? []
    const rawEffects = effectsOf(onDisk)
    const kept = [...effects]
    for (const { index } of refused) {
      kept.splice(Math.min(index, kept.length), 0, rawEffects[index])
    }
    return kept
  }

  public async deleteFile(filePath: string): Promise<{ success: boolean }> {
    const { filePath: resolvedPath } = this.resolveExistingEffectFilePath(filePath)
    await this.queueForFile(resolvedPath, async () => {
      await fs.rm(resolvedPath, { force: true })
      this.forgetFile(resolvedPath)
    })
    await this.publishChanges()
    return { success: true }
  }

  /**
   * Every valid effect file of a mode by group id, read from disk in one pass. A loaded file that
   * is invalid on disk, names a group id another file holds, or in which an effect that compiled
   * stops compiling, serves the last version that loaded, and other invalid files are skipped. A
   * group id two files share goes to the file the loader let hold it, or else to the first in name
   * order.
   */
  public async readEffectFilesByGroupId(mode: EffectMode): Promise<Map<string, EffectFile>> {
    const dir = this.dirs[mode]
    const files = (await fs.readdir(dir).catch(() => [] as string[])).sort()
    const byGroupId = new Map<string, EffectFile>()

    for (const file of files) {
      if (!isJsonFile(file)) {
        continue
      }
      const filePath = path.join(dir, file)
      const loaded = this.loadedFiles.get(path.resolve(filePath))
      try {
        const effectFile = await this.readServedFile(filePath).then(
          ({ file: onDisk, refused }) =>
            loaded &&
            (this.lostEffects(filePath, effectErrorsOf(refused, compileErrorsOf(onDisk))).length >
              0 ||
              this.groupIdHolder(filePath, mode, onDisk.group.id) !== undefined)
              ? loaded.file
              : onDisk,
          (error: unknown) => {
            if (!loaded) throw error
            return loaded.file
          },
        )
        if (this.groupIdHolder(filePath, mode, effectFile.group.id)) {
          continue
        }
        if (!byGroupId.has(effectFile.group.id)) {
          byGroupId.set(effectFile.group.id, effectFile)
        }
      } catch {
        // Skip invalid files
      }
    }

    return byGroupId
  }

  /**
   * Load a file and hold its group id. A load that fails, or in which an effect that compiles in
   * the last good version stops compiling, leaves that version holding the id and serving, and the
   * caller reports the error.
   */
  protected async readAndRegister(mode: EffectMode, filePath: string): Promise<EffectFileSummary> {
    const contents = await fs.readFile(filePath, 'utf-8')
    const parsed = parseStoredJson(contents)
    const renames = variableRenamesOf(parsed)
    const changes = this.migrateOlderFile(parsed)
    const { file, refused, warnings } = this.checkByEffect(mode, parsed)

    // Each effect compiles at load (and so at save, which calls loadFile), so an action payload
    // that cannot run is listed on the file summary the editor shows, beside the effects refused.
    const compileErrors = compileErrorsOf(file)
    const effectErrors = effectErrorsOf(refused, compileErrors)
    this.assertKeepsCompiledEffects(filePath, effectErrors)

    const displaced = this.claimGroupId(filePath, mode, file.group.id)
    if (displaced !== undefined) {
      this.groupHolders.delete(displaced)
      this.refuseGroupId(displaced, mode, file.group.id, filePath)
    }
    this.holdGroupId(filePath, { mode, groupId: file.group.id })
    const compiledIds = new Set(
      file.effects.map((effect) => effect.id).filter((id) => !compileErrors.has(id)),
    )
    this.loadedFiles.set(path.resolve(filePath), { file, compiledIds })
    if (renames.size > 0) this.variableRenames.set(filePath, renames)

    const saved = await this.writeMigratedFile(filePath, parsed, changes)
    for (const warning of warnings) {
      log.warn(`${filePath}: ${warning}`)
    }

    const summary: EffectFileSummary = {
      path: filePath,
      groupId: file.group.id,
      groupName: file.group.name,
      effectCount: file.effects.length,
      mode,
      updatedAt: Date.now(),
      bundled: this.isShippedFile(mode, filePath, file),
      errors: effectErrors.size > 0 ? [...effectErrors.values()] : undefined,
      warnings: warnings.length > 0 ? warnings : undefined,
      migrations: saved.migrations,
      unsaved: saved.unsaved,
    }

    this.updateSummary(summary)
    return summary
  }

  /**
   * The compile errors, out of `compileErrors`, of the effects that compile in the last good
   * version of a loaded file. Any one of them keeps that version serving, so the cues raising those
   * effects keep them.
   */
  private lostEffects(filePath: string, compileErrors: ReadonlyMap<string, string>): string[] {
    const loaded = this.loadedFiles.get(path.resolve(filePath))
    if (!loaded) return []
    return [...compileErrors].filter(([id]) => loaded.compiledIds.has(id)).map(([, error]) => error)
  }

  /** Throw when a version of a loaded file stops an effect compiling that compiles now. */
  private assertKeepsCompiledEffects(
    filePath: string,
    compileErrors: ReadonlyMap<string, string>,
  ): void {
    const lost = this.lostEffects(filePath, compileErrors)
    if (lost.length > 0) throw new Error(lost.join(', '))
  }

  /**
   * The renames a load gave the variable names of the effect file holding a group id. A cue file an
   * older build wrote still passes that effect's parameters by their old names.
   */
  public variableRenamesFor(
    mode: EffectMode,
    groupId: string,
  ): ReadonlyMap<string, string> | undefined {
    for (const [filePath, held] of this.groupHolders) {
      if (held.mode === mode && held.groupId === groupId) return this.variableRenames.get(filePath)
    }
    return undefined
  }

  private holdGroupId(filePath: string, claim: GroupIdClaim<EffectMode>): void {
    const held = this.groupHolders.get(filePath)
    if (held && held.groupId !== claim.groupId) this.releaseGroupId(held.mode, held.groupId)
    this.groupHolders.set(filePath, claim)
  }

  protected heldGroupIds(): Iterable<[string, GroupIdClaim<EffectMode>]> {
    return this.groupHolders
  }

  protected removeRegistration(filePath: string): void {
    this.variableRenames.delete(filePath)
    this.loadedFiles.delete(path.resolve(filePath))
    const held = this.groupHolders.get(filePath)
    if (!held) return
    this.groupHolders.delete(filePath)
    this.releaseGroupId(held.mode, held.groupId)
  }

  protected makeErrorSummary(
    mode: EffectMode,
    filePath: string,
    message: string,
  ): EffectFileSummary {
    return {
      path: filePath,
      groupId: path.basename(filePath, '.json'),
      groupName: path.basename(filePath, '.json'),
      effectCount: 0,
      mode,
      updatedAt: Date.now(),
      errors: [message],
    }
  }

  protected onFileChangeError(filePath: string, error: unknown): void {
    log.error('Failed to reload effect file', filePath, error)
  }

  private resolveExistingEffectFilePath(userPath: string): { filePath: string; mode: EffectMode } {
    return this.resolveExistingFilePath(
      userPath,
      'Effect file path',
      'Effect file path must be under the YARG or audio effect directories.',
    )
  }
}

/**
 * The group ids of the effect files that differ between two summaries: added, removed, loaded
 * again, or moved to another group id (both ids count).
 */
export function changedEffectFileIds(
  previous: EffectListSummary,
  next: EffectListSummary,
): Set<string> {
  const changed = new Set<string>()
  for (const mode of Object.keys(next) as EffectMode[]) {
    const before = new Map(previous[mode].map((summary) => [summary.path, summary]))
    const after = new Map(next[mode].map((summary) => [summary.path, summary]))
    for (const filePath of new Set([...before.keys(), ...after.keys()])) {
      const was = before.get(filePath)
      const now = after.get(filePath)
      if (was === now) {
        continue
      }
      if (was) changed.add(was.groupId)
      if (now) changed.add(now.groupId)
    }
  }
  return changed
}
