import { afterEach, describe, expect, it } from '@jest/globals'
import { spawn } from 'node:child_process'
import { createSocket } from 'node:dgram'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/* eslint-disable @typescript-eslint/no-require-imports */
const {
  universeOf,
  recordingRows,
  rebaseRows,
  evaluate,
  alignWireRows,
  rateLines,
  evaluateWire,
} = require('../../../../tools/wireCheckCore.cjs')
/* eslint-enable @typescript-eslint/no-require-imports */

/** Four sends: dark, channel 1 up, a repeat, then channel 1 left out and channel 2 up. */
const recording = () => ({
  universe: 2,
  sends: [
    { ms: 10, buffer: { 1: 0, 2: 0 } },
    { ms: 40, buffer: { 1: 255, 2: 0 } },
    { ms: 60, buffer: { 1: 255, 2: 0 } },
    { ms: 80, buffer: { 2: 9 } },
  ],
  endMs: 100,
  marks: { start: 30 },
})

describe('wire check core', () => {
  it('reads a buffer as a full universe with the channels it leaves out at 0', () => {
    const dmx = universeOf({ 1: 5, 512: 7, 513: 9, 0: 3 })
    expect(dmx).toHaveLength(512)
    expect([dmx[0], dmx[1], dmx[511]]).toEqual([5, 0, 7])
  })

  it('turns sends into change rows stamped with the universe, ending at the end marker', () => {
    expect(recordingRows(recording(), [1, 2])).toEqual([
      { ms: 10, u: 2, src: 'publisher', ch: {} },
      { ms: 40, u: 2, src: 'publisher', ch: { 1: 255 } },
      { ms: 80, u: 2, src: 'publisher', ch: { 1: 0, 2: 9 } },
      { ms: 100, end: true },
    ])
  })

  it('stamps a send with its own universe when it carries one', () => {
    const rows = recordingRows(
      {
        universe: 1,
        sends: [
          { ms: 0, universe: 1, buffer: { 1: 9 } },
          { ms: 0, universe: 2, buffer: { 1: 7 } },
        ],
        endMs: 10,
      },
      [1],
    )
    expect(rows.map((row: { u?: number }) => row.u)).toEqual([1, 2, undefined])
  })

  it('keeps a channel an Art-Net or USB frame leaves out at its last value', () => {
    for (const wireId of ['artnet', 'enttecpro', 'opendmx']) {
      const rows = recordingRows(
        {
          universe: 1,
          sends: [
            { ms: 0, wireId, buffer: { 2: 255 } },
            { ms: 10, wireId, buffer: { 5: 255 } },
          ],
          endMs: 20,
        },
        [2, 5],
      )
      expect(rows.slice(0, 2)).toEqual([
        { ms: 0, u: 1, src: 'publisher', ch: { 2: 255 } },
        { ms: 10, u: 1, src: 'publisher', ch: { 5: 255 } },
      ])
    }
  })

  it('reads a channel an sACN frame leaves out as 0', () => {
    const rows = recordingRows(
      {
        universe: 1,
        sends: [
          { ms: 0, wireId: 'sacn', buffer: { 2: 255 } },
          { ms: 10, wireId: 'sacn', buffer: { 5: 255 } },
        ],
        endMs: 20,
      },
      [2, 5],
    )
    expect(rows[1]).toEqual({ ms: 10, u: 1, src: 'publisher', ch: { 2: 0, 5: 255 } })
  })

  it('keeps each retaining sender its own universe', () => {
    const rows = recordingRows(
      {
        universe: 1,
        sends: [
          { ms: 0, wireId: 'artnet', universe: 1, buffer: { 2: 255 } },
          { ms: 0, wireId: 'opendmx', universe: 2, buffer: { 3: 9 } },
          { ms: 10, wireId: 'opendmx', universe: 2, buffer: { 4: 7 } },
          { ms: 10, wireId: 'artnet', universe: 1, buffer: { 4: 1 } },
        ],
        endMs: 20,
      },
      [2, 3, 4],
    )
    expect(rows.slice(0, 4)).toEqual([
      { ms: 0, u: 1, src: 'publisher', ch: { 2: 255 } },
      { ms: 0, u: 2, src: 'publisher', ch: { 3: 9 } },
      { ms: 10, u: 2, src: 'publisher', ch: { 4: 7 } },
      { ms: 10, u: 1, src: 'publisher', ch: { 4: 1 } },
    ])
  })

  it('holds each expectation block to its own universe', () => {
    const twoUniverses = {
      ...recording(),
      sends: [...recording().sends, { ms: 40, universe: 3, buffer: { 1: 0 } }],
    }
    const scenario = {
      channels: '1-2',
      t0: 'mark:start',
      expect: [
        { universe: 2, states: [{ ch: { 1: 255 }, atMs: 10 }] },
        { universe: 3, states: [{ never: { 1: 255 } }, { ch: { 1: 255 } }] },
      ],
    }
    expect(evaluate(scenario, twoUniverses).check).toEqual({
      ok: false,
      lines: [
        'PASS state 1: reached at 10 ms',
        'PASS state 1: never shown',
        'FAIL state 2: never reached {"1":255}',
      ],
    })
  })

  it('moves time zero to a mark, or as dmx-log does', () => {
    const rows = recordingRows(recording(), [1, 2])
    expect(rebaseRows(rows, 'mark:start', { start: 30 })[0].ms).toBe(-20)
    expect(rebaseRows(rows, undefined, {})[0].ms).toBe(-30)
    expect(rebaseRows(rows, 'first-packet', {})[0].ms).toBe(0)
    expect(() => rebaseRows(rows, 'mark:gone', {})).toThrow("t0 names mark 'gone'")
    expect(() => rebaseRows(rows, 'middle', {})).toThrow('t0 must be first-change')
  })

  it('holds the rows to the expectations on the channels asked for', () => {
    const scenario = {
      channels: '1-2',
      t0: 'mark:start',
      expect: { universe: 2, states: [{ ch: { 1: 255 }, atMs: 10, holdMs: 40 }] },
    }
    const { rows, check } = evaluate(scenario, recording())
    expect(rows).toHaveLength(4)
    expect(check).toEqual({ ok: true, lines: ['PASS state 1: reached at 10 ms'] })
  })

  it('fails a scenario that expects nothing, naming it', () => {
    const failed = {
      ok: false,
      lines: ["FAIL scenario 'quiet' has no expect block, so it checks nothing"],
    }
    expect(evaluate({ name: 'quiet', channels: '1' }, recording()).check).toEqual(failed)
    expect(evaluate({ name: 'quiet', expect: [] }, recording()).check).toEqual(failed)
  })

  it("puts wire rows on a mark's time zero through the first lit send", () => {
    const wireRows = [
      { ms: 0, u: 1, ch: { 1: 255 } },
      { ms: 42, u: 1, ch: { 1: 0 } },
    ]
    expect(
      alignWireRows(wireRows, recording(), 'mark:start').map((row: { ms: number }) => row.ms),
    ).toEqual([10, 52])
    expect(alignWireRows(wireRows, recording(), undefined)).toBe(wireRows)
    expect(() => alignWireRows(wireRows, recording(), 'mark:gone')).toThrow("names mark 'gone'")
  })

  it('checks each source rate against the range, or reports it alone', () => {
    const stats = { sources: [{ source: 's', perSecond: 42.04 }] }
    expect(rateLines(stats, { min: 38, max: 46 })).toEqual([
      'PASS rate: s sent 42.0 per second, expected 38-46',
    ])
    expect(rateLines(stats, { max: 30 })).toEqual([
      'FAIL rate: s sent 42.0 per second, expected 0-30',
    ])
    expect(rateLines(stats, undefined)).toEqual(['PASS rate: s sent 42.0 per second'])
    expect(rateLines({ sources: [] }, undefined)).toEqual(['FAIL rate: no packets arrived'])
  })

  it('holds wire rows to the expectations with the wider wire tolerance and the rate', () => {
    const scenario = {
      t0: 'mark:start',
      expect: { universe: 2, states: [{ ch: { 1: 255 }, atMs: 60 }] },
      wire: { rateHz: { min: 40 } },
    }
    const wireRows = [{ ms: 0, u: 0, ch: { 1: 255 } }]
    const stats = { sources: [{ source: 's', perSecond: 42 }] }
    const { check } = evaluateWire(scenario, recording(), wireRows, stats)
    expect(check).toEqual({
      ok: true,
      lines: [
        'PASS state 1: reached at 10 ms',
        'PASS rate: s sent 42.0 per second, expected 40-any',
      ],
    })
    const slow = evaluateWire(scenario, recording(), wireRows, {
      sources: [{ source: 's', perSecond: 21 }],
    })
    expect(slow.check.ok).toBe(false)
  })

  it('holds wire rows to the blocks for the universe the run forwarded', () => {
    const scenario = {
      expect: [
        { universe: 2, states: [{ ch: { 1: 255 } }] },
        { universe: 3, states: [{ ch: { 1: 99 } }] },
      ],
    }
    const wireRows = [{ ms: 0, u: 0, ch: { 1: 99 } }]
    const stats = { sources: [{ source: 's', perSecond: 42 }] }
    expect(evaluateWire(scenario, recording(), wireRows, stats, 3).check).toEqual({
      ok: true,
      lines: ['PASS state 1: reached at 0 ms', 'PASS rate: s sent 42.0 per second'],
    })
  })
})

