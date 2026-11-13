import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

jest.mock('electron', () => ({
  app: { isPackaged: false, getAppPath: () => appRoot },
}))

jest.mock('fs/promises', () => {
  const actual = jest.requireActual<typeof import('fs/promises')>('fs/promises')
  return {
    ...actual,
    rename: jest.fn(actual.rename),
    open: jest.fn(actual.open),
    access: jest.fn(actual.access),
  }
})

let appRoot: string

import * as fsPromises from 'fs/promises'
import { copyDefaultData } from '../utils/copyDefaultData'
import {
  failFolderFlush,
  restoreFolderFlush,
} from '../../photonics-dmx/tests/helpers/failingFolderFlush'

const renameMock = jest.mocked(fsPromises.rename)
const realRename = jest.requireActual<typeof import('fs/promises')>('fs/promises').rename
const accessMock = jest.mocked(fsPromises.access)
const realAccess = jest.requireActual<typeof import('fs/promises')>('fs/promises').access

/** Refuses every rename onto a file named `name`, as Windows refuses one over a read-only file. */
function refuseReplacing(name: string): void {
  renameMock.mockImplementation(async (from, to) => {
    if (path.basename(String(to)) === name) {
      throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' })
    }
    return realRename(from, to)
  })
}

/** Reports a file named `name` as read-only to a write-permission check. */
function markReadOnly(name: string): void {
  accessMock.mockImplementation(async (file, mode) => {
    if (path.basename(String(file)) === name && mode === fs.constants.W_OK) {
      throw Object.assign(new Error('EACCES: permission denied, access'), { code: 'EACCES' })
    }
    return realAccess(file, mode)
  })
}

/** Refuses the moves toward a name holding `toward`, the first `times` of them or every one. */
function refuseMoveAside(times = Infinity, toward = '.corrupt-'): void {
  let refused = 0
  renameMock.mockImplementation(async (from, to) => {
    if (String(to).includes(toward) && refused < times) {
      refused++
      throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' })
    }
    return realRename(from, to)
  })
}

/** A project root holding `resources/defaults`, which is where a development run reads from. */
function seedSource(files: Record<string, string>): void {
  const dir = path.join(appRoot, 'resources', 'defaults')
  fs.mkdirSync(dir, { recursive: true })
  for (const [name, contents] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
    fs.writeFileSync(path.join(dir, name), contents)
  }
}

/** Ships one file in the YARG cue folder, and returns that folder in `appData`. */
function seedYargFolder(appData: string): string {
  seedSource({
    'node-data/cues/yarg/yarg-fade.json': JSON.stringify({ cueVersion: 4, group: { id: 'f' } }),
  })
  const folder = path.join(appData, 'node-data', 'cues', 'yarg')
  fs.mkdirSync(folder, { recursive: true })
  return folder
}

const retiredCopies = (dir: string, name: string): string[] =>
  fs.readdirSync(dir).filter((f) => f.startsWith(`${name}.retired-`))

// Links need a privilege Windows does not give by default.
const itWithLinks = process.platform === 'win32' ? it.skip : it

