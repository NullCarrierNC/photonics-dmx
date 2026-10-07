import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'

let mockAppData = ''
const mockIpcListeners = new Map<string, (event: unknown, data: unknown) => void>()

jest.mock('electron', () => ({
  app: {
    getPath: () => mockAppData,
    getAppPath: () => path.resolve(__dirname, '../../../..'),
    getVersion: () => '0.0.0-test',
    isPackaged: false,
  },
  ipcMain: {
    handle: () => {},
    on: (channel: string, listener: (event: unknown, data: unknown) => void) => {
      mockIpcListeners.set(channel, listener)
    },
    removeListener: (channel: string) => {
      mockIpcListeners.delete(channel)
    },
  },
  BrowserWindow: { getAllWindows: () => [] },
}))

jest.mock('../../utils/windowUtils', () => ({
  sendToAllWindows: jest.fn(),
  hasBrowserWindows: () => false,
  mainRuntimeBroadcaster: { emit: jest.fn() },
}))

jest.mock('dgram', () => {
  const { FakeUdpSocket } = jest.requireActual<
    typeof import('../../../photonics-dmx/tests/helpers/fakeDgram')
  >('../../../photonics-dmx/tests/helpers/fakeDgram')
  /** Reports listening once bound, and runs a close callback, as a real socket does. */
  class ListeningSocket extends FakeUdpSocket {
    override bind(...args: unknown[]): this {
      super.bind(...args)
      setImmediate(() => this.emit('listening'))
      return this
    }

    override close(callback?: () => void): this {
      super.close()
      if (callback) setImmediate(callback)
      return this
    }

    address(): { address: string; port: number } {
      return { address: '0.0.0.0', port: this.bound ?? 0 }
    }
  }
  return {
    Socket: ListeningSocket,
    createSocket: (options: unknown) => new ListeningSocket(options),
  }
})

import { ConfigurationManager } from '../../../services/configuration/ConfigurationManager'
import { ControllerManager } from '../../controllers/ControllerManager'
import { SenderManager } from '../../../photonics-dmx/controllers/SenderManager'
import { YargNetworkListener } from '../../../photonics-dmx/listeners/YARG/YargNetworkListener'
import { VirtualTime } from '../../../photonics-dmx/sim/VirtualTime'
import { rigFiles } from '../../wireCheck/wireScenario'
import { fakeSockets } from '../../../photonics-dmx/tests/helpers/fakeDgram'
import { buildYargPacket } from '../../../photonics-dmx/tests/helpers/yargPacket'
import {
  buildGameStatePacket,
  buildStageKitPacket,
} from '../../../photonics-dmx/tests/helpers/rb3ePacket'
import { byteSpectrum, tones } from '../../../photonics-dmx/tests/helpers/audioSignal'
import { RENDERER_SEND } from '../../../shared/ipcChannels'
import { rendererEvent } from '../helpers/rendererEvent'
import { Rb3RightChannel } from '../../../photonics-dmx/listeners/RB3/rb3eTypes'
import {
  DatagramVersionByte,
  SceneIndexByte,
  StrobeByte,
} from '../../../photonics-dmx/listeners/YARG/yargTypes'

jest.setTimeout(60000)

/** Eight RGB PARs on the front row, enough for an RB3 StageKit rig. The first and fifth strobe. */
const EIGHT_PARS = rigFiles({
  strobeType: 'AllCapable',
  templates: [
    { id: 'par', fixture: 'rgb', channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 } },
  ],
  lights: Array.from({ length: 8 }, (_, i) => ({
    id: `P${i + 1}`,
    template: 'par',
    group: 'front' as const,
    address: 1 + 4 * i,
    strobe: i === 0 || i === 4,
  })),
})

const CAPTURE_CONTENTS_ID = 7

/** Bass, mid and treble tones, as the capture's analyser reports them. */
const SPECTRUM = Array.from(byteSpectrum(tones([80, 1000, 6000], 0.3)))