describe('wire check command', () => {
  const dirs: string[] = []
  const groups: number[] = []

  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
    for (const pid of groups.splice(0)) stopGroup(pid)
  })

  /** Ends a run and anything it started. The group has usually exited already. */
  const stopGroup = (pid: number): void => {
    try {
      process.kill(process.platform === 'win32' ? pid : -pid, 'SIGKILL')
    } catch (error) {
      const hasCode = typeof error === 'object' && error !== null && 'code' in error
      if (!hasCode || error.code !== 'ESRCH') throw error
    }
  }

  const runWireCheck = async (
    args: string[],
    timeoutMs = 10_000,
  ): Promise<{ code: number | null; stdout: string; stderr: string }> => {
    const script = join(__dirname, '../../../../tools/wire-check.mjs')
    const child = spawn(process.execPath, [script, ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    })
    groups.push(child.pid!)
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => (stdout += chunk))
    child.stderr.on('data', (chunk) => (stderr += chunk))
    const watchdog = setTimeout(() => stopGroup(child.pid!), timeoutMs)
    const code = await new Promise<number | null>((done) => child.on('exit', (exit) => done(exit)))
    clearTimeout(watchdog)
    return { code, stdout, stderr }
  }

  const sparePort = async (): Promise<number> => {
    const socket = createSocket('udp4')
    await new Promise<void>((done) => socket.bind(0, '127.0.0.1', () => done()))
    const { port } = socket.address()
    await new Promise<void>((done) => socket.close(() => done()))
    return port
  }

  it('exits 1 naming a scenario file that is not JSON', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wire-check-'))
    dirs.push(dir)
    const file = join(dir, 'broken.json')
    writeFileSync(file, '{ "name": ')

    const { code, stdout } = await runWireCheck([file])

    expect(code).toBe(1)
    expect(stdout).toContain('## broken.json')
    expect(stdout).toContain('0 of 1 scenarios passed')
  }, 15_000)

  it('exits 1 for a scenario path that does not exist', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wire-check-'))
    dirs.push(dir)

    const { code, stdout } = await runWireCheck([join(dir, 'missing.json')])

    expect(code).toBe(1)
    expect(stdout).toContain('0 of 1 scenarios passed')
  }, 15_000)

  it('exits 1 for a transport scenario that fails after the logger starts', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wire-check-'))
    dirs.push(dir)
    const file = join(dir, 'bad-senders.json')
    writeFileSync(file, JSON.stringify({ name: 'bad senders', senders: 5 }))
    const port = await sparePort()

    const { code, stdout } = await runWireCheck(
      [file, '--transport', 'sacn', '--port', String(port)],
      15_000,
    )

    expect(stdout).toContain('0 of 1 scenarios passed')
    expect(code).toBe(1)
  }, 30_000)

  it('exits 2 for a folder that holds no .json scenario', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wire-check-'))
    dirs.push(dir)
    const empty = join(dir, 'empty')
    mkdirSync(empty)
    writeFileSync(join(dir, 'A.JSON'), '{}')

    const emptyRun = await runWireCheck([empty])
    const upperCaseRun = await runWireCheck([dir])

    expect(emptyRun.code).toBe(2)
    expect(emptyRun.stderr).toContain(`No .json scenario files in ${empty}`)
    expect(upperCaseRun.code).toBe(2)
  }, 15_000)

  it('exits 2 on an unknown flag', async () => {
    const { code, stderr } = await runWireCheck(['--tabel', 'scenario.json'])

    expect(code).toBe(2)
    expect(stderr).toContain("Unknown flag '--tabel'")
  }, 15_000)
})
