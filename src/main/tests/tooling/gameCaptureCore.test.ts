import { afterEach, describe, expect, it } from '@jest/globals'
import { spawn } from 'node:child_process'
import { createSocket, type Socket } from 'node:dgram'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'

/* eslint-disable @typescript-eslint/no-require-imports */
const {
  checkSource,
  captureHeader,
  createSenderMap,
  createRowClock,
  encodeRow,
  markRow,
  parseCapture,
  selectWindow,
  checkPasses,
  schedule,
  latenessStats,
  scrubDatagram,
  captureStats,
} = require('../../../../tools/gameCaptureCore.cjs')
/* eslint-enable @typescript-eslint/no-require-imports */

type Row = { t: number; s: number; d: Buffer } | { t: number; mark: number; text?: string }

const HEADER = captureHeader('rb3', 21070, new Date('2026-10-13T12:00:00Z'))

/** An RB3E datagram of `type` around `payload`. */
const rb3e = (type: number, payload: Buffer): Buffer =>
  Buffer.concat([Buffer.from('RB3E', 'latin1'), Buffer.from([1, type, payload.length, 0]), payload])

const datagram = (t: number, s = 0, bytes = [t & 0xff]): Row => ({ t, s, d: Buffer.from(bytes) })

const capture = (rows: Row[], header: object = HEADER): string =>
  [header, ...rows].map((row) => encodeRow(row)).join('\n') + '\n'

describe('capture file', () => {
  it('reads back what it writes, datagrams as bytes and markers as written', () => {
    const rows = [
      datagram(0, 0, [1, 2, 255]),
      { t: 12.5, mark: 1, text: 'strobe stuttered' },
      datagram(33.345, 1, [0]),
    ]
    const read = parseCapture(capture(rows))
    expect(read.header).toEqual(HEADER)
    expect(read.rows).toEqual(rows)
  })

  it('stores datagrams as base64 with no sender address', () => {
    const line = encodeRow(datagram(1.5, 2, [0x52, 0x42]))
    expect(JSON.parse(line)).toEqual({ t: 1.5, s: 2, d: 'UkI=' })
  })

  it('turns away a file without the capture header, or of another version', () => {
    expect(() => parseCapture('{"ms":0,"u":1}\n')).toThrow('Not a game capture')
    expect(() => parseCapture(capture([], { ...HEADER, version: 2 }))).toThrow('version 2')
    expect(() => parseCapture('')).toThrow('empty')
  })

  it('names the line that is neither a datagram nor a marker', () => {
    expect(() => parseCapture(capture([]) + '{"t":1}\n')).toThrow('Line 2')
    expect(() => parseCapture(capture([]) + 'nope\n')).toThrow('Line 2 is not JSON')
  })

  it('refuses a sender index that is negative, fractional or skips past the senders heard so far', () => {
    const line = (s: unknown): string => capture([datagram(0)]) + `{"t":1,"s":${s},"d":"AA=="}\n`
    expect(parseCapture(line(1)).rows).toHaveLength(2)
    expect(() => parseCapture(line(-1))).toThrow('Line 3')
    expect(() => parseCapture(line(0.5))).toThrow('Line 3')
    expect(() => parseCapture(line(2))).toThrow('Line 3')
    expect(() => parseCapture(line(1e9))).toThrow('Line 3')
  })

  it('refuses a row timed before the row above it, naming the line', () => {
    expect(
      parseCapture(capture([datagram(0), { t: 30, mark: 1 }, datagram(30)])).rows,
    ).toHaveLength(3)
    expect(() => parseCapture(capture([datagram(0), datagram(60), datagram(30)]))).toThrow('Line 4')
    expect(() => parseCapture(capture([datagram(0), { t: -1, mark: 1 }]))).toThrow('Line 3')
  })

  it('takes rb3 and yarg as sources only', () => {
    expect(checkSource('yarg')).toBe('yarg')
    expect(() => checkSource('rb4')).toThrow("not 'rb4'")
  })
})

