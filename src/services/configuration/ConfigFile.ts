import { app } from 'electron'
import * as fs from 'fs'
import * as path from 'path'
import * as fsPromises from 'fs/promises'
import {
  corruptBackupFilePath,
  NewerDataError,
  olderCopyFilePath,
  type ConfigCorruptInfo,
  type ConfigCorruptReason,
  type ConfigRepairReport,
} from './configCorruptTypes'
import { migrateStepwise, readEnvelope, type ConfigWithVersion } from './configFileEnvelope'
import {
  errorCode,
  brokenLinkAt,
  isLockFailure,
  linkTargetPath,
  readFileSyncWithRetry,
  readFileWithRetry,
  renameSyncWithRetry,
  renameWithRetry,
  writeFileAtomic,
} from '../../photonics-dmx/helpers/atomicFileWrite'
import { createLogger } from '../../shared/logger'
import { parseStoredJson } from '../../shared/storedJson'

const log = createLogger('ConfigFile')

declare global {
  /** Set by the first ConfigFile constructed in the process, so the storage directory is logged once
   *  however many config files are opened. */
  var __PHOTONICS_CONFIG_LOGGED__: boolean | undefined
}

/**
 * In-memory result of config validation after load/migration.
 * (`false` and error strings, not a thrown error.)
 */
export type ConfigDataValidCheck<T> = (
  data: T,
) => { valid: true } | { valid: false; errors: string[] }

/** A version a file's data carries inside its envelope, see `ConfigFileHooks.dataVersions`. */
type DataVersion<T> = {
  of: (data: unknown) => number | undefined
  readsUpTo: number
  stamp?: (data: T) => T
  /**
   * True for a copy of the envelope's own version, which a build that stamps only the envelope
   * leaves in the data as it was. The load migrates from the higher of the two, the copy counted
   * up to this build's version at most.
   */
  copiesEnvelope?: boolean
}

export type ConfigFileHooks<T> = {
  validate?: ConfigDataValidCheck<T>
  onCorruptRecovery?: (info: ConfigCorruptInfo) => void
  /**
   * Runs on every load after migration and before validation. Returns the data unchanged (same
   * reference) when nothing needs fixing, or a repaired copy otherwise; a changed reference is
   * persisted. Use to seed shape additions (e.g. new required keys) so a same-version file that
   * predates them passes validation instead of triggering corrupt-recovery.
   *
   * `data` is typed T but not yet checked, so a hook tests any shape it relies on. `validate` is
   * the check that follows.
   *
   * `reportRepair` tells the corrupt-recovery hook that stored values were put back to their
   * defaults or held at a safe value, or that keys or entries were removed, with a message naming
   * them. It is passed on only once the repaired data passes `validate`, since a file that fails is
   * set aside whole. A hook that throws {@link NewerDataError} holds the file in place as one from
   * a newer build.
   */
  normalizeLoaded?: (data: T, reportRepair: ConfigRepairReport) => T
  /**
   * Versions the data carries inside the envelope, for a shape that moves on while the envelope's
   * version stays put, or as a copy of the envelope's own. Data stamped above any one's
   * `readsUpTo` is held as a file from a newer build. Each `stamp`, when set, puts this build's
   * version on the data each write stores.
   */
  dataVersions?: readonly DataVersion<NoInfer<T>>[]
  /** False leaves a missing file unwritten at load, for a migration or a user's save to create. */
  writeDefaultsWhenMissing?: boolean
  /**
   * True only reads the file. The load keeps a repair or migration in memory, writes no missing
   * file, and leaves a file that would not load where it is, with defaults in use. Every save is
   * refused.
   */
  readOnly?: boolean
  /**
   * True while the load's repair or migration of this file waits for a later save, such as while a
   * file it is read against is held. The repaired data is in use meanwhile.
   */
  loadWritesWait?: () => boolean
}

/** How a change reaches the file. */
export type ConfigWriteOptions = {
  /**
   * A write the app makes on its own, such as a window's size. It is skipped while the file is held
   * in place or from a newer build, and the user's next save writes the file.
   */
  automatic?: boolean
}

type RecoveryDetail = { parseOrMigrateError?: unknown; schemaText?: string }

/** The report each kind of load repair is sent as. */
const REPAIR_REASONS = {
  reset: 'repaired',
  failedClosed: 'failedClosed',
  dropped: 'keysDropped',
  removed: 'entriesRemoved',
} as const satisfies Record<string, ConfigCorruptReason>

