/**
 * EffectLoader: path resolution for IPC consumers (EXPORT etc.).
 * Equivalent NodeCueLoader coverage lives in ../NodeCueLoader.test.ts.
 */
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { EffectLoader, type EffectFileSummary } from '../../../../cues/node/loader/EffectLoader'
import { buildEffectRegistry } from '../../../../cues/node/loader/effectRegistryBuilder'
import { ShippedNodeFiles } from '../../../../cues/node/loader/shippedNodeFiles'
import type { EffectRegistry } from '../../../../cues/node/runtime/EffectRegistry'
import type {
  ActionNode,
  ValueSource,
  YargEffectDefinition,
  YargEffectFile,
} from '../../../../cues/types/nodeCueTypes'
import { FileTurns, holdNextCall, type Hold } from '../../../helpers/loaderTurns'
import { itWithColonNames } from '../../../helpers/colonFileNames'
import { failFolderFlush, restoreFolderFlush } from '../../../helpers/failingFolderFlush'
import { shippedLibraries } from '../../../helpers/shippedLibraries'

jest.mock('fs/promises', () => {
  const actual = jest.requireActual<typeof import('fs/promises')>('fs/promises')
  return { ...actual, open: jest.fn(actual.open) }
})

function minimalYargEffectFixture(groupId: string): YargEffectFile {
  return {
    version: 1,
    mode: 'yarg',
    group: { id: groupId, name: 'G' },
    effects: [
      {
        id: 'eff-1',
        name: 'Test Effect',
        mode: 'yarg',
        nodes: {
          events: [{ id: 'e1', type: 'event', eventType: 'beat' }],
          actions: [],
        },
        connections: [],
      },
    ],
  }
}

describe('EffectLoader.resolveEffectFilePathForIpc (used by EXPORT)', () => {
  let tmpDir: string
  let loader: EffectLoader

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'effect-loader-'))
    loader = new EffectLoader({ baseDir: tmpDir, shipped: shippedLibraries() })
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('returns the rooted absolute path for a relative in-root path', () => {
    const yargDir = path.join(tmpDir, 'node-data', 'effects', 'yarg')
    fs.mkdirSync(yargDir, { recursive: true })
    const filename = 'export-target.json'
    fs.writeFileSync(path.join(yargDir, filename), '{}', 'utf-8')
    const rel = path.join('node-data', 'effects', 'yarg', filename)

    const resolved = loader.resolveEffectFilePathForIpc(rel)
    expect(resolved).toBe(path.resolve(yargDir, filename))
  })

  it('refuses a link inside an effect root that leads outside it', () => {
    const yargDir = path.join(tmpDir, 'node-data', 'effects', 'yarg')
    fs.mkdirSync(yargDir, { recursive: true })
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'effect-outside-'))
    try {
      fs.writeFileSync(path.join(outside, 'secret.json'), '{}', 'utf-8')
      fs.symlinkSync(outside, path.join(yargDir, 'linked'))

      expect(() =>
        loader.resolveEffectFilePathForIpc(
          path.join('node-data', 'effects', 'yarg', 'linked', 'secret.json'),
        ),
      ).toThrow(/must be under the YARG or audio effect directories/)
    } finally {
      fs.rmSync(outside, { recursive: true, force: true })
    }
  })

  it('rejects path traversal escaping the effect roots', () => {
    expect(() => loader.resolveEffectFilePathForIpc('../../etc/passwd')).toThrow(
      /must be under the YARG or audio effect directories/,
    )
  })

  it('rejects an absolute path outside the effect roots', () => {
    expect(() => loader.resolveEffectFilePathForIpc('/etc/passwd')).toThrow(
      /must be under the YARG or audio effect directories/,
    )
  })

  it('rejects empty input', () => {
    expect(() => loader.resolveEffectFilePathForIpc('')).toThrow(/required/)
  })

  it('rejects null-byte injection', () => {
    const yargDir = path.join(tmpDir, 'node-data', 'effects', 'yarg')
    const malicious = path.join(yargDir, 'a.json\0/etc/passwd')
    expect(() => loader.resolveEffectFilePathForIpc(malicious)).toThrow(/null bytes/)
  })
})

