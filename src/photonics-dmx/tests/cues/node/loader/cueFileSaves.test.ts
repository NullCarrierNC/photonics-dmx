import * as fs from 'fs'
import * as fsPromises from 'fs/promises'
import * as os from 'os'
import * as path from 'path'
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import {
  NodeCueLoader,
  registerNodeCueKindStrategy,
  __resetNodeCueKindStrategiesForTests,
} from '../../../../cues/node/loader/NodeCueLoader'
import type { NodeCueKindStrategy } from '../../../../cues/node/loader/NodeCueLoader'
import { CueRegistry } from '../../../../cues/registries/CueRegistry'
import { AudioCueRegistry } from '../../../../cues/registries/AudioCueRegistry'
import { noopRuntimeBroadcaster } from '../../../../runtime/broadcaster'
import { validateNodeCueFile } from '../../../../cues/node/schema/validation'
import type { NodeCueFile, NodeCueMode } from '../../../../cues/types/nodeCueTypes'
import { FileTurns, holdNextCall, type Hold } from '../../../helpers/loaderTurns'
import { describeWithColonNames } from '../../../helpers/colonFileNames'
import {
  failFolderFlush,
  itFlushesFolders,
  recordFlushes,
  restoreFolderFlush,
} from '../../../helpers/failingFolderFlush'
import { shippedLibraries } from '../../../helpers/shippedLibraries'

jest.mock('fs/promises', () => {
  const actual = jest.requireActual<typeof import('fs/promises')>('fs/promises')
  return { ...actual, open: jest.fn(actual.open) }
})

const ALT1 = path.join(__dirname, '../../../historical/v0.5.5-alpha.5/yarg-alt1.json')

interface CueJson {
  cueType?: string
  nodes: { actions: Array<{ color: { brightness: { source: string; value: unknown } } }> }
}

interface CueFileJson {
  bundled?: boolean
  group: { id: string; name: string }
  cues: CueJson[]
}

/** The file a save payload carries, checked by the same schema the save handler runs. */
function asCueFile(json: CueFileJson): NodeCueFile {
  const result = validateNodeCueFile(json)
  if (!result.valid) throw new Error(result.errors.join(', '))
  return result.data
}

class WatchedNodeCueLoader extends NodeCueLoader {
  private readonly turns = new FileTurns()

  /** Called on each turn that reaches a file's queue once {@link holdNextWrite} is armed. */
  private onQueue: (() => void) | null = null

  protected override queueForFile<T>(filePath: string, op: () => Promise<T>): Promise<T> {
    this.onQueue?.()
    return super.queueForFile(filePath, () => this.turns.run(filePath, op))
  }

  /** Settles with `call`, or at once when `call` waits behind a turn running on the file. */
  public landedOrQueued(filePath: string, call: Promise<unknown>): Promise<unknown> {
    return this.turns.landedOrQueued(filePath, call)
  }

  /** Reports a file change the way the directory watcher does. */
  public reportChange(filePath: string): Promise<void> {
    return this.handleFileChange(filePath)
  }

  /** Reports a file removal the way the directory watcher does. */
  public reportRemoval(filePath: string): Promise<void> {
    return this.handleFileRemoved(filePath)
  }

  /** Holds the next file check, which a load makes once it has read the file. */
  public holdNextCheck(): Hold {
    const { hold, step } = holdNextCall(this.checkFile.bind(this))
    this.checkFile = step
    return hold
  }

  /** Holds the next write-back, which a load or save makes once it has registered the file. */
  public holdNextWriteBack(): Hold {
    const { hold, step } = holdNextCall(this.writeMigratedFile.bind(this))
    this.writeMigratedFile = step
    return hold
  }

  /**
   * Holds the next save just before it writes, until `release` is called. `next` settles once
   * another turn waits in the file's queue behind it, or another save reaches a write of its own.
   */
  public holdNextWrite(): { release: () => void; next: Promise<void> } {
    let release = (): void => {}
    let arrive = (): void => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const next = new Promise<void>((resolve) => {
      arrive = resolve
    })
    let queued = 0
    // The held save is the first to reach the queue.
    this.onQueue = () => {
      if (++queued === 2) arrive()
    }
    const write = this.writeSavedFile.bind(this)
    let held = true
    this.writeSavedFile = async (...args) => {
      if (held) {
        held = false
        await gate
      } else {
        arrive()
      }
      return write(...args)
    }
    return { release, next }
  }

  /** Runs `during` once, as the first file of the next directory pass starts to load. */
  public duringNextPass(during: () => Promise<void>): void {
    let pending: (() => Promise<void>) | null = during
    const load = this.loadFile.bind(this)
    this.loadFile = async (mode: NodeCueMode, filePath: string) => {
      const run = pending
      pending = null
      if (run) await run()
      return load(mode, filePath)
    }
  }
}

