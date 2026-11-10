import {
  DRUM_NOTE_MAP,
  DrumNoteType,
  InstrumentNoteType,
  isVocalActive,
  type CueData,
  type StrobeState,
} from '../../cues/types/cueTypes'
import {
  computeInstrumentRisingEdges,
  DuplicateDatagramFilter,
} from '../../listeners/YARG/yargFrameDispatch'
import { parseYargPacket } from '../../listeners/YARG/yargPacketParser'
import { MIN_SUPPORTED_DATAGRAM_VERSION } from '../../listeners/YARG/yargTypes'
import { monotonicNowMs } from '../../../shared/time'
import type { CaptureRow } from './captureTimeline'

/** The part of a YARG game capture a simulator run replays, with where it came from. */
export interface CaptureWindow {
  /** The capture file as named on the command line. */
  file: string
  recordedAt: string
  note?: string
  /** The window's start and end on the capture's own clock, in ms. */
  startMs: number
  endMs: number
  /** The markers the window runs from and to, when it was picked by marker. */
  fromMark?: number
  toMark?: number
  /** The window's rows, datagrams and markers, in recorded order. */
  rows: CaptureRow[]
}

/** What a replayed window held, for the timeline's header. */
export interface CaptureSummary {
  file: string
  recordedAt: string
  note?: string
  startMs: number
  endMs: number
  fromMark?: number
  toMark?: number
  datagrams: number
  duplicates: number
  rejected: number
  shutdowns: number
  frames: number
  /** The lowest and highest BPM the frames carry, over frames with one above 0. */
  bpmRange: [number, number] | null
  /** Each venue size the frames carry, in the order first seen. */
  venues: string[]
  /** How many frames carry each count of star power entries, which is the player count. */
  starPowerEntries: Record<number, number>
  markers: number
}

const DRUM_NAMES: Partial<Record<DrumNoteType, string>> = Object.fromEntries(
  Object.entries(DRUM_NOTE_MAP).map(([name, note]) => [note, name]),
)

const strobeName = (state: StrobeState): string => state.replace('Strobe_', '').toLowerCase()

const bpmText = (bpm: number): string => String(Math.round(bpm * 10) / 10)

/**
 * The game events one frame carries against the frame before it, as the events column lists them.
 * The first frame lists the scene, pause, venue, BPM and cue it starts on, and any strobe, star
 * power or vocal already running.
 */
function frameEvents(prev: CueData | null, curr: CueData): string[] {
  const events: string[] = []
  if (prev?.currentScene !== curr.currentScene) events.push(`scene ${curr.currentScene}`)
  if (prev?.pauseState !== curr.pauseState) events.push(`pause ${curr.pauseState}`)
  if (prev?.venueSize !== curr.venueSize) events.push(`venue ${curr.venueSize}`)
  if (prev === null || bpmText(prev.beatsPerMinute) !== bpmText(curr.beatsPerMinute)) {
    events.push(`bpm ${bpmText(curr.beatsPerMinute)}`)
  }
  if (prev?.lightingCue !== curr.lightingCue) events.push(`cue ${curr.lightingCue}`)
  if ((prev?.strobeState ?? 'Strobe_Off') !== curr.strobeState) {
    events.push(`strobe ${strobeName(curr.strobeState)}`)
  }

  const before = prev?.playerStarPower ?? []
  const after = curr.playerStarPower ?? []
  for (let i = 0; i < Math.max(before.length, after.length); i++) {
    const wasActive = before[i]?.isActive ?? false
    const isActive = after[i]?.isActive ?? false
    if (wasActive !== isActive) events.push(`star power ${i + 1} ${isActive ? 'on' : 'off'}`)
  }

  if (curr.beat === 'Strong') events.push('beat')
  else if (curr.beat === 'Measure') events.push('measure')
  if (curr.keyframe !== 'Off' && curr.keyframe !== 'Unknown') {
    events.push(`keyframe ${curr.keyframe.toLowerCase()}`)
  }

  const notes = computeInstrumentRisingEdges(prev, curr)
  const instruments = [
    ['guitar', notes.guitarNotes],
    ['bass', notes.bassNotes],
    ['keys', notes.keysNotes],
  ] as const
  for (const [instrument, played] of instruments) {
    events.push(...played.filter((note) => note !== InstrumentNoteType.None).map(() => instrument))
  }
  for (const note of notes.drumNotes) {
    if (note !== DrumNoteType.None) events.push(`drum ${DRUM_NAMES[note] ?? note}`)
  }

  const vocal = isVocalActive(curr)
  if (vocal !== (prev !== null && isVocalActive(prev)))
    events.push(vocal ? 'vocal on' : 'vocal off')
  return events
}

/** Repeats of an event folded into one entry with its count, in the order each was first seen. */
export function compactEvents(events: readonly string[]): string[] {
  const counts = new Map<string, number>()
  for (const event of events) counts.set(event, (counts.get(event) ?? 0) + 1)
  return [...counts].map(([event, count]) => (count === 1 ? event : `${event} x${count}`))
}

