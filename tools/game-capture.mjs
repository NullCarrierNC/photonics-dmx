/**
 * Records the datagrams RB3Enhanced or YARG sends, and plays a recording back to Photonics over
 * the network on the recorded timing, so a run of real game input can be repeated.
 *
 *   npm run game:capture -- --source rb3 --out rb3-song.ndjson
 *   npm run game:capture -- --play rb3-song.ndjson
 *   npm run game:capture -- --play rb3-song.ndjson --from-mark 2 --to-mark 3 --loop
 *   npm run game:capture -- --summary rb3-song.ndjson
 *   npm run game:capture -- --scrub-file rb3-song.ndjson --out rb3-song-scrubbed.ndjson
 *
 * Recording binds the game's port, which Photonics holds while that game's listener is on. Turn
 * RB3 or YARG off in Photonics, or close it, while recording. Press Enter while recording to drop a
 * numbered marker at that moment, with any text typed before it as the marker's note.
 *
 * Flags:
 *   --source rb3|yarg     record from this game (port 21070 or 36107)
 *   --out <file>          where the recording goes. A name ending .gz is gzipped
 *   --port <n>            record on, or play to, this port in place of the game's own
 *   --note <text>         a note kept in the recording's header
 *   --duration <ms>       stop recording after this long
 *   --until-idle <ms>     stop recording once no datagram has arrived for this long
 *   --scrub               blank the song, artist, venue and mod text in what is recorded
 *   --play <file>         send a recording's datagrams on their recorded timing
 *   --host <address>      where --play sends (default 127.0.0.1)
 *   --from <ms>, --to <ms>             play only this part of the recording
 *   --from-mark <n>, --to-mark <n>     play from or to a marker
 *   --speed <x>           play at this multiple of the recorded rate (default 1)
 *   --repeat <n>          play the part this many times (default 1)
 *   --loop                play the part until Ctrl-C
 *   --lead-in <ms>        wait this long after binding before the first send (default 500)
 *   --late-p95-ms <ms>    the p95 send lateness a playback may show and still hold the timing (default 2)
 *   --summary <file>      list what a recording holds, decoded with the app's own parsers
 *   --all                 with --summary, also list LED, score, beat and duplicate rows
 *   --scrub-file <file>   with --out, write a copy of a recording with its text blanked
 *
 * Exits 1 when playback could not hold the recorded timing. Exits 2 on any other failure: a usage
 * error, a window that cannot repeat, a recording that cannot be read, parsed or written, or a
 * socket error.
 */
import { createSocket } from 'node:dgram'
import { createWriteStream, readFileSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { performance } from 'node:perf_hooks'
import { createInterface } from 'node:readline'
import { createGzip, gunzipSync, gzipSync } from 'node:zlib'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const {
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
} = require('./gameCaptureCore.cjs')

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

/** A p95 send lateness over this means the playback did not hold the recorded timing. */
const LATE_P95_DEFAULT_MS = 2
/** How far ahead of a send the timer hands over to a spin. */
const SPIN_MS = 2
const STATUS_EVERY_MS = 5000

const BOOLS = new Set(['loop', 'all', 'scrub'])

/** @param {string[]} argv */
function parseArgs(argv) {
  /** @type {Record<string, string>} */
  const flags = {}
  const bools = new Set()
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (!arg.startsWith('--')) {
      throw new Error(`Unexpected argument '${arg}'`)
    }
    const name = arg.slice(2)
    const next = argv[i + 1]
    if (BOOLS.has(name) || next === undefined || next.startsWith('--')) {
      bools.add(name)
    } else {
      flags[name] = next
      i++
    }
  }
  return { flags, bools }
}

/** @param {string | undefined} value @param {number | undefined} fallback */
function num(value, fallback) {
  if (value === undefined) {
    return fallback
  }
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`Expected a non-negative number but got '${value}'`)
  }
  return parsed
}

/** @param {string | undefined} value @param {string} flag */
function portOf(value, fallback, flag = '--port') {
  const port = num(value, fallback)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`${flag} must be a port from 1 to 65535, not '${value}'`)
  }
  return port
}

