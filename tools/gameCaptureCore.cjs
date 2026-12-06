/**
 * The game capture's rules: the capture file format, mapping senders to indexes, picking the part
 * of a capture to play, when each datagram goes out, how late the sends ran, and blanking the text
 * a datagram carries. game-capture.mjs owns the sockets, the files and the exit code.
 *
 * A capture is NDJSON. The first line is the header, `{ format, version, source, port,
 * recordedAt }`. Each later line is a datagram, `{ t, s, d }`, which arrived `t` ms after the first
 * row from sender `s` and holds the base64 bytes `d`, or a marker, `{ t, mark, text? }`. Senders
 * are numbered in the order they were first heard, so a capture holds no addresses.
 */

const FORMAT = 'photonics-game-capture'
const VERSION = 1

/** The UDP port each game sends to. */
const SOURCES = { rb3: { port: 21070 }, yarg: { port: 36107 } }

/** RB3E header: magic, version, type, payload size, platform, then the payload. */
const RB3E_HEADER = 8
const RB3E_MAGIC = Buffer.from('RB3E', 'latin1')
/** RB3E event types whose payload is free text naming the song, artist, venue or mod data. */
const RB3E_TEXT_TYPES = new Set([2, 3, 4, 8, 10])

/**
 * @typedef {{ format: string, version: number, source: 'rb3' | 'yarg', port: number, recordedAt: string, note?: string }} CaptureHeader
 * @typedef {{ t: number, s: number, d: Buffer }} DatagramRow
 * @typedef {{ t: number, mark: number, text?: string }} MarkRow
 * @typedef {DatagramRow | MarkRow} CaptureRow
 */

/**
 * @param {string} source
 * @returns {'rb3' | 'yarg'}
 */
function checkSource(source) {
  if (!Object.hasOwn(SOURCES, source)) {
    throw new Error(`--source must be rb3 or yarg, not '${source}'`)
  }
  return /** @type {'rb3' | 'yarg'} */ (source)
}

/**
 * @param {'rb3' | 'yarg'} source
 * @param {number} port
 * @param {Date} recordedAt
 * @param {string} [note]
 * @returns {CaptureHeader}
 */
function captureHeader(source, port, recordedAt, note) {
  const header = {
    format: FORMAT,
    version: VERSION,
    source,
    port,
    recordedAt: recordedAt.toISOString(),
  }
  return note === undefined ? header : { ...header, note }
}

/** Numbers senders in the order they are first heard. */
function createSenderMap() {
  /** @type {Map<string, number>} */
  const indexes = new Map()
  /** @type {number[]} */
  const counts = []
  return {
    /** @param {string} address @param {number} port @returns {number} */
    indexOf(address, port) {
      const key = `${address}:${port}`
      let index = indexes.get(key)
      if (index === undefined) {
        index = indexes.size
        indexes.set(key, index)
        counts.push(0)
      }
      counts[index]++
      return index
    },
    /** @returns {number[]} datagrams heard from each sender, by index */
    counts: () => [...counts],
  }
}

/** @param {number} ms */
const roundMicros = (ms) => Math.round(ms * 1000) / 1000

/**
 * Times rows from the first one written, so a capture starts at 0 however long the recorder sat
 * idle first.
 */
function createRowClock() {
  /** @type {number | null} */
  let t0 = null
  return {
    /** @param {number} nowMs @returns {number} */
    at(nowMs) {
      if (t0 === null) t0 = nowMs
      return roundMicros(nowMs - t0)
    },
  }
}

/** @param {CaptureHeader | DatagramRow | MarkRow} row @returns {string} one NDJSON line */
function encodeRow(row) {
  if ('d' in row) {
    return JSON.stringify({ t: row.t, s: row.s, d: row.d.toString('base64') })
  }
  return JSON.stringify(row)
}

/**
 * A marker typed at the recorder. A bare Enter gives no text.
 * @param {number} t @param {number} mark @param {string} line
 * @returns {MarkRow}
 */
function markRow(t, mark, line) {
  const text = line.trim()
  return text === '' ? { t, mark } : { t, mark, text }
}

/**
 * @param {string} text the capture file's contents
 * @returns {{ header: CaptureHeader, rows: CaptureRow[] }}
 */