/** What marks a file as a newer build's: the format it is stamped with, or data only it writes. */
type NewerFile = { detail: string }

const newerFormat = (format: number, readsUpTo: number): NewerFile => ({
  detail: `format ${format}, this version reads up to ${readsUpTo}`,
})

/**
 * A stored file's text read into data, or why it could not be. `version` is the one the file was
 * stored at, which names the copy kept before a load write replaces it. `newer` is set when a newer
 * build wrote the file, which stays in place, read-only.
 */
type DecodedFile<T> =
  | { ok: true; data: T; version: number; needsPersist: boolean; newer?: NewerFile }
  | { ok: false; reason: ConfigCorruptReason; detail: RecoveryDetail; newer?: NewerFile }

/**
 * Throws when a stored file may not be replaced. A rename replaces a read-only file on some
 * platforms and fails on others, so the file's own write permission decides, as it does for a
 * seeded file.
 */
async function assertReplaceable(filePath: string): Promise<void> {
  try {
    await fsPromises.access(filePath, fs.constants.W_OK)
  } catch (error) {
    const code = errorCode(error)
    if (code === 'ENOENT') return
    if (code !== 'EACCES' && code !== 'EPERM' && code !== 'EROFS') throw error
    throw new Error(`${path.basename(filePath)} is read-only and is kept as it is`)
  }
}

/**
 * Handles individual configuration file operations
 */
export class ConfigFile<T> {
  private readonly filePath: string
  private data: T
  private hasLoggedLoad: boolean = false
  private readonly currentVersion: number
  private readonly defaultData: T
  private readonly validate: ConfigDataValidCheck<T> | undefined
  private readonly onCorruptRecovery: ((info: ConfigCorruptInfo) => void) | undefined
  private readonly normalizeLoaded: ((data: T, reportRepair: ConfigRepairReport) => T) | undefined
  private readonly dataVersions: readonly DataVersion<T>[]
  private readonly writeDefaultsWhenMissing: boolean
  private readonly readOnly: boolean
  private readonly loadWritesWait: () => boolean
  private readonly foundAtLoad: boolean
  // Serializes saves so only one writeFile+rename is in flight per file at a time,
  // avoiding concurrent renames racing the same destination.
  private saveChain: Promise<void> = Promise.resolve()
  /**
   * Set while a file that would not load is held in place: a corrupt one that could not be moved
   * aside, or a link whose target is missing. No write replaces it until one can.
   */
  private corruptFileInPlace = false
  /** What marks the file on disk as a newer build's, which no write replaces. */
  private newerVersionOnDisk: string | null = null
  /** The version the loaded file was stored at, until a write replaces that file. */
  private olderCopyVersion: number | null = null
  /**
   * Set while the stored file is owed its copy and no write has kept one: a load write's copy
   * failed, or a file adopted after the load needs the repair or migration the load gives it.
   */
  private olderCopyOwed = false
  // Serializes every read-modify-write turn. `saveChain` only orders the writes, which is not
  // enough on its own: a write publishes `this.data` after it resolves, so a caller that reads
  // while one is in flight starts from the pre-write value and its later write wins.
  private mutateChain: Promise<unknown> = Promise.resolve()

  constructor(
    filename: string,
    defaultData: T,
    version: number = 1,
    hooks: ConfigFileHooks<T> = {},
  ) {
    const configDir = path.join(app.getPath('appData'), 'Photonics.rocks')

    // Log the storage directory (only once per process)
    if (!globalThis.__PHOTONICS_CONFIG_LOGGED__) {
      log.info(`[Photonics Config] JSON storage directory: ${configDir}`)
      globalThis.__PHOTONICS_CONFIG_LOGGED__ = true
    }

    this.filePath = path.join(configDir, filename)
    this.currentVersion = version
    this.defaultData = defaultData
    this.validate = hooks.validate
    this.onCorruptRecovery = hooks.onCorruptRecovery
    this.normalizeLoaded = hooks.normalizeLoaded
    this.dataVersions = hooks.dataVersions ?? []
    this.readOnly = hooks.readOnly ?? false
    this.loadWritesWait = hooks.loadWritesWait ?? (() => false)
    this.writeDefaultsWhenMissing = !this.readOnly && (hooks.writeDefaultsWhenMissing ?? true)
    this.ensureConfigDirectory(configDir)
    this.foundAtLoad = fs.existsSync(this.filePath) || brokenLinkAt(this.filePath) !== undefined
    this.data = this.load()
  }

