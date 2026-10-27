import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import type { YargNetworkListener } from '../../../photonics-dmx/listeners/YARG/YargNetworkListener'
import { WireRun } from '../../../photonics-dmx/sim/wire/WireRun'
import type { WireScenario } from '../../wireCheck/wireScenario'
import { runWireScenario } from '../../wireCheck/runWireScenario'

let mockAppData = ''

jest.mock('electron', () => ({
  app: { getPath: () => mockAppData, isPackaged: false },
}))

// A wire run feeds its YARG listener frames without starting it, so neither the Fallback poll nor
// the silence watchdog runs. Here each run starts its listener on a socket that binds at once,
// which runs both on the run's virtual clock with the app's default windows.
jest.mock('dgram', () => ({
  createSocket: () => ({
    bind: (_port: number, bound: () => void) => bound(),
    close: (closed?: () => void) => closed?.(),
    on: () => {},
  }),
}))

/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS tooling */
const { evaluate } = require('../../../../tools/wireCheckCore.cjs')
/* eslint-enable @typescript-eslint/no-require-imports */

jest.setTimeout(60000)

const rig: WireScenario['rig'] = {
  templates: [
    { id: 'par', fixture: 'rgb', channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 } },
  ],
  lights: [1, 2, 3, 4].flatMap((n) => [
    { id: `F${n}`, template: 'par', group: 'front' as const, address: (n - 1) * 4 + 1 },
    { id: `B${n}`, template: 'par', group: 'back' as const, address: 16 + (n - 1) * 4 + 1 },
  ]),
}

const PLAYER_1: [boolean, boolean, boolean, boolean] = [true, false, false, false]

/** Intro, a green wash, for `durationMs`, with player 1's star power when `starPower` is set. */
const intro = (durationMs: number, mark: string, starPower = false, cue = 'Intro') => ({
  type: 'yarg' as const,
  cue,
  venue: 'Small' as const,
  durationMs,
  mark,
  ...(starPower ? { starPower: PLAYER_1 } : {}),
})

/** Front 1 and its back mirror, back 4, at the Intro wash. */
const QUARTER_AT_LOOK = {
  '1': 100,
  '2': 0,
  '3': 255,
  '4': 0,
  '29': 100,
  '30': 0,
  '31': 255,
  '32': 0,
}

const BURST = {
  label: "player 1's burst lights front 1 and its back mirror full white",
  ch: { '1-4': 255, '29-32': 255 },
  atMs: 140,
  holdMs: 800,
}
const BREATHE = {
  label: 'the burst settles to a half-white breathe',
  ch: { '1': 228, '2': 128, '3': 255, '4': 128, '29': 228, '30': 128, '31': 255, '32': 128 },
}

const started = new Set<YargNetworkListener>()

describe('star power on the wire through the YARG listener', () => {
  beforeEach(() => {
    mockAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'star-power-listener-'))
    const yarg = WireRun.prototype.yarg
    jest.spyOn(WireRun.prototype, 'yarg').mockImplementation(function (this: WireRun) {
      const listener = yarg.call(this)
      if (!started.has(listener)) {
        started.add(listener)
        void listener.start()
      }
      return listener
    })
  })

  afterEach(async () => {
    jest.restoreAllMocks()
    for (const listener of started) await listener.shutdown()
    started.clear()
    fs.rmSync(mockAppData, { recursive: true, force: true })
  })

  const holds = async (scenario: WireScenario): Promise<void> => {
    const recording = await runWireScenario(scenario, mockAppData)
    const { check } = evaluate(scenario, recording)

    expect(check.lines.filter((line: string) => !line.startsWith('PASS'))).toEqual([])
    expect(check.ok).toBe(true)
  }

  it('returns the quarter to the look once YARG goes silent', async () => {
    await holds({
      name: 'star-power-silence',
      rig,
      yargLibrary: 'yarg-stagekit',
      steps: [
        intro(800, 'look'),
        intro(1500, 'on', true),
        { type: 'idle', durationMs: 3000, mark: 'silent' },
      ],
      channels: '1-32',
      t0: 'mark:on',
      timeTolMs: 40,
      expect: {
        states: [
          BURST,
          BREATHE,
          {
            label: "player 1's quarter stays lit through the watchdog's window",
            never: { '2': 0 },
            fromMs: 100,
            toMs: 3650,
          },
          {
            label: 'the silence watchdog returns the quarter to the look',
            ch: QUARTER_AT_LOOK,
            atMs: 3720,
          },
        ],
      },
    })
  })

  it('holds star power back through the Fallback and bursts again on the next driving cue', async () => {
    await holds({
      name: 'star-power-fallback',
      rig,
      yargLibrary: 'yarg-stagekit',
      steps: [
        intro(800, 'look'),
        intro(1500, 'on', true),
        intro(21500, 'no-cue', true, 'NoCue'),
        intro(1500, 'back', true),
      ],
      channels: '1-32',
      t0: 'mark:on',
      timeTolMs: 40,
      expect: {
        states: [
          BURST,
          BREATHE,
          {
            label: "the chart's no-cue frames take the quarter dark",
            ch: { '1-32': 0 },
            atMs: 1540,
          },
          {
            label: 'the Fallback look lights the quarter',
            ch: { '1': 100, '29': 100 },
          },
          {
            label: 'no star power burst shows on front 1 while the Fallback plays',
            never: { '1-4': 255 },
            fromMs: 1560,
            toMs: 23000,
          },
          {
            label: 'no star power burst shows on back 4 while the Fallback plays',
            never: { '29-32': 255 },
            fromMs: 1560,
            toMs: 23000,
          },
          {
            label: 'the next driving cue brings the burst back',
            ch: { '1-4': 255, '29-32': 255 },
            atMs: 23140,
          },
        ],
      },
    })
  })
})
