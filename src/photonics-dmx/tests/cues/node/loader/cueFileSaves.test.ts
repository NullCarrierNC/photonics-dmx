import * as fs from 'fs'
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
  /** Reports a file change the way the directory watcher does. */
  public reportChange(filePath: string): Promise<void> {
    return this.handleFileChange(filePath)
  }

  /** Called on each turn that reaches a file's queue once {@link holdNextWrite} is armed. */
  private onQueue: (() => void) | null = null

  protected override queueForFile<T>(filePath: string, op: () => Promise<T>): Promise<T> {
    this.onQueue?.()
    return super.queueForFile(filePath, op)
  }

  /**
   * Holds the next save just before it writes, until `release` is called. `next` settles once
   * another save or delete waits in the file's queue behind it, or reaches a write of its own.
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
      baseDir,
      registries: { yarg, rb3: CueRegistry.create(), audio: AudioCueRegistry.getInstance() },
      runtimeBroadcaster: noopRuntimeBroadcaster(),
    })

    const parsed: CueFileJson = JSON.parse(fs.readFileSync(ALT1, 'utf-8'))
    await loader.migrateOlderFile(parsed, 'yarg')
    const dischord = parsed.cues.find((cue) => cue.cueType === 'Dischord')
    if (!dischord) throw new Error('the library has no Dischord cue')
    const user = { ...parsed, bundled: false, group: { id: 'user-one', name: 'User one' } }
    good = asCueFile({ ...user, cues: [dischord] })
    const failing = structuredClone(dischord)
    failing.nodes.actions[0].color.brightness = { source: 'literal', value: 'blinding' }
    broken = asCueFile({ ...user, cues: [failing] })
    await loader.loadAll()
  })

  afterEach(async () => {
    await loader.dispose()
    __resetNodeCueKindStrategiesForTests()
    AudioCueRegistry.getInstance().reset()
    fs.rmSync(baseDir, { recursive: true, force: true })
    jest.restoreAllMocks()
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
  ])('refuses the file name %j, which Windows cannot hold', async (filename) => {
    await expect(loader.saveFile('yarg', filename, good)).rejects.toThrow(/Invalid filename/)
    expect(fs.readdirSync(path.join(baseDir, 'node-data', 'cues', 'yarg'))).toEqual([])
  })

  it.each(['console', 'com10.json', 'rock heavy', 'nul-and-void'])(
    'accepts the file name %j',
    async (filename) => {
      await expect(loader.saveFile('yarg', filename, good)).resolves.toMatchObject({
        success: true,
      })
    },
  )
})