/**
 * Plays a capture's rows into a YARG listener's processCueData, reading each datagram as the
 * listener's socket path does: a byte-identical copy inside the duplicate window is dropped first,
 * then the datagram is parsed. Each frame is stamped with the track mode and simulation group the
 * run pins cue resolution with. A shutdown or rejected datagram is listed and not dispatched. The
 * counts the header reports build up as it plays.
 */
export class CaptureReplayer {
  private readonly duplicateFilter = new DuplicateDatagramFilter()
  private last: CueData | null = null
  private dispatched: CueData | null = null
  private readonly summary: CaptureSummary

  constructor(
    window: CaptureWindow,
    private readonly listener: { processCueData(frame: CueData): void },
    private readonly stamp: Pick<CueData, 'trackMode' | 'simulationCueGroup'>,
  ) {
    this.summary = {
      file: window.file,
      recordedAt: window.recordedAt,
      ...(window.note === undefined ? {} : { note: window.note }),
      startMs: window.startMs,
      endMs: window.endMs,
      ...(window.fromMark === undefined ? {} : { fromMark: window.fromMark }),
      ...(window.toMark === undefined ? {} : { toMark: window.toMark }),
      datagrams: 0,
      duplicates: 0,
      rejected: 0,
      shutdowns: 0,
      frames: 0,
      bpmRange: null,
      venues: [],
      starPowerEntries: {},
      markers: window.rows.filter((row) => 'mark' in row).length,
    }
  }

  /** Plays one row and returns the game events it carries, a marker's included. */
  public play(row: CaptureRow): string[] {
    if ('mark' in row) {
      return [row.text === undefined ? `mark ${row.mark}` : `mark ${row.mark} "${row.text}"`]
    }
    const summary = this.summary
    summary.datagrams++
    if (this.duplicateFilter.isDuplicate(row.d, monotonicNowMs())) {
      summary.duplicates++
      return []
    }
    const result = parseYargPacket(row.d, MIN_SUPPORTED_DATAGRAM_VERSION)
    if (result.kind === 'reject') {
      summary.rejected++
      return ['rejected']
    }
    if (result.kind === 'shutdown') {
      summary.shutdowns++
      this.last = null
      return ['shutdown']
    }
    const frame: CueData = { ...result.data, ...this.stamp }
    summary.frames++
    const bpm = frame.beatsPerMinute
    if (bpm > 0) {
      const [low, high] = summary.bpmRange ?? [bpm, bpm]
      summary.bpmRange = [Math.min(low, bpm), Math.max(high, bpm)]
    }
    if (!summary.venues.includes(frame.venueSize)) summary.venues.push(frame.venueSize)
    const entries = frame.playerStarPower?.length ?? 0
    summary.starPowerEntries[entries] = (summary.starPowerEntries[entries] ?? 0) + 1
    const events = frameEvents(this.last, frame)
    this.last = frame
    this.listener.processCueData(frame)
    this.dispatched = frame
    return events
  }

  /** The last frame handed to the listener, or null before the first. */
  public get lastDispatched(): CueData | null {
    return this.dispatched
  }

  public getSummary(): CaptureSummary {
    return { ...this.summary, starPowerEntries: { ...this.summary.starPowerEntries } }
  }
}

const markText = (mark: number | undefined): string =>
  mark === undefined ? '' : ` (marker ${mark})`

/** The header lines a capture run prints above its rows. */
export function captureHeaderLines(summary: CaptureSummary): string[] {
  const note = summary.note === undefined ? '' : ` · note "${summary.note}"`
  const bpm = summary.bpmRange
    ? summary.bpmRange[0] === summary.bpmRange[1]
      ? `${bpmText(summary.bpmRange[0])} BPM`
      : `${bpmText(summary.bpmRange[0])} to ${bpmText(summary.bpmRange[1])} BPM`
    : 'no BPM'
  const entryCounts = Object.entries(summary.starPowerEntries)
    .map(([count, frames]) => ({ count: Number(count), frames }))
    .sort((a, b) => a.count - b.count)
  const players = entryCounts.map(({ count }) => count)
  const playerText =
    players.length === 0
      ? 'no players'
      : players.length === 1
        ? `${players[0]} ${players[0] === 1 ? 'player' : 'players'}`
        : `${players[0]} to ${players[players.length - 1]} players`
  const entries = entryCounts.map(({ count, frames }) => `${count} in ${frames} frames`).join(', ')
  return [
    `Capture ${summary.file} · recorded ${summary.recordedAt}${note}`,
    `Window ${Math.round(summary.startMs)}ms${markText(summary.fromMark)} to ${Math.round(summary.endMs)}ms${markText(summary.toMark)} (${Math.round(summary.endMs - summary.startMs)}ms) · ${summary.datagrams} datagrams · ${summary.duplicates} duplicates dropped · ${summary.rejected} rejected · ${summary.shutdowns} shutdowns · ${summary.markers} markers`,
    `${bpm} · venue ${summary.venues.join(', ') || 'none'} · ${playerText} as the frames carry them`,
    `Star power entries per frame: ${entries || 'no frames'}`,
  ]
}