describe('recording', () => {
  it('numbers senders in the order first heard and counts each', () => {
    const senders = createSenderMap()
    expect(senders.indexOf('10.0.0.5', 5000)).toBe(0)
    expect(senders.indexOf('10.0.0.6', 5000)).toBe(1)
    expect(senders.indexOf('10.0.0.5', 5000)).toBe(0)
    expect(senders.indexOf('10.0.0.5', 5001)).toBe(2)
    expect(senders.counts()).toEqual([2, 1, 1])
  })

  it('times rows from the first one, to the microsecond', () => {
    const clock = createRowClock()
    expect(clock.at(5000.1234567)).toBe(0)
    expect(clock.at(5033.4567891)).toBe(33.333)
  })

  it('keeps a marker note and drops an empty one', () => {
    expect(markRow(4, 2, '  flash late \n')).toEqual({ t: 4, mark: 2, text: 'flash late' })
    expect(markRow(4, 3, '   ')).toEqual({ t: 4, mark: 3 })
  })
})

describe('playback window', () => {
  const rows: Row[] = [
    datagram(0),
    datagram(30),
    { t: 45, mark: 1 },
    datagram(60),
    datagram(90),
    { t: 100, mark: 2 },
    datagram(120),
  ]

  it('plays every row by default and repeats one median interval after the last', () => {
    const window = selectWindow(rows, {})
    expect(window).toMatchObject({ startMs: 0, endMs: 120, periodMs: 150 })
    expect(window.rows).toHaveLength(rows.length)
  })

  it('runs from one marker to another, the period ending at the second', () => {
    const window = selectWindow(rows, { fromMark: 1, toMark: 2 })
    expect(window).toMatchObject({ startMs: 45, endMs: 100, periodMs: 55 })
    expect(window.rows.map((row: Row) => row.t)).toEqual([45, 60, 90, 100])
  })

  it('takes times in ms as well as markers', () => {
    expect(selectWindow(rows, { fromMs: 60 }).rows.map((row: Row) => row.t)).toEqual([
      60, 90, 100, 120,
    ])
  })

  it('turns away a window with nothing to send, ending before it starts, or naming a missing marker', () => {
    expect(() => selectWindow(rows, { fromMs: 121 })).toThrow('No datagrams')
    expect(() => selectWindow(rows, { fromMs: 60, toMs: 30 })).toThrow('before it starts')
    expect(() => selectWindow(rows, { fromMark: 9 })).toThrow('has markers 1, 2')
    expect(() => selectWindow([datagram(0)], { fromMark: 1 })).toThrow('has no markers')
    expect(() => selectWindow(rows, { fromMs: 0, fromMark: 1 })).toThrow('not both')
  })

  it('repeats a window only when it spans some time', () => {
    const instant = selectWindow([datagram(0), datagram(1000)], { fromMs: 1000 })

    expect(instant.periodMs).toBe(0)
    expect(() => checkPasses(instant, 1, 1)).not.toThrow()
    expect(() => checkPasses(instant, 2, 1)).toThrow('spans no time')
    expect(() => checkPasses(instant, Infinity, 1)).toThrow('spans no time')
    expect(() => checkPasses(selectWindow(rows, {}), Infinity, 1)).not.toThrow()
  })

  it('repeats a window only when a pass lasts at least 5 ms at the asked speed', () => {
    const window = selectWindow(rows, {})

    expect(() => checkPasses({ periodMs: 1 }, Infinity, 1)).toThrow('under 5 ms')
    expect(() => checkPasses(window, Infinity, 1000)).toThrow('under 5 ms')
    expect(() => checkPasses(window, Infinity, 30)).not.toThrow()
    expect(() => checkPasses({ periodMs: 1 }, 1, 1)).not.toThrow()
  })

  it('refuses a speed of 0 or below', () => {
    expect(() => checkPasses({ periodMs: 150 }, 1, 0)).toThrow('above 0')
    expect(() => checkPasses({ periodMs: 150 }, 1, -2)).toThrow('above 0')
  })

  it('sends each row at its offset into the window, scaled by speed', () => {
    const plan = schedule([datagram(45), datagram(60), datagram(100)], 45, 0.5)
    expect(plan.map((step: { atMs: number }) => step.atMs)).toEqual([0, 30, 110])
    expect(() => schedule([], 0, 0)).toThrow('above 0')
  })
})