describe('input dispatch while a fault is held', () => {
  let time: VirtualTime
  let manager: ControllerManager | null
  let universe: number[]
  let releaseInputStops: () => void

  const lit = (): Record<number, number> =>
    Object.fromEntries(universe.flatMap((value, ch) => (ch > 0 && value > 0 ? [[ch, value]] : [])))

  async function settle<T>(promise: Promise<T>): Promise<T> {
    let done = false
    const settled = promise.finally(() => {
      done = true
    })
    while (!done) {
      await time.advance(10)
    }
    return settled
  }

  /** The lit channels after each 20 ms over `ms`, with `feed` called before each. */
  async function watch(ms: number, feed: () => void): Promise<Array<Record<number, number>>> {
    const rows: Array<Record<number, number>> = []
    for (let elapsed = 0; elapsed < ms; elapsed += 20) {
      feed()
      await time.advance(20)
      rows.push(lit())
    }
    return rows
  }

  const litRows = (rows: Array<Record<number, number>>) =>
    rows.filter((row) => Object.keys(row).length > 0)

  /** Holds every input disable until the test releases it, as a disable still running does. */
  function holdInputStops(m: ControllerManager): void {
    const released = new Promise<void>((resolve) => {
      releaseInputStops = resolve
    })
    const { yargRb3, audio } = m.getListenerLifecycle()
    const stops = {
      disableYarg: yargRb3.disableYarg.bind(yargRb3),
      disableRb3: yargRb3.disableRb3.bind(yargRb3),
      disableAudio: audio.disableAudio.bind(audio),
    }
    const afterRelease = (stop: () => Promise<void>) => async (): Promise<void> => {
      await released
      await stop()
    }
    jest.spyOn(yargRb3, 'disableYarg').mockImplementation(afterRelease(stops.disableYarg))
    jest.spyOn(yargRb3, 'disableRb3').mockImplementation(afterRelease(stops.disableRb3))
    jest.spyOn(audio, 'disableAudio').mockImplementation(afterRelease(stops.disableAudio))
  }

  /** The newest fake socket bound to `port`. */
  function socketOn(port: number) {
    const socket = fakeSockets.filter((s) => s.bound === port).at(-1)
    if (!socket) throw new Error(`No socket bound to ${port}`)
    return socket
  }

  const yargFrame = (): Buffer =>
    buildYargPacket({
      datagramVersion: DatagramVersionByte.FogRemainingDuration,
      scene: SceneIndexByte.Gameplay,
      lightingCue: 14,
      strobe: StrobeByte.Strobe_Off,
    })

  beforeEach(async () => {
    mockAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'fault-input-gate-'))
    const configDir = path.join(mockAppData, 'Photonics.rocks')
    fs.mkdirSync(configDir, { recursive: true })
    for (const [name, body] of Object.entries(EIGHT_PARS)) {
      fs.writeFileSync(path.join(configDir, name), JSON.stringify(body, null, 2))
    }
    fakeSockets.length = 0
    mockIpcListeners.clear()
    releaseInputStops = () => {}
    universe = new Array<number>(513).fill(0)
    jest.spyOn(SenderManager.prototype, 'getEnabledWireSenders').mockReturnValue(['sacn'])
    jest.spyOn(SenderManager.prototype, 'isIpcEnabled').mockReturnValue(false)
    jest.spyOn(SenderManager.prototype, 'send').mockImplementation((_slot, buffer) => {
      for (const [ch, value] of Object.entries(buffer)) universe[Number(ch)] = value
      return Promise.resolve(true)
    })
    time = new VirtualTime({ frameStepMs: 10 })
    time.install()
    await time.advance(10_000)
    manager = new ControllerManager({ config: new ConfigurationManager() })
    await settle(manager.init())
  })

  afterEach(async () => {
    releaseInputStops()
    if (manager) {
      await settle(manager.shutdown())
    }
    manager = null
    time.dispose()
    jest.restoreAllMocks()
    fs.rmSync(mockAppData, { recursive: true, force: true })
  })

  it('drops YARG frames that arrive before the YARG disable completes', async () => {
    const m = manager as ControllerManager
    await settle(m.enableYarg())
    const yarg = socketOn(36107)
    const feed = (): void => {
      yarg.emit('message', yargFrame())
    }
    await watch(1000, feed)
    expect(litRows([lit()])).not.toEqual([])

    holdInputStops(m)
    m.handleUncaughtException(new Error('frame path threw'))
    const during = await watch(1500, feed)

    expect(litRows(during.slice(1))).toEqual([])
  })

  it.each(['cue', 'direct'] as const)(
    'drops RB3 %s mode packets that arrive before the RB3 disable completes',
    async (processingMode) => {
      const m = manager as ControllerManager
      const config = m.getConfig()
      await config.setPreference('rb3Prefs', {
        ...config.getPreference('rb3Prefs'),
        processingMode,
      })
      await settle(m.enableRb3())
      const rb3 = socketOn(21070)
      rb3.emit('message', buildGameStatePacket(true))
      const feed = (): void => {
        rb3.emit('message', buildStageKitPacket(0xff, Rb3RightChannel.BlueLeds))
        rb3.emit('message', buildStageKitPacket(0xff, Rb3RightChannel.RedLeds))
      }
      await watch(1000, feed)
      expect(litRows([lit()])).not.toEqual([])

      holdInputStops(m)
      m.handleUncaughtException(new Error('frame path threw'))
      const during = await watch(1500, feed)

      expect(litRows(during.slice(1))).toEqual([])
    },
  )

  it('drops the flashes of an RB3 direct mode strobe running at the fault', async () => {
    const m = manager as ControllerManager
    const config = m.getConfig()
    await config.setPreference('rb3Prefs', {
      ...config.getPreference('rb3Prefs'),
      processingMode: 'direct',
    })
    await settle(m.enableRb3())
    const rb3 = socketOn(21070)
    rb3.emit('message', buildGameStatePacket(true))
    const feed = (): void => {
      rb3.emit('message', buildStageKitPacket(0, Rb3RightChannel.StrobeFast))
    }
    const flashes = await watch(1000, feed)
    expect(litRows(flashes)).not.toEqual([])

    holdInputStops(m)
    m.handleUncaughtException(new Error('frame path threw'))
    const during = await watch(1500, feed)

    expect(litRows(during.slice(1))).toEqual([])
  })

  it('drops audio frames that arrive before the audio disable completes', async () => {
    const m = manager as ControllerManager
    m.getListenerLifecycle().audio.setCaptureContentsId(() => CAPTURE_CONTENTS_ID)
    await settle(m.enableAudio())
    let beat = false
    const feed = (): void => {
      beat = !beat
      mockIpcListeners.get(RENDERER_SEND.AUDIO_DATA)?.(
        rendererEvent({ sender: { id: CAPTURE_CONTENTS_ID } }),
        {
          timestamp: Date.now(),
          overallLevel: 0.9,
          energy: 0.9,
          beatDetected: beat,
          bpm: 120,
          rawFrequencyData: SPECTRUM,
          sampleRate: 48000,
          fftSize: 4096,
        },
      )
    }
    await watch(1000, feed)
    expect(litRows([lit()])).not.toEqual([])

    holdInputStops(m)
    m.handleUncaughtException(new Error('frame path threw'))
    const during = await watch(1500, feed)

    expect(litRows(during.slice(1))).toEqual([])
  })

  it('drops the frames of a YARG enable that lands after the fault', async () => {
    const m = manager as ControllerManager
    let releaseStart: () => void = () => {}
    const started = new Promise<void>((resolve) => {
      releaseStart = resolve
    })
    const start = YargNetworkListener.prototype.start
    jest.spyOn(YargNetworkListener.prototype, 'start').mockImplementation(async function (
      this: YargNetworkListener,
    ) {
      await started
      await start.call(this)
    })
    const enabling = m.enableYarg().catch(() => {})
    await time.advance(50)

    holdInputStops(m)
    m.handleUncaughtException(new Error('frame path threw'))
    await time.advance(50)
    releaseStart()
    await settle(enabling)
    expect(m.getListenerLifecycle().yargRb3.getIsYargEnabled()).toBe(true)
    const yarg = socketOn(36107)
    const during = await watch(1500, () => {
      yarg.emit('message', yargFrame())
    })

    expect(litRows(during)).toEqual([])
  })
})