  /**
   * Ensures the configuration directory exists
   */
  private ensureConfigDirectory(configDir: string): void {
    if (!fs.existsSync(configDir)) {
      try {
        fs.mkdirSync(configDir, { recursive: true })
        log.info(`Created configuration directory: ${configDir}`)
      } catch (error) {
        log.error(`Error creating configuration directory ${configDir}:`, error)
        throw new Error(`Failed to create configuration directory: ${error}`)
      }
    }
  }

  private recoverToDefault(reason: ConfigCorruptReason, detail: RecoveryDetail): T {
    if (this.readOnly) {
      log.warn(`[Photonics Config] ${this.filePath} would not load (${reason}), defaults in use`)
      return this.freshDefaults()
    }
    let canWriteDefaults = !fs.existsSync(this.filePath)

    if (fs.existsSync(this.filePath)) {
      try {
        const stored = linkTargetPath(this.filePath)
        renameSyncWithRetry(stored, corruptBackupFilePath(stored))
        canWriteDefaults = true
      } catch (e) {
        log.error(`[Photonics Config] Could not preserve corrupt file ${this.filePath}:`, e)
        canWriteDefaults = false
        this.corruptFileInPlace = true
      }
    }

    let message =
      reason === 'parse'
        ? detail.parseOrMigrateError instanceof Error
          ? detail.parseOrMigrateError.message
          : String(detail.parseOrMigrateError ?? 'JSON parse error')
        : detail.schemaText ??
          (detail.parseOrMigrateError instanceof Error
            ? detail.parseOrMigrateError.message
            : String(detail.parseOrMigrateError ?? 'invalid configuration'))
    if (!canWriteDefaults) {
      message = `${message}; corrupt file left in place and defaults in use. Repair it and relaunch to load it, or leave it and the next save moves it aside.`
    }

    this.onCorruptRecovery?.({
      fileName: path.basename(this.filePath),
      filePath: this.filePath,
      reason,
      message: message || undefined,
      ...(canWriteDefaults ? {} : { leftInPlace: true }),
    })
    if (canWriteDefaults) {
      log.info(
        `[Photonics Config] Using default configuration (recovered from ${reason} on ${this.filePath})`,
      )
      this.save(this.defaultData).catch((err) =>
        log.error(
          `[Photonics Config] Failed to save default config to ${this.filePath} after recovery:`,
          err,
        ),
      )
    } else {
      log.error(
        `[Photonics Config] Not writing default config to ${this.filePath}: could not move corrupt file aside; using in-memory defaults so the app can start.`,
      )
    }
    return this.freshDefaults()
  }

  /**
   * A private copy of the shipped defaults.
   *
   * `defaultData` is a module singleton, and what comes back from here becomes `this.data` and is
   * handed to every reader, so returning it directly would let one in-place edit anywhere change
   * the defaults for the rest of the process, and the next recovery would write that to disk.
   */
  private freshDefaults(): T {
    return structuredClone(this.defaultData)
  }

  /**
   * Loads data from file or returns default if file doesn't exist
   */
  private load(): T {
    if (!fs.existsSync(this.filePath)) {
      const brokenLink = brokenLinkAt(this.filePath)
      if (brokenLink !== undefined) return this.holdBrokenLink(brokenLink)
      if (!this.writeDefaultsWhenMissing) {
        log.info(`Configuration file not found: ${this.filePath}, defaults in use`)
        return this.freshDefaults()
      }
      log.info(`Configuration file not found: ${this.filePath}, creating default`)
      this.save(this.defaultData).catch((err) =>
        log.error(`[Photonics Config] Failed to save default config to ${this.filePath}:`, err),
      )
      return this.freshDefaults()
    }

    let fileContent: string
    try {
      fileContent = readFileSyncWithRetry(this.filePath)
    } catch (error) {
      log.error(`[Photonics Config] Failed to read ${this.filePath}:`, error)
      if (isLockFailure(error)) return this.holdLockedFile(error)
      // Treat an unreadable file like a parse/schema failure: back it up and surface a
      // recovery event instead of silently masking the user's config with defaults.
      return this.recoverToDefault('read', { parseOrMigrateError: error })
    }

    const decoded = this.decode(fileContent)
    if (!decoded.ok) {
      if (decoded.newer !== undefined) {
        this.holdNewerFile(decoded.newer, false)
        return this.freshDefaults()
      }
      return this.recoverToDefault(decoded.reason, decoded.detail)
    }

    if (decoded.newer !== undefined) {
      this.holdNewerFile(decoded.newer, true)
    } else {
      this.olderCopyVersion = decoded.version
      if (decoded.needsPersist && !this.readOnly) this.persistAtLoad(decoded.data)
    }

    if (!this.hasLoggedLoad) {
      log.info(
        `[Photonics Config] Loaded configuration from ${this.filePath} (v${this.currentVersion})`,
      )
      this.hasLoggedLoad = true
    }

    return decoded.data
  }