describe('EffectLoader.loadAll', () => {
  let tmpDir: string
  let outside: string
  let loader: EffectLoader

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'effect-loader-load-'))
    outside = fs.mkdtempSync(path.join(os.tmpdir(), 'effect-outside-'))
    loader = new EffectLoader({ baseDir: tmpDir, shipped: shippedLibraries() })
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
    fs.rmSync(outside, { recursive: true, force: true })
  })

  it('refuses a file whose link leads outside the effect folder, saying why', async () => {
    const yargDir = path.join(tmpDir, 'node-data', 'effects', 'yarg')
    fs.mkdirSync(yargDir, { recursive: true })
    const write = (filePath: string, groupId: string): void =>
      fs.writeFileSync(filePath, JSON.stringify(minimalYargEffectFixture(groupId)), 'utf-8')
    write(path.join(yargDir, 'inside.json'), 'grp-inside')
    write(path.join(outside, 'elsewhere.json'), 'grp-elsewhere')
    fs.symlinkSync(path.join(outside, 'elsewhere.json'), path.join(yargDir, 'linked.json'))
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})

    try {
      const result = await loader.loadAll()

      const reason =
        'This file links outside the yarg effect folder, so it is not loaded. Move the file it links to into the folder.'
      expect(result).toEqual(
        expect.objectContaining({ loaded: 1, failed: 1, errors: [`linked.json: ${reason}`] }),
      )
      const [inside, linked] = loader.getSummary().yarg
      expect(path.basename(inside.path)).toBe('inside.json')
      expect(linked).toEqual(expect.objectContaining({ errors: [reason], effectCount: 0 }))
    } finally {
      warn.mockRestore()
    }
  })

  it('reads no effect file through a link into the other mode folder', async () => {
    const yargDir = path.join(tmpDir, 'node-data', 'effects', 'yarg')
    const audioDir = path.join(tmpDir, 'node-data', 'effects', 'audio')
    fs.mkdirSync(yargDir, { recursive: true })
    fs.mkdirSync(audioDir, { recursive: true })
    const yargFile = minimalYargEffectFixture('grp-audio')
    const audioFile = {
      ...yargFile,
      mode: 'audio',
      effects: yargFile.effects.map((effect) => ({
        ...effect,
        mode: 'audio',
        nodes: { ...effect.nodes, events: [] },
      })),
    }
    fs.writeFileSync(path.join(audioDir, 'pulse.json'), JSON.stringify(audioFile), 'utf-8')
    fs.symlinkSync(path.join(audioDir, 'pulse.json'), path.join(yargDir, 'linked.json'))

    const byGroupId = await loader.readEffectFilesByGroupId('yarg')

    expect([...byGroupId.keys()]).toEqual([])
    expect([...(await loader.readEffectFilesByGroupId('audio')).keys()]).toEqual(['grp-audio'])
  })
})