/** @param {string} file */
function readCapture(file) {
  const raw = readFileSync(file)
  const gzipped = raw.length >= 2 && raw[0] === 0x1f && raw[1] === 0x8b
  return parseCapture((gzipped ? gunzipSync(raw) : raw).toString('utf8'))
}

/** @param {string} file @param {string} text */
function writeCapture(file, text) {
  writeFileSync(file, file.endsWith('.gz') ? gzipSync(text) : text)
}

/** @param {Error & { code?: string }} error @param {number} port */
function describeSocketError(error, port) {
  if (error.code === 'EADDRINUSE') {
    return `Port ${port} is in use. Turn that game off in Photonics, or close it, and try again`
  }
  return error.message
}

/** Records datagrams on the game's port until Ctrl-C, --duration or --until-idle. */
function record({ source, port, out, note, durationMs, idleMs, scrub }) {
  return new Promise((resolve, reject) => {
    const file = createWriteStream(out)
    // Watched from creation: a file that cannot open errors and closes before the socket does.
    const fileClosed = new Promise((done) => file.on('close', done))
    const sink = out.endsWith('.gz') ? createGzip() : null
    sink?.pipe(file)
    file.on('error', (error) => finish(new Error(`Could not write ${out}: ${error.message}`)))
    const stream = sink ?? file
    const write = (row) => stream.write(encodeRow(row) + '\n')
    write(captureHeader(source, port, new Date(), note))

    const senders = createSenderMap()
    const clock = createRowClock()
    const startedAt = performance.now()
    let datagrams = 0
    let marks = 0
    let lastDatagramAt = null
    const timers = []
    const socket = createSocket('udp4')
    const input = createInterface({ input: process.stdin })

    let finished = false
    const finish = (error) => {
      if (finished) return
      finished = true
      timers.forEach((timer) => clearInterval(timer))
      input.close()
      socket.close(() => {
        stream.end()
        void fileClosed.then(() =>
          error
            ? reject(error)
            : resolve({
                datagrams,
                marks,
                counts: senders.counts(),
                ms: performance.now() - startedAt,
              }),
        )
      })
    }
    // Stays installed while the recording is written. Under npm run a Ctrl-C arrives twice, once
    // from the terminal and once forwarded by npm, and the second must not kill the write.
    process.on('SIGINT', () => finish())

    socket.on('message', (message, remote) => {
      const now = performance.now()
      const d = scrub ? scrubDatagram(source, message) : message
      write({ t: clock.at(now), s: senders.indexOf(remote.address, remote.port), d })
      datagrams++
      lastDatagramAt = now
    })
    socket.on('error', (error) => finish(new Error(describeSocketError(error, port))))
    input.on('line', (line) => {
      marks++
      write(markRow(clock.at(performance.now()), marks, line))
      console.error(`Marker ${marks} at ${datagrams} datagrams`)
    })

    socket.bind(port, () => {
      const stop = [durationMs && `${durationMs} ms`, idleMs && `${idleMs} ms idle`, 'Ctrl-C']
      console.error(
        `Recording ${source} on port ${port} to ${out}, stopping at ${stop.filter(Boolean).join(' or ')}`,
      )
      if (process.stdin.isTTY) console.error('Press Enter to drop a marker, with an optional note')
    })
    if (durationMs !== undefined) {
      timers.push(setInterval(() => performance.now() - startedAt >= durationMs && finish(), 20))
    }
    if (idleMs !== undefined) {
      timers.push(
        setInterval(
          () => lastDatagramAt !== null && performance.now() - lastDatagramAt >= idleMs && finish(),
          20,
        ),
      )
    }
    let reported = 0
    timers.push(
      setInterval(() => {
        console.error(
          `  ${datagrams} datagrams, ${((datagrams - reported) * 1000) / STATUS_EVERY_MS} per second`,
        )
        reported = datagrams
      }, STATUS_EVERY_MS),
    )
  })
}