  /**
   * A file another process still holds after the read's retries stays where it is with defaults in
   * use, so the next change loads it once it reads, and moves it aside when it still does not.
   */
  private holdLockedFile(error: unknown): T {
    this.corruptFileInPlace = true
    const fileName = path.basename(this.filePath)
    const reason = error instanceof Error ? error.message : String(error)
    const message = `${reason}; the file is left in place and defaults are in use until it can be read.`
    log.warn(`[Photonics Config] ${fileName}: ${message}`)
    this.onCorruptRecovery?.({
      fileName,
      filePath: this.filePath,
      reason: 'locked',
      message,
      leftInPlace: true,
    })
    return this.freshDefaults()
  }

  /**
   * A link that cannot be followed stays as it is with defaults in use, and the next turn loads the
   * file it leads to once it reads. A save writes the missing target of a link, such as a synced
   * file not restored yet, and is refused while the link loops.
   */
  private holdBrokenLink(kind: 'targetMissing' | 'loop'): T {
    this.corruptFileInPlace = true
    const fileName = path.basename(this.filePath)
    const message =
      kind === 'loop'
        ? 'It is a link that loops, so defaults are in use and changes are not saved to it.'
        : `It links to ${linkTargetPath(this.filePath)}, which is missing, so defaults are in use.`
    log.warn(`[Photonics Config] ${fileName}: ${message}`)
    this.onCorruptRecovery?.({
      fileName,
      filePath: this.filePath,
      reason: kind === 'loop' ? 'linkLoop' : 'linkTargetMissing',
      message,
      leftInPlace: true,
    })
    return this.freshDefaults()
  }

  /**
   * A file from a newer build is never saved over, so it keeps the version the newer build stamped.
   * Its settings are in use when this build can read them, and defaults are otherwise.
   */
  private holdNewerFile({ detail }: NewerFile, settingsInUse: boolean): void {
    this.newerVersionOnDisk = detail
    const fileName = path.basename(this.filePath)
    const inUse = settingsInUse
      ? 'Its settings are in use'
      : 'This version cannot read its settings, so defaults are in use'
    const message = `Written by a newer version of Photonics (${detail}). ${inUse}, and changes are not saved to it while this version runs.`
    log.warn(`[Photonics Config] ${fileName}: ${message}`)
    this.onCorruptRecovery?.({
      fileName,
      filePath: this.filePath,
      reason: 'newerVersion',
      message,
      ...(settingsInUse ? {} : { leftInPlace: true }),
    })
  }