describe('EffectLoader.saveFile group id uniqueness', () => {
  let tmpDir: string
  let loader: EffectLoader

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'effect-loader-save-'))
    loader = new EffectLoader({ baseDir: tmpDir, shipped: shippedLibraries() })
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('rejects saving a second effect file with the same group.id on a different path', async () => {
    const minimal = minimalYargEffectFixture('dup-effect-group')
    await loader.saveFile('yarg', 'a.json', minimal)
    await expect(loader.saveFile('yarg', 'b.json', minimal)).rejects.toThrow(
      "The yarg effect file a.json already uses group id 'dup-effect-group'.",
    )
  })

  it('writes the file format version 2', async () => {
    const { path: saved } = await loader.saveFile('yarg', 'v.json', minimalYargEffectFixture('v'))

    expect(JSON.parse(fs.readFileSync(saved, 'utf-8')).version).toBe(2)
  })

  it('allows overwriting the same path with the same group.id', async () => {
    const minimal = minimalYargEffectFixture('same-effect-group')
    await loader.saveFile('yarg', 'only.json', minimal)
    await expect(loader.saveFile('yarg', 'only.json', minimal)).resolves.toMatchObject({
      success: true,
    })
  })

  it('refuses a file name Windows cannot hold', async () => {
    await expect(
      loader.saveFile('yarg', 'rock:heavy', minimalYargEffectFixture('rock:heavy')),
    ).rejects.toThrow(/Invalid filename/)
    await expect(loader.saveFile('yarg', 'aux', minimalYargEffectFixture('aux'))).rejects.toThrow(
      /Invalid filename/,
    )
  })

  itWithColonNames(
    'loads and saves a file an older build left under a name Windows cannot hold',
    async () => {
      const yargDir = path.join(tmpDir, 'node-data', 'effects', 'yarg')
      fs.mkdirSync(yargDir, { recursive: true })
      const file = minimalYargEffectFixture('live')
      fs.writeFileSync(path.join(yargDir, 'rock: live.json'), JSON.stringify(file), 'utf-8')

      const result = await loader.loadAll()
      const edited = { ...file, group: { ...file.group, name: 'Edited' } }
      await loader.saveFile('yarg', 'rock: live.json', edited)

      expect(result.renames).toEqual([expect.stringMatching(/^rock: live\.json: Windows cannot/)])
      const stored = JSON.parse(fs.readFileSync(path.join(yargDir, 'rock: live.json'), 'utf-8'))
      expect(stored.group.name).toBe('Edited')
      expect(loader.getSummary().yarg[0].rename).toMatch(/Rename the file in its folder/)
    },
  )

  it('refuses a create-only save over an existing file and leaves it as it was', async () => {
    await loader.saveFile('yarg', 'show.json', minimalYargEffectFixture('friday-show'))
    const target = path.join(tmpDir, 'node-data', 'effects', 'yarg', 'show.json')
    const before = fs.readFileSync(target, 'utf-8')

    await expect(
      loader.saveFile('yarg', 'show.json', minimalYargEffectFixture('show'), { createOnly: true }),
    ).rejects.toThrow(/already exists/)
    expect(fs.readFileSync(target, 'utf-8')).toBe(before)
  })
})

describe('EffectLoader folder mode', () => {
  let tmpDir: string
  let loader: EffectLoader
  let yargDir: string

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'effect-loader-folder-'))
    loader = new EffectLoader({ baseDir: tmpDir, shipped: shippedLibraries() })
    yargDir = path.join(tmpDir, 'node-data', 'effects', 'yarg')
    fs.mkdirSync(yargDir, { recursive: true })
    const audioFile = {
      ...minimalYargEffectFixture('misplaced'),
      mode: 'audio',
      effects: [{ ...minimalYargEffectFixture('misplaced').effects[0]!, mode: 'audio' }],
    }
    fs.writeFileSync(path.join(yargDir, 'pulse.json'), JSON.stringify(audioFile), 'utf-8')
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('refuses to read a file whose mode is not its folder', async () => {
    await expect(loader.readFile(path.join(yargDir, 'pulse.json'))).rejects.toThrow(
      /Invalid effect file/,
    )
  })

  it('lists a file whose mode is not its folder with its errors', async () => {
    await loader.loadAll()

    const summary = loader.getSummary().yarg.find((s) => s.path.endsWith('pulse.json'))
    expect(summary?.errors?.join(' ')).toMatch(/mode/)
  })
})

describe('EffectLoader validation warnings', () => {
  let tmpDir: string
  let loader: EffectLoader

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'effect-loader-warnings-'))
    loader = new EffectLoader({ baseDir: tmpDir, shipped: shippedLibraries() })
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('lists a wait the mode never raises on the summary', async () => {
    const file = minimalYargEffectFixture('grp-waits')
    file.effects[0].nodes.actions = [
      {
        id: 'paint',
        type: 'action',
        effectType: 'set-color',
        target: {
          groups: { source: 'literal', value: 'front' },
          filter: { source: 'literal', value: 'all' },
        },
        color: {
          name: { source: 'literal', value: 'blue' },
          brightness: { source: 'literal', value: 'max' },
        },
        timing: {
          waitForCondition: { source: 'literal', value: 'none' },
          waitForTime: { source: 'literal', value: 0 },
          duration: { source: 'literal', value: 100 },
          waitUntilCondition: { source: 'literal', value: 'led-3' },
          waitUntilTime: { source: 'literal', value: 0 },
        },
      },
    ]
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await loader.saveFile('yarg', 'waits.json', file)
    } finally {
      warn.mockRestore()
    }

    expect(loader.getSummary().yarg[0].warnings).toEqual([
      "effect 'Test Effect': action 'paint' timing.waitUntilCondition 'led-3' never fires in yarg mode, so this wait does not end on it.",
    ])
  })
})

