import type { CueData, StrobeState } from '../../cues/types/cueTypes'
import {
  decodeBandInfo,
  describeRejectReason,
  parseRb3ePacketHeader,
  parseStageKitData,
  readNullTerminatedString,
  type StageKitPersistentState,
} from '../../listeners/RB3/rb3ePacketParser'
import { Rb3ePacketType, Rb3RightChannel } from '../../listeners/RB3/rb3eTypes'
import { DuplicateDatagramFilter } from '../../listeners/YARG/yargFrameDispatch'
import { parseYargPacket } from '../../listeners/YARG/yargPacketParser'
import { MIN_SUPPORTED_DATAGRAM_VERSION } from '../../listeners/YARG/yargTypes'

/** A row of a game capture, as gameCaptureCore.cjs reads it. */
export type CaptureRow =
  | { t: number; s: number; d: Buffer }
  | { t: number; mark: number; text?: string }

export interface CaptureTimelineOptions {
  /** Also lists the frequent rows: RB3 LED banks and scores, YARG beats and duplicates. */
  all?: boolean
}

export interface CaptureTimeline {
  lines: string[]
  stats: string[]
}

/** A gap between datagrams longer than this is listed. */
const GAP_MS = 100
const GAPS_LISTED = 5

const STROBE_NAMES: Record<number, string> = {
  [Rb3RightChannel.StrobeSlow]: 'slow',
  [Rb3RightChannel.StrobeMedium]: 'medium',
  [Rb3RightChannel.StrobeFast]: 'fast',
  [Rb3RightChannel.StrobeFastest]: 'fastest',
}

const BANK_NAMES: Record<number, string> = {
  [Rb3RightChannel.RedLeds]: 'red',
  [Rb3RightChannel.GreenLeds]: 'green',
  [Rb3RightChannel.BlueLeds]: 'blue',
  [Rb3RightChannel.YellowLeds]: 'yellow',
}

const TEXT_EVENTS: Partial<Record<Rb3ePacketType, string>> = {
  [Rb3ePacketType.EVENT_ALIVE]: 'alive',
  [Rb3ePacketType.EVENT_SONG_NAME]: 'song',
  [Rb3ePacketType.EVENT_SONG_ARTIST]: 'artist',
  [Rb3ePacketType.EVENT_SONG_SHORTNAME]: 'short name',
  [Rb3ePacketType.EVENT_VENUE_NAME]: 'venue',
  [Rb3ePacketType.EVENT_SCREEN_NAME]: 'screen',
}

const TYPE_NAMES: Record<number, string> = {
  [Rb3ePacketType.EVENT_ALIVE]: 'alive',
  [Rb3ePacketType.EVENT_STATE]: 'state',
  [Rb3ePacketType.EVENT_SONG_NAME]: 'song name',
  [Rb3ePacketType.EVENT_SONG_ARTIST]: 'song artist',
  [Rb3ePacketType.EVENT_SONG_SHORTNAME]: 'song short name',
  [Rb3ePacketType.EVENT_SCORE]: 'score',
  [Rb3ePacketType.EVENT_STAGEKIT]: 'stagekit',
  [Rb3ePacketType.EVENT_BAND_INFO]: 'band info',
  [Rb3ePacketType.EVENT_VENUE_NAME]: 'venue name',
  [Rb3ePacketType.EVENT_SCREEN_NAME]: 'screen name',
  [Rb3ePacketType.EVENT_DX_DATA]: 'dx data',
}

const seconds = (ms: number): string => `${(ms / 1000).toFixed(3).padStart(9)} s`

/** Collects timeline lines, tagging each with its sender when the capture has more than one. */
class TimelineWriter {
  public readonly lines: string[] = []

  constructor(private readonly multiSender: boolean) {}

  public add(t: number, s: number, text: string): void {
    const sender = this.multiSender ? `  [s${s}]` : ''
    this.lines.push(`${seconds(t)}${sender}  ${text}`)
  }

  public mark(t: number, mark: number, text?: string): void {
    this.lines.push(`${seconds(t)}  --- mark ${mark}${text === undefined ? '' : `: ${text}`}`)
  }
}

/** Counts by label, listed in the order first seen. */
class Tally {
  private readonly counts = new Map<string, number>()

  public add(label: string): void {
    this.counts.set(label, (this.counts.get(label) ?? 0) + 1)
  }

  public render(): string {
    return [...this.counts].map(([label, count]) => `${label} ${count}`).join(', ')
  }
}