  /**
   * Reads a stored file's text into data: parse, migrate, repair, validate. The load and the check
   * for a hand repair share it, so both accept exactly the same files.
   */
  private decode(fileContent: string): DecodedFile<T> {
    let parsed: unknown
    try {
      parsed = parseStoredJson(fileContent)
    } catch (error) {
      log.error(`[Photonics Config] JSON parse failed for ${this.filePath}:`, error)
      return { ok: false, reason: 'parse', detail: { parseOrMigrateError: error } }
    }

    const envelope = readEnvelope<T>(parsed)
    if (!envelope.ok) {
      const { schemaText } = envelope
      log.error(`[Photonics Config] Unusable version in ${this.filePath}: ${schemaText}`)
      return { ok: false, reason: 'schema', detail: { schemaText } }
    }

    const version = envelope.version
    const storedData = envelope.versioned ? envelope.data : envelope.raw
    // A newer build's file is held whatever this build makes of its shape.
    const stamp = this.newerStamp(version, storedData)
    let newer: { newer?: NewerFile } = stamp ? { newer: stamp } : {}

    let data: T
    let migratedNeedsPersist = false
    const repairs: ConfigCorruptInfo[] = []
    try {
      if (envelope.versioned) {
        data = envelope.data
      } else {
        // Unchecked like the versioned data above: `validate` below is the check.
        data = envelope.raw as T
      }
      const from = this.migrationStart(version, storedData)
      if (from < this.currentVersion) {
        data = this.migrateData(data, from, this.currentVersion)
        migratedNeedsPersist = true
      }
      if (this.normalizeLoaded) {
        // Repair shape additions that a same-version file may predate (e.g. new required keys),
        // so validation below never fails on them. Persist only when it actually changed the data.
        const normalized = this.normalizeLoaded(data, (message, kind = 'reset') =>
          repairs.push({
            fileName: path.basename(this.filePath),
            filePath: this.filePath,
            reason: REPAIR_REASONS[kind],
            message,
          }),
        )
        if (normalized !== data) {
          data = normalized
          migratedNeedsPersist = true
        }
      }
    } catch (error) {
      log.error(
        `[Photonics Config] Migration or shape handling failed for ${this.filePath}:`,
        error,
      )
      if (!stamp && error instanceof NewerDataError) newer = { newer: { detail: error.message } }
      return { ok: false, reason: 'schema', detail: { parseOrMigrateError: error }, ...newer }
    }

    if (this.validate) {
      const v = this.validate(data)
      if (!v.valid) {
        const schemaText = v.errors.join('; ')
        log.error(`[Photonics Config] Schema validation failed for ${this.filePath}:`, schemaText)
        return { ok: false, reason: 'schema', detail: { schemaText }, ...newer }
      }
    }

    for (const repair of repairs) {
      this.onCorruptRecovery?.(newer.newer ? { ...repair, keptOnDisk: true } : repair)
    }
    const storedAt = this.storedVersion(version, storedData)
    return { ok: true, data, version: storedAt, needsPersist: migratedNeedsPersist, ...newer }
  }

  /**
   * The version a file was stored at: the first its data carries of its own, or else the one its
   * migration starts from.
   */
  private storedVersion(envelopeVersion: number, data: unknown): number {
    for (const inner of this.dataVersions) {
      const stamped = inner.copiesEnvelope ? undefined : inner.of(data)
      if (stamped !== undefined) return stamped
    }
    return this.migrationStart(envelopeVersion, data)
  }

  /** The envelope's version, or a higher copy of it the data carries, up to this build's. */
  private migrationStart(envelopeVersion: number, data: unknown): number {
    let start = envelopeVersion
    for (const inner of this.dataVersions) {
      const copied = inner.copiesEnvelope ? inner.of(data) : undefined
      if (copied !== undefined) start = Math.max(start, Math.min(copied, this.currentVersion))
    }
    return start
  }

  /** How a newer build stamped the file, on its envelope or inside its data, if one did. */
  private newerStamp(version: number, data: unknown): NewerFile | undefined {
    if (version > this.currentVersion) return newerFormat(version, this.currentVersion)
    for (const inner of this.dataVersions) {
      const stamped = inner.of(data)
      if (stamped !== undefined && stamped > inner.readsUpTo) {
        return newerFormat(stamped, inner.readsUpTo)
      }
    }
    return undefined
  }

  /**
   * Migrates data from one version to another
   */
  private migrateData(data: T, fromVersion: number, toVersion: number): T {
    if (fromVersion === toVersion) {
      return data
    }

    log.info(`[Photonics Config] Migrating configuration from v${fromVersion} to v${toVersion}`)

    return migrateStepwise(data, fromVersion, toVersion, (d, from, to) =>
      this.applyMigration(d, from, to),
    )
  }

  /**
   * Applies a specific migration between versions
   */
  protected applyMigration(data: T, _fromVersion: number, _toVersion: number): T {
    // Override in subclasses to implement version-specific migrations
    return data
  }

