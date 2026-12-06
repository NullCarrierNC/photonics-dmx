import * as fs from 'fs'
import * as fsPromises from 'fs/promises'
import * as os from 'os'
import * as path from 'path'
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { readFileSyncWithRetry, renameSyncWithRetry, writeFileAtomic } from './atomicFileWrite'
import {
  MARKER_BUFFER_BYTES,
  attachMarkerBuffer,
  markerViews,
  readBlockingCall,
} from '../../shared/blockingCallMarker'
import { itFlushesFolders } from '../tests/helpers/failingFolderFlush'

jest.mock('fs', () => {
  const actual = jest.requireActual<typeof import('fs')>('fs')
  return { ...actual, renameSync: jest.fn(actual.renameSync) }
})

jest.mock('fs/promises', () => {
  const actual = jest.requireActual<typeof import('fs/promises')>('fs/promises')
  return {
    ...actual,
    writeFile: jest.fn(actual.writeFile),
    open: jest.fn(actual.open),
    rename: jest.fn(actual.rename),
  }
})

const actualFs = jest.requireActual<typeof import('fs/promises')>('fs/promises')
const writeFileMock = jest.mocked(fsPromises.writeFile)
const openMock = jest.mocked(fsPromises.open)
const renameMock = jest.mocked(fsPromises.rename)

/** Each flush and rename the write makes, in order, by the base name of its path. */
let steps: string[] = []

type HandleEdit = (handle: fsPromises.FileHandle, opened: string) => void

/** Opens real handles, records their flushes, and lets `edit` change each handle it opens. */
function recordSteps(edit: HandleEdit = () => {}): void {
  openMock.mockImplementation(async (target, flags) => {
    const handle = await actualFs.open(target, flags)
    const opened = path.basename(String(target))
    const sync = handle.sync.bind(handle)
    handle.sync = async () => {
      steps.push(`flush ${opened}`)
      await sync()
    }
    edit(handle, opened)
    return handle
  })
  renameMock.mockImplementation(async (from, to) => {
    steps.push(`rename to ${path.basename(String(to))}`)
    await actualFs.rename(from, to)
  })
}

function failWith(code: string): Error {
  return Object.assign(new Error(`${code}: failed`), { code })
}