describe('copyDefaultData', () => {
  let tmp: string
  let appData: string

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'photonics-defaults-'))
    appRoot = path.join(tmp, 'app')
    appData = path.join(tmp, 'appdata')
    fs.mkdirSync(appData, { recursive: true })
    jest.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true })
    jest.restoreAllMocks()
    renameMock.mockImplementation(realRename)
    accessMock.mockImplementation(realAccess)
    restoreFolderFlush()
  })

  it('seeds a bundled file that is not there yet', async () => {
    seedSource({ 'good.json': JSON.stringify({ cueVersion: 1, group: { id: 'g' } }) })

    await copyDefaultData(appRoot, appData)

    const written = JSON.parse(fs.readFileSync(path.join(appData, 'good.json'), 'utf-8'))
    expect(written.bundled).toBe(true)
    expect(written.group.id).toBe('g')
  })

  it('seeds every file into a folder whose flush fails', async () => {
    seedSource({
      'a.json': JSON.stringify({ cueVersion: 1, group: { id: 'a' } }),
      'b.json': JSON.stringify({ cueVersion: 1, group: { id: 'b' } }),
    })
    failFolderFlush(appData)

    await expect(copyDefaultData(appRoot, appData)).resolves.toBeUndefined()

    expect(fs.readdirSync(appData).sort()).toEqual(['a.json', 'b.json'])
  })

  it('carries on past a bundled file it cannot read', async () => {
    seedSource({
      'broken.json': '{ this is not json',
      'good.json': JSON.stringify({ cueVersion: 1, group: { id: 'g' } }),
    })

    await expect(copyDefaultData(appRoot, appData)).resolves.toBeUndefined()

    expect(fs.existsSync(path.join(appData, 'good.json'))).toBe(true)
    expect(fs.existsSync(path.join(appData, 'broken.json'))).toBe(false)
  })

  it('seeds the other files when one destination cannot be replaced', async () => {
    seedSource({
      'a.json': JSON.stringify({ cueVersion: 2, marker: 'new' }),
      'b.json': JSON.stringify({ cueVersion: 1, marker: 'sibling' }),
    })
    const old = JSON.stringify({ cueVersion: 1, bundled: true, marker: 'old' })
    fs.writeFileSync(path.join(appData, 'a.json'), old)
    refuseReplacing('a.json')
    const errors = jest.mocked(console.error)

    await expect(copyDefaultData(appRoot, appData)).resolves.toBeUndefined()

    expect(fs.readFileSync(path.join(appData, 'a.json'), 'utf-8')).toBe(old)
    expect(fs.existsSync(path.join(appData, 'b.json'))).toBe(true)
    expect(errors.mock.calls.some(([line]) => String(line).includes('a.json'))).toBe(true)
  })

  it('seeds the other files when a missing destination cannot be written', async () => {
    seedSource({
      'a.json': JSON.stringify({ cueVersion: 1, marker: 'shipped' }),
      'b.json': JSON.stringify({ cueVersion: 1, marker: 'sibling' }),
    })
    refuseReplacing('a.json')

    await expect(copyDefaultData(appRoot, appData)).resolves.toBeUndefined()

    expect(fs.existsSync(path.join(appData, 'a.json'))).toBe(false)
    expect(fs.existsSync(path.join(appData, 'b.json'))).toBe(true)
  })

  it('leaves a read-only seeded file at its version, keeping no copy', async () => {
    seedSource({
      'a.json': JSON.stringify({ cueVersion: 2, marker: 'new' }),
      'b.json': JSON.stringify({ cueVersion: 1, marker: 'sibling' }),
    })
    const old = JSON.stringify({ cueVersion: 1, bundled: true, marker: 'protected' })
    fs.writeFileSync(path.join(appData, 'a.json'), old)
    markReadOnly('a.json')

    await copyDefaultData(appRoot, appData)
    await copyDefaultData(appRoot, appData)

    expect(fs.readFileSync(path.join(appData, 'a.json'), 'utf-8')).toBe(old)
    expect(fs.readdirSync(appData).sort()).toEqual(['a.json', 'b.json'])
  })

  it('leaves no temp files behind', async () => {
    seedSource({ 'good.json': JSON.stringify({ cueVersion: 1 }) })

    await copyDefaultData(appRoot, appData)

    expect(fs.readdirSync(appData).filter((f) => f.includes('.tmp.'))).toEqual([])
  })

  it('replaces a bundled file when the shipped version is newer', async () => {
    seedSource({ 'cue.json': JSON.stringify({ cueVersion: 2, marker: 'new' }) })
    fs.writeFileSync(
      path.join(appData, 'cue.json'),
      JSON.stringify({ cueVersion: 1, bundled: true, marker: 'old' }),
    )

    await copyDefaultData(appRoot, appData)

    const written = JSON.parse(fs.readFileSync(path.join(appData, 'cue.json'), 'utf-8'))
    expect(written.marker).toBe('new')
  })

  it('keeps the replaced file beside the newer shipped one', async () => {
    seedSource({ 'cue.json': JSON.stringify({ cueVersion: 2, marker: 'new' }) })
    fs.writeFileSync(
      path.join(appData, 'cue.json'),
      JSON.stringify({ cueVersion: 1, bundled: true, marker: 'edited by hand' }),
    )

    await copyDefaultData(appRoot, appData)

    const kept = fs.readdirSync(appData).filter((f) => f.startsWith('cue.json.v1-'))
    expect(kept).toHaveLength(1)
    const keptFile = JSON.parse(fs.readFileSync(path.join(appData, kept[0]), 'utf-8'))
    expect(keptFile.marker).toBe('edited by hand')
    const written = JSON.parse(fs.readFileSync(path.join(appData, 'cue.json'), 'utf-8'))
    expect(written.marker).toBe('new')
  })

  it('replaces a shipped library saved from the editor with the newer shipped one', async () => {
    const shipped = { cueVersion: 4, group: { id: 'disco' }, cues: [{ id: 'strobe' }] }
    seedSource({ 'disco.json': JSON.stringify(shipped) })
    const edited = JSON.stringify(
      { cueVersion: 3, bundled: true, group: { id: 'disco' }, cues: [{ id: 'my-strobe' }] },
      null,
      2,
    )
    fs.writeFileSync(path.join(appData, 'disco.json'), edited)

    await copyDefaultData(appRoot, appData)

    const written = JSON.parse(fs.readFileSync(path.join(appData, 'disco.json'), 'utf-8'))
    expect(written).toEqual({ ...shipped, bundled: true })
    const [kept, ...others] = fs.readdirSync(appData).filter((f) => f !== 'disco.json')
    expect(others).toEqual([])
    expect(kept).toMatch(/^disco\.json\.v3-/)
    expect(fs.readFileSync(path.join(appData, kept), 'utf-8')).toBe(edited)
  })

  describe('a seeded file kept as a link', () => {
    /** Keeps `cue.json` in appData as a link to a file holding `text` in a folder beside it. */
    function linkedCue(text: string | null): string {
      const target = path.join(tmp, 'synced', 'cue.json')
      fs.mkdirSync(path.dirname(target), { recursive: true })
      if (text !== null) fs.writeFileSync(target, text)
      fs.symlinkSync(target, path.join(appData, 'cue.json'))
      return target
    }
    const isLink = (): boolean => fs.lstatSync(path.join(appData, 'cue.json')).isSymbolicLink()

    itWithLinks('writes a newer shipped version through the link', async () => {
      seedSource({ 'cue.json': JSON.stringify({ cueVersion: 2, marker: 'new' }) })
      const target = linkedCue(JSON.stringify({ cueVersion: 1, bundled: true, marker: 'old' }))

      await copyDefaultData(appRoot, appData)

      expect(isLink()).toBe(true)
      expect(JSON.parse(fs.readFileSync(target, 'utf-8')).marker).toBe('new')
    })

    itWithLinks('seeds the missing target of a link', async () => {
      seedSource({ 'cue.json': JSON.stringify({ cueVersion: 1, marker: 'shipped' }) })
      const target = linkedCue(null)

      await copyDefaultData(appRoot, appData)

      expect(isLink()).toBe(true)
      expect(JSON.parse(fs.readFileSync(target, 'utf-8')).marker).toBe('shipped')
    })

    itWithLinks(
      'moves a target that will not parse aside beside it and seeds it again',
      async () => {
        seedSource({ 'cue.json': JSON.stringify({ cueVersion: 1, marker: 'shipped' }) })
        const target = linkedCue('{ "trunc')

        await copyDefaultData(appRoot, appData)

        expect(isLink()).toBe(true)
        expect(JSON.parse(fs.readFileSync(target, 'utf-8')).marker).toBe('shipped')
        const kept = fs.readdirSync(path.dirname(target)).filter((f) => f.includes('.corrupt-'))
        expect(kept).toHaveLength(1)
      },
    )
  })

  it('keeps no copy when the shipped version is not newer', async () => {
    seedSource({ 'cue.json': JSON.stringify({ cueVersion: 2, marker: 'shipped' }) })
    fs.writeFileSync(
      path.join(appData, 'cue.json'),
      JSON.stringify({ cueVersion: 2, bundled: true, marker: 'shipped' }),
    )

    await copyDefaultData(appRoot, appData)

    expect(fs.readdirSync(appData)).toEqual(['cue.json'])
  })

  it('leaves a file the user has taken ownership of alone', async () => {
    seedSource({ 'cue.json': JSON.stringify({ cueVersion: 9, marker: 'shipped' }) })
    fs.writeFileSync(path.join(appData, 'cue.json'), JSON.stringify({ marker: 'mine' }))

    await copyDefaultData(appRoot, appData)

    const written = JSON.parse(fs.readFileSync(path.join(appData, 'cue.json'), 'utf-8'))
    expect(written.marker).toBe('mine')
  })

  it('seeds a destination that will not parse again, keeping the old bytes', async () => {
    // A file left truncated by an interrupted write carries no readable version, so the bundled
    // copy is seeded over it and the install keeps that cue.
    seedSource({ 'cue.json': JSON.stringify({ cueVersion: 9, marker: 'shipped' }) })
    fs.writeFileSync(path.join(appData, 'cue.json'), '{ "cueVersion": 3, "marker": "trunc')

    await copyDefaultData(appRoot, appData)

    const written = JSON.parse(fs.readFileSync(path.join(appData, 'cue.json'), 'utf-8'))
    expect(written.marker).toBe('shipped')
    const kept = fs.readdirSync(appData).filter((f) => f.startsWith('cue.json.corrupt-'))
    expect(kept).toHaveLength(1)
    expect(fs.readFileSync(path.join(appData, kept[0]), 'utf-8')).toContain('trunc')
  })

  it('seeds a destination whose body is not an object again, keeping the old bytes', async () => {
    seedSource({
      'a-cue.json': JSON.stringify({ cueVersion: 2, marker: 'shipped' }),
      'b-cue.json': JSON.stringify({ cueVersion: 1, marker: 'sibling' }),
    })
    fs.writeFileSync(path.join(appData, 'a-cue.json'), 'null')

    await expect(copyDefaultData(appRoot, appData)).resolves.toBeUndefined()

    const written = JSON.parse(fs.readFileSync(path.join(appData, 'a-cue.json'), 'utf-8'))
    expect(written.marker).toBe('shipped')
    const kept = fs.readdirSync(appData).filter((f) => f.startsWith('a-cue.json.corrupt-'))
    expect(kept).toHaveLength(1)
    expect(fs.readFileSync(path.join(appData, kept[0]), 'utf-8')).toBe('null')
    expect(fs.existsSync(path.join(appData, 'b-cue.json'))).toBe(true)
  })

  it.each([
    ['will not parse', '{ "bundled": true, "marker": "my edits", }'],
    ['is not an object', 'null'],
  ])('leaves a seeded file that %s in place when it cannot be moved aside', async (_, body) => {
    seedSource({
      'cue.json': JSON.stringify({ cueVersion: 9, marker: 'shipped' }),
      'other.json': JSON.stringify({ cueVersion: 1, marker: 'sibling' }),
    })
    fs.writeFileSync(path.join(appData, 'cue.json'), body)
    refuseMoveAside()

    await copyDefaultData(appRoot, appData)

    expect(fs.readFileSync(path.join(appData, 'cue.json'), 'utf-8')).toBe(body)
    expect(fs.readdirSync(appData).sort()).toEqual(['cue.json', 'other.json'])
  })

  it('moves a seeded file that will not parse aside through a transient lock', async () => {
    seedSource({ 'cue.json': JSON.stringify({ cueVersion: 9, marker: 'shipped' }) })
    const body = '{ "bundled": true, "marker": "my edits", }'
    fs.writeFileSync(path.join(appData, 'cue.json'), body)
    refuseMoveAside(1)

    await copyDefaultData(appRoot, appData)

    const written = JSON.parse(fs.readFileSync(path.join(appData, 'cue.json'), 'utf-8'))
    expect(written.marker).toBe('shipped')
    const kept = fs.readdirSync(appData).filter((f) => f.startsWith('cue.json.corrupt-'))
    expect(kept).toHaveLength(1)
    expect(fs.readFileSync(path.join(appData, kept[0]), 'utf-8')).toBe(body)
  })

  it('carries on past a bundled file whose body is not an object', async () => {
    seedSource({
      'a-cue.json': 'null',
      'b-cue.json': JSON.stringify({ cueVersion: 1, marker: 'sibling' }),
    })

    await expect(copyDefaultData(appRoot, appData)).resolves.toBeUndefined()

    expect(fs.existsSync(path.join(appData, 'a-cue.json'))).toBe(false)
    expect(fs.existsSync(path.join(appData, 'b-cue.json'))).toBe(true)
  })

  it('sets aside a seeded file an earlier build shipped and this one does not, keeping its bytes', async () => {
    const yarg = seedYargFolder(appData)
    const gone = JSON.stringify({ cueVersion: 3, bundled: true, marker: 'edited' })
    fs.writeFileSync(path.join(yarg, 'yarg-alt1.json'), gone)

    await copyDefaultData(appRoot, appData)

    expect(fs.existsSync(path.join(yarg, 'yarg-alt1.json'))).toBe(false)
    const [copy] = retiredCopies(yarg, 'yarg-alt1.json')
    expect(fs.readFileSync(path.join(yarg, copy), 'utf-8')).toBe(gone)
  })

  it('sets aside a seeded file this build does not ship through a transient lock', async () => {
    const yarg = seedYargFolder(appData)
    const gone = JSON.stringify({ cueVersion: 3, bundled: true, marker: 'edited' })
    fs.writeFileSync(path.join(yarg, 'yarg-alt1.json'), gone)
    refuseMoveAside(1, '.retired-')

    await copyDefaultData(appRoot, appData)

    expect(fs.existsSync(path.join(yarg, 'yarg-alt1.json'))).toBe(false)
    const [copy] = retiredCopies(yarg, 'yarg-alt1.json')
    expect(fs.readFileSync(path.join(yarg, copy), 'utf-8')).toBe(gone)
  })

  it('keeps a copy of a shipped library under a name no build shipped', async () => {
    const yarg = seedYargFolder(appData)
    const copy = JSON.stringify({ cueVersion: 4, bundled: true, group: { id: 'my-fade' } })
    fs.writeFileSync(path.join(yarg, 'yarg-fade copy.json'), copy)

    await copyDefaultData(appRoot, appData)

    expect(fs.readFileSync(path.join(yarg, 'yarg-fade copy.json'), 'utf-8')).toBe(copy)
    expect(fs.readdirSync(yarg).filter((f) => f.includes('.retired-'))).toEqual([])
  })

  it("leaves a file that is the user's, unreadable or still shipped", async () => {
    seedSource({ 'broken.json': '{ this is not json', 'kept.json': JSON.stringify({}) })
    const files = {
      'mine.json': JSON.stringify({ bundled: false }),
      'unmarked.json': JSON.stringify({ group: { id: 'g' } }),
      'garbled.json': '{ not json',
      'broken.json': JSON.stringify({ bundled: true }),
    }
    for (const [name, contents] of Object.entries(files)) {
      fs.writeFileSync(path.join(appData, name), contents)
    }

    await copyDefaultData(appRoot, appData)

    for (const [name, contents] of Object.entries(files)) {
      expect(fs.readFileSync(path.join(appData, name), 'utf-8')).toBe(contents)
    }
    expect(fs.readdirSync(appData).filter((f) => f.includes('.retired-'))).toEqual([])
  })

  it('keeps a seeded file whose name differs from the shipped one only in case', async () => {
    const yarg = seedYargFolder(appData)
    const upper = JSON.stringify({ cueVersion: 4, bundled: true, group: { id: 'f' } })
    fs.writeFileSync(path.join(yarg, 'Yarg-Fade.json'), upper)
    const foldsCase = fs.existsSync(path.join(yarg, 'yarg-fade.json'))

    await copyDefaultData(appRoot, appData)
    await copyDefaultData(appRoot, appData)

    const listed = fs.readdirSync(yarg).sort()
    expect(listed).toEqual(foldsCase ? ['Yarg-Fade.json'] : ['Yarg-Fade.json', 'yarg-fade.json'])
    expect(fs.readFileSync(path.join(yarg, 'Yarg-Fade.json'), 'utf-8')).toBe(upper)
  })

  it('keeps a file an earlier build shipped when this build ships it again', async () => {
    seedSource({ 'node-data/cues/yarg/yarg-alt1.json': JSON.stringify({ cueVersion: 2 }) })
    const yarg = path.join(appData, 'node-data', 'cues', 'yarg')
    fs.mkdirSync(yarg, { recursive: true })
    const seeded = JSON.stringify({ cueVersion: 2, bundled: true })
    fs.writeFileSync(path.join(yarg, 'yarg-alt1.json'), seeded)

    await copyDefaultData(appRoot, appData)

    expect(fs.readdirSync(yarg)).toEqual(['yarg-alt1.json'])
    expect(fs.readFileSync(path.join(yarg, 'yarg-alt1.json'), 'utf-8')).toBe(seeded)
  })

  it('sets aside a seeded file in a folder this build does not ship', async () => {
    seedYargFolder(appData)
    const rb3 = path.join(appData, 'node-data', 'cues', 'rb3')
    fs.mkdirSync(rb3, { recursive: true })
    const gone = JSON.stringify({ cueVersion: 3, bundled: true })
    fs.writeFileSync(path.join(rb3, 'rb3-comet.json'), gone)

    await copyDefaultData(appRoot, appData)

    expect(fs.existsSync(path.join(rb3, 'rb3-comet.json'))).toBe(false)
    const [copy] = retiredCopies(rb3, 'rb3-comet.json')
    expect(fs.readFileSync(path.join(rb3, copy), 'utf-8')).toBe(gone)
  })

  it('sets aside a seeded effects file this build does not ship', async () => {
    seedYargFolder(appData)
    const effects = path.join(appData, 'node-data', 'effects', 'yarg')
    fs.mkdirSync(effects, { recursive: true })
    const gone = JSON.stringify({ cueVersion: 2, bundled: true })
    fs.writeFileSync(path.join(effects, 'yarg-interference-effects.json'), gone)

    await copyDefaultData(appRoot, appData)

    expect(fs.existsSync(path.join(effects, 'yarg-interference-effects.json'))).toBe(false)
    const [copy] = retiredCopies(effects, 'yarg-interference-effects.json')
    expect(fs.readFileSync(path.join(effects, copy), 'utf-8')).toBe(gone)
  })

  itWithLinks('sets aside a retired library kept as a link and keeps its target', async () => {
    const yarg = seedYargFolder(appData)
    const target = path.join(tmp, 'synced', 'yarg-alt1.json')
    fs.mkdirSync(path.dirname(target), { recursive: true })
    const gone = JSON.stringify({ cueVersion: 3, bundled: true })
    fs.writeFileSync(target, gone)
    fs.symlinkSync(target, path.join(yarg, 'yarg-alt1.json'))

    await copyDefaultData(appRoot, appData)

    expect(fs.existsSync(path.join(yarg, 'yarg-alt1.json'))).toBe(false)
    const [copy] = retiredCopies(yarg, 'yarg-alt1.json')
    expect(fs.readlinkSync(path.join(yarg, copy))).toBe(target)
    expect(fs.readFileSync(target, 'utf-8')).toBe(gone)
  })

  it('retires a file only in the folder the build that shipped it seeded it into', async () => {
    const yarg = seedYargFolder(appData)
    const gone = JSON.stringify({ bundled: true })
    fs.writeFileSync(path.join(yarg, 'tests.json'), gone)
    fs.writeFileSync(path.join(appData, 'yarg-alt1.json'), gone)

    await copyDefaultData(appRoot, appData)

    expect(fs.readFileSync(path.join(yarg, 'tests.json'), 'utf-8')).toBe(gone)
    expect(fs.readFileSync(path.join(appData, 'yarg-alt1.json'), 'utf-8')).toBe(gone)
  })
})