describe('EffectLoader compile errors surface on the summary', () => {
  let tmpDir: string
  let loader: EffectLoader

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'effect-loader-compile-'))
    loader = new EffectLoader({ baseDir: tmpDir, shipped: shippedLibraries() })
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('flags an effect that passes schema validation but fails to compile', async () => {
    // The minimal fixture validates but has no Effect Listener entry point, so compiling it
    // produces an error that the loader records on the file summary.
    await loader.saveFile('yarg', 'broken.json', minimalYargEffectFixture('grp-broken'))
    const summary = loader.getSummary().yarg.find((s) => s.path.endsWith('broken.json'))
    expect(summary?.errors?.length).toBeGreaterThan(0)
    expect(summary?.errors?.join(' ')).toContain('Effect Listener')
  })

  it('lists a colour this version does not know on the summary', async () => {
    const file = minimalYargEffectFixture('grp-colours')
    file.effects[0].variables = [
      { name: 'tint', type: 'color', scope: 'cue', initialValue: 'mauve' },
    ]
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await loader.saveFile('yarg', 'colours.json', file)
    } finally {
      warn.mockRestore()
    }

    const summary = loader.getSummary().yarg.find((s) => s.path.endsWith('colours.json'))
    expect(summary?.warnings).toEqual([
      "effect 'Test Effect': variable 'tint' initial value 'mauve' is not a known Color and plays as blue.",
    ])
  })
})