describe('saving a cue file', () => {
  let baseDir: string
  let yarg: CueRegistry
  let loader: WatchedNodeCueLoader
  let good: NodeCueFile
  let broken: NodeCueFile

  const onDisk = (name: string): string =>
    fs.readFileSync(path.join(baseDir, 'node-data', 'cues', 'yarg', name), 'utf-8')
  const listed = (name: string) =>
    loader.getSummary().yarg.find((summary) => path.basename(summary.path) === name)

  beforeEach(async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {})
    jest.spyOn(console, 'error').mockImplementation(() => {})
    __resetNodeCueKindStrategiesForTests()
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cue-file-saves-'))
    AudioCueRegistry.getInstance().reset()
    yarg = CueRegistry.create()
    loader = new WatchedNodeCueLoader({
      shipped: shippedLibraries(),
      baseDir,
      registries: { yarg, rb3: CueRegistry.create(), audio: AudioCueRegistry.getInstance() },
      runtimeBroadcaster: noopRuntimeBroadcaster(),
    })

    const parsed: CueFileJson = JSON.parse(fs.readFileSync(ALT1, 'utf-8'))
    loader.migrateOlderFile(parsed, 'yarg')
    const dischord = parsed.cues.find((cue) => cue.cueType === 'Dischord')
    if (!dischord) throw new Error('the library has no Dischord cue')
    const user = {
      ...parsed,
      version: 1,
      bundled: false,
      group: { id: 'user-one', name: 'User one' },
    }
    good = asCueFile({ ...user, cues: [dischord] })
    const failing = structuredClone(dischord)
    failing.nodes.actions[0].color.brightness = { source: 'literal', value: 'blinding' }
    broken = asCueFile({ ...user, cues: [failing] })
    await loader.loadAll()
  })

  afterEach(async () => {
    restoreFolderFlush()
    await loader.dispose()
    __resetNodeCueKindStrategiesForTests()
    AudioCueRegistry.getInstance().reset()
    fs.rmSync(baseDir, { recursive: true, force: true })
    jest.restoreAllMocks()
  })

  it('writes the file format version 2', async () => {
    expect(good.version).toBe(1)

    await loader.saveFile('yarg', 'user-one.json', good)

    expect(JSON.parse(onDisk('user-one.json')).version).toBe(2)
  })

  describe('whose cues do not compile', () => {
    it('leaves the file, its group and its summary as they were', async () => {
      await loader.saveFile('yarg', 'user-one.json', good, { createOnly: true })
      const before = onDisk('user-one.json')

      await expect(loader.saveFile('yarg', 'user-one.json', broken)).rejects.toThrow(
        /'blinding' is not a known Brightness/,
      )

      expect(onDisk('user-one.json')).toBe(before)
      expect(yarg.getAllGroups()).toContain('user-one')
      expect(yarg.getEnabledGroups()).toContain('user-one')
      expect(listed('user-one.json')?.errors).toBeUndefined()
    })

    it('keeps a group the user turned off disabled', async () => {
      await loader.saveFile('yarg', 'user-one.json', good, { createOnly: true })
      yarg.disableGroup('user-one')

      await expect(loader.saveFile('yarg', 'user-one.json', broken)).rejects.toThrow()

      expect(yarg.getAllGroups()).toContain('user-one')
      expect(yarg.getEnabledGroups()).not.toContain('user-one')
    })

    it('saves an edit to a file whose cues on disk all fail to compile too', async () => {
      const filePath = path.join(baseDir, 'node-data', 'cues', 'yarg', 'user-one.json')
      fs.writeFileSync(filePath, JSON.stringify(broken, null, 2))
      await loader.reload()
      const edited = { ...broken, group: { ...broken.group, name: 'Edited' } }

      await expect(loader.saveFile('yarg', 'user-one.json', edited)).resolves.toMatchObject({
        success: true,
      })

      expect(JSON.parse(onDisk('user-one.json')).group.name).toBe('Edited')
      expect(yarg.getAllGroups()).not.toContain('user-one')
      expect(listed('user-one.json')?.errors).toEqual([
        expect.stringMatching(/^No cue in the group compiled\. .*'blinding' is not a known/),
      ])
    })

    it('writes no new file', async () => {
      await expect(
        loader.saveFile('yarg', 'user-one.json', broken, { createOnly: true }),
      ).rejects.toThrow()

      expect(fs.existsSync(path.join(baseDir, 'node-data', 'cues', 'yarg', 'user-one.json'))).toBe(
        false,
      )
      expect(listed('user-one.json')).toBeUndefined()
      expect(yarg.getAllGroups()).not.toContain('user-one')
    })
  })

  describeWithColonNames('that an older build saved under a name Windows cannot hold', () => {
    const name = 'rock: live.json'
    const yargDir = (): string => path.join(baseDir, 'node-data', 'cues', 'yarg')
    const note = `Windows cannot hold this name. '${name}' holds a character a file name cannot (< > : " / \\ | ? *). Rename the file in its folder.`

    beforeEach(() => {
      fs.writeFileSync(path.join(yargDir(), name), JSON.stringify(good, null, 2))
    })

    it('loads it and asks for a rename', async () => {
      const result = await loader.reload()

      expect(result).toEqual(expect.objectContaining({ loaded: 1, failed: 0 }))
      expect(result.renames).toEqual([`${name}: ${note}`])
      expect(listed(name)?.rename).toBe(note)
      expect(yarg.getAllGroups()).toContain('user-one')
    })

    it('saves it under that name', async () => {
      await loader.reload()
      const edited = { ...good, group: { ...good.group, name: 'Edited' } }

      await expect(loader.saveFile('yarg', name, edited)).resolves.toMatchObject({ success: true })

      expect(JSON.parse(onDisk(name)).group.name).toBe('Edited')
      expect(listed(name)?.rename).toBe(note)
    })

    it('refuses that name and another like it for a new file', async () => {
      await loader.reload()
      const other = { ...good, group: { ...good.group, id: 'user-two' } }

      await expect(loader.saveFile('yarg', name, good, { createOnly: true })).rejects.toThrow(
        /Invalid filename/,
      )
      await expect(loader.saveFile('yarg', 'rock: new.json', other)).rejects.toThrow(
        /Invalid filename/,
      )
      expect(fs.readdirSync(yargDir())).toEqual([
        name,
        expect.stringMatching(/^rock: live\.json\.v-older-/),
      ])
    })
  })

  describe('sent while another save of the file runs', () => {
    const second = (): NodeCueFile => ({ ...good, group: { ...good.group, name: 'Second save' } })

    beforeEach(async () => {
      await loader.saveFile('yarg', 'user-one.json', good, { createOnly: true })
    })

    it('lands after it, on disk and in the summary', async () => {
      const { release, next } = loader.holdNextWrite()
      const first = loader.saveFile('yarg', 'user-one.json', good)
      const later = loader.saveFile('yarg', 'user-one.json', second())
      await next
      release()
      await Promise.all([first, later])

      expect(JSON.parse(onDisk('user-one.json')).group.name).toBe('Second save')
      expect(listed('user-one.json')?.groupName).toBe('Second save')
    })

    it('runs once the earlier save is refused', async () => {
      const { release } = loader.holdNextWrite()
      const refused = loader.saveFile('yarg', 'user-one.json', good, { createOnly: true })
      const later = loader.saveFile('yarg', 'user-one.json', second())
      release()

      await expect(refused).rejects.toThrow(/already exists/)
      await expect(later).resolves.toMatchObject({ success: true })
      expect(listed('user-one.json')?.groupName).toBe('Second save')
    })

    it('keeps no queue for the file once its saves and delete have settled', async () => {
      const { release } = loader.holdNextWrite()
      const saves = [
        loader.saveFile('yarg', 'user-one.json', good),
        loader.saveFile('yarg', 'user-one.json', second()),
        loader.deleteFile(path.join(baseDir, 'node-data', 'cues', 'yarg', 'user-one.json')),
      ]
      release()
      await Promise.all(saves)
      await new Promise((resolve) => setImmediate(resolve))

      expect(loader['fileQueues'].size).toBe(0)
    })

    it('leaves a file deleted after it gone', async () => {
      const { release } = loader.holdNextWrite()
      const saved = loader.saveFile('yarg', 'user-one.json', second())
      const deleted = loader.deleteFile(
        path.join(baseDir, 'node-data', 'cues', 'yarg', 'user-one.json'),
      )
      release()
      await Promise.all([saved, deleted])

      expect(fs.readdirSync(path.join(baseDir, 'node-data', 'cues', 'yarg'))).toEqual([])
      expect(listed('user-one.json')).toBeUndefined()
      expect(yarg.getAllGroups()).not.toContain('user-one')
    })
  })

  describe('while a load of the file is in flight', () => {
    const cueFilePath = (name: string): string =>
      path.join(baseDir, 'node-data', 'cues', 'yarg', name)
    const expectGone = (name: string): void => {
      expect(fs.existsSync(cueFilePath(name))).toBe(false)
      expect(listed(name)).toBeUndefined()
      expect(yarg.getAllGroups()).not.toContain('user-one')
    }

    it('keeps a cue deleted while a watcher read of it is in flight', async () => {
      await loader.saveFile('yarg', 'user-one.json', good, { createOnly: true })
      const filePath = cueFilePath('user-one.json')
      await loader.reportChange(filePath)
      const read = loader.holdNextCheck()
      const watching = loader.reportChange(filePath)
      await read.reached

      const deleted = loader.deleteFile(filePath).then(() => loader.reportRemoval(filePath))
      await loader.landedOrQueued(filePath, deleted)
      read.release()
      await Promise.all([watching, deleted])

      expectGone('user-one.json')
    })

    it('keeps a cue deleted while a reload reads it', async () => {
      await loader.saveFile('yarg', 'user-one.json', good, { createOnly: true })
      const filePath = cueFilePath('user-one.json')
      const read = loader.holdNextCheck()
      const reloading = loader.reload()
      await read.reached

      const deleted = loader.deleteFile(filePath)
      await loader.landedOrQueued(filePath, deleted)
      read.release()
      await Promise.all([reloading, deleted])

      expectGone('user-one.json')
    })

    it('keeps a cue deleted while a change to an effect it raises reloads it', async () => {
      const raising = structuredClone(good)
      for (const cue of raising.cues) {
        cue.effects = [{ effectFileId: 'fx', effectId: 'e1', name: 'E' }]
      }
      await loader.saveFile('yarg', 'user-one.json', raising, { createOnly: true })
      const filePath = cueFilePath('user-one.json')
      const read = loader.holdNextCheck()
      const reloading = loader.reloadFilesUsingEffects(new Set(['fx']))
      await read.reached

      const deleted = loader.deleteFile(filePath)
      await loader.landedOrQueued(filePath, deleted)
      read.release()
      await Promise.all([reloading, deleted])

      expectGone('user-one.json')
    })

    it('keeps a cue deleted while it loads to take a group id another file let go of', async () => {
      await loader.saveFile('yarg', 'a-holder.json', good, { createOnly: true })
      const refusedPath = cueFilePath('user-one.json')
      fs.writeFileSync(refusedPath, JSON.stringify(good), 'utf-8')
      await loader.reportChange(refusedPath)
      expect(listed('user-one.json')?.errors?.[0]).toMatch(/already uses group id 'user-one'/)
      const read = loader.holdNextCheck()
      const holderDeleted = loader.deleteFile(cueFilePath('a-holder.json'))
      await read.reached

      const deleted = loader.deleteFile(refusedPath)
      await loader.landedOrQueued(refusedPath, deleted)
      read.release()
      await Promise.all([holderDeleted, deleted])

      expectGone('user-one.json')
      expectGone('a-holder.json')
    })

    it('keeps the content of a save sent while a watcher read of the file is in flight', async () => {
      await loader.saveFile('yarg', 'user-one.json', good, { createOnly: true })
      const filePath = cueFilePath('user-one.json')
      await loader.reportChange(filePath)
      const older: CueFileJson = JSON.parse(fs.readFileSync(ALT1, 'utf-8'))
      const outside = {
        ...older,
        bundled: false,
        group: { id: 'user-one', name: 'From outside' },
        cues: older.cues.filter((cue) => cue.cueType === 'Dischord'),
      }
      fs.writeFileSync(filePath, JSON.stringify(outside), 'utf-8')
      const read = loader.holdNextCheck()
      const watching = loader.reportChange(filePath)
      await read.reached

      const saved = loader.saveFile('yarg', 'user-one.json', {
        ...good,
        group: { ...good.group, name: 'Second save' },
      })
      await loader.landedOrQueued(filePath, saved)
      read.release()
      await Promise.all([watching, saved])

      expect(JSON.parse(onDisk('user-one.json')).group.name).toBe('Second save')
      expect(listed('user-one.json')?.groupName).toBe('Second save')
    })

    it('keeps a saved cue registered when the watcher reports an earlier removal mid-save', async () => {
      await loader.saveFile('yarg', 'user-one.json', good, { createOnly: true })
      const filePath = cueFilePath('user-one.json')
      fs.rmSync(filePath)
      const writeBack = loader.holdNextWriteBack()
      const saved = loader.saveFile('yarg', 'user-one.json', good)
      await writeBack.reached

      const removed = loader.reportRemoval(filePath)
      writeBack.release()
      await Promise.all([saved, removed])

      expect(fs.existsSync(filePath)).toBe(true)
      expect(listed('user-one.json')?.groupId).toBe('user-one')
      expect(yarg.getAllGroups()).toContain('user-one')
    })
  })

  it('loads a written file whose registration failed when the watcher reports it', async () => {
    const strategy = {
      kind: 'refusing-kind',
      claimsFile: () => true,
      registerFile: jest.fn(async () => {
        throw new Error('refused by the kind')
      }),
      unregisterFile: jest.fn(),
    } satisfies NodeCueKindStrategy
    registerNodeCueKindStrategy(strategy)

    await expect(
      loader.saveFile('yarg', 'user-one.json', good, { createOnly: true }),
    ).rejects.toThrow('refused by the kind')
    await loader.reportChange(path.join(baseDir, 'node-data', 'cues', 'yarg', 'user-one.json'))

    expect(strategy.registerFile).toHaveBeenCalledTimes(2)
    expect(listed('user-one.json')?.errors).toEqual(['refused by the kind'])
  })

  it('registers a save whose folder flush failed and knows its change as its own', async () => {
    const yargDir = path.join(baseDir, 'node-data', 'cues', 'yarg')
    const changes = jest.fn()
    loader.on('changed', changes)
    failFolderFlush(yargDir)

    await loader.saveFile('yarg', 'user-one.json', good)
    await loader.reportChange(path.join(yargDir, 'user-one.json'))

    expect(yarg.getAllGroups()).toContain('user-one')
    expect(changes).toHaveBeenCalledTimes(1)
  })

  describe('that creates a new file', () => {
    const yargDir = (): string => path.join(baseDir, 'node-data', 'cues', 'yarg')

    itFlushesFolders('flushes the file and then its folder', async () => {
      const flushed = recordFlushes()

      await loader.saveFile('yarg', 'user-one.json', good, { createOnly: true })

      expect(flushed).toEqual(['user-one.json', 'yarg'])
      expect(JSON.parse(onDisk('user-one.json')).group.id).toBe('user-one')
    })

    it('registers the file when its folder flush fails', async () => {
      failFolderFlush(yargDir())

      await loader.saveFile('yarg', 'user-one.json', good, { createOnly: true })

      expect(yarg.getAllGroups()).toContain('user-one')
      expect(JSON.parse(onDisk('user-one.json')).group.id).toBe('user-one')
    })

    it('leaves no file when the disk fills mid-write', async () => {
      const actual = jest.requireActual<typeof import('fs/promises')>('fs/promises')
      jest.mocked(fsPromises.open).mockImplementation(async (target, flags, mode) => {
        const handle = await actual.open(target, flags, mode)
        handle.writeFile = async () => {
          throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })
        }
        return handle
      })

      await expect(
        loader.saveFile('yarg', 'user-one.json', good, { createOnly: true }),
      ).rejects.toThrow('ENOSPC')

      expect(fs.readdirSync(yargDir())).toEqual([])
      expect(yarg.getAllGroups()).not.toContain('user-one')
    })
  })

  it('keeps the summary of a save that lands while every file loads', async () => {
    await loader.saveFile('yarg', 'a-first.json', {
      ...good,
      group: { ...good.group, id: 'a', name: 'A' },
    })
    loader.duringNextPass(async () => {
      await loader.saveFile('yarg', 'user-one.json', good, { createOnly: true })
    })

    await loader.reload()

    expect(listed('user-one.json')?.groupId).toBe('user-one')
    expect(listed('a-first.json')?.groupId).toBe('a')
    expect(loader.getSummary().yarg.map((summary) => path.basename(summary.path))).toEqual([
      'a-first.json',
      'user-one.json',
    ])
  })

  it.each([
    'rock:heavy',
    'a<b.json',
    'what?',
    'pipe|name',
    'back\\slash',
    'tab\tname',
    'con',
    'CON.json',
    'lpt1',
    'Com9.json',
    'CONIN$',
    'conout$.json',
    'COM¹',
    'com².json',
    'LPT³',
    'COM0',
    'lpt0.json',
    'CON ',
    'nul  .json',
    'COM1 .tar.json',
  ])('refuses the file name %j, which Windows cannot hold', async (filename) => {
    await expect(loader.saveFile('yarg', filename, good)).rejects.toThrow(/Invalid filename/)
    expect(fs.readdirSync(path.join(baseDir, 'node-data', 'cues', 'yarg'))).toEqual([])
  })

  it.each([
    'console',
    'com10.json',
    'rock heavy',
    'nul-and-void',
    'conin',
    'com⁴.json',
    'con sole',
  ])('accepts the file name %j', async (filename) => {
    await expect(loader.saveFile('yarg', filename, good)).resolves.toMatchObject({
      success: true,
    })
  })
})
