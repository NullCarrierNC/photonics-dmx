import { once } from 'events'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

// Streams are real, and a test can hand the sink one whose writes fail.
jest.mock('fs', () => {
  const actual = jest.requireActual('fs')
  return { ...actual, createWriteStream: jest.fn(actual.createWriteStream) }
})

jest.mock('os', () => {
  const actual = jest.requireActual('os')
  return { ...actual, homedir: jest.fn(actual.homedir), tmpdir: jest.fn(actual.tmpdir) }
})

import { createFileLogSink } from '../logging/fileLogSink'
import type { LogEntry } from '../../shared/logger'

const actualFs = jest.requireActual<typeof fs>('fs')

/** A real write stream on `filePath` whose every write fails the way a full disk fails it. */
function failingWriteStream(filePath: string): fs.WriteStream {
  return actualFs.createWriteStream(filePath, {
    flags: 'a',
    fs: {
      open: actualFs.open,
      close: actualFs.close,
      write: (
        _fd: number,
        _buffer: Buffer,
        _offset: number,
        _length: number,
        _position: number | null,
        callback: (err: NodeJS.ErrnoException | null, written?: number) => void,
      ) =>
        callback(Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })),
    },
  })
}

/** Resolves 'settled' when `promise` does within the wait, or 'pending' when it has not. */
function settlesWithin(promise: Promise<unknown>, ms: number): Promise<'settled' | 'pending'> {
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<'pending'>((resolve) => {
    timer = setTimeout(() => resolve('pending'), ms)
  })
  return Promise.race([promise.then(() => 'settled' as const), timeout]).finally(() =>
    clearTimeout(timer),
  )
}

const entry = (e: Partial<LogEntry> & Pick<LogEntry, 'message'>): LogEntry => ({
  level: e.level ?? 'info',
  scope: e.scope ?? 'Test',
  message: e.message,
  data: e.data ?? [],
})