describe('EffectLoader with one effect that cannot run', () => {
  let tmpDir: string
  let loader: EffectLoader

  const lit = (value: string | number): ValueSource => ({ source: 'literal', value })
  const paint = (id: string): ActionNode => ({
    id,
    type: 'action',
    effectType: 'set-color',
    target: { groups: lit('front'), filter: lit('all') },
    color: { name: lit('red'), brightness: lit('high') },
    timing: {
      waitForCondition: lit('none'),
      waitForTime: lit(0),
      duration: lit(0),
      waitUntilCondition: lit('none'),
      waitUntilTime: lit(0),
    },
  })
  /** An effect whose entry runs `path` in order, looping back to the first when `loops`. */
  const effect = (
    id: string,
    name: string,
    path: string[],
    loops = false,
  ): YargEffectDefinition => ({
    id,
    name,
    mode: 'yarg',
    nodes: {
      events: [],
      actions: path.map(paint),
      effectListeners: [{ id: 'entry', type: 'effect-listener' }],
    },
    connections: [
      { from: 'entry', to: path[0] },
      ...path.slice(1).map((to, i) => ({ from: path[i], to })),
      ...(loops ? [{ from: path[path.length - 1], to: path[0] }] : []),
    ],
  })

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'effect-loader-one-bad-'))
    loader = new EffectLoader({ baseDir: tmpDir, shipped: shippedLibraries() })
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  /** Puts a file holding a good effect and `bad` in place, by a load from disk or a save. */
  const holdWith = async (
    how: 'load' | 'save',
    bad: YargEffectDefinition,
  ): Promise<EffectFileSummary | undefined> => {
    const file: YargEffectFile = {
      version: 1,
      mode: 'yarg',
      group: { id: 'grp-mixed', name: 'Mixed' },
      effects: [effect('good', 'Good', ['A']), bad],
    }
    if (how === 'save') {
      await loader.saveFile('yarg', 'mixed.json', file)
    } else {
      const yargDir = path.join(tmpDir, 'node-data', 'effects', 'yarg')
      fs.mkdirSync(yargDir, { recursive: true })
      fs.writeFileSync(path.join(yargDir, 'mixed.json'), JSON.stringify(file), 'utf-8')
      await loader.loadAll()
    }
    return loader.getSummary().yarg.find((s) => s.path.endsWith('mixed.json'))
  }

  const registryFor = async (): Promise<EffectRegistry> => {
    const references = ['good', 'bad'].map((effectId) => ({
      effectFileId: 'grp-mixed',
      effectId,
      name: effectId,
    }))
    return buildEffectRegistry(loader, references, 'yarg', new Map())
  }

  describe('that the schema refuses', () => {
    const unnamed = effect('bad', '', ['A'])
    const refusal = "effect '': /name: must NOT have fewer than 1 characters"
    const mixedPath = (): string => path.join(tmpDir, 'node-data', 'effects', 'yarg', 'mixed.json')

    it('reads the effects it serves from the file', async () => {
      await holdWith('load', unnamed)

      const file = await loader.readFile(mixedPath())
      expect(file.effects.map((served) => served.id)).toEqual(['good'])
    })

    it('writes the refused effect back as it was on disk when the file is saved', async () => {
      const yargDir = path.join(tmpDir, 'node-data', 'effects', 'yarg')
      fs.mkdirSync(yargDir, { recursive: true })
      const onDisk: YargEffectFile = {
        version: 2,
        mode: 'yarg',
        group: { id: 'grp-mixed', name: 'Mixed' },
        effects: [unnamed, effect('good', 'Good', ['A'])],
      }
      fs.writeFileSync(mixedPath(), JSON.stringify(onDisk, null, 2), 'utf-8')
      await loader.loadAll()
      const entry = JSON.stringify(unnamed, null, 2).replace(/\n/g, '\n    ')
      expect(fs.readFileSync(mixedPath(), 'utf-8')).toContain(entry)

      const opened = await loader.readFile(mixedPath())
      if (opened.mode !== 'yarg') throw new Error('expected the yarg file')
      const edited = opened.effects.map((kept) => ({ ...kept, name: 'Edited' }))
      await loader.saveFile('yarg', 'mixed.json', { ...opened, effects: edited })

      const saved = fs.readFileSync(mixedPath(), 'utf-8')
      expect(saved).toContain(entry)
      expect(JSON.parse(saved).effects.map((kept: { name: string }) => kept.name)).toEqual([
        '',
        'Edited',
      ])
    })

    it('lists the refused effect on the summary', async () => {
      const summary = await holdWith('load', unnamed)

      expect(summary?.errors).toEqual([refusal])
    })
  })

  it.each(['load', 'save'] as const)(
    'takes the file on %s and lists an effect whose actions loop with nothing that waits',
    async (how) => {
      const summary = await holdWith(how, effect('bad', 'Loop', ['A', 'B'], true))

      expect(summary?.effectCount).toBe(2)
      expect(summary?.errors).toEqual(["Effect 'Loop': Loop with nothing that waits: A → B → A"])
      const registry = await registryFor()
      expect(registry.getEffectIds()).toEqual(['good'])
    },
  )

  it.each(['load', 'save'] as const)(
    'takes the file on %s and lists an effect with a variable scoped to the cue group',
    async (how) => {
      const scoped = effect('bad', 'Scoped', ['A'])
      scoped.variables = [{ name: 'base', type: 'number', scope: 'cue-group', initialValue: 5 }]
      const summary = await holdWith(how, scoped)

      expect(summary?.effectCount).toBe(2)
      expect(summary?.errors).toEqual([
        "Effect 'Scoped': variable 'base' is scoped to the cue group, which an effect does not have. Scope it to the cue.",
      ])
      const registry = await registryFor()
      expect(registry.getEffectIds()).toEqual(['good'])
    },
  )
})

class WatchedEffectLoader extends EffectLoader {
  private readonly turns = new FileTurns()