  /**
   * Saves data to file with version information.
   * Uses write-temp-then-rename for atomicity and async I/O to avoid blocking the event loop.
   * Saves are serialized via `saveChain` so concurrent calls cannot race the same destination.
   *
   * @param atLoad Set for a write the load causes, which keeps a copy of the file the load read
   * before it replaces it.
   */
  private save(data: T, atLoad = false): Promise<void> {
    const run = this.saveChain.then(() => this.writeAtomic(data, atLoad))
    // Keep the chain alive even if this save rejects, so a single failure
    // doesn't permanently break subsequent saves.
    this.saveChain = run.catch(() => {})
    return run
  }

  /**
   * Performs the actual atomic write: write to a unique temp file, then rename over the target.
   */
  private async writeAtomic(data: T, atLoad: boolean): Promise<void> {
    if (this.readOnly) {
      throw new Error(`Failed to save configuration: ${path.basename(this.filePath)} is only read`)
    }
    if (this.newerVersionOnDisk !== null) {
      throw new Error(
        `Failed to save configuration: ${path.basename(this.filePath)} is from a newer version of Photonics (${this.newerVersionOnDisk}) and is kept as it is`,
      )
    }
    const versionedData: ConfigWithVersion<T> = {
      version: this.currentVersion,
      data: this.dataVersions.reduce((stored, inner) => inner.stamp?.(stored) ?? stored, data),
    }
    const content = JSON.stringify(versionedData, null, 2)
    this.ensureConfigDirectory(path.dirname(this.filePath))
    try {
      // A config file kept as a link is moved aside and written at its target, so the link stays.
      const stored = linkTargetPath(this.filePath)
      if (this.corruptFileInPlace) {
        try {
          await renameWithRetry(stored, corruptBackupFilePath(stored))
          log.info(
            `[Photonics Config] Moved the corrupt ${path.basename(this.filePath)} aside before saving`,
          )
        } catch (error) {
          // A file deleted or moved by hand since the load leaves nothing to preserve.
          if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error
        }
        this.corruptFileInPlace = false
      }
      await assertReplaceable(stored)
      if (atLoad || this.olderCopyOwed) await this.keepOlderCopy(stored)
      await writeFileAtomic(stored, content)
      this.olderCopyVersion = null
    } catch (error) {
      log.error(`Error saving configuration to ${this.filePath}:`, error)
      throw new Error(`Failed to save configuration: ${error}`)
    }
  }

  /**
   * Copies the file the load read, or a later turn adopted, to a `.v<version>-<time>` name beside
   * it, once, before a write that repairs or migrates it replaces it. The copy never replaces a
   * file, and a failed copy throws, so the write waits, and every later write in the session tries
   * the copy again first.
   */
  private async keepOlderCopy(stored: string): Promise<void> {
    if (this.olderCopyVersion === null) return
    const dest = olderCopyFilePath(stored, this.olderCopyVersion)
    try {
      await fsPromises.copyFile(stored, dest, fs.constants.COPYFILE_EXCL)
      log.info(`[Photonics Config] Kept ${path.basename(this.filePath)} as ${path.basename(dest)}`)
    } catch (error) {
      // A file deleted or moved by hand since the load leaves nothing to keep.
      if (errorCode(error) !== 'ENOENT') {
        this.olderCopyOwed = true
        throw error
      }
    }
    this.olderCopyVersion = null
    this.olderCopyOwed = false
  }

  /**
   * Gets the current data
   */
  get(): T {
    return this.data
  }

  /**
   * Validates a change before it reaches disk: an invalid value on disk fails {@link load}'s check
   * on the next launch, and {@link recoverToDefault} then renames the whole file aside, so the user
   * silently loses every setting in it. Only this path checks, since {@link save} also writes for
   * {@link recoverToDefault}, {@link load} and {@link applyLoadMigration}, and a validator fault
   * must never block corruption recovery. `this.data` takes the new value only once the save
   * succeeds, so a refused or failed save leaves the in-memory state as it was.
   */
  private async write(newData: T): Promise<void> {
    if (this.validate) {
      const v = this.validate(newData)
      if (!v.valid) {
        const detail = v.errors.join('; ')
        log.error(`[Photonics Config] Refusing to save invalid data to ${this.filePath}: ${detail}`)
        throw new Error(`Invalid configuration for ${path.basename(this.filePath)}: ${detail}`)
      }
    }

    await this.save(newData)
    this.data = newData
  }