describe('lateness', () => {
  it('reports the median, 95th percentile and worst send', () => {
    const lateness = Array.from({ length: 100 }, (_, i) => i / 10)
    expect(latenessStats(lateness)).toEqual({ count: 100, p50: 5, p95: 9.5, max: 9.9 })
    expect(latenessStats([])).toEqual({ count: 0, p50: 0, p95: 0, max: 0 })
  })
})

describe('scrubbing', () => {
  it('zeroes RB3E song, artist, venue and mod text, keeping the length', () => {
    for (const type of [2, 3, 4, 8, 10]) {
      const original = rb3e(type, Buffer.from('Some Song\0'))
      const scrubbed = scrubDatagram('rb3', original)
      expect(scrubbed).toHaveLength(original.length)
      expect(scrubbed.subarray(0, 8)).toEqual(original.subarray(0, 8))
      expect([...scrubbed.subarray(8)].every((byte) => byte === 0)).toBe(true)
      expect(original.toString('latin1')).toContain('Some Song')
    }
  })

  it('keeps StageKit, state, screen names and anything that is not RB3E', () => {
    const kept = [
      rb3e(6, Buffer.from([0, 5])),
      rb3e(1, Buffer.from([1])),
      rb3e(9, Buffer.from('song_screen\0')),
    ]
    for (const original of kept) {
      expect(scrubDatagram('rb3', original)).toEqual(original)
    }
    expect(
      scrubDatagram('rb3', Buffer.from('XXXX\0\x02\x03\0abc', 'latin1')).toString('latin1'),
    ).toContain('abc')
    expect(scrubDatagram('yarg', rb3e(2, Buffer.from('Song\0')))).toEqual(
      rb3e(2, Buffer.from('Song\0')),
    )
  })
})

describe('capture stats', () => {
  it('counts datagrams, markers, bytes and each sender', () => {
    const rows = [
      datagram(0, 0, [1, 2]),
      { t: 5, mark: 1 },
      datagram(500, 1, [3]),
      datagram(1000, 0, [4]),
    ]
    expect(captureStats(rows)).toEqual({
      datagrams: 3,
      marks: 1,
      bytes: 4,
      durationMs: 1000,
      perSecond: 3,
      senders: [2, 1],
    })
  })
})