function parseCapture(text) {
  const lines = text.split('\n').filter((line) => line.trim() !== '')
  if (lines.length === 0) {
    throw new Error('The capture is empty')
  }
  const header = JSON.parse(lines[0])
  if (header.format !== FORMAT) {
    throw new Error('Not a game capture: the first line has no photonics-game-capture header')
  }
  if (header.version !== VERSION) {
    throw new Error(`Capture version ${header.version} is not supported, only ${VERSION}`)
  }
  checkSource(header.source)
  /** @type {CaptureRow[]} */
  const rows = []
  let senders = 0
  let lastT = 0
  for (let i = 1; i < lines.length; i++) {
    let row
    try {
      row = JSON.parse(lines[i])
    } catch {
      throw new Error(`Line ${i + 1} is not JSON`)
    }
    if (typeof row.t !== 'number' || !Number.isFinite(row.t)) {
      throw new Error(`Line ${i + 1} has no time`)
    }
    // Rows are written as they happen, so each is timed at or after the row above it.
    if (row.t < lastT) {
      throw new Error(`Line ${i + 1} is timed at ${row.t} ms, before the row above it`)
    }
    lastT = row.t
    if (typeof row.d === 'string' && typeof row.s === 'number') {
      // Senders are numbered in the order first heard, so an index is one already seen or the next.
      if (!Number.isInteger(row.s) || row.s < 0 || row.s > senders) {
        throw new Error(
          `Line ${i + 1} names sender ${row.s}, which must be a whole number from 0 to ${senders}`,
        )
      }
      if (row.s === senders) senders++
      rows.push({ t: row.t, s: row.s, d: Buffer.from(row.d, 'base64') })
    } else if (typeof row.mark === 'number') {
      rows.push(
        row.text === undefined
          ? { t: row.t, mark: row.mark }
          : { t: row.t, mark: row.mark, text: String(row.text) },
      )
    } else {
      throw new Error(`Line ${i + 1} is neither a datagram nor a marker`)
    }
  }
  return { header, rows }
}

/**
 * @param {CaptureRow[]} rows
 * @param {number} mark
 * @returns {number} the marker's time
 */
function markTime(rows, mark) {
  const row = rows.find((r) => 'mark' in r && r.mark === mark)
  if (row === undefined) {
    const marks = rows.filter((r) => 'mark' in r).map((r) => /** @type {MarkRow} */ (r).mark)
    throw new Error(
      marks.length === 0
        ? `Marker ${mark} is not in the capture, which has no markers`
        : `Marker ${mark} is not in the capture, which has markers ${marks.join(', ')}`,
    )
  }
  return row.t
}

/**
 * The part of a capture to play: from `fromMs` or a marker to `toMs` or a marker, inclusive.
 * `periodMs` is how long one pass takes, up to `toMs` when given, or one median datagram interval
 * past the last datagram, so a repeat follows on at the capture's own rate.
 * @param {CaptureRow[]} rows
 * @param {{ fromMs?: number, toMs?: number, fromMark?: number, toMark?: number }} window
 * @returns {{ startMs: number, endMs: number, periodMs: number, rows: CaptureRow[] }}
 */
function selectWindow(rows, window) {
  if (window.fromMs !== undefined && window.fromMark !== undefined) {
    throw new Error('Give --from or --from-mark, not both')
  }
  if (window.toMs !== undefined && window.toMark !== undefined) {
    throw new Error('Give --to or --to-mark, not both')
  }
  const startMs =
    window.fromMark !== undefined ? markTime(rows, window.fromMark) : window.fromMs ?? 0
  const toMs = window.toMark !== undefined ? markTime(rows, window.toMark) : window.toMs
  if (toMs !== undefined && toMs <= startMs) {
    throw new Error(`The window ends at ${toMs} ms, before it starts at ${startMs} ms`)
  }
  const picked = rows.filter((row) => row.t >= startMs && (toMs === undefined || row.t <= toMs))
  const times = picked.filter((row) => 'd' in row).map((row) => row.t)
  if (times.length === 0) {
    throw new Error('No datagrams fall inside the window')
  }
  const last = times[times.length - 1]
  const endMs = toMs ?? last
  const periodMs = toMs !== undefined ? toMs - startMs : last - startMs + medianInterval(times)
  return { startMs, endMs, periodMs, rows: picked }
}