/**
 * Reads RB3E datagrams as Rb3eNetworkListener does and lists the game state, screens, song text,
 * strobe and fog commands, with how long each strobe ran and which commands repeat the running
 * state.
 */
function rb3Timeline(rows: CaptureRow[], writer: TimelineWriter, all: boolean, tally: Tally): void {
  let stageKit: StageKitPersistentState = { strobeState: 'Strobe_Off', fogState: false }
  let strobeSince: number | null = null
  let gameState: number | null = null
  let ledsSinceStrobe = 0
  let aliveSeen = false
  for (const row of rows) {
    if ('mark' in row) {
      writer.mark(row.t, row.mark, row.text)
      continue
    }
    const parsed = parseRb3ePacketHeader(row.d, row.t)
    if (!parsed.ok) {
      tally.add(`rejected (${parsed.reason.kind})`)
      writer.add(row.t, row.s, `rejected: ${describeRejectReason(parsed.reason)}`)
      continue
    }
    const { header, payload } = parsed
    tally.add(TYPE_NAMES[header.type] ?? `type ${header.type}`)
    const textEvent = TEXT_EVENTS[header.type as Rb3ePacketType]
    if (textEvent !== undefined) {
      if (header.type === Rb3ePacketType.EVENT_ALIVE) {
        if (aliveSeen && !all) continue
        aliveSeen = true
      }
      writer.add(row.t, row.s, `${textEvent} "${readNullTerminatedString(payload)}"`)
      continue
    }
    switch (header.type) {
      case Rb3ePacketType.EVENT_STATE: {
        const state = payload.length > 0 ? payload[0] : -1
        const name = state === 1 ? 'InGame' : state === 0 ? 'Menus' : `unknown ${state}`
        writer.add(row.t, row.s, `state ${name}${state === gameState ? ' (repeat)' : ''}`)
        gameState = state
        break
      }
      case Rb3ePacketType.EVENT_STAGEKIT: {
        if (payload.length < 2) {
          writer.add(row.t, row.s, 'stagekit with a short payload')
          break
        }
        const [left, right] = [payload[0], payload[1]]
        const before = stageKit
        stageKit = parseStageKitData(left, right, stageKit, row.t).state
        const strobe = STROBE_NAMES[right]
        if (strobe !== undefined) {
          const repeat = before.strobeState === stageKit.strobeState
          writer.add(row.t, row.s, `strobe ${strobe}${repeat ? ' (repeat)' : ''}`)
          if (!repeat) {
            strobeSince = row.t
            ledsSinceStrobe = 0
          }
        } else if (right === Rb3RightChannel.StrobeOff || right === Rb3RightChannel.DisableAll) {
          const disableAll = right === Rb3RightChannel.DisableAll
          const run = strobeRun(before.strobeState, strobeSince, row.t, ledsSinceStrobe)
          writer.add(
            row.t,
            row.s,
            disableAll ? `disable all${run ?? ''}` : `strobe off${run ?? ' (repeat)'}`,
          )
          strobeSince = null
        } else if (right === Rb3RightChannel.FogOn || right === Rb3RightChannel.FogOff) {
          const on = right === Rb3RightChannel.FogOn
          writer.add(
            row.t,
            row.s,
            `fog ${on ? 'on' : 'off'}${before.fogState === on ? ' (repeat)' : ''}`,
          )
        } else {
          if (strobeSince !== null) ledsSinceStrobe++
          if (all) {
            const bank = BANK_NAMES[right] ?? `0x${right.toString(16).padStart(2, '0')}`
            writer.add(row.t, row.s, `leds ${bank} ${left.toString(2).padStart(8, '0')}`)
          }
        }
        break
      }
      case Rb3ePacketType.EVENT_BAND_INFO: {
        const members = decodeBandInfo(payload)
        const band = members
          ?.filter((member) => member.exists)
          .map((member) => `${member.trackType} ${member.difficulty}`)
          .join(', ')
        writer.add(row.t, row.s, `band ${band === undefined ? 'unreadable' : band || 'empty'}`)
        break
      }
      case Rb3ePacketType.EVENT_SCORE:
      case Rb3ePacketType.EVENT_DX_DATA:
        if (all) writer.add(row.t, row.s, TYPE_NAMES[header.type])
        break
    }
  }
}

/** How long the strobe a command ends ran, or null when none was running. */
function strobeRun(
  state: StrobeState,
  since: number | null,
  now: number,
  leds: number,
): string | null {
  if (since === null || state === 'Strobe_Off') {
    return null
  }
  const speed = state.replace('Strobe_', '').toLowerCase()
  const ledText = leds === 0 ? '' : `, ${leds} LED commands during it`
  return ` (${speed} ran ${Math.round(now - since)} ms${ledText})`
}

