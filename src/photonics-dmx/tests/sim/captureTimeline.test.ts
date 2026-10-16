import { describe, expect, it } from '@jest/globals'
import { captureTimeline, type CaptureRow } from '../../sim/capture/captureTimeline'
import { Rb3ePacketType, Rb3RightChannel } from '../../listeners/RB3/rb3eTypes'
import { BeatByte, KeyFrameByte, SceneIndexByte, StrobeByte } from '../../listeners/YARG/yargTypes'
import { buildGameStatePacket, buildRb3ePacket, buildStageKitPacket } from '../helpers/rb3ePacket'
import {
  buildYargPacket,
  buildYargShutdownPacket,
  type YargPacketFieldValues,
} from '../helpers/yargPacket'

const at = (t: number, d: Buffer, s = 0): CaptureRow => ({ t, s, d })
const text = (value: string): Buffer => Buffer.from(`${value}\0`)

/** The timeline text after each line's time. */
const events = (lines: string[]): string[] =>
  lines.map((line) => line.replace(/^\s*[\d.]+ s {2}/, ''))

const yargFrame = (fields: Partial<YargPacketFieldValues>): Buffer =>
  buildYargPacket({
    datagramVersion: 5,
    scene: SceneIndexByte.Gameplay,
    beat: BeatByte.Off,
    keyframe: KeyFrameByte.Off,
    strobe: StrobeByte.Strobe_Off,
    playerStarPower: [],
    ...fields,
  })

describe('captureTimeline (rb3)', () => {
  it('lists state, screens and song text, and how long each strobe ran', () => {
    const rows = [
      at(0, buildRb3ePacket(Rb3ePacketType.EVENT_ALIVE, text('build'))),
      at(5, buildRb3ePacket(Rb3ePacketType.EVENT_ALIVE, text('build'))),
      at(10, buildGameStatePacket(true)),
      at(20, buildRb3ePacket(Rb3ePacketType.EVENT_SCREEN_NAME, text('song_screen'))),
      at(30, buildRb3ePacket(Rb3ePacketType.EVENT_SONG_NAME, text('Some Song'))),
      at(100, buildStageKitPacket(0, Rb3RightChannel.StrobeFast)),
      at(133, buildStageKitPacket(0b11, Rb3RightChannel.RedLeds)),
      at(166, buildStageKitPacket(0, Rb3RightChannel.StrobeFast)),
      { t: 170, mark: 1, text: 'stutter' },
      at(600, buildStageKitPacket(0, Rb3RightChannel.StrobeOff)),
      at(650, buildStageKitPacket(0, Rb3RightChannel.StrobeOff)),
      at(700, buildStageKitPacket(0, Rb3RightChannel.FogOn)),
      at(710, buildStageKitPacket(0, Rb3RightChannel.FogOn)),
      at(800, buildStageKitPacket(0, Rb3RightChannel.DisableAll)),
    ]
    const timeline = captureTimeline('rb3', rows)
    expect(events(timeline.lines)).toEqual([
      'alive "build"',
      'state InGame',
      'screen "song_screen"',
      'song "Some Song"',
      'strobe fast',
      'strobe fast (repeat)',
      '--- mark 1: stutter',
      'strobe off (fast ran 500 ms, 1 LED commands during it)',
      'strobe off (repeat)',
      'fog on',
      'fog on (repeat)',
      'disable all',
    ])
    expect(timeline.stats[0]).toBe(
      'Datagrams by kind: alive 2, state 1, screen name 1, song name 1, stagekit 8',
    )
    expect(timeline.stats.slice(1)).toEqual([
      '1 gap over 100 ms, the longest:',
      '  434 ms after 0.166 s',
    ])
  })

  it('lists LED banks with --all, and rejected datagrams always', () => {
    const rows = [
      at(0, buildStageKitPacket(0b101, Rb3RightChannel.BlueLeds)),
      at(10, Buffer.from('RB3X0000')),
    ]
    const timeline = captureTimeline('rb3', rows, { all: true })
    expect(events(timeline.lines)).toEqual([
      'leds blue 00000101',
      expect.stringMatching(/^rejected: /),
    ])
  })

  it('tags each row with its sender when more than one was heard', () => {
    const rows = [at(0, buildGameStatePacket(false), 0), at(10, buildGameStatePacket(false), 1)]
    expect(events(captureTimeline('rb3', rows).lines)).toEqual([
      '[s0]  state Menus',
      '[s1]  state Menus (repeat)',
    ])
  })

  it('lists the longest gaps between datagrams, or says there are none', () => {
    expect(captureTimeline('rb3', [at(0, buildGameStatePacket(true))]).stats).toContain(
      'No gaps over 100 ms',
    )
    const rows = [
      at(0, buildGameStatePacket(true)),
      at(150, buildGameStatePacket(true)),
      at(1150, buildGameStatePacket(true)),
    ]
    expect(captureTimeline('rb3', rows).stats).toEqual(
      expect.arrayContaining([
        '2 gaps over 100 ms, the longest:',
        '  1000 ms after 0.150 s',
        '  150 ms after 0.000 s',
      ]),
    )
  })
})

describe('captureTimeline (yarg)', () => {
  it('lists each change of cue and strobe, keyframes, and shutdown', () => {
    const rows = [
      at(0, yargFrame({ lightingCue: 14 })),
      at(12, yargFrame({ lightingCue: 14, beat: BeatByte.Strong })),
      at(25, yargFrame({ lightingCue: 14, strobe: StrobeByte.Strobe_Fast })),
      at(
        37,
        yargFrame({
          lightingCue: 14,
          strobe: StrobeByte.Strobe_Fast,
          keyframe: KeyFrameByte.KeyframeNext,
        }),
      ),
      at(50, buildYargShutdownPacket()),
    ]
    const lines = events(captureTimeline('yarg', rows).lines)
    expect(lines[0]).toBe('datagram version 5')
    expect(lines[1]).toMatch(
      /^scene Gameplay, pause \w+, venue \w+, section \w+, cue Frenzy, strobe Strobe_Off, post \w+$/,
    )
    expect(lines.slice(2)).toEqual(['strobe Strobe_Fast', 'keyframe Next', 'shutdown'])
  })

  it('counts the duplicates the listener drops and lists beats with --all', () => {
    const frame = yargFrame({ beat: BeatByte.Measure })
    const timeline = captureTimeline('yarg', [at(0, frame), at(1, frame, 1)], { all: true })
    expect(timeline.stats).toContain('Duplicates the listener drops: 1')
    expect(events(timeline.lines).slice(-1)).toEqual(['[s1]  duplicate'])
    expect(events(timeline.lines)[1]).toMatch(/beat Measure$/)
  })
})