/** The shortest pass, after speed, that playback repeats. */
const MIN_PASS_MS = 5

/**
 * Throws for a speed of 0 or below, and for more than one pass of a window whose pass lasts under
 * {@link MIN_PASS_MS} at that speed.
 * @param {{ periodMs: number }} window @param {number} passes Infinity for --loop
 * @param {number} speed 1 for the recorded rate
 */
function checkPasses(window, passes, speed) {
  if (!(speed > 0)) {
    throw new Error(`--speed must be above 0, not '${speed}'`)
  }
  if (passes <= 1) return
  if (window.periodMs === 0) {
    throw new Error(
      'The window spans no time, so it cannot repeat. Give --to, or start it before its first datagram',
    )
  }
  const passMs = window.periodMs / speed
  if (passMs < MIN_PASS_MS) {
    throw new Error(
      `A pass lasts ${passMs} ms at ${speed}x, under ${MIN_PASS_MS} ms, so it cannot repeat. Widen the window or lower --speed`,
    )
  }
}

/** @param {number[]} times ascending @returns {number} 0 for fewer than two */
function medianInterval(times) {
  const gaps = []
  for (let i = 1; i < times.length; i++) gaps.push(times[i] - times[i - 1])
  if (gaps.length === 0) return 0
  gaps.sort((a, b) => a - b)
  return gaps[Math.floor(gaps.length / 2)]
}

/**
 * When each row of a window goes out, in ms from the start of its pass.
 * @param {CaptureRow[]} rows the window's rows
 * @param {number} startMs the window's start
 * @param {number} speed 1 for the recorded rate
 * @returns {{ atMs: number, row: CaptureRow }[]}
 */
function schedule(rows, startMs, speed) {
  if (!(speed > 0)) {
    throw new Error(`--speed must be above 0, not '${speed}'`)
  }
  return rows.map((row) => ({ atMs: (row.t - startMs) / speed, row }))
}

/**
 * @param {number[]} latenessMs how late each send went out
 * @returns {{ count: number, p50: number, p95: number, max: number }}
 */
function latenessStats(latenessMs) {
  if (latenessMs.length === 0) {
    return { count: 0, p50: 0, p95: 0, max: 0 }
  }
  const sorted = [...latenessMs].sort((a, b) => a - b)
  const at = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]
  return {
    count: sorted.length,
    p50: roundMicros(at(0.5)),
    p95: roundMicros(at(0.95)),
    max: roundMicros(sorted[sorted.length - 1]),
  }
}

/**
 * A copy of the datagram with its song, artist, venue and mod text zeroed, keeping its length.
 * YARG datagrams hold no text and come back unchanged.
 * @param {'rb3' | 'yarg'} source
 * @param {Buffer} datagram
 * @returns {Buffer}
 */
function scrubDatagram(source, datagram) {
  const copy = Buffer.from(datagram)
  if (
    source !== 'rb3' ||
    copy.length < RB3E_HEADER ||
    !copy.subarray(0, RB3E_MAGIC.length).equals(RB3E_MAGIC) ||
    !RB3E_TEXT_TYPES.has(copy[5])
  ) {
    return copy
  }
  copy.fill(0, RB3E_HEADER, Math.min(copy.length, RB3E_HEADER + copy[6]))
  return copy
}

/**
 * @param {CaptureRow[]} rows
 * @returns {{ datagrams: number, marks: number, bytes: number, durationMs: number, perSecond: number, senders: number[] }}
 */
function captureStats(rows) {
  const datagrams = /** @type {DatagramRow[]} */ (rows.filter((row) => 'd' in row))
  const senders = []
  for (const row of datagrams) senders[row.s] = (senders[row.s] ?? 0) + 1
  const durationMs = datagrams.length < 2 ? 0 : datagrams[datagrams.length - 1].t - datagrams[0].t
  return {
    datagrams: datagrams.length,
    marks: rows.length - datagrams.length,
    bytes: datagrams.reduce((sum, row) => sum + row.d.length, 0),
    durationMs: roundMicros(durationMs),
    perSecond: durationMs === 0 ? 0 : Math.round((datagrams.length / durationMs) * 10000) / 10,
    senders: Array.from(senders, (count) => count ?? 0),
  }
}

module.exports = {
  SOURCES,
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
}