type ListedField =
  | 'currentScene'
  | 'pauseState'
  | 'lightingCue'
  | 'strobeState'
  | 'postProcessing'
  | 'venueSize'
  | 'songSection'

/** The fields listed whenever they change, under the names the timeline gives them. */
const YARG_FIELDS: [ListedField, string][] = [
  ['currentScene', 'scene'],
  ['pauseState', 'pause'],
  ['venueSize', 'venue'],
  ['songSection', 'section'],
  ['lightingCue', 'cue'],
  ['strobeState', 'strobe'],
  ['postProcessing', 'post'],
]

/**
 * Reads YARG datagrams as YargNetworkListener does and lists every change of scene, pause, cue,
 * strobe and venue effect, and each keyframe. A datagram the listener would drop as a duplicate is
 * counted.
 */
function yargTimeline(
  rows: CaptureRow[],
  writer: TimelineWriter,
  all: boolean,
  tally: Tally,
): number {
  const duplicates = new DuplicateDatagramFilter()
  let duplicateCount = 0
  let last: CueData | null = null
  let lastVersion: number | null = null
  for (const row of rows) {
    if ('mark' in row) {
      writer.mark(row.t, row.mark, row.text)
      continue
    }
    if (duplicates.isDuplicate(row.d, row.t)) {
      duplicateCount++
      if (all) writer.add(row.t, row.s, 'duplicate')
      continue
    }
    const result = parseYargPacket(row.d, MIN_SUPPORTED_DATAGRAM_VERSION)
    if (result.kind === 'shutdown') {
      tally.add('shutdown')
      writer.add(row.t, row.s, 'shutdown')
      last = null
      continue
    }
    if (result.kind === 'reject') {
      tally.add(`rejected (${result.reason})`)
      writer.add(row.t, row.s, `rejected: ${result.detail}`)
      continue
    }
    tally.add('frame')
    const data = result.data
    if (data.datagramVersion !== lastVersion) {
      writer.add(row.t, row.s, `datagram version ${data.datagramVersion}`)
      lastVersion = data.datagramVersion
    }
    const changes = YARG_FIELDS.filter(
      ([field]) => last === null || last[field] !== data[field],
    ).map(([field, name]) => `${name} ${String(data[field])}`)
    if (data.keyframe !== 'Off') changes.push(`keyframe ${data.keyframe}`)
    if (all && data.beat !== 'Off') changes.push(`beat ${data.beat}`)
    if (changes.length > 0) writer.add(row.t, row.s, changes.join(', '))
    last = data
  }
  return duplicateCount
}

/** The longest gaps between datagrams over {@link GAP_MS}, longest first. */
function gapLines(rows: CaptureRow[]): string[] {
  const gaps: { at: number; ms: number }[] = []
  let previous: number | null = null
  for (const row of rows) {
    if ('mark' in row) continue
    if (previous !== null && row.t - previous > GAP_MS)
      gaps.push({ at: previous, ms: row.t - previous })
    previous = row.t
  }
  if (gaps.length === 0) {
    return [`No gaps over ${GAP_MS} ms`]
  }
  const longest = [...gaps].sort((a, b) => b.ms - a.ms).slice(0, GAPS_LISTED)
  return [
    `${gaps.length} ${gaps.length === 1 ? 'gap' : 'gaps'} over ${GAP_MS} ms, the longest:`,
    ...longest.map((gap) => `  ${Math.round(gap.ms)} ms after ${seconds(gap.at).trim()}`),
  ]
}

/** Decodes a capture's datagrams with the app's own parsers into a timeline and its counts. */
export function captureTimeline(
  source: 'rb3' | 'yarg',
  rows: CaptureRow[],
  options: CaptureTimelineOptions = {},
): CaptureTimeline {
  const senders = new Set(rows.flatMap((row) => ('s' in row ? [row.s] : [])))
  const writer = new TimelineWriter(senders.size > 1)
  const tally = new Tally()
  const all = options.all ?? false
  const stats: string[] = []
  if (source === 'rb3') {
    rb3Timeline(rows, writer, all, tally)
  } else {
    const duplicates = yargTimeline(rows, writer, all, tally)
    stats.push(`Duplicates the listener drops: ${duplicates}`)
  }
  stats.unshift(`Datagrams by kind: ${tally.render() || 'none'}`)
  stats.push(...gapLines(rows))
  return { lines: writer.lines, stats }
}