  protected override queueForFile<T>(filePath: string, op: () => Promise<T>): Promise<T> {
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

  /** Holds the next write-back, which a load makes once it holds the file's group id. */
  public holdNextWriteBack(): Hold {
    const { hold, step } = holdNextCall(this.writeMigratedFile.bind(this))
    this.writeMigratedFile = step
    return hold
  }
}

describe('EffectLoader watcher reports', () => {
  let tmpDir: string
  let loader: WatchedEffectLoader

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'effect-loader-watch-'))
    loader = new WatchedEffectLoader({ baseDir: tmpDir, shipped: shippedLibraries() })
  })

  afterEach(() => {
    restoreFolderFlush()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('does not load a file again when the watcher reports its own save', async () => {
    const changes = jest.fn()
    loader.on('changed', changes)

    const { path: saved } = await loader.saveFile('yarg', 'e.json', minimalYargEffectFixture('g'))
    await loader.reportChange(saved)

    expect(changes).toHaveBeenCalledTimes(1)
  })

  it('registers a save whose folder flush failed and knows its change as its own', async () => {
    const changes = jest.fn()
    loader.on('changed', changes)
    failFolderFlush(path.join(tmpDir, 'node-data', 'effects', 'yarg'))

    const { path: saved } = await loader.saveFile('yarg', 'e.json', minimalYargEffectFixture('g'))
    await loader.reportChange(saved)

    expect(loader.getSummary().yarg.map((summary) => summary.groupId)).toEqual(['g'])
    expect(changes).toHaveBeenCalledTimes(1)
  })

  it('loads a saved file the watcher reports once it differs from the save', async () => {
    const changes = jest.fn()
    loader.on('changed', changes)

    const { path: saved } = await loader.saveFile('yarg', 'e.json', minimalYargEffectFixture('g'))
    const edited = { ...minimalYargEffectFixture('g'), group: { id: 'g', name: 'Edited' } }
    fs.writeFileSync(saved, JSON.stringify(edited), 'utf-8')
    await loader.reportChange(saved)

    expect(changes).toHaveBeenCalledTimes(2)
    expect(loader.getSummary().yarg[0].groupName).toBe('Edited')
  })

  it('keeps an effect file deleted while a watcher read of it is in flight', async () => {
    const { path: saved } = await loader.saveFile('yarg', 'e.json', minimalYargEffectFixture('g'))
    await loader.reportChange(saved)
    const writeBack = loader.holdNextWriteBack()
    const watching = loader.reportChange(saved)
    await writeBack.reached

    const deleted = loader.deleteFile(saved)
    await loader.landedOrQueued(saved, deleted)
    writeBack.release()
    await Promise.all([watching, deleted])

    expect(fs.existsSync(saved)).toBe(false)
    expect(loader.getSummary().yarg).toEqual([])
  })

  it('refuses a file the watcher reports once it links outside the effect folder', async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'effect-outside-'))
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const { path: saved } = await loader.saveFile('yarg', 'e.json', minimalYargEffectFixture('g'))
      const target = path.join(outside, 'elsewhere.json')
      fs.writeFileSync(target, JSON.stringify(minimalYargEffectFixture('elsewhere')), 'utf-8')
      fs.rmSync(saved)
      fs.symlinkSync(target, saved)

      await loader.reportChange(saved)

      expect(loader.getSummary().yarg).toEqual([
        expect.objectContaining({ path: saved, errors: [expect.stringMatching(/links outside/)] }),
      ])
      expect([...(await loader.readEffectFilesByGroupId('yarg')).keys()]).toEqual([])
    } finally {
      warn.mockRestore()
      fs.rmSync(outside, { recursive: true, force: true })
    }
  })
})

