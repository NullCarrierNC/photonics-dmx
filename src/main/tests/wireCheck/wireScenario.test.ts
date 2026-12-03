import { describe, expect, it, jest } from '@jest/globals'
import { rigFiles, scenarioProblems } from '../../wireCheck/wireScenario'
import {
  applyFrameEvent,
  levelAt,
  playStep,
  stageKitBytes,
} from '../../../photonics-dmx/sim/wire/playStep'
import type { WireClock } from '../../../photonics-dmx/sim/wire/RealTimeClock'
import type { WireRun } from '../../../photonics-dmx/sim/wire/WireRun'
import type { CueData } from '../../../photonics-dmx/cues/types/cueTypes'
import { DrumNoteType, InstrumentNoteType } from '../../../photonics-dmx/cues/types/cueTypes'

interface WrittenRig {
  rigs: Array<{
    config: {
      lightLayout: object
      frontLights: object[]
      backLights: object[]
      strobeLights: object[]
    }
  }>
}

describe('wire scenarios', () => {
  it('lists what stops a scenario from running', () => {
    expect(scenarioProblems('nope')).toEqual(['a scenario must be an object'])
    expect(
      scenarioProblems({
        name: '',
        files: {},
        rig: { templates: [], lights: [] },
        steps: [{ type: 'dance' }, { type: 'yarg', durationMs: 0 }],
      }),
    ).toEqual([
      'name must be a non-empty string',
      'give exactly one of files and rig',
      'steps[0].type must be one of yarg, audio, rb3, idle, console, saveTemplates, master',
      'steps[1].durationMs must be above 0',
    ])
    expect(scenarioProblems({ name: 'x', files: {}, steps: [] })).toEqual([
      'steps must be a non-empty list',
    ])
    expect(
      scenarioProblems({ name: 'x', files: {}, steps: [{ type: 'saveTemplates', templates: [] }] }),
    ).toEqual([])
    expect(
      scenarioProblems({ name: 'x', files: {}, steps: [{ type: 'master', dimmerPercent: 50 }] }),
    ).toEqual([])
  })

  it('needs a rig and a buffer on a console step, and a universe for each sender', () => {
    expect(
      scenarioProblems({
        name: 'x',
        files: {},
        senders: { sacn: 1, enttecpro: 2 },
        steps: [
          { type: 'console', buffer: { 1: 255 }, durationMs: 10 },
          { type: 'console', rig: 'rig-1', buffer: { 1: 255 }, durationMs: 10 },
        ],
      }),
    ).toEqual([
      'senders must give sacn or artnet a universe from 0 to 63999',
      'steps[0] must name a rig and give a buffer',
    ])
    expect(
      scenarioProblems({
        name: 'x',
        files: {},
        senders: { sacn: 1, artnet: 0 },
        steps: [{ type: 'idle', durationMs: 10 }],
      }),
    ).toEqual([])
  })

  it('refuses a strobe on an audio step when the energy trigger rolls the strobe', () => {
    const step = { type: 'audio', cue: 'look', level: 0.9, durationMs: 10 }
    const scenario = { name: 'x', files: {}, steps: [step, { ...step, strobe: 'audio-strobe' }] }

    expect(scenarioProblems({ ...scenario, audioTrigger: true })).toEqual([
      'steps[1] carries a strobe, which the energy trigger rolls',
    ])
    expect(scenarioProblems(scenario)).toEqual([])
  })

  it('needs a rate above 0 for each wire sender that names one', () => {
    const base = { name: 'x', files: {}, steps: [{ type: 'idle', durationMs: 10 }] }
    for (const senderRatesHz of [{ sacn: 0 }, { artnet: 'fast' }, { enttecpro: 10 }, [10]]) {
      expect(scenarioProblems({ ...base, senderRatesHz })).toEqual([
        'senderRatesHz must give sacn or artnet a rate above 0',
      ])
    }
    expect(scenarioProblems({ ...base, senderRatesHz: { sacn: 10, artnet: 30 } })).toEqual([])
  })

  it('names each key a scenario does not take', () => {
    const base = { name: 'x', files: {}, steps: [{ type: 'idle', durationMs: 10 }] }
    expect(scenarioProblems({ ...base, expcet: { states: [] }, timeTolMS: 5 })).toEqual([
      "unknown key 'expcet'",
      "unknown key 'timeTolMS'",
    ])
    expect(
      scenarioProblems({
        ...base,
        description: 'd',
        expect: { states: [{ ch: { 1: 0 } }] },
        timeTolMs: 5,
        valueTol: 1,
      }),
    ).toEqual([])
  })

  it('needs each cue file path to name a file by a non-empty path', () => {
    const base = { name: 'x', files: {}, steps: [{ type: 'idle', durationMs: 10 }] }
    expect(scenarioProblems({ ...base, cueFilePaths: { 'cues/yarg/a.json': '' } })).toEqual([
      'cueFilePaths must map each node-data path to a non-empty file path',
    ])
    expect(scenarioProblems({ ...base, cueFilePaths: ['a.json'] })).toEqual([
      'cueFilePaths must map each node-data path to a non-empty file path',
    ])
    expect(scenarioProblems({ ...base, cueFilePaths: { 'cues/yarg/a.json': 'a.json' } })).toEqual(
      [],
    )
  })

  it('places each light at its address by the template offsets, with unassigned channels at 0', () => {
    const files = rigFiles({
      strobeType: 'AllCapable',
      templates: [
        {
          id: 'par',
          fixture: 'rgb',
          channels: { masterDimmer: 2, red: 3, green: 4, blue: 5, strobeChannel: 0 },
        },
      ],
      lights: [
        { id: 'F', template: 'par', group: 'front', address: 1 },
        { id: 'B', template: 'par', group: 'back', address: 10, strobe: true },
      ],
    })
    const written: WrittenRig = JSON.parse(JSON.stringify(files['dmxRigs.json']))
    const { config } = written.rigs[0]
    expect(config.lightLayout).toEqual({ id: 'front-back', label: 'Front and back' })
    expect(config.frontLights).toEqual([
      expect.objectContaining({
        id: 'F',
        channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, strobeChannel: 0 },
      }),
    ])
    expect(config.backLights).toEqual([
      expect.objectContaining({ id: 'B', channels: expect.objectContaining({ masterDimmer: 10 }) }),
    ])
    expect(config.strobeLights).toEqual([expect.objectContaining({ id: 'B' })])
  })

  it('puts a strobe-row light in the strobe row only, as a strobe', () => {
    const files = rigFiles({
      strobeType: 'Dedicated',
      templates: [{ id: 'par', fixture: 'rgb', channels: { masterDimmer: 1, red: 2 } }],
      lights: [
        { id: 'F', template: 'par', group: 'front', address: 1 },
        { id: 'S', template: 'par', group: 'strobe', address: 5 },
      ],
    })
    const written: WrittenRig = JSON.parse(JSON.stringify(files['dmxRigs.json']))
    const { config } = written.rigs[0]
    expect(config.frontLights).toHaveLength(1)
    expect(config.backLights).toEqual([])
    expect(config.lightLayout).toEqual({ id: 'front', label: 'Front only' })
    expect(config.strobeLights).toEqual([
      expect.objectContaining({ id: 'S', isStrobeEnabled: true }),
    ])
  })

  it('refuses a light whose template is not listed', () => {
    expect(() =>
      rigFiles({
        templates: [],
        lights: [{ id: 'A', template: 'gone', group: 'front', address: 1 }],
      }),
    ).toThrow("Light A names template 'gone', which is not listed")
  })

  it('sets the frame fields a YARG event names, and carries the vocal state', () => {
    const frame: Partial<CueData> = {}
    expect(applyFrameEvent('drum-red', frame, false)).toBe(false)
    expect(applyFrameEvent('drum-kick', frame, false)).toBe(false)
    applyFrameEvent('guitar-blue', frame, false)
    applyFrameEvent('bass-green', frame, false)
    applyFrameEvent('keys-open', frame, false)
    applyFrameEvent('keyframe-previous', frame, false)
    expect(frame).toEqual({
      drumNotes: [DrumNoteType.RedDrum, DrumNoteType.Kick],
      guitarNotes: [InstrumentNoteType.Blue],
      bassNotes: [InstrumentNoteType.Green],
      keysNotes: [InstrumentNoteType.Open],
      keyframe: 'Previous',
    })
    expect(applyFrameEvent('vocal-note', frame, false)).toBe(true)
    expect(applyFrameEvent('drum-red', frame, true)).toBe(true)
    expect(applyFrameEvent('vocal-note-off', frame, true)).toBe(false)
    expect(() => applyFrameEvent('drum-cowbell', frame, false)).toThrow(
      "Unknown YARG event 'drum-cowbell'",
    )
  })

  it('needs one to four booleans for the star power of a YARG step', () => {
    const scenario = (starPower: unknown) => ({
      name: 'x',
      files: {},
      steps: [{ type: 'yarg', cue: 'Intro', starPower, durationMs: 100 }],
    })
    const problem = 'steps[0].starPower must be one to four booleans, one per player'

    expect(scenarioProblems(scenario([true, false, false, true]))).toEqual([])
    expect(scenarioProblems(scenario([true, false]))).toEqual([])
    expect(scenarioProblems(scenario([]))).toEqual([problem])
    expect(scenarioProblems(scenario([true, false, false, false, false]))).toEqual([problem])
    expect(scenarioProblems(scenario([1, 0, 0, 0]))).toEqual([problem])
  })

  it("carries a YARG step's star power on every frame, and none when the step names none", async () => {
    const frames: CueData[] = []
    const run = {
      yarg: () => ({ processCueData: jest.fn((frame: CueData) => frames.push(frame)) }),
    } as unknown as WireRun
    let now = 0
    const clock = {
      getIntervalMs: () => 10,
      getCurrentTimeMs: () => now,
      advance: async (ms: number) => {
        now += ms
      },
    } as unknown as WireClock

    await playStep(run, clock, {
      type: 'yarg',
      cue: 'Intro',
      starPower: [false, true, false, false],
      durationMs: 100,
    })
    await playStep(run, clock, { type: 'yarg', cue: 'Intro', durationMs: 50 })

    const lit = frames.filter((frame) => frame.starPowerActiveCount === 1)
    expect(lit.length).toBeGreaterThan(1)
    expect(lit[0]).toMatchObject({
      playerStarPower: [
        { amount: 0, isActive: false },
        { amount: 255, isActive: true },
        { amount: 0, isActive: false },
        { amount: 0, isActive: false },
      ],
      starPowerMaxPercent: 100,
    })
    expect(frames.at(-1)).toMatchObject({ starPowerActiveCount: 0, starPowerMaxPercent: 0 })
  })

  it('writes StageKit commands as the datagram bytes RB3E sends', () => {
    expect(stageKitBytes({ atMs: 0, bank: 'red', leds: 0b1111 })).toEqual([15, 0x80])
    expect(stageKitBytes({ atMs: 0, bank: 'blue', leds: 0x1ff })).toEqual([0xff, 0x20])
    expect(stageKitBytes({ atMs: 0, strobe: 'fast' })).toEqual([0, 0x05])
    expect(stageKitBytes({ atMs: 0, strobe: 'off' })).toEqual([0, 0x07])
    expect(stageKitBytes({ atMs: 0, fog: true })).toEqual([0, 0x01])
    expect(stageKitBytes({ atMs: 0, disableAll: true })).toEqual([0, 0xff])
  })

  it('reads an audio level as steady, cycled or every Nth frame', () => {
    expect(levelAt(0.4, 7)).toBe(0.4)
    expect([0, 1, 2, 3].map((i) => levelAt([0.1, 0.2, 0.3], i))).toEqual([0.1, 0.2, 0.3, 0.1])
    expect(levelAt([], 3)).toBe(0)
    expect([0, 1, 2, 3].map((i) => levelAt({ every: 3, high: 0.8, low: 0 }, i))).toEqual([
      0.8, 0, 0, 0.8,
    ])
  })
})