/** Waits for performance.now() times, sleeping until close then spinning. Ctrl-C ends a wait. */
function createWaiter() {
  let stopped = false
  /** @type {(() => void) | null} */
  let wake = null
  return {
    stopped: () => stopped,
    stop() {
      stopped = true
      wake?.()
    },
    /** @param {number} target @returns {Promise<void>} */
    until(target) {
      return new Promise((resolve) => {
        const spin = () => {
          wake = null
          while (!stopped && performance.now() < target) {
            // Spins the last SPIN_MS, which a timer cannot hit.
          }
          resolve()
        }
        const ahead = target - performance.now() - SPIN_MS
        if (ahead <= 0) {
          spin()
          return
        }
        const timer = setTimeout(spin, ahead)
        wake = () => {
          clearTimeout(timer)
          wake = null
          resolve()
        }
      })
    },
  }
}

/** @param {import('node:dgram').Socket[]} sockets */
function closeSockets(sockets) {
  return Promise.all(sockets.map((socket) => new Promise((resolve) => socket.close(resolve))))
}

/**
 * One bound socket per sender. A bind that fails closes the sockets already bound.
 * @param {number} senders @returns {Promise<import('node:dgram').Socket[]>}
 */
async function openSenders(senders) {
  const sockets = []
  try {
    for (let i = 0; i < Math.max(1, senders); i++) {
      const socket = createSocket('udp4')
      await new Promise((resolve, reject) => {
        socket.once('error', (error) => {
          socket.close()
          reject(error)
        })
        socket.bind(0, () => {
          socket.removeAllListeners('error')
          socket.on('error', (error) => console.error(`Send failed: ${error.message}`))
          socket.setBroadcast(true)
          resolve()
        })
      })
      sockets.push(socket)
    }
  } catch (error) {
    await closeSockets(sockets)
    throw error
  }
  return sockets
}

/**
 * Sends one datagram and resolves with how late after `target` the socket sent it, once the event
 * loop has had a turn, so each datagram goes out at its own time and Ctrl-C reaches every wait.
 * @param {import('node:dgram').Socket} socket @param {Buffer} datagram @param {number} port
 * @param {string} host @param {number} target @returns {Promise<number>}
 */
function sendAt(socket, datagram, port, host, target) {
  return new Promise((resolve) => {
    socket.send(datagram, port, host, (error) => {
      if (error) console.error(`Send failed: ${error.message}`)
      setImmediate(resolve, performance.now() - target)
    })
  })
}