describe('EffectLoader with a group id two files on disk share', () => {
  let tmpDir: string
  let loader: WatchedEffectLoader
  let yargDir: string

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'effect-loader-shared-'))
    loader = new WatchedEffectLoader({ baseDir: tmpDir, shipped: shippedLibraries() })
    yargDir = path.join(tmpDir, 'node-data', 'effects', 'yarg')
    fs.mkdirSync(yargDir, { recursive: true })
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  /** An effect file in the shared group whose one effect has the given name. */
  function writeEffectFile(name: string, effectName: string): string {
    const file = minimalYargEffectFixture('shared-effects')
    file.effects = file.effects.map((effect) => ({ ...effect, name: effectName }))
    const filePath = path.join(yargDir, name)
    fs.writeFileSync(filePath, JSON.stringify(file), 'utf-8')
    return filePath
  }

  const servedName = async (): Promise<string | undefined> =>
    (await loader.readEffectFilesByGroupId('yarg')).get('shared-effects')?.effects[0].name
  const errorsOf = (name: string): string[] | undefined =>
    loader.getSummary().yarg.find((s) => path.basename(s.path) === name)?.errors

  it('loads the first in name order and refuses the other, naming the file that holds it', async () => {
    writeEffectFile('a.json', 'From a')
    writeEffectFile('b.json', 'From b')

    const result = await loader.loadAll()

    expect(result.errors).toEqual([
      "b.json: The yarg effect file a.json already uses group id 'shared-effects'. Import this file to give it a group ID of its own.",
    ])
    const byGroupId = await loader.readEffectFilesByGroupId('yarg')
    expect(byGroupId.get('shared-effects')?.effects[0].name).toBe('From a')
  })

  it('refuses a file a shipped one takes the id from in the same load', async () => {
    const shipped = ShippedNodeFiles.of([{ folder: 'effects/yarg', name: 'z.json' }])
    const shippedLoader = new EffectLoader({ baseDir: tmpDir, shipped })
    writeEffectFile('a.json', 'From a')
    writeEffectFile('z.json', 'From z')

    const result = await shippedLoader.loadAll()

    expect(result).toMatchObject({
      loaded: 1,
      failed: 1,
      errors: [
        "a.json: The yarg effect file z.json already uses group id 'shared-effects'. Import this file to give it a group ID of its own.",
      ],
    })
  })

  it('gives the id to an earlier-named file that arrives on reload', async () => {
    writeEffectFile('b.json', 'From b')
    await loader.loadAll()

    writeEffectFile('a.json', 'From a')
    const result = await loader.reload()

    expect(result.errors).toEqual([
      "b.json: The yarg effect file a.json already uses group id 'shared-effects'. Import this file to give it a group ID of its own.",
    ])
    expect(await servedName()).toBe('From a')
  })

  it('gives the id to an earlier-named file the watcher reports', async () => {
    writeEffectFile('b.json', 'From b')
    await loader.loadAll()

    await loader.reportChange(writeEffectFile('a.json', 'From a'))

    expect(await servedName()).toBe('From a')
    expect(errorsOf('b.json')).toEqual([
      "The yarg effect file a.json already uses group id 'shared-effects'. Import this file to give it a group ID of its own.",
    ])
  })

  it('serves group ids that differ only in case from their own files', async () => {
    const write = (name: string, groupId: string, effectName: string): void => {
      const file = minimalYargEffectFixture(groupId)
      file.effects = file.effects.map((effect) => ({ ...effect, name: effectName }))
      fs.writeFileSync(path.join(yargDir, name), JSON.stringify(file), 'utf-8')
    }
    write('a.json', 'Foo', 'From a')
    write('b.json', 'foo', 'From b')

    const result = await loader.loadAll()

    expect(result.errors).toEqual([])
    const byGroupId = await loader.readEffectFilesByGroupId('yarg')
    expect(byGroupId.get('Foo')?.effects[0].name).toBe('From a')
    expect(byGroupId.get('foo')?.effects[0].name).toBe('From b')
  })

  it('hands the id to the refused file when the file holding it is deleted', async () => {
    const holder = writeEffectFile('a.json', 'From a')
    writeEffectFile('b.json', 'From b')
    await loader.loadAll()

    await loader.deleteFile(holder)

    expect(await servedName()).toBe('From b')
    expect(errorsOf('b.json')).not.toContainEqual(expect.stringContaining('already uses'))
  })

  it('keeps serving the last good file edited onto an id another file holds', async () => {
    writeEffectFile('a.json', 'From a')
    const own = minimalYargEffectFixture('own-effects')
    own.effects = own.effects.map((effect) => ({ ...effect, name: 'From b' }))
    fs.writeFileSync(path.join(yargDir, 'b.json'), JSON.stringify(own), 'utf-8')
    await loader.loadAll()

    await loader.reportChange(writeEffectFile('b.json', 'From b edited'))

    const byGroupId = await loader.readEffectFilesByGroupId('yarg')
    expect(byGroupId.get('shared-effects')?.effects[0].name).toBe('From a')
    expect(byGroupId.get('own-effects')?.effects[0].name).toBe('From b')
    expect(errorsOf('b.json')).toEqual([
      "The yarg effect file a.json already uses group id 'shared-effects'. Import this file to give it a group ID of its own.",
    ])
  })

  it('hands the id to the refused file when the holder is saved under a new id', async () => {
    writeEffectFile('a.json', 'From a')
    writeEffectFile('b.json', 'From b')
    await loader.loadAll()

    await loader.saveFile('yarg', 'a.json', minimalYargEffectFixture('renamed'))

    expect(await servedName()).toBe('From b')
    expect(errorsOf('b.json')).not.toContainEqual(expect.stringContaining('already uses'))
  })
})