describe('createFileLogSink', () => {
  let tmpDir: string

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'photonics-logs-'))
  })

  afterEach(() => {
    if (fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('creates the logs directory and appends a dated file', async () => {
    const t = new Date(2025, 3, 29, 10, 30, 0, 0).getTime()
    const clock = () => t
    const { sink, close } = createFileLogSink({ logsDir: tmpDir, clock })
    sink(entry({ message: 'hello world' }))
    await close()
    const p = path.join(tmpDir, 'photonics-2025-04-29.log')
    expect(fs.existsSync(p)).toBe(true)
    const text = fs.readFileSync(p, 'utf-8')
    expect(text).toContain('[info] [Test] hello world')
  })

  it('omits a data section when there is no extra data', async () => {
    const t = new Date(2025, 3, 29, 10, 0, 0, 0).getTime()
    const { sink, close } = createFileLogSink({ logsDir: tmpDir, clock: () => t })
    sink(entry({ message: 'no data' }))
    await close()
    const text = fs.readFileSync(path.join(tmpDir, 'photonics-2025-04-29.log'), 'utf-8')
    const line = text.trim().split('\n')[0]
    expect(line.endsWith('no data')).toBe(true)
  })

  it('rotates to a new file when the local date changes', async () => {
    let t = new Date(2025, 3, 29, 23, 0, 0, 0).getTime()
    const clock = () => t
    const { sink, close } = createFileLogSink({ logsDir: tmpDir, clock })
    sink(entry({ message: 'day 1' }))
    t = new Date(2025, 3, 30, 0, 0, 0, 0).getTime()
    sink(entry({ message: 'day 2' }))
    await close()
    const p1 = path.join(tmpDir, 'photonics-2025-04-29.log')
    const p2 = path.join(tmpDir, 'photonics-2025-04-30.log')
    expect(fs.readFileSync(p1, 'utf-8')).toContain('day 1')
    expect(fs.readFileSync(p2, 'utf-8')).toContain('day 2')
  })

  it('serializes Error in data with name, message, and stack', async () => {
    const t = new Date(2025, 0, 1, 12, 0, 0, 0).getTime()
    const { sink, close } = createFileLogSink({ logsDir: tmpDir, clock: () => t })
    const err = new Error('oops')
    sink({
      level: 'error',
      scope: 'Unit',
      message: 'failed',
      data: [err],
    })
    await close()
    const text = fs.readFileSync(path.join(tmpDir, 'photonics-2025-01-01.log'), 'utf-8')
    expect(text).toContain('"message":"oops"')
    expect(text).toMatch(/"stack":/)
  })

  describe('the home folder', () => {
    /** Everything `entries` writes for a sink whose home folder is `homeDir`. */
    async function written(homeDir: string | undefined, entries: LogEntry[]): Promise<string> {
      const t = new Date(2025, 3, 29, 10, 0, 0, 0).getTime()
      const { sink, close } = createFileLogSink({ logsDir: tmpDir, clock: () => t, homeDir })
      for (const e of entries) sink(e)
      await close()
      return fs.readFileSync(path.join(tmpDir, 'photonics-2025-04-29.log'), 'utf-8')
    }

    function errorAt(message: string, stack: string): Error {
      const err = new Error(message)
      err.stack = stack
      return err
    }

    it('is written as ~ in the message, data and an error stack on macOS and Linux', async () => {
      const home = '/Users/someone'
      const text = await written(home, [
        entry({ message: `Writing logs to ${home}/Library/Application Support/Photonics.rocks` }),
        entry({ message: 'Seeded', data: [`${home}/a.json`, { file: `${home}/b.json` }] }),
        entry({
          level: 'error',
          message: 'Load failed:',
          data: [
            errorAt(
              `ENOENT: no such file, open '${home}/c.json'`,
              `Error: ENOENT\n    at load (${home}/app/main.js:1:2)\n    at file://${home}/d.js:3:4`,
            ),
          ],
        }),
      ])

      expect(text).not.toContain('someone')
      expect(text).toContain('Writing logs to ~/Library/Application Support/Photonics.rocks')
      expect(text).toContain('"~/a.json"')
      expect(text).toContain('{"file":"~/b.json"}')
      expect(text).toContain("open '~/c.json'")
      expect(text).toContain('at load (~/app/main.js:1:2)')
      expect(text).toContain('at file://~/d.js:3:4')
    })

    it('is written as ~ in a file URL of a home folder whose name has a space', async () => {
      const text = await written('/home/some one', [
        entry({ message: 'Loaded file:///home/some%20one/app/main.js and /home/some one/a.json' }),
      ])

      expect(text).toContain('Loaded file://~/app/main.js and ~/a.json')
    })

    it('is written as ~ on Windows, with either slash and either drive letter case', async () => {
      const text = await written('C:\\Users\\Some One', [
        entry({
          message: 'Writing logs to C:\\Users\\Some One\\AppData\\Roaming\\Photonics.rocks',
        }),
        entry({ message: 'Seeded', data: ['c:\\Users\\Some One\\a.json', 'C:/Users/Some One/b'] }),
        entry({
          level: 'error',
          message: 'Load failed:',
          data: [
            errorAt(
              "EPERM: open 'c:\\Users\\Some One\\c.json'",
              'Error: EPERM\n    at load (file:///C:/Users/Some%20One/app/main.js:1:2)',
            ),
          ],
        }),
      ])

      expect(text).not.toMatch(/some/i)
      expect(text).toContain('Writing logs to ~\\AppData\\Roaming\\Photonics.rocks')
      expect(text).toContain('"~\\\\a.json"')
      expect(text).toContain('"~/b"')
      expect(text).toContain("open '~\\\\c.json'")
      expect(text).toContain('at load (file:///~/app/main.js:1:2)')
    })

    it('is written as ~ on Windows in a twice-encoded page object and with mixed slashes', async () => {
      const pageObject = JSON.stringify({ file: 'C:\\Users\\Some One\\a.json' })
      const text = await written('C:\\Users\\Some One', [
        entry({ message: 'Page said', data: [pageObject] }),
        entry({ message: 'Cache in C:\\Users/Some One/AppData and c:/users\\some one\\b' }),
      ])

      expect(text).not.toMatch(/some/i)
      expect(text).toContain('{\\"file\\":\\"~\\\\\\\\a.json\\"}')
      expect(text).toContain('Cache in ~/AppData and ~\\b')
    })

    it('is written as ~ on Windows by the short name the temp folder gives the home', async () => {
      jest.mocked(os.tmpdir).mockReturnValueOnce('C:\\Users\\SOMEON~1\\AppData\\Local\\Temp')

      const text = await written('C:\\Users\\Some One', [
        entry({
          message:
            'Unpacked to C:\\Users\\SOMEON~1\\AppData\\Local\\Temp\\x and C:\\Users\\someon~1',
        }),
      ])

      expect(text).toContain('Unpacked to ~\\AppData\\Local\\Temp\\x and ~')
    })

    it.each([
      ['C:\\Users\\Some One\\AppData\\Local\\Temp'],
      ['C:\\Users\\SOMEON~1\\Temp'],
      ['D:\\Temp\\AppData'],
      ['C:\\Users\\Other\\AppData\\Local\\Temp'],
    ])('takes no short name from the temp folder %s', async (tempDir) => {
      jest.mocked(os.tmpdir).mockReturnValueOnce(tempDir)

      const text = await written('C:\\Users\\Some One', [
        entry({ message: 'Found C:\\Users\\SOMEON~1\\x and C:\\Users\\Other\\y' }),
      ])

      expect(text).toContain('Found C:\\Users\\SOMEON~1\\x and C:\\Users\\Other\\y')
    })

    it.each([
      [
        '/Users/someone',
        'Found /Users/someoneelse/a.json, /Users/someone.old and /Users/someone/b in /Users/someone.',
        'Found /Users/someoneelse/a.json, /Users/someone.old and ~/b in ~.',
      ],
      [
        'C:\\Users\\someone',
        'Found C:\\Users\\someoneelse\\a.json and c:\\users\\someone\\b',
        'Found C:\\Users\\someoneelse\\a.json and ~\\b',
      ],
    ])('leaves a folder that only begins with the name of %s alone', async (home, said, line) => {
      const text = await written(home, [entry({ message: said })])

      expect(text).toContain(line)
    })

    it('takes a home folder given with a trailing separator', async () => {
      const text = await written('/Users/someone/', [entry({ message: 'Found /Users/someone.' })])

      expect(text).toContain('Found ~.')
    })

    it.each([
      ['/', 'Writing logs to /var/log/photonics'],
      ['C:\\', 'Writing logs to C:\\ProgramData\\photonics'],
    ])('leaves every path alone when the home folder is the root %s', async (home, said) => {
      const text = await written(home, [entry({ message: said })])

      expect(text).toContain(said)
    })

    it('takes the home folder from the OS when none is given', async () => {
      jest.mocked(os.homedir).mockReturnValueOnce('/Users/someone')

      const text = await written(undefined, [
        entry({ message: 'Writing logs to /Users/someone/l' }),
      ])

      expect(text).toContain('Writing logs to ~/l')
    })

    it('writes lines as they are when the OS cannot name the home folder', async () => {
      jest.mocked(os.homedir).mockImplementationOnce(() => {
        throw new Error('ENOENT: no home folder')
      })

      const text = await written(undefined, [
        entry({ message: 'Writing logs to /Users/someone/l' }),
      ])

      expect(text).toContain('Writing logs to /Users/someone/l')
    })
  })

  it('prunes log files older than retention at startup', async () => {
    const oldPath = path.join(tmpDir, 'photonics-2020-01-01.log')
    fs.writeFileSync(oldPath, 'stale', 'utf-8')
    const now = new Date(2025, 5, 15, 12, 0, 0, 0).getTime()
    const clock = () => now
    const { close } = createFileLogSink({ logsDir: tmpDir, clock, retentionDays: 30 })
    expect(fs.existsSync(oldPath)).toBe(false)
    await close()
  })

  it('stops writing once a day reaches its size cap', async () => {
    const t = new Date(2025, 3, 29, 10, 30, 0, 0).getTime()
    const { sink, close } = createFileLogSink({
      logsDir: tmpDir,
      clock: () => t,
      maxBytesPerDay: 400,
    })

    for (let i = 0; i < 200; i++) {
      sink(entry({ message: `line ${i} with enough text to pass the cap quickly` }))
    }
    await close()

    const written = fs.readFileSync(path.join(tmpDir, 'photonics-2025-04-29.log'), 'utf-8')
    expect(written.length).toBeLessThan(1000)
    expect(written).toContain('line 0')
    expect(written).not.toContain('line 199')
  })

  it('keeps writing when the cap is not reached', async () => {
    const t = new Date(2025, 3, 29, 10, 30, 0, 0).getTime()
    const { sink, close } = createFileLogSink({
      logsDir: tmpDir,
      clock: () => t,
      maxBytesPerDay: 1024 * 1024,
    })

    for (let i = 0; i < 50; i++) {
      sink(entry({ message: `line ${i}` }))
    }
    await close()

    const written = fs.readFileSync(path.join(tmpDir, 'photonics-2025-04-29.log'), 'utf-8')
    expect(written).toContain('line 0')
    expect(written).toContain('line 49')
  })

  it('keeps recording errors after the cap has stopped everything else', async () => {
    // Whatever filled the file is usually the thing being diagnosed, so a cap that silences errors
    // too takes the account of it with them.
    const t = new Date(2025, 3, 29, 10, 30, 0, 0).getTime()
    const { sink, close } = createFileLogSink({
      logsDir: tmpDir,
      clock: () => t,
      maxBytesPerDay: 400,
    })

    for (let i = 0; i < 200; i++) {
      sink(entry({ message: `chatter ${i} with enough text to pass the cap quickly` }))
    }
    sink(entry({ level: 'error', message: 'the thing that actually went wrong' }))
    await close()

    const written = fs.readFileSync(path.join(tmpDir, 'photonics-2025-04-29.log'), 'utf-8')
    expect(written).not.toContain('chatter 199')
    expect(written).toContain('the thing that actually went wrong')
  })

  it('stops recording errors too once the reserve is spent', async () => {
    const t = new Date(2025, 3, 29, 10, 30, 0, 0).getTime()
    const { sink, close } = createFileLogSink({
      logsDir: tmpDir,
      clock: () => t,
      maxBytesPerDay: 200,
      errorReserveBytes: 400,
    })

    for (let i = 0; i < 400; i++) {
      sink(entry({ level: 'error', message: `error ${i} with enough text to spend the reserve` }))
    }
    await close()

    const written = fs.readFileSync(path.join(tmpDir, 'photonics-2025-04-29.log'), 'utf-8')
    expect(written).toContain('error 0')
    expect(written).not.toContain('error 399')
    expect(written.length).toBeLessThan(1200)
  })

  it('says on the console that only errors are kept past the cap, then that they stop too', async () => {
    const said = jest.spyOn(console, 'error').mockImplementation(() => {})
    const t = new Date(2025, 3, 29, 10, 30, 0, 0).getTime()
    const { sink, close } = createFileLogSink({
      logsDir: tmpDir,
      clock: () => t,
      maxBytesPerDay: 200,
      errorReserveBytes: 400,
    })

    for (let i = 0; i < 20; i++) {
      sink(entry({ message: `chatter ${i} with enough text to pass the cap quickly` }))
    }
    const atCap = said.mock.calls.map((c) => String(c[0]))
    for (let i = 0; i < 40; i++) {
      sink(entry({ level: 'error', message: `error ${i} with enough text to spend the reserve` }))
    }
    await close()
    const afterReserve = said.mock.calls.map((c) => String(c[0]))
    said.mockRestore()

    expect(atCap).toEqual([expect.stringMatching(/keeping only errors/)])
    expect(afterReserve).toEqual([atCap[0], expect.stringMatching(/dropping every further line/)])
  })

  describe('after a write stream error', () => {
    const createWriteStreamMock = jest.mocked(fs.createWriteStream)

    /** Settles after the failing stream has raised its error to every listener, the sink's too. */
    let streamErrored: Promise<unknown>

    beforeEach(() => {
      jest.spyOn(console, 'error').mockImplementation(() => {})
      createWriteStreamMock.mockImplementationOnce((filePath) => {
        const stream = failingWriteStream(String(filePath))
        streamErrored = once(stream, 'error')
        return stream
      })
    })

    afterEach(() => {
      jest.restoreAllMocks()
      createWriteStreamMock.mockImplementation(actualFs.createWriteStream)
    })

    it('settles close()', async () => {
      const t = new Date(2025, 3, 29, 10, 0, 0, 0).getTime()
      const { sink, close } = createFileLogSink({ logsDir: tmpDir, clock: () => t })
      sink(entry({ message: 'lost to the full disk' }))
      await streamErrored

      expect(await settlesWithin(close(), 1000)).toBe('settled')
    })

    it('writes a later line to a fresh stream on the same day', async () => {
      let t = new Date(2025, 3, 29, 10, 0, 0, 0).getTime()
      const { sink, close } = createFileLogSink({ logsDir: tmpDir, clock: () => t })
      sink(entry({ message: 'lost to the full disk' }))
      await streamErrored

      t += 60_000
      sink(entry({ message: 'after the disk freed up' }))
      await close()

      const written = fs.readFileSync(path.join(tmpDir, 'photonics-2025-04-29.log'), 'utf-8')
      expect(written).toContain('after the disk freed up')
      expect(written).not.toContain('lost to the full disk')
    })
  })

  it('opens no further stream once it has been closed', async () => {
    // Close is the last word: nothing after it opens a stream, because nobody is left to end one.
    const t = new Date(2025, 3, 29, 10, 30, 0, 0).getTime()
    const { sink, close } = createFileLogSink({ logsDir: tmpDir, clock: () => t })

    sink(entry({ message: 'before the close' }))
    await close()

    const logFile = path.join(tmpDir, 'photonics-2025-04-29.log')
    const written = fs.readFileSync(logFile, 'utf-8')
    expect(written).toContain('before the close')

    // Taking the file away is how a reopened stream gives itself up, since opening one recreates it.
    fs.rmSync(logFile)
    sink(entry({ level: 'error', message: 'after the close' }))
    await new Promise((resolve) => setImmediate(resolve))
    await new Promise((resolve) => setImmediate(resolve))

    expect(fs.existsSync(logFile)).toBe(false)
  })
})