describe('playback command', () => {
  /** Windows cannot signal a process group, so the Ctrl-C case runs elsewhere only. */
  const itWithProcessGroups = process.platform === 'win32' ? it.skip : it

  const dirs: string[] = []
  const sockets: Socket[] = []

  afterEach(async () => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
    await Promise.all(
      sockets.splice(0).map((socket) => new Promise<void>((done) => socket.close(() => done()))),
    )
  })

  /**
   * Plays `file` to a socket of its own, returning the exit code, stderr, the datagrams heard and
   * when each arrived.
   */
  const playTo = async (
    file: string,
    args: string[],
  ): Promise<{ code: number | null; stderr: string; received: number; arrivedMs: number[] }> => {
    const receiver = createSocket('udp4')
    sockets.push(receiver)
    let received = 0
    const arrivedMs: number[] = []
    receiver.on('message', () => {
      received++
      arrivedMs.push(performance.now())
    })
    await new Promise<void>((done) => receiver.bind(0, '127.0.0.1', () => done()))
    const port = receiver.address().port

    const script = join(__dirname, '../../../../tools/game-capture.mjs')
    const child = spawn(
      process.execPath,
      [script, '--play', file, '--host', '127.0.0.1', '--port', String(port), ...args],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    )
    let stderr = ''
    child.stderr.on('data', (chunk) => (stderr += chunk))
    const watchdog = setTimeout(() => child.kill('SIGKILL'), 10_000)
    const code = await new Promise<number | null>((done) => child.on('exit', (exit) => done(exit)))
    clearTimeout(watchdog)
    return { code, stderr, received, arrivedMs }
  }

  /**
   * Plays `file` in a process group of its own and presses Ctrl-C on the group after `pressAfterMs`,
   * unless the run has ended by then. Returns how it ended and the datagrams heard.
   */
  const playUntilCtrlC = async (
    file: string,
    args: string[],
    pressAfterMs: number,
  ): Promise<{
    exit: { code: number | null; signal: string | null }
    stderr: string
    received: number
  }> => {
    const receiver = createSocket('udp4')
    sockets.push(receiver)
    let received = 0
    receiver.on('message', () => received++)
    await new Promise<void>((done) => receiver.bind(0, '127.0.0.1', () => done()))
    const port = receiver.address().port

    const script = join(__dirname, '../../../../tools/game-capture.mjs')
    const child = spawn(
      process.execPath,
      [script, '--play', file, '--host', '127.0.0.1', '--port', String(port), ...args],
      { stdio: ['ignore', 'ignore', 'pipe'], detached: true },
    )
    const group = child.pid ?? 0
    let stderr = ''
    child.stderr.on('data', (chunk) => (stderr += chunk))
    let ended = false
    const exited = new Promise<{ code: number | null; signal: string | null }>((done) =>
      child.on('exit', (code, signal) => {
        ended = true
        done({ code, signal })
      }),
    )
    await new Promise((done) => setTimeout(done, pressAfterMs))
    if (!ended) process.kill(-group, 'SIGINT')
    const watchdog = setTimeout(() => {
      if (!ended) process.kill(-group, 'SIGKILL')
    }, 3000)
    const exit = await exited
    clearTimeout(watchdog)
    return { exit, stderr, received }
  }

  it('refuses to loop a 1 ms window with exit 2, sending nothing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'game-capture-'))
    dirs.push(dir)
    const file = join(dir, 'two.ndjson')
    writeFileSync(file, capture([datagram(0), datagram(1000)]))

    const { code, stderr, received } = await playTo(file, [
      '--from',
      '1000',
      '--to',
      '1001',
      '--loop',
      '--lead-in',
      '0',
    ])

    expect(code).toBe(2)
    expect(stderr).toContain('under 5 ms')
    expect(received).toBe(0)
  }, 15_000)

  it('refuses to loop at --speed 1000 with exit 2, sending nothing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'game-capture-'))
    dirs.push(dir)
    const file = join(dir, 'two.ndjson')
    writeFileSync(file, capture([datagram(0), datagram(1000)]))

    const { code, stderr, received } = await playTo(file, [
      '--loop',
      '--speed',
      '1000',
      '--lead-in',
      '0',
    ])

    expect(code).toBe(2)
    expect(stderr).toContain('under 5 ms')
    expect(received).toBe(0)
  }, 15_000)

  itWithProcessGroups(
    'sends and ends on Ctrl-C with exit 0 when a looped pass has no gap a timer can wait out',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'game-capture-'))
      dirs.push(dir)
      const file = join(dir, 'dense.ndjson')
      writeFileSync(file, capture([0, 1, 2, 3, 4, 5, 6].map((t) => datagram(t))))

      const run = await playUntilCtrlC(
        file,
        ['--loop', '--lead-in', '0', '--late-p95-ms', '1000'],
        1000,
      )

      expect(run.exit).toEqual({ code: 0, signal: null })
      expect(run.received).toBeGreaterThan(0)
    },
    15_000,
  )

  it('sends rows 1 ms apart each at its own time', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'game-capture-'))
    dirs.push(dir)
    const file = join(dir, 'dense.ndjson')
    writeFileSync(file, capture(Array.from({ length: 60 }, (_, t) => datagram(t))))

    const { code, stderr, arrivedMs } = await playTo(file, [
      '--lead-in',
      '100',
      '--late-p95-ms',
      '1000',
    ])

    expect(stderr).not.toContain('did not hold')
    expect(code).toBe(0)
    expect(arrivedMs).toHaveLength(60)
    expect(arrivedMs[59] - arrivedMs[0]).toBeGreaterThan(50)
  }, 15_000)

  it('exits 1 when the sends cannot keep up with the recorded timing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'game-capture-'))
    dirs.push(dir)
    const file = join(dir, 'packed.ndjson')
    writeFileSync(file, capture(Array.from({ length: 2000 }, (_, t) => datagram(t))))

    const { code, stderr } = await playTo(file, ['--speed', '10000', '--lead-in', '100'])

    expect(stderr).toContain('did not hold the recorded timing')
    expect(code).toBe(1)
  }, 15_000)

  it('refuses a capture with a fractional sender index with exit 2, sending nothing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'game-capture-'))
    dirs.push(dir)
    const file = join(dir, 'bad.ndjson')
    writeFileSync(file, capture([datagram(0)]) + '{"t":10,"s":0.5,"d":"AA=="}\n')

    const { code, stderr, received } = await playTo(file, ['--lead-in', '0'])

    expect(code).toBe(2)
    expect(stderr).toContain('Line 3')
    expect(received).toBe(0)
  }, 15_000)

  it('refuses to loop a window that spans no time with exit 2, sending nothing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'game-capture-'))
    dirs.push(dir)
    const file = join(dir, 'one.ndjson')
    writeFileSync(file, capture([datagram(0), datagram(1000)]))

    const { code, stderr, received } = await playTo(file, [
      '--from',
      '1000',
      '--loop',
      '--lead-in',
      '0',
    ])

    expect(code).toBe(2)
    expect(stderr).toContain('spans no time')
    expect(received).toBe(0)
  }, 15_000)
})

