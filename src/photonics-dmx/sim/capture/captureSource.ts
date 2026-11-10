import { gunzipSync } from 'zlib'
import type { CaptureRow } from './captureTimeline'
import type { CaptureWindow } from './captureReplay'

/** The parts of tools/gameCaptureCore.cjs a capture run reads its file and window with. */
interface GameCaptureCore {
  parseCapture(text: string): {
    header: { source: 'rb3' | 'yarg'; recordedAt: string; note?: string }
    rows: CaptureRow[]
  }
  selectWindow(
    rows: CaptureRow[],
    window: { fromMs?: number; toMs?: number; fromMark?: number; toMark?: number },
  ): { startMs: number; endMs: number; rows: CaptureRow[] }
}

// eslint-disable-next-line @typescript-eslint/no-require-imports -- the capture format lives in a CommonJS tool module
const gameCaptureCore: GameCaptureCore = require('../../../../tools/gameCaptureCore.cjs')

/** The scenario flags a capture's own datagrams stand in for. */
const REPLACED_FLAGS = ['cue', 'bpm', 'venue', 'scenario', 'duration', 'frame-rate', 'level']

/** The flags that pick a capture window. */
const WINDOW_FLAGS = ['from', 'to', 'from-mark', 'to-mark'] as const

function windowNumber(flags: Record<string, string>, flag: string): number | undefined {
  const value = flags[flag]
  if (value === undefined) return undefined
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`--${flag} must be a number of 0 or more, not '${value}'`)
  }
  return parsed
}

/**
 * Throws for a flag that does not go with how the run is driven: a scenario flag beside
 * --capture, a domain other than yarg, or a window flag without --capture.
 */
export function checkCaptureFlags(flags: Record<string, string>, bools: Set<string>): void {
  const has = (flag: string): boolean => flags[flag] !== undefined || bools.has(flag)
  if (!has('capture')) {
    const windowFlag = WINDOW_FLAGS.find(has)
    if (windowFlag)
      throw new Error(`--${windowFlag} picks part of a capture, so it needs --capture`)
    return
  }
  if (flags.capture === undefined) throw new Error('--capture needs a capture file')
  const replaced = REPLACED_FLAGS.filter(has)
  if (replaced.length > 0) {
    throw new Error(
      `--capture plays the capture's own cues, tempo and venue, so it does not take ${replaced.map((flag) => `--${flag}`).join(', ')}`,
    )
  }
  const domain = flags.domain ?? 'yarg'
  if (domain !== 'yarg') {
    throw new Error(`--capture replays YARG captures only, so it does not take --domain ${domain}`)
  }
}

/**
 * The window of a game capture a run replays, read as game-capture reads a capture: gzipped or
 * not, parsed by gameCaptureCore's parseCapture and cut by its selectWindow from the window flags.
 * An RB3 capture is refused.
 */
export function readCaptureWindow(
  file: string,
  contents: Buffer,
  flags: Record<string, string>,
): CaptureWindow {
  const gzipped = contents.length >= 2 && contents[0] === 0x1f && contents[1] === 0x8b
  const { header, rows } = gameCaptureCore.parseCapture(
    (gzipped ? gunzipSync(contents) : contents).toString('utf8'),
  )
  if (header.source !== 'yarg') {
    throw new Error(
      `The capture is from ${header.source}, and --capture replays YARG captures only`,
    )
  }
  const fromMark = windowNumber(flags, 'from-mark')
  const toMark = windowNumber(flags, 'to-mark')
  const window = gameCaptureCore.selectWindow(rows, {
    fromMs: windowNumber(flags, 'from'),
    toMs: windowNumber(flags, 'to'),
    fromMark,
    toMark,
  })
  return {
    file,
    recordedAt: header.recordedAt,
    ...(header.note === undefined ? {} : { note: header.note }),
    startMs: window.startMs,
    endMs: window.endMs,
    ...(fromMark === undefined ? {} : { fromMark }),
    ...(toMark === undefined ? {} : { toMark }),
    rows: window.rows,
  }
}