  /**
   * Applies `change` to the current data and saves the result as one serialized turn, so a
   * concurrent mutation cannot read the same starting value and overwrite this one.
   *
   * `change` runs against the freshest data and must return the new value rather than mutating
   * its argument. Returning the input unchanged skips the write. An automatic change is skipped
   * while the file is kept as it is on disk, and in the turn that adopts a held file's repair,
   * since its caller worked from the defaults in use until then.
   */
  async mutate(change: (current: T) => T, options: ConfigWriteOptions = {}): Promise<void> {
    return this.enqueue(async (heldAtTurnStart) => {
      if (options.automatic && (heldAtTurnStart || this.keptAsItIs())) {
        return
      }
      const next = change(this.data)
      if (next === this.data) {
        return
      }
      await this.write(next)
    })
  }

  private enqueue(turn: (heldAtTurnStart: boolean) => Promise<void>): Promise<void> {
    const adoptThenTurn = async (): Promise<void> => {
      const heldAtTurnStart = this.corruptFileInPlace
      await this.adoptRepairedFile()
      await turn(heldAtTurnStart)
    }
    // Both arms run the turn: a rejected predecessor must not skip this one.
    const run = this.mutateChain.then(adoptThenTurn, adoptThenTurn)
    // A failed turn must not poison the ones behind it.
    this.mutateChain = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  /**
   * A corrupt file left in place at load may have been repaired by hand since, and a missing link
   * target restored. One that now reads cleanly becomes the data the turn starts from, and the
   * write saves over it.
   */
  private async adoptRepairedFile(): Promise<void> {
    if (!this.corruptFileInPlace) {
      return
    }
    let content: string
    try {
      content = await readFileWithRetry(this.filePath)
    } catch {
      // Gone or unreadable, which the write's move-aside handles.
      return
    }
    const decoded = this.decode(content)
    if (decoded.ok) {
      this.data = decoded.data
      this.corruptFileInPlace = false
      log.info(`[Photonics Config] Adopted the repaired ${path.basename(this.filePath)}`)
      if (decoded.newer !== undefined) {
        this.holdNewerFile(decoded.newer, true)
      } else {
        this.olderCopyVersion = decoded.version
        this.olderCopyOwed = decoded.needsPersist
      }
    } else if (decoded.newer !== undefined) {
      this.corruptFileInPlace = false
      this.holdNewerFile(decoded.newer, false)
    }
  }

  /**
   * Commits a load-time migration: the new shape becomes readable immediately, and the write to
   * disk follows. {@link mutate} publishes only after a successful save, which is right for user
   * edits (a failed write must not leave the app showing state it didn't persist) but wrong for a
   * migration: every reader between startup and the write landing would get the legacy shape the
   * rest of the app no longer understands. A failed write is logged and left for the next launch to
   * retry, since the in-memory shape is the correct one either way.
   *
   * A file held in place, corrupt or from a newer build, stays as it is on disk, and so does one
   * whose load writes wait.
   */
  applyLoadMigration(newData: T): void {
    this.data = newData
    if (this.keptAsItIs()) return
    this.persistAtLoad(newData)
  }

  /** Whether the file stays as it is on disk: held in place, or written by a newer build. */
  private keptAsItIs(): boolean {
    return this.corruptFileInPlace || this.newerVersionOnDisk !== null
  }

  /** Writes what the load repaired or migrated, or owes the file its copy while its writes wait. */
  private persistAtLoad(data: T): void {
    if (this.loadWritesWait()) {
      this.olderCopyOwed = true
      return
    }
    this.save(data, true).catch((err) =>
      log.error(`[Photonics Config] Failed to save migrated data to ${this.filePath}:`, err),
    )
  }

  /** Resolves once every change and save queued so far has finished, landed or not. */
  async settled(): Promise<void> {
    await this.mutateChain
    await this.saveChain
  }

  /**
   * Whether the file is held in place with defaults in use: locked, corrupt and not moved aside, or
   * a link whose target is missing. The next change loads it or moves it aside.
   */
  isHeld(): boolean {
    return this.corruptFileInPlace
  }

  /** Whether the file was on disk when this build opened it, even corrupt or unreadable. */
  wasFoundAtLoad(): boolean {
    return this.foundAtLoad
  }

  /**
   * Gets the file path for debugging
   */
  getFilePath(): string {
    return this.filePath
  }

  /**
   * Gets the current schema version
   */
  getVersion(): number {
    return this.currentVersion
  }
}