describe('recording command', () => {
  const dirs: string[] = []

  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  /** Loaded before the tool, so its sockets live in memory and bind no port. */
  const FAKE_DGRAM = `
    import { syncBuiltinESMExports } from 'node:module'
    import { EventEmitter } from 'node:events'
    import dgram from 'node:dgram'
    dgram.createSocket = () => {
      const socket = new EventEmitter()
      socket.bind = (_port, done) => { setImmediate(() => done && done()); return socket }
      socket.close = (done) => process.nextTick(() => { socket.emit('close'); done && done() })
      return socket
    }
    syncBuiltinESMExports()
  `

  const runRecording = async (out: string): Promise<{ code: number | null; stderr: string }> => {
    const script = join(__dirname, '../../../../tools/game-capture.mjs')
    const child = spawn(
      process.execPath,
      [
        '--import',
        `data:text/javascript,${encodeURIComponent(FAKE_DGRAM)}`,
        script,
        '--source',
        'rb3',
        '--out',
        out,
        '--duration',
        '50',
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    )
    let stderr = ''
    child.stderr.on('data', (chunk) => (stderr += chunk))
    const watchdog = setTimeout(() => child.kill('SIGKILL'), 10_000)
    const code = await new Promise<number | null>((done) => child.on('exit', (exit) => done(exit)))
    clearTimeout(watchdog)
    return { code, stderr }
  }

  it('writes the recording and exits 0', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'game-capture-'))
    dirs.push(dir)
    const out = join(dir, 'song.ndjson')

    const { code, stderr } = await runRecording(out)

    expect(code).toBe(0)
    expect(stderr).toContain('Recorded 0 datagrams')
    expect(parseCapture(readFileSync(out, 'utf8')).header.source).toBe('rb3')
  }, 15_000)

  it('exits 2 naming the file when the recording cannot be written', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'game-capture-'))
    dirs.push(dir)
    const out = join(dir, 'missing', 'song.ndjson')

    const { code, stderr } = await runRecording(out)

    expect(code).toBe(2)
    expect(stderr).toContain(`Could not write ${out}`)
  }, 15_000)
})