/** Sends the window's datagrams on their recorded timing, pass after pass. */
async function play({ header, rows, host, port, window, speed, passes, leadInMs, lateP95Ms }) {
  const picked = selectWindow(rows, window)
  checkPasses(picked, passes, speed)
  const plan = schedule(picked.rows, picked.startMs, speed)
  const sockets = await openSenders(captureStats(rows).senders.length)
  const waiter = createWaiter()
  process.on('SIGINT', () => waiter.stop())

  const passText = passes === Infinity ? 'until Ctrl-C' : passes === 1 ? 'once' : `${passes} times`
  const span = `${(picked.startMs / 1000).toFixed(3)} s to ${(picked.endMs / 1000).toFixed(3)} s`
  console.error(`Playing ${header.source} ${span} to ${host}:${port} at ${speed}x, ${passText}`)

  const lateness = []
  let sent = 0
  let anchor = performance.now() + leadInMs
  try {
    for (let pass = 0; pass < passes && !waiter.stopped(); pass++) {
      for (const { atMs, row } of plan) {
        const target = anchor + atMs
        await waiter.until(target)
        if (waiter.stopped()) break
        if ('mark' in row) {
          console.error(`  mark ${row.mark}${row.text === undefined ? '' : `: ${row.text}`}`)
          continue
        }
        lateness.push(await sendAt(sockets[row.s], row.d, port, host, target))
        sent++
      }
      anchor += picked.periodMs / speed
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  } finally {
    await closeSockets(sockets)
  }

  const stats = latenessStats(lateness)
  console.error(
    `Sent ${sent} datagrams. Late by p50 ${stats.p50} ms, p95 ${stats.p95} ms, max ${stats.max} ms`,
  )
  if (stats.p95 > lateP95Ms) {
    console.error(
      `p95 lateness is over ${lateP95Ms} ms, so this run did not hold the recorded timing`,
    )
    process.exitCode = 1
  }
}

/** Prints what a capture holds, decoded with the app's own parsers. */
function summarize(file, all) {
  const { header, rows } = readCapture(file)
  require('ts-node').register({ project: join(root, 'tsconfig.sim.json'), transpileOnly: true })
  const { captureTimeline } = require('../src/photonics-dmx/sim/capture/captureTimeline')
  const stats = captureStats(rows)
  const timeline = captureTimeline(header.source, rows, { all })
  console.log(
    `${header.source} capture recorded ${header.recordedAt}${header.note ? `: ${header.note}` : ''}`,
  )
  console.log(
    `${stats.datagrams} datagrams over ${(stats.durationMs / 1000).toFixed(1)} s, ${stats.perSecond} per second, ${stats.marks} markers`,
  )
  if (stats.senders.length > 1) {
    console.log(`Senders: ${stats.senders.map((count, s) => `s${s} ${count}`).join(', ')}`)
  }
  timeline.stats.forEach((line) => console.log(line))
  console.log('')
  timeline.lines.forEach((line) => console.log(line))
}

async function main() {
  const { flags, bools } = parseArgs(process.argv.slice(2))

  if (flags.summary !== undefined) {
    summarize(flags.summary, bools.has('all'))
    return
  }

  if (flags['scrub-file'] !== undefined) {
    if (flags.out === undefined) throw new Error('--scrub-file needs --out')
    const { header, rows } = readCapture(flags['scrub-file'])
    const scrubbed = rows.map((row) =>
      'd' in row ? { ...row, d: scrubDatagram(header.source, row.d) } : row,
    )
    writeCapture(flags.out, [header, ...scrubbed].map(encodeRow).join('\n') + '\n')
    console.error(`Wrote ${flags.out}`)
    return
  }

  if (flags.play !== undefined) {
    const { header, rows } = readCapture(flags.play)
    if (bools.has('loop') && flags.repeat !== undefined)
      throw new Error('Give --loop or --repeat, not both')
    const passes = bools.has('loop') ? Infinity : num(flags.repeat, 1)
    if (!Number.isInteger(passes) && passes !== Infinity)
      throw new Error('--repeat must be a whole number')
    await play({
      header,
      rows,
      host: flags.host ?? '127.0.0.1',
      port: portOf(flags.port, SOURCES[header.source].port),
      window: {
        fromMs: num(flags.from, undefined),
        toMs: num(flags.to, undefined),
        fromMark: num(flags['from-mark'], undefined),
        toMark: num(flags['to-mark'], undefined),
      },
      speed: num(flags.speed, 1),
      passes,
      leadInMs: num(flags['lead-in'], 500),
      lateP95Ms: num(flags['late-p95-ms'], LATE_P95_DEFAULT_MS),
    })
    return
  }

  if (flags.source === undefined) {
    throw new Error(
      'Give --source rb3|yarg to record, or --play, --summary or --scrub-file with a file',
    )
  }
  const source = checkSource(flags.source)
  if (flags.out === undefined) throw new Error('Recording needs --out <file>')
  const port = portOf(flags.port, SOURCES[source].port)
  const run = await record({
    source,
    port,
    out: flags.out,
    note: flags.note,
    durationMs: num(flags.duration, undefined),
    idleMs: num(flags['until-idle'], undefined),
    scrub: bools.has('scrub'),
  })
  console.error(
    `Recorded ${run.datagrams} datagrams and ${run.marks} markers in ${(run.ms / 1000).toFixed(1)} s`,
  )
  if (run.counts.length > 1) {
    console.error(`  from ${run.counts.length} senders: ${run.counts.join(', ')} datagrams`)
  }
  if (run.datagrams === 0) {
    console.error(`No datagrams arrived. Check the game sends to this machine on port ${port}`)
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 2
})