describe('writeFileAtomic', () => {
  let dir: string
  const realPlatform = process.platform

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atomic-write-'))
    steps = []
    recordSteps()
  })

  afterEach(() => {
    jest.restoreAllMocks()
    Object.defineProperty(process, 'platform', { value: realPlatform })
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('replaces the file with the new contents whole', async () => {
    const filePath = path.join(dir, 'lib.json')
    fs.writeFileSync(filePath, '{"old":true}')

    await writeFileAtomic(filePath, '{"new":true}')

    expect(fs.readFileSync(filePath, 'utf-8')).toBe('{"new":true}')
    expect(fs.readdirSync(dir)).toEqual(['lib.json'])
  })

  it('leaves the file as it was and no temp file when the disk fills mid-write', async () => {
    const filePath = path.join(dir, 'lib.json')
    fs.writeFileSync(filePath, '{"old":true}')
    writeFileMock.mockImplementationOnce(async (target, data) => {
      await actualFs.writeFile(target, String(data).slice(0, String(data).length / 2))
      throw failWith('ENOSPC')
    })

    await expect(writeFileAtomic(filePath, '{"new":true,"more":"data"}')).rejects.toThrow('ENOSPC')

    expect(fs.readFileSync(filePath, 'utf-8')).toBe('{"old":true}')
    expect(fs.readdirSync(dir)).toEqual(['lib.json'])
  })

  itFlushesFolders('flushes the temp file before the rename and the folder after it', async () => {
    const filePath = path.join(dir, 'lib.json')

    await writeFileAtomic(filePath, '{"new":true}')

    expect(steps).toEqual([
      expect.stringMatching(/^flush \.lib\.json\.tmp\./),
      'rename to lib.json',
      `flush ${path.basename(dir)}`,
    ])
  })

  it('leaves the file as it was and no temp file when the temp file cannot be flushed', async () => {
    const filePath = path.join(dir, 'lib.json')
    fs.writeFileSync(filePath, '{"old":true}')
    recordSteps((handle) => {
      handle.sync = async () => {
        throw failWith('EIO')
      }
    })

    await expect(writeFileAtomic(filePath, '{"new":true}')).rejects.toThrow('EIO')

    expect(fs.readFileSync(filePath, 'utf-8')).toBe('{"old":true}')
    expect(fs.readdirSync(dir)).toEqual(['lib.json'])
  })

  it('opens no folder on Windows', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    const filePath = path.join(dir, 'lib.json')

    await writeFileAtomic(filePath, '{"new":true}')

    expect(steps).toEqual([
      expect.stringMatching(/^flush \.lib\.json\.tmp\./),
      'rename to lib.json',
    ])
    expect(fs.readFileSync(filePath, 'utf-8')).toBe('{"new":true}')
  })

  it("lands the write when a transient lock refuses the temp file's first reopen", async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {})
    const filePath = path.join(dir, 'lib.json')
    fs.writeFileSync(filePath, '{"old":true}')
    let refused = 0
    openMock.mockImplementation(async (target, flags) => {
      if (path.basename(String(target)).startsWith('.lib.json.tmp.') && refused++ === 0) {
        throw failWith('EBUSY')
      }
      return actualFs.open(target, flags)
    })

    await writeFileAtomic(filePath, '{"new":true}')

    expect(refused).toBe(2)
    expect(fs.readFileSync(filePath, 'utf-8')).toBe('{"new":true}')
    expect(fs.readdirSync(dir)).toEqual(['lib.json'])
  })

  itFlushesFolders(
    'lands the write on a file system whose folder flush answers EINVAL, with no warning',
    async () => {
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
      recordSteps((handle, opened) => {
        if (opened !== path.basename(dir)) return
        handle.sync = async () => {
          throw failWith('EINVAL')
        }
      })
      const filePath = path.join(dir, 'lib.json')

      await writeFileAtomic(filePath, '{"new":true}')

      expect(fs.readFileSync(filePath, 'utf-8')).toBe('{"new":true}')
      expect(warn).not.toHaveBeenCalled()
    },
  )

  itFlushesFolders.each(['ENOTSUP', 'EOPNOTSUPP'])(
    'lands the write on a file system that refuses to open a folder with %s, with no warning',
    async (code) => {
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
      openMock.mockImplementation(async (target, flags) => {
        if (path.resolve(String(target)) === path.resolve(dir)) throw failWith(code)
        return actualFs.open(target, flags)
      })
      const filePath = path.join(dir, 'lib.json')

      await writeFileAtomic(filePath, '{"new":true}')

      expect(fs.readFileSync(filePath, 'utf-8')).toBe('{"new":true}')
      expect(warn).not.toHaveBeenCalled()
    },
  )

  itFlushesFolders(
    'lands the write and warns, naming the file, when the folder flush fails',
    async () => {
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
      recordSteps((handle, opened) => {
        if (opened !== path.basename(dir)) return
        handle.sync = async () => {
          throw failWith('EIO')
        }
      })
      const filePath = path.join(dir, 'lib.json')

      await writeFileAtomic(filePath, '{"new":true}')

      expect(fs.readFileSync(filePath, 'utf-8')).toBe('{"new":true}')
      expect(fs.readdirSync(dir)).toEqual(['lib.json'])
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/lib\.json.*EIO/))
    },
  )

  itFlushesFolders('warns once for each folder whose flush keeps failing', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'atomic-write-other-'))
    const folders = new Set([path.basename(dir), path.basename(other)])
    recordSteps((handle, opened) => {
      if (!folders.has(opened)) return
      handle.sync = async () => {
        throw failWith('EIO')
      }
    })

    try {
      await writeFileAtomic(path.join(dir, 'lib.json'), '{"n":1}')
      await writeFileAtomic(path.join(dir, 'lib.json'), '{"n":2}')
      await writeFileAtomic(path.join(dir, 'other.json'), '{"n":3}')
      await writeFileAtomic(path.join(other, 'lib.json'), '{"n":4}')
    } finally {
      fs.rmSync(other, { recursive: true, force: true })
    }

    expect(fs.readFileSync(path.join(dir, 'lib.json'), 'utf-8')).toBe('{"n":2}')
    expect(warn.mock.calls.map(([line]) => String(line))).toEqual([
      expect.stringContaining(path.join(dir, 'lib.json')),
      expect.stringContaining(path.join(other, 'lib.json')),
    ])
  })
})

describe('synchronous file calls', () => {
  const buffer = new SharedArrayBuffer(MARKER_BUFFER_BYTES)
  const insideNow = (): string | undefined => readBlockingCall(markerViews(buffer))?.label

  beforeEach(() => attachMarkerBuffer(buffer))

  afterEach(() => attachMarkerBuffer(null))

  it('marks a rename for the hang watchdog while it runs', () => {
    const inside: Array<string | undefined> = []
    jest.mocked(fs.renameSync).mockImplementationOnce(() => {
      inside.push(insideNow())
    })

    renameSyncWithRetry('/config/prefs.json', '/config/prefs.json.corrupt')

    expect(inside).toEqual(['rename prefs.json.corrupt'])
    expect(insideNow()).toBeUndefined()
  })

  it('clears the mark when a read fails', () => {
    const missing = path.join(os.tmpdir(), 'atomic-write-missing', 'prefs.json')

    expect(() => readFileSyncWithRetry(missing)).toThrow('ENOENT')
    expect(insideNow()).toBeUndefined()
  })
})
