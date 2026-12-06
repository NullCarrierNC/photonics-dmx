/**
 * Tests for YargNetworkListener: lifecycle (start/stop), passive strobe shutdown,
 * identical-frame throttling (30 Hz), and immediate forwarding of changed frames.
 * UDP socket is mocked.
 */

import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { YargNetworkListener } from '../../listeners/YARG/YargNetworkListener'
import type { CueRuntime } from '../../cueHandlers/CueRuntime'
import { CueData, CueType, defaultCueData, DrumNoteType } from '../../cues/types/cueTypes'
import { BeatByte, KeyFrameByte, SceneIndexByte } from '../../listeners/YARG/yargTypes'
import {
  buildYargPacket,
  buildYargShutdownPacket,
  type YargPacketFieldValues,
} from '../helpers/yargPacket'
import { FRAME_KEEPALIVE_MS } from '../../listeners/YARG/yargFrameDispatch'
import type { CueLifetimeSchedulePayload } from '../../listeners/YARG/cueLifetime'
import { DEFAULT_STROBE_WATCHDOG_MS } from '../../processors/strobeWatchdog'
import { resetLogConfiguration, setLogSink, setMinLogLevel } from '../../../shared/logger'
import { CueRegistry } from '../../cues/registries/CueRegistry'
import { CueStyle, type INetCue } from '../../cues/interfaces/INetCue'
import type { ICueGroup } from '../../cues/interfaces/INetCueGroup'

function deserializePacket(listener: YargNetworkListener, buffer: Buffer): void {
  ;(listener as unknown as { deserializePacket(buf: Buffer): void }).deserializePacket(buffer)
}

/** One frame at the 80 Hz rate YARG sends. */
const YARG_FRAME_MS = 1000 / 80

/** A v5 gameplay frame carrying no pulse unless `fields` sets one. */
function pulsePacket(fields: Partial<YargPacketFieldValues>): Buffer {
  return buildYargPacket({
    datagramVersion: 5,
    scene: SceneIndexByte.Gameplay,
    beat: BeatByte.Off,
    keyframe: KeyFrameByte.Off,
    bonusEffect: false,
    playerStarPower: [],
    ...fields,
  })
}

class YargNetworkListenerMinV2 extends YargNetworkListener {
  protected override getMinSupportedDatagramVersion(): number {
    return 2
  }
}

class MockCueHandler implements CueRuntime {
  public notifySongStart = jest.fn()
  public notifySongEnd = jest.fn()
  public handleBeat = jest.fn()
  public handleMeasure = jest.fn()
  public handleKeyframeFirst = jest.fn()
  public handleKeyframeNext = jest.fn()
  public handleKeyframePrevious = jest.fn()
  /** Every cue dispatch but the star power slot's. */
  public cues = jest.fn(async (_cueType: CueType, _parameters: CueData): Promise<void> => {})
  /** The frames handed to the star power slot. */
  public starPowerFrames = jest.fn((_parameters: CueData): void => {})
  public handleCue = (cueType: CueType, parameters: CueData): Promise<void> => {
    if (cueType !== CueType.StarPower) return this.cues(cueType, parameters)
    this.starPowerFrames(parameters)
    return Promise.resolve()
  }
  public handleDrumNote = jest.fn()
  public handleGuitarNote = jest.fn()
  public handleBassNote = jest.fn()
  public handleKeysNote = jest.fn()
  public handleVocalNote = jest.fn()
  public stopActiveStrobe = jest.fn()
  public stopStarPower = jest.fn()
  public resetSessionState = jest.fn()
  public handleSongEvent = jest.fn()
  public requestMotionRepick = jest.fn()
  public expireCueSelection = jest.fn((_cueType: CueType): void => {})
}

const mockBind = jest.fn((_port: number, callback: () => void) => {
  callback()
})
const defaultMockClose = (callback?: () => void) => {
  if (callback) callback()
}
const mockClose = jest.fn(defaultMockClose)
const mockOn = jest.fn()

jest.mock('dgram', () => ({
  createSocket: jest.fn(() => ({
    bind: mockBind,
    close: mockClose,
    on: mockOn,
  })),
}))

describe('YargNetworkListener', () => {
  let cueHandler: MockCueHandler
  let listener: YargNetworkListener

  beforeEach(() => {
    jest.clearAllMocks()
    cueHandler = new MockCueHandler()
    listener = new YargNetworkListener(cueHandler)
  })

  afterEach(async () => {
    if (listener) {
      await listener.shutdown()
    }
  })

  it('constructs with a cue handler', () => {
    expect(listener).toBeDefined()
  })

  it('start binds the UDP socket and sets listening state', async () => {
    await listener.start()
    expect(mockBind).toHaveBeenCalledWith(36107, expect.any(Function))
    await listener.stop()
    expect(mockClose).toHaveBeenCalled()
  })

  it('stop closes the socket', async () => {
    await listener.start()
    await listener.stop()
    expect(mockClose).toHaveBeenCalled()
  })

  it('shutdown calls stop', async () => {
    await listener.start()
    await listener.shutdown()
    expect(mockClose).toHaveBeenCalled()
  })

  it('stop() Promise resolves only when the dgram close callback runs', async () => {
    const pending: Array<() => void> = []
    mockClose.mockImplementationOnce((cb?: () => void) => {
      if (cb) pending.push(() => cb())
    })
    await listener.start()
    const stopP = listener.stop()
    let resolved = false
    stopP.then(
      () => {
        resolved = true
      },
      () => {
        resolved = true
      },
    )
    await Promise.resolve()
    expect(resolved).toBe(false)
    expect(pending).toHaveLength(1)
    pending[0]!()
    await stopP
    expect(resolved).toBe(true)
    mockClose.mockImplementation(defaultMockClose)
  })

  it('rejects a start still binding when it is stopped, and binds again on the next start', async () => {
    let lateBind: (() => void) | undefined
    mockBind.mockImplementationOnce((_port: number, callback: () => void) => {
      lateBind = callback
    })
    const first = listener.start()

    await listener.stop()
    await expect(first).rejects.toThrow()
    lateBind?.()
    await listener.start()

    expect(mockBind).toHaveBeenCalledTimes(2)
  })

  it('second start after await stop re-binds the UDP port', async () => {
    await listener.start()
    await listener.stop()
    mockBind.mockClear()
    await listener.start()
    expect(mockBind).toHaveBeenCalledWith(36107, expect.any(Function))
  })

  describe('passive strobe shutdown', () => {
    it('when previous frame had active strobe and current frame has no active strobe, emits Strobe_Off', () => {
      const frameWithStrobe: CueData = {
        ...defaultCueData,
        lightingCue: CueType.Default,
        strobeState: 'Strobe_Slow',
        beat: 'Off',
        keyframe: 'Off',
      }
      const frameWithoutStrobe: CueData = {
        ...defaultCueData,
        lightingCue: CueType.Default,
        strobeState: 'Strobe_Off',
        beat: 'Off',
        keyframe: 'Off',
      }

      listener.processCueData(frameWithStrobe)
      expect(cueHandler.cues).toHaveBeenCalledWith(CueType.Default, frameWithStrobe)
      expect(cueHandler.cues).toHaveBeenCalledWith(CueType.Strobe_Slow, frameWithStrobe)

      listener.processCueData(frameWithoutStrobe)
      expect(cueHandler.cues).toHaveBeenCalledWith(CueType.Strobe_Off, frameWithoutStrobe)
    })

    it('when previous frame had active strobe and current frame has only primary cue, emits Strobe_Off and primary cue', () => {
      const frameWithStrobe: CueData = {
        ...defaultCueData,
        lightingCue: CueType.Default,
        strobeState: 'Strobe_Slow',
        beat: 'Off',
        keyframe: 'Off',
      }
      const framePrimaryOnly: CueData = {
        ...defaultCueData,
        lightingCue: CueType.Sweep,
        strobeState: 'Strobe_Off',
        beat: 'Off',
        keyframe: 'Off',
      }

      listener.processCueData(frameWithStrobe)
      listener.processCueData(framePrimaryOnly)

      const handleCueCalls = (cueHandler.cues as jest.Mock).mock.calls
      expect(handleCueCalls[handleCueCalls.length - 2][0]).toBe(CueType.Sweep)
      expect(handleCueCalls[handleCueCalls.length - 1][0]).toBe(CueType.Strobe_Off)
    })

    it('stops active strobe via session reset on shutdown before clearing listener history', () => {
      const frameWithStrobe: CueData = {
        ...defaultCueData,
        lightingCue: CueType.Default,
        strobeState: 'Strobe_Slow',
        beat: 'Off',
        keyframe: 'Off',
      }

      listener.processCueData(frameWithStrobe)
      cueHandler.resetSessionState.mockClear()

      deserializePacket(listener, buildYargShutdownPacket())
      expect(cueHandler.resetSessionState).toHaveBeenCalledTimes(1)
    })
  })

  describe('lighting cue dispatch guard', () => {
    it('dispatches a known lighting cue', () => {
      listener.processCueData({ ...defaultCueData, lightingCue: CueType.Frenzy })
      expect(cueHandler.cues).toHaveBeenCalledWith(
        CueType.Frenzy,
        expect.objectContaining({ lightingCue: CueType.Frenzy }),
      )
    })

    it('warns once per unrecognised lighting cue value however many frames carry it', () => {
      const warnings: string[] = []
      setMinLogLevel('debug')
      setLogSink((entry) => {
        if (entry.level === 'warn') warnings.push(entry.message)
      })
      jest.useFakeTimers()
      jest.setSystemTime(0)
      try {
        for (let i = 0; i < 60; i++) {
          listener.processCueData({ ...defaultCueData, lightingCue: 'Unknown (99)' })
          jest.advanceTimersByTime(FRAME_KEEPALIVE_MS + 1)
        }
        listener.processCueData({ ...defaultCueData, lightingCue: 'Unknown (98)' })
      } finally {
        jest.useRealTimers()
        resetLogConfiguration()
      }

      expect(warnings.filter((w) => w.includes('Unknown (99)'))).toHaveLength(1)
      expect(warnings.filter((w) => w.includes('Unknown (98)'))).toHaveLength(1)
    })

    it('drops an unrecognised lighting cue value instead of dispatching it', () => {
      listener.processCueData({ ...defaultCueData, lightingCue: 'Unknown (99)' })
      const dispatched = (cueHandler.cues as jest.Mock).mock.calls.map((c) => c[0])
      expect(dispatched).not.toContain('Unknown (99)')
    })
  })

  describe('timing events on a frame that carries a cue', () => {
    it.each([
      ['beat', { beat: 'Strong' }, 'handleBeat'],
      ['measure', { beat: 'Measure' }, 'handleMeasure'],
      ['keyframe', { keyframe: 'Next' }, 'handleKeyframeNext'],
    ] as const)('dispatches the cue before the %s it arrives on', (_, timing, handlerName) => {
      listener.processCueData({
        ...defaultCueData,
        currentScene: 'Gameplay',
        lightingCue: CueType.Verse,
        ...timing,
      })

      const cueAt = cueHandler.cues.mock.invocationCallOrder[0]
      const eventAt = cueHandler[handlerName].mock.invocationCallOrder[0]
      expect(cueAt).toBeLessThan(eventAt)
    })
  })

  describe('menu cues once a song is on screen', () => {
    const dispatchedCues = (): unknown[] => cueHandler.cues.mock.calls.map((c) => c[0])

    /** Puts the listener at the menu, then clears what the menu itself dispatched. */
    const startAtTheMenu = (): void => {
      listener.processCueData({
        ...defaultCueData,
        currentScene: 'Menu',
        lightingCue: CueType.Menu,
        beat: 'Off',
        keyframe: 'Off',
      })
      cueHandler.cues.mockClear()
    }

    const frame = (
      scene: CueData['currentScene'],
      cue: CueType,
      beat: CueData['beat'],
    ): CueData => ({
      ...defaultCueData,
      currentScene: scene,
      pauseState: 'Unpaused',
      lightingCue: cue,
      beat,
      keyframe: 'Off',
    })

    it('blacks out and leaves the menu cue alone while gameplay is running', () => {
      startAtTheMenu()

      listener.processCueData(frame('Gameplay', CueType.Menu, 'Off'))
      listener.processCueData(frame('Gameplay', CueType.Menu, 'Strong'))
      listener.processCueData(frame('Gameplay', CueType.Menu, 'Off'))

      expect(dispatchedCues()).toEqual([CueType.Blackout_Fast])
    })

    it('dispatches the chart cue that follows it', () => {
      startAtTheMenu()

      listener.processCueData(frame('Gameplay', CueType.Menu, 'Off'))
      listener.processCueData(frame('Gameplay', CueType.Menu, 'Strong'))
      listener.processCueData(frame('Gameplay', CueType.Verse, 'Off'))

      expect(dispatchedCues()).toEqual([CueType.Blackout_Fast, CueType.Verse])
    })

    it('dispatches the menu cue while the menu is showing', () => {
      listener.processCueData(frame('Menu', CueType.Menu, 'Off'))

      expect(cueHandler.cues).toHaveBeenCalledWith(
        CueType.Menu,
        expect.objectContaining({ currentScene: 'Menu' }),
      )
    })

    it('leaves practice mode alone', () => {
      startAtTheMenu()

      listener.processCueData(frame('Practice', CueType.Menu, 'Off'))

      expect(dispatchedCues()).toContain(CueType.Menu)
    })

    it.each([CueType.Blackout_Fast, CueType.NoCue])(
      'still dispatches %s while gameplay is running',
      (cue) => {
        startAtTheMenu()
        listener.processCueData(frame('Gameplay', CueType.Menu, 'Off'))
        listener.processCueData(frame('Gameplay', CueType.Menu, 'Strong'))
        cueHandler.cues.mockClear()

        listener.processCueData(frame('Gameplay', cue, 'Off'))

        expect(dispatchedCues()).toEqual([cue])
      },
    )
  })

  describe('scene transitions (song start / song end)', () => {
    it('calls notifySongStart when transitioning Menu -> Gameplay', () => {
      const notifySongStartSpy = jest.spyOn(cueHandler, 'notifySongStart')
      const notifySongEndSpy = jest.spyOn(cueHandler, 'notifySongEnd')

      listener.processCueData({ ...defaultCueData, currentScene: 'Menu' })
      expect(notifySongStartSpy).not.toHaveBeenCalled()

      listener.processCueData({ ...defaultCueData, currentScene: 'Gameplay' })
      listener.processCueData({ ...defaultCueData, currentScene: 'Gameplay' })
      expect(notifySongStartSpy).toHaveBeenCalledTimes(1)
      expect(notifySongEndSpy).not.toHaveBeenCalled()

      notifySongStartSpy.mockRestore()
      notifySongEndSpy.mockRestore()
    })

    it('calls notifySongEnd when transitioning Gameplay -> Score', () => {
      const notifySongStartSpy = jest.spyOn(cueHandler, 'notifySongStart')
      const notifySongEndSpy = jest.spyOn(cueHandler, 'notifySongEnd')

      listener.processCueData({ ...defaultCueData, currentScene: 'Gameplay' })
      expect(notifySongEndSpy).not.toHaveBeenCalled()

      listener.processCueData({ ...defaultCueData, currentScene: 'Score' })
      listener.processCueData({ ...defaultCueData, currentScene: 'Score' })
      expect(notifySongEndSpy).toHaveBeenCalledTimes(1)

      notifySongStartSpy.mockRestore()
      notifySongEndSpy.mockRestore()
    })

    it('calls notifySongEnd when transitioning Gameplay -> Menu', () => {
      const notifySongEndSpy = jest.spyOn(cueHandler, 'notifySongEnd')

      listener.processCueData({ ...defaultCueData, currentScene: 'Gameplay' })
      listener.processCueData({ ...defaultCueData, currentScene: 'Menu' })
      listener.processCueData({ ...defaultCueData, currentScene: 'Menu' })
      expect(notifySongEndSpy).toHaveBeenCalledTimes(1)

      notifySongEndSpy.mockRestore()
    })

    it('keeps the song running through a single datagram off Gameplay', () => {
      const venueChanges: string[] = []
      listener = new YargNetworkListener(cueHandler, {
        onVenuePostProcessing: (state) => venueChanges.push(state),
      })
      const songFrame = (scene: CueData['currentScene']): CueData => ({
        ...defaultCueData,
        currentScene: scene,
        lightingCue: CueType.Frenzy,
        postProcessing: 'Bloom',
      })
      listener.processCueData({ ...defaultCueData, currentScene: 'Menu' })
      listener.processCueData(songFrame('Gameplay'))
      listener.processCueData(songFrame('Gameplay'))
      cueHandler.cues.mockClear()
      venueChanges.length = 0

      listener.processCueData({ ...songFrame('Menu'), lightingCue: CueType.Menu })
      listener.processCueData(songFrame('Gameplay'))

      expect(cueHandler.notifySongEnd).not.toHaveBeenCalled()
      expect(cueHandler.notifySongStart).toHaveBeenCalledTimes(1)
      expect(cueHandler.cues.mock.calls.map((c) => c[0])).toEqual([CueType.Frenzy])
      expect(venueChanges).toEqual([])
    })

    it('ends the song on the second datagram off Gameplay', () => {
      listener.processCueData({ ...defaultCueData, currentScene: 'Gameplay' })

      listener.processCueData({ ...defaultCueData, currentScene: 'Score' })
      expect(cueHandler.notifySongEnd).not.toHaveBeenCalled()
      listener.processCueData({ ...defaultCueData, currentScene: 'Score' })

      expect(cueHandler.notifySongEnd).toHaveBeenCalledTimes(1)
    })

    it('ends the song before the fade when YARG quits during gameplay', () => {
      listener.processCueData({ ...defaultCueData, currentScene: 'Menu' })
      listener.processCueData({ ...defaultCueData, currentScene: 'Gameplay' })
      listener.processCueData({ ...defaultCueData, currentScene: 'Gameplay' })
      cueHandler.cues.mockClear()

      deserializePacket(listener, buildYargShutdownPacket())

      expect(cueHandler.notifySongEnd).toHaveBeenCalledTimes(1)
      expect(cueHandler.notifySongEnd.mock.invocationCallOrder[0]).toBeLessThan(
        cueHandler.cues.mock.invocationCallOrder[0],
      )
    })

    it('ends a song once when YARG quits from the score screen that followed it', () => {
      listener.processCueData({ ...defaultCueData, currentScene: 'Gameplay' })
      listener.processCueData({ ...defaultCueData, currentScene: 'Score' })
      listener.processCueData({ ...defaultCueData, currentScene: 'Score' })

      deserializePacket(listener, buildYargShutdownPacket())

      expect(cueHandler.notifySongEnd).toHaveBeenCalledTimes(1)
    })

    it('keeps the menu through a single datagram in Gameplay', () => {
      listener.processCueData({ ...defaultCueData, currentScene: 'Menu' })

      listener.processCueData({ ...defaultCueData, currentScene: 'Gameplay' })
      expect(cueHandler.notifySongStart).not.toHaveBeenCalled()
      listener.processCueData({ ...defaultCueData, currentScene: 'Gameplay' })

      expect(cueHandler.notifySongStart).toHaveBeenCalledTimes(1)
    })

    /** A frame that asks for a look, a strobe, a beat and a keyframe at once. */
    const busyFrame = (
      currentScene: CueData['currentScene'],
      lightingCue: CueType,
      strobeState: CueData['strobeState'],
    ): CueData => ({
      ...defaultCueData,
      currentScene,
      lightingCue,
      strobeState,
      beat: 'Strong',
      keyframe: 'Next',
    })

    const expectNothingDispatched = (): void => {
      expect(cueHandler.cues).not.toHaveBeenCalled()
      expect(cueHandler.handleBeat).not.toHaveBeenCalled()
      expect(cueHandler.handleKeyframeNext).not.toHaveBeenCalled()
    }

    it('dispatches nothing from the datagram that opens a song', () => {
      listener.processCueData({ ...defaultCueData, currentScene: 'Menu' })
      cueHandler.cues.mockClear()

      listener.processCueData(busyFrame('Gameplay', CueType.Verse, 'Strobe_Fast'))
      expectNothingDispatched()
      listener.processCueData(busyFrame('Gameplay', CueType.Verse, 'Strobe_Fast'))

      expect(cueHandler.cues.mock.calls.map((c) => c[0])).toEqual([
        CueType.Blackout_Fast,
        CueType.Verse,
        CueType.Strobe_Fast,
      ])
      expect(cueHandler.notifySongStart.mock.invocationCallOrder[0]).toBeLessThan(
        cueHandler.cues.mock.invocationCallOrder[1],
      )
      expect(cueHandler.handleBeat).toHaveBeenCalledTimes(1)
      expect(cueHandler.handleKeyframeNext).toHaveBeenCalledTimes(1)
    })

    it('dispatches nothing from the first datagram off Gameplay', () => {
      listener.processCueData(busyFrame('Gameplay', CueType.Verse, 'Strobe_Fast'))
      jest.clearAllMocks()

      listener.processCueData(busyFrame('Score', CueType.Menu, 'Strobe_Off'))
      expectNothingDispatched()
      listener.processCueData(busyFrame('Score', CueType.Menu, 'Strobe_Off'))

      expect(cueHandler.notifySongEnd).toHaveBeenCalledTimes(1)
      expect(cueHandler.cues.mock.calls.map((c) => c[0])).toEqual([
        CueType.Menu,
        CueType.Strobe_Off,
      ])
    })

    it('starts no second song for one late Gameplay datagram after a song ends', () => {
      const scene = (currentScene: CueData['currentScene']): void =>
        listener.processCueData({ ...defaultCueData, currentScene })
      scene('Menu')
      scene('Gameplay')
      scene('Gameplay')
      scene('Score')
      scene('Score')

      scene('Gameplay')
      scene('Score')
      scene('Score')

      expect(cueHandler.notifySongStart).toHaveBeenCalledTimes(1)
      expect(cueHandler.notifySongEnd).toHaveBeenCalledTimes(1)
      const blackouts = cueHandler.cues.mock.calls.filter((c) => c[0] === CueType.Blackout_Fast)
      expect(blackouts).toHaveLength(1)
    })

    it.each(['Menu', 'Practice'] as const)('ends no song when YARG quits from %s', (scene) => {
      listener.processCueData({ ...defaultCueData, currentScene: scene })

      deserializePacket(listener, buildYargShutdownPacket())

      expect(cueHandler.notifySongEnd).not.toHaveBeenCalled()
    })
  })

  describe('datagram version handling', () => {
    it('emits yarg-error with shutdown message when datagramVersion is 0', () => {
      const onError = jest.fn()
      listener.on('yarg-error', onError)

      deserializePacket(listener, buildYargShutdownPacket())

      expect(onError).toHaveBeenCalledTimes(1)
      expect(onError).toHaveBeenCalledWith({
        type: 'yarg-shutdown',
        message: 'YARG Has Shutdown',
        datagramVersion: 0,
      })
      expect(cueHandler.cues).not.toHaveBeenCalled()
    })

    it('fades the rig out when YARG quits during a song', () => {
      listener.processCueData({
        ...defaultCueData,
        currentScene: 'Gameplay',
        lightingCue: CueType.Verse,
      })
      cueHandler.cues.mockClear()

      deserializePacket(listener, buildYargShutdownPacket())

      expect(cueHandler.cues).toHaveBeenCalledTimes(1)
      expect(cueHandler.cues).toHaveBeenCalledWith(
        CueType.Blackout_Slow,
        expect.objectContaining({ lightingCue: CueType.Blackout_Slow }),
      )
      expect(cueHandler.resetSessionState.mock.invocationCallOrder[0]).toBeLessThan(
        cueHandler.cues.mock.invocationCallOrder[0],
      )
    })

    it('warns once of an unrecognised format after a run of older-version packets', async () => {
      const strictListener = new YargNetworkListenerMinV2(cueHandler)
      const onError = jest.fn()
      const onFormat = jest.fn()
      strictListener.on('yarg-error', onError)
      strictListener.on('packet-format-unrecognised', onFormat)

      for (let i = 0; i < 40; i++) {
        deserializePacket(
          strictListener,
          buildYargPacket({ datagramVersion: 1, bpm: 120 + i, playerStarPower: [] }),
        )
      }

      expect(onFormat).toHaveBeenCalledTimes(1)
      expect(onFormat).toHaveBeenCalledWith({ datagramVersion: 1 })
      expect(onError).not.toHaveBeenCalled()
      expect(cueHandler.cues).not.toHaveBeenCalled()

      await strictListener.shutdown()
    })

    it('logs each rejection reason once', () => {
      const warnings: string[] = []
      setLogSink((entry) => {
        if (entry.level === 'warn') warnings.push(entry.message)
      })
      try {
        for (let i = 0; i < 30; i++) {
          deserializePacket(listener, Buffer.from(`not a yarg packet ${i}`))
        }
      } finally {
        resetLogConfiguration()
      }

      expect(warnings.filter((w) => w.startsWith('Invalid YARG packet'))).toHaveLength(1)
    })

    it('warns with no version when the packets are rejected before their version is read', () => {
      const onFormat = jest.fn()
      listener.on('packet-format-unrecognised', onFormat)

      for (let i = 0; i < 20; i++) {
        deserializePacket(listener, Buffer.from(`not a yarg packet ${i}`))
      }

      expect(onFormat).toHaveBeenCalledWith({ datagramVersion: undefined })
    })

    it('stays quiet while YARG packets are accepted', () => {
      const onFormat = jest.fn()
      listener.on('packet-format-unrecognised', onFormat)

      deserializePacket(listener, pulsePacket({ bpm: 90 }))
      for (let i = 0; i < 40; i++) {
        deserializePacket(listener, Buffer.from(`stray datagram ${i}`))
      }

      expect(onFormat).not.toHaveBeenCalled()
    })

    it('announces the stream readable on the first accepted packet after a warning', () => {
      const onFormat = jest.fn()
      const onReadable = jest.fn()
      listener.on('packet-format-unrecognised', onFormat)
      listener.on('packet-format-readable', onReadable)

      for (let i = 0; i < 20; i++) {
        deserializePacket(listener, Buffer.from(`not a yarg packet ${i}`))
      }
      expect(onReadable).not.toHaveBeenCalled()
      deserializePacket(listener, pulsePacket({ bpm: 90 }))
      deserializePacket(listener, pulsePacket({ bpm: 91 }))

      expect(onReadable).toHaveBeenCalledTimes(1)
      for (let i = 0; i < 20; i++) {
        deserializePacket(listener, Buffer.from(`not a yarg packet again ${i}`))
      }
      expect(onFormat).toHaveBeenCalledTimes(1)
    })

    it('warns of an unrecognised format once per listener session', async () => {
      listener = new YargNetworkListenerMinV2(cueHandler)
      const onFormat = jest.fn()
      listener.on('packet-format-unrecognised', onFormat)
      const oldPackets = (): void => {
        for (let i = 0; i < 40; i++) {
          deserializePacket(
            listener,
            buildYargPacket({ datagramVersion: 1, bpm: 120 + i, playerStarPower: [] }),
          )
        }
      }

      await listener.start()
      oldPackets()
      expect(onFormat).toHaveBeenCalledTimes(1)

      await listener.stop()
      await listener.start()
      oldPackets()
      expect(onFormat).toHaveBeenCalledTimes(2)
    })
  })

  describe('beat-byte decode', () => {
    function buildPacketWithBeat(beatByte: number, datagramVersion = 3): Buffer {
      return buildYargPacket({
        datagramVersion,
        beat: beatByte,
        playerStarPower: [],
      })
    }

    // Wire protocol per YARG.Core BeatlineType (verified against live YARG output):
    // Measure=0, Strong=1, Weak=2, with 3 used as the no-beat sentinel ("Off").
    // NOTE: YALCY's published BeatByte enum (Off=0, Measure=1, ...) disagrees with the
    // wire and is incorrect; mapping that way fires measures on every strong beat.
    it('byte 0 (Measure / downbeat) fires handleMeasure only', () => {
      deserializePacket(listener, buildPacketWithBeat(0))
      expect(cueHandler.handleMeasure).toHaveBeenCalledTimes(1)
      expect(cueHandler.handleBeat).not.toHaveBeenCalled()
    })

    it('byte 1 (Strong beat) fires handleBeat only', () => {
      deserializePacket(listener, buildPacketWithBeat(1))
      expect(cueHandler.handleBeat).toHaveBeenCalledTimes(1)
      expect(cueHandler.handleMeasure).not.toHaveBeenCalled()
    })

    it('byte 2 (Weak subdivision) fires neither handleMeasure nor handleBeat', () => {
      deserializePacket(listener, buildPacketWithBeat(2))
      expect(cueHandler.handleMeasure).not.toHaveBeenCalled()
      expect(cueHandler.handleBeat).not.toHaveBeenCalled()
    })

    it('byte 3 (Off / no beat this frame) fires neither handleMeasure nor handleBeat', () => {
      deserializePacket(listener, buildPacketWithBeat(3))
      expect(cueHandler.handleMeasure).not.toHaveBeenCalled()
      expect(cueHandler.handleBeat).not.toHaveBeenCalled()
    })

    it('decodes v5 beat at offset 40', () => {
      deserializePacket(listener, buildPacketWithBeat(BeatByte.Strong, 5))
      expect(cueHandler.handleBeat).toHaveBeenCalledTimes(1)
    })
  })

  describe('queue-aware dispatch', () => {
    beforeEach(() => {
      jest.useFakeTimers()
      jest.setSystemTime(0)
    })

    afterEach(() => {
      jest.useRealTimers()
    })

    const inertFrame = (): CueData => ({
      ...defaultCueData,
      datagramVersion: 3,
      lightingCue: CueType.Frenzy,
      strobeState: 'Strobe_Off',
      beat: 'Off',
      keyframe: 'Off',
      bonusEffect: false,
      drumNotes: [],
    })

    it('forwards a byte-identical Strong beat packet repeated one frame later', () => {
      const packet = pulsePacket({ beat: BeatByte.Strong })
      deserializePacket(listener, packet)
      jest.advanceTimersByTime(YARG_FRAME_MS)
      deserializePacket(listener, Buffer.from(packet))
      expect(cueHandler.handleBeat).toHaveBeenCalledTimes(2)
    })

    it('forwards a byte-identical keyframe Next packet repeated one frame later', () => {
      const packet = pulsePacket({ keyframe: KeyFrameByte.KeyframeNext })
      deserializePacket(listener, packet)
      jest.advanceTimersByTime(YARG_FRAME_MS)
      deserializePacket(listener, Buffer.from(packet))
      expect(cueHandler.handleKeyframeNext).toHaveBeenCalledTimes(2)
    })

    it('does not forward on fog countdown alone within keepalive window', () => {
      const frameA: CueData = {
        ...inertFrame(),
        fogRemainingCentiseconds: 1000,
      }
      const frameB: CueData = {
        ...inertFrame(),
        fogRemainingCentiseconds: 999,
      }
      listener.processCueData(frameA)
      cueHandler.cues.mockClear()
      listener.processCueData(frameB)
      expect(cueHandler.cues).not.toHaveBeenCalled()
    })

    it('does not forward on a star power meter change alone within keepalive window', () => {
      const frameA: CueData = {
        ...inertFrame(),
        playerStarPower: [{ amount: 200, isActive: true }],
        starPowerActiveCount: 1,
        starPowerMaxPercent: 78,
      }
      const frameB: CueData = {
        ...inertFrame(),
        playerStarPower: [{ amount: 100, isActive: true }],
        starPowerActiveCount: 1,
        starPowerMaxPercent: 39,
      }
      listener.processCueData(frameA)
      cueHandler.cues.mockClear()
      listener.processCueData(frameB)
      expect(cueHandler.cues).not.toHaveBeenCalled()
    })

    it("forwards a frame where a player's star power goes on or off", () => {
      const off: CueData = {
        ...inertFrame(),
        playerStarPower: [
          { amount: 200, isActive: false },
          { amount: 50, isActive: false },
        ],
        starPowerActiveCount: 0,
      }
      const on: CueData = {
        ...off,
        playerStarPower: [
          { amount: 200, isActive: false },
          { amount: 50, isActive: true },
        ],
        starPowerActiveCount: 1,
      }
      listener.processCueData(off)
      cueHandler.cues.mockClear()
      cueHandler.starPowerFrames.mockClear()

      listener.processCueData(on)
      listener.processCueData({ ...off })

      expect(cueHandler.cues).toHaveBeenCalledTimes(2)
      expect(cueHandler.starPowerFrames).toHaveBeenCalledTimes(2)
    })

    it('forwards one keepalive cue tick per FRAME_KEEPALIVE_MS on inert traffic', () => {
      const frame = inertFrame()
      listener.processCueData(frame)
      cueHandler.cues.mockClear()

      for (let i = 0; i < 30; i++) {
        jest.advanceTimersByTime(FRAME_KEEPALIVE_MS + 1)
        listener.processCueData({ ...frame })
        expect(cueHandler.cues.mock.calls.length).toBe(i + 1)
      }
    })

    it('forwards about 27 lifecycle keepalive ticks per second under 80 Hz inert traffic', () => {
      const frame = inertFrame()
      const yargPacketIntervalMs = 1000 / 80
      listener.processCueData(frame)
      cueHandler.cues.mockClear()

      for (let i = 0; i < 80; i++) {
        jest.advanceTimersByTime(yargPacketIntervalMs)
        listener.processCueData({ ...frame })
      }

      // 80 Hz sampling with a ~33 ms keepalive gate yields ~26 to 27 lifecycle forwards per second.
      expect(cueHandler.cues.mock.calls.length).toBeGreaterThanOrEqual(26)
      expect(cueHandler.cues.mock.calls.length).toBeLessThanOrEqual(27)
    })

    it('forwards every adjacent bonusEffect pulse frame', () => {
      const frame: CueData = {
        ...inertFrame(),
        bonusEffect: true,
      }
      listener.processCueData(frame)
      cueHandler.cues.mockClear()

      listener.processCueData({ ...frame })
      listener.processCueData({ ...frame })

      expect(cueHandler.cues).toHaveBeenCalledTimes(2)
    })
  })

  describe('duplicate datagrams', () => {
    beforeEach(() => {
      jest.useFakeTimers()
      jest.setSystemTime(0)
    })

    afterEach(() => {
      jest.useRealTimers()
    })

    it.each([
      ['Strong beat', { beat: BeatByte.Strong }, 'handleBeat'],
      ['measure', { beat: BeatByte.Measure }, 'handleMeasure'],
      ['keyframe First', { keyframe: KeyFrameByte.KeyframeFirst }, 'handleKeyframeFirst'],
      ['keyframe Next', { keyframe: KeyFrameByte.KeyframeNext }, 'handleKeyframeNext'],
      ['keyframe Previous', { keyframe: KeyFrameByte.KeyframePrevious }, 'handleKeyframePrevious'],
    ] as const)('raises a %s datagram delivered twice within 1 ms once', (_, fields, handler) => {
      const packet = pulsePacket(fields)
      deserializePacket(listener, packet)
      jest.advanceTimersByTime(0.5)
      deserializePacket(listener, Buffer.from(packet))
      expect(cueHandler[handler]).toHaveBeenCalledTimes(1)
    })

    it('ticks the cue once for a bonus datagram delivered twice within 1 ms', () => {
      const packet = pulsePacket({ bonusEffect: true })
      deserializePacket(listener, packet)
      cueHandler.cues.mockClear()
      jest.advanceTimersByTime(0.5)
      deserializePacket(listener, Buffer.from(packet))
      expect(cueHandler.cues).not.toHaveBeenCalled()
    })

    it('forwards two different datagrams arriving within 1 ms', () => {
      deserializePacket(listener, pulsePacket({ beat: BeatByte.Strong }))
      deserializePacket(
        listener,
        pulsePacket({ beat: BeatByte.Strong, keyframe: KeyFrameByte.KeyframeNext }),
      )
      expect(cueHandler.handleBeat).toHaveBeenCalledTimes(2)
      expect(cueHandler.handleKeyframeNext).toHaveBeenCalledTimes(1)
    })

    it('times the window from the datagram it accepted', () => {
      const packet = pulsePacket({ beat: BeatByte.Strong })
      deserializePacket(listener, packet)
      jest.advanceTimersByTime(4)
      deserializePacket(listener, Buffer.from(packet))
      jest.advanceTimersByTime(4)
      deserializePacket(listener, Buffer.from(packet))
      expect(cueHandler.handleBeat).toHaveBeenCalledTimes(2)
    })

    it('drops a copy arriving on the socket within 1 ms', async () => {
      await listener.start()
      const onMessage = mockOn.mock.calls.find(([event]) => event === 'message')?.[1] as (
        msg: Buffer,
      ) => void
      const packet = pulsePacket({ beat: BeatByte.Strong })
      onMessage(packet)
      onMessage(Buffer.from(packet))
      expect(cueHandler.handleBeat).toHaveBeenCalledTimes(1)
    })

    it('accepts the same datagram again once the listener restarts', async () => {
      const packet = pulsePacket({ beat: BeatByte.Strong })
      await listener.start()
      deserializePacket(listener, packet)
      await listener.stop()
      await listener.start()
      deserializePacket(listener, Buffer.from(packet))
      expect(cueHandler.handleBeat).toHaveBeenCalledTimes(2)
    })

    it('reports a shutdown datagram delivered twice once', () => {
      const onError = jest.fn()
      listener.on('yarg-error', onError)
      deserializePacket(listener, buildYargShutdownPacket())
      deserializePacket(listener, buildYargShutdownPacket())
      expect(onError).toHaveBeenCalledTimes(1)
    })
  })

  describe('YARG session input-edge reset', () => {
    it('resets listener and handler edge baselines on shutdown so the same note can fire again', () => {
      const frame: CueData = {
        ...defaultCueData,
        lightingCue: CueType.Default,
        beat: 'Off',
        keyframe: 'Off',
        drumNotes: [DrumNoteType.Kick],
      }
      listener.processCueData(frame)
      listener.processCueData({ ...frame })
      expect(cueHandler.handleDrumNote).toHaveBeenCalledTimes(1)

      deserializePacket(listener, buildYargShutdownPacket())
      expect(cueHandler.resetSessionState).toHaveBeenCalledTimes(1)

      cueHandler.handleDrumNote.mockClear()
      listener.processCueData(frame)
      expect(cueHandler.handleDrumNote).toHaveBeenCalledTimes(1)
    })

    it('resets edge baselines when the listener restarts', async () => {
      const frame: CueData = {
        ...defaultCueData,
        lightingCue: CueType.Default,
        beat: 'Off',
        keyframe: 'Off',
        drumNotes: [DrumNoteType.Kick],
      }
      await listener.start()
      listener.processCueData(frame)
      listener.processCueData({ ...frame })
      expect(cueHandler.handleDrumNote).toHaveBeenCalledTimes(1)

      await listener.stop()
      cueHandler.resetSessionState.mockClear()
      cueHandler.handleDrumNote.mockClear()
      await listener.start()

      expect(cueHandler.resetSessionState).toHaveBeenCalledTimes(1)
      listener.processCueData(frame)
      expect(cueHandler.handleDrumNote).toHaveBeenCalledTimes(1)
    })
  })

  describe('instrument rising edges', () => {
    it('fires handleDrumNote once for a sticky kick bitmask', () => {
      const frame: CueData = {
        ...defaultCueData,
        lightingCue: CueType.Default,
        beat: 'Off',
        keyframe: 'Off',
        drumNotes: [DrumNoteType.Kick],
      }
      listener.processCueData(frame)
      listener.processCueData({ ...frame })
      expect(cueHandler.handleDrumNote).toHaveBeenCalledTimes(1)
      expect(cueHandler.handleDrumNote).toHaveBeenCalledWith(DrumNoteType.Kick, frame)
    })

    it('fires again after release and re-hit', () => {
      const hit: CueData = {
        ...defaultCueData,
        lightingCue: CueType.Default,
        beat: 'Off',
        keyframe: 'Off',
        drumNotes: [DrumNoteType.Kick],
      }
      const release: CueData = { ...hit, drumNotes: [] }
      listener.processCueData(hit)
      listener.processCueData(release)
      listener.processCueData(hit)
      expect(cueHandler.handleDrumNote).toHaveBeenCalledTimes(2)
    })
  })

  describe('newer-version warning', () => {
    type YargErrorPayload = { type?: string; severity?: string; datagramVersion?: number }

    it('fires no measure from unknown version packets that keep the v5 size', () => {
      for (let i = 0; i < 10; i++) {
        deserializePacket(
          listener,
          buildYargPacket({
            datagramVersion: 6,
            beat: BeatByte.Measure,
            bpm: 120 + i,
            playerStarPower: [],
          }),
        )
      }

      expect(cueHandler.handleMeasure).not.toHaveBeenCalled()
    })

    it('counts unknown version packets towards the packet format warning', () => {
      const onFormat = jest.fn()
      listener.on('packet-format-unrecognised', onFormat)

      for (let i = 0; i < 20; i++) {
        deserializePacket(
          listener,
          buildYargPacket({ datagramVersion: 6, bpm: 120 + i, playerStarPower: [] }),
        )
      }

      expect(onFormat).toHaveBeenCalledWith({ datagramVersion: 6 })
    })

    it('emits one warning per listener session for unknown version packets', async () => {
      const onError = jest.fn()
      listener.on('yarg-error', onError)
      const buf = buildYargPacket({ datagramVersion: 6, playerStarPower: [] })

      deserializePacket(listener, buf)
      deserializePacket(
        listener,
        buildYargPacket({ datagramVersion: 6, bpm: 140, playerStarPower: [] }),
      )

      const warnings = onError.mock.calls.filter(
        (c) => (c[0] as YargErrorPayload).type === 'datagram-version-newer',
      )
      expect(warnings).toHaveLength(1)
      expect(warnings[0]![0]).toEqual(
        expect.objectContaining({
          severity: 'warning',
          datagramVersion: 6,
        }),
      )

      await listener.stop()
      await listener.start()
      onError.mockClear()
      deserializePacket(listener, buf)
      expect(
        onError.mock.calls.filter(
          (c) => (c[0] as YargErrorPayload).type === 'datagram-version-newer',
        ),
      ).toHaveLength(1)
    })
  })

  describe('cue max lifetime', () => {
    const LIFETIME_MS = 1000
    let lifetimeListener: YargNetworkListener
    let fallbackMs: number
    let countdown: CueLifetimeSchedulePayload[]

    beforeEach(async () => {
      jest.useFakeTimers()
      jest.setSystemTime(0)
      fallbackMs = 0
      countdown = []
      lifetimeListener = new YargNetworkListener(cueHandler, {
        getFallbackCueTimeMs: () => fallbackMs,
        getCueMaxLifetimeMs: () => LIFETIME_MS,
        onCueLifetimeChange: (payload) => countdown.push(payload),
      })
      await lifetimeListener.start()
    })

    afterEach(async () => {
      await lifetimeListener.shutdown()
      jest.useRealTimers()
    })

    const frame = (
      cue: CueType,
      beat: CueData['beat'],
      scene: CueData['currentScene'] = 'Gameplay',
    ): CueData => ({
      ...defaultCueData,
      currentScene: scene,
      pauseState: 'Unpaused',
      lightingCue: cue,
      beat,
      keyframe: 'Off',
    })

    it('expires a held cue on the first beat after its lifetime, before dispatching it', () => {
      lifetimeListener.processCueData(frame(CueType.Verse, 'Strong'))
      jest.advanceTimersByTime(LIFETIME_MS - 100)
      lifetimeListener.processCueData(frame(CueType.Verse, 'Measure'))
      expect(cueHandler.expireCueSelection).not.toHaveBeenCalled()

      jest.advanceTimersByTime(200)
      lifetimeListener.processCueData(frame(CueType.Verse, 'Off'))
      expect(cueHandler.expireCueSelection).not.toHaveBeenCalled()
      cueHandler.cues.mockClear()
      lifetimeListener.processCueData(frame(CueType.Verse, 'Strong'))

      expect(cueHandler.expireCueSelection).toHaveBeenCalledWith(CueType.Verse)
      expect(cueHandler.expireCueSelection.mock.invocationCallOrder[0]).toBeLessThan(
        cueHandler.cues.mock.invocationCallOrder[0]!,
      )
    })

    it('starts a new lifetime when the chart changes cue or blacks out', () => {
      lifetimeListener.processCueData(frame(CueType.Verse, 'Strong'))
      jest.advanceTimersByTime(LIFETIME_MS - 100)
      lifetimeListener.processCueData(frame(CueType.Blackout_Fast, 'Strong'))
      lifetimeListener.processCueData(frame(CueType.Verse, 'Strong'))
      jest.advanceTimersByTime(200)
      lifetimeListener.processCueData(frame(CueType.Verse, 'Measure'))

      expect(cueHandler.expireCueSelection).not.toHaveBeenCalled()
    })

    it('keeps timing the held cue across a keyframe value in the lighting-cue byte', () => {
      lifetimeListener.processCueData(frame(CueType.Verse, 'Strong'))
      jest.advanceTimersByTime(LIFETIME_MS / 2)
      lifetimeListener.processCueData(frame(CueType.Keyframe_Next, 'Off'))
      lifetimeListener.processCueData(frame(CueType.Verse, 'Off'))
      jest.advanceTimersByTime(LIFETIME_MS / 2 + 100)
      lifetimeListener.processCueData(frame(CueType.Verse, 'Strong'))

      expect(cueHandler.expireCueSelection.mock.calls).toEqual([[CueType.Verse]])
    })

    it('never expires a keyframe value held in the lighting-cue byte', () => {
      lifetimeListener.processCueData(frame(CueType.Verse, 'Strong'))
      for (let elapsed = 0; elapsed < LIFETIME_MS * 3; elapsed += 250) {
        jest.advanceTimersByTime(250)
        lifetimeListener.processCueData(
          frame(CueType.Keyframe_Next, elapsed % 500 === 0 ? 'Strong' : 'Off'),
        )
      }

      const expired = cueHandler.expireCueSelection.mock.calls.map((c) => c[0])
      expect(expired).not.toContain(CueType.Keyframe_Next)
    })

    it('reports the countdown of a held cue, then pending once its lifetime runs out', () => {
      lifetimeListener.processCueData(frame(CueType.Verse, 'Off'))
      const deadlineMs = Date.now() + LIFETIME_MS
      for (let elapsed = 0; elapsed < LIFETIME_MS + 200; elapsed += 50) {
        jest.advanceTimersByTime(50)
        lifetimeListener.processCueData(frame(CueType.Verse, 'Off'))
      }

      expect(countdown).toEqual([
        { deadlineMs, pending: false },
        { deadlineMs, pending: true },
      ])
    })

    it('clears the countdown when the chart blacks out', () => {
      lifetimeListener.processCueData(frame(CueType.Verse, 'Off'))
      lifetimeListener.processCueData(frame(CueType.Blackout_Fast, 'Off'))
      lifetimeListener.processCueData(frame(CueType.Blackout_Fast, 'Off'))

      expect(countdown.slice(1)).toEqual([{ deadlineMs: null, pending: false }])
    })

    it('times the Fallback from when it takes over the look', () => {
      fallbackMs = 2000
      lifetimeListener.processCueData(frame(CueType.Verse, 'Off'))

      jest.advanceTimersByTime(fallbackMs + 500)

      expect(cueHandler.cues).toHaveBeenCalledWith(CueType.Fallback, expect.anything())
      expect(countdown.at(-1)).toEqual({ deadlineMs: fallbackMs + LIFETIME_MS, pending: false })
    })

    it('expires the Fallback on the poll once its lifetime has run, with no beat', () => {
      fallbackMs = 5000
      lifetimeListener.processCueData(frame(CueType.Verse, 'Off'))
      jest.advanceTimersByTime(fallbackMs)
      cueHandler.cues.mockClear()

      jest.advanceTimersByTime(LIFETIME_MS)

      expect(cueHandler.expireCueSelection.mock.calls).toEqual([[CueType.Fallback]])
      expect(cueHandler.expireCueSelection.mock.invocationCallOrder[0]).toBeLessThan(
        cueHandler.cues.mock.invocationCallOrder[0]!,
      )
      expect(cueHandler.cues.mock.calls.map(([cue]) => cue)).toEqual([CueType.Fallback])
    })

    it('clears the countdown at song start and times the first cue of the song afresh', () => {
      lifetimeListener.processCueData(frame(CueType.Verse, 'Off', 'Practice'))
      jest.advanceTimersByTime(300)
      lifetimeListener.processCueData(frame(CueType.Verse, 'Off'))
      lifetimeListener.processCueData(frame(CueType.Verse, 'Off'))

      expect(countdown).toEqual([
        { deadlineMs: LIFETIME_MS, pending: false },
        { deadlineMs: null, pending: false },
        { deadlineMs: Date.now() + LIFETIME_MS, pending: false },
      ])
    })

    it('clears the countdown when the listener stops', async () => {
      lifetimeListener.processCueData(frame(CueType.Verse, 'Off'))

      await lifetimeListener.stop()

      expect(countdown.at(-1)).toEqual({ deadlineMs: null, pending: false })
    })

    it('starts a new lifetime when a song opens on the cue Practice held', () => {
      lifetimeListener.processCueData(frame(CueType.Verse, 'Strong', 'Practice'))
      jest.advanceTimersByTime(LIFETIME_MS + 100)
      lifetimeListener.processCueData(frame(CueType.Verse, 'Off'))
      lifetimeListener.processCueData(frame(CueType.Verse, 'Strong'))
      jest.advanceTimersByTime(LIFETIME_MS - 100)
      lifetimeListener.processCueData(frame(CueType.Verse, 'Measure'))

      expect(cueHandler.expireCueSelection).not.toHaveBeenCalled()
    })
  })

  describe('fallback cue', () => {
    const FALLBACK_MS = 2000
    let fbListener: YargNetworkListener
    let fallbackTime: number

    beforeEach(async () => {
      jest.useFakeTimers()
      jest.setSystemTime(0)
      fallbackTime = FALLBACK_MS
      fbListener = new YargNetworkListener(cueHandler, {
        getFallbackCueTimeMs: () => fallbackTime,
      })
      await fbListener.start()
      cueHandler.cues.mockClear()
    })

    afterEach(async () => {
      await fbListener.shutdown()
      jest.useRealTimers()
    })

    const gameplayFrame = (cue: CueType, overrides: Partial<CueData> = {}): CueData => ({
      ...defaultCueData,
      currentScene: 'Gameplay',
      pauseState: 'Unpaused',
      lightingCue: cue,
      beat: 'Off',
      keyframe: 'Off',
      ...overrides,
    })

    const dispatchedCues = (): unknown[] => cueHandler.cues.mock.calls.map((c) => c[0])

    it('fires the Fallback cue after the window when YARG goes silent while playing', () => {
      fbListener.processCueData(gameplayFrame(CueType.Verse))
      cueHandler.cues.mockClear()

      jest.advanceTimersByTime(FALLBACK_MS + 500)

      const fallbackCalls = cueHandler.cues.mock.calls.filter((c) => c[0] === CueType.Fallback)
      expect(fallbackCalls.length).toBeGreaterThanOrEqual(1)
      // The fallback frame carries the Fallback cue value and is dispatched as a tracked cue.
      const payload = fallbackCalls[0]![1] as CueData
      expect(payload.lightingCue).toBe(CueType.Fallback)
      expect(payload.trackMode).toBe('tracked')
    })

    it('stops the active strobe before dispatching Fallback when YARG goes silent', () => {
      fbListener.processCueData(
        gameplayFrame(CueType.Verse, {
          strobeState: 'Strobe_Fast',
        }),
      )
      cueHandler.stopActiveStrobe.mockClear()
      cueHandler.cues.mockClear()

      jest.advanceTimersByTime(FALLBACK_MS + 500)

      expect(cueHandler.stopActiveStrobe).toHaveBeenCalled()
      const fallbackIndex = cueHandler.cues.mock.calls.findIndex((c) => c[0] === CueType.Fallback)
      expect(fallbackIndex).toBeGreaterThanOrEqual(0)
      expect(cueHandler.stopActiveStrobe.mock.invocationCallOrder[0]).toBeLessThan(
        cueHandler.cues.mock.invocationCallOrder[fallbackIndex]!,
      )
    })

    it('keeps a strobe the blackout run held back off while the Fallback plays', () => {
      const blackoutWithStrobe = (): CueData =>
        gameplayFrame(CueType.Blackout_Fast, { strobeState: 'Strobe_Fast' })
      fbListener.processCueData(gameplayFrame(CueType.Verse))
      fbListener.processCueData(blackoutWithStrobe())
      for (let elapsed = 0; elapsed <= FALLBACK_MS + 600; elapsed += 50) {
        jest.advanceTimersByTime(50)
        fbListener.processCueData(blackoutWithStrobe())
      }
      const calls = dispatchedCues()
      const fallbackAt = calls.indexOf(CueType.Fallback)
      expect(fallbackAt).toBeGreaterThanOrEqual(0)

      expect(calls.slice(fallbackAt).filter((cue) => cue === CueType.Strobe_Fast)).toEqual([])
    })

    it('strobes again once a driving cue ends the Fallback', () => {
      fbListener.processCueData(gameplayFrame(CueType.Verse))
      fbListener.processCueData(gameplayFrame(CueType.Blackout_Fast))
      for (let elapsed = 0; elapsed <= FALLBACK_MS + 600; elapsed += 50) {
        jest.advanceTimersByTime(50)
        fbListener.processCueData(gameplayFrame(CueType.Blackout_Fast))
      }
      cueHandler.cues.mockClear()

      fbListener.processCueData(gameplayFrame(CueType.Chorus, { strobeState: 'Strobe_Fast' }))

      expect(dispatchedCues()).toEqual([CueType.Chorus, CueType.Strobe_Fast])
    })

    it('does not fire at the menu', () => {
      fbListener.processCueData({
        ...defaultCueData,
        currentScene: 'Menu',
        lightingCue: CueType.Menu,
        beat: 'Off',
        keyframe: 'Off',
      })
      cueHandler.cues.mockClear()

      jest.advanceTimersByTime(FALLBACK_MS * 3)

      expect(dispatchedCues()).not.toContain(CueType.Fallback)
    })

    it('does not fire while the song is paused', () => {
      fbListener.processCueData(gameplayFrame(CueType.Verse, { pauseState: 'Paused' }))
      cueHandler.cues.mockClear()

      jest.advanceTimersByTime(FALLBACK_MS * 3)

      expect(dispatchedCues()).not.toContain(CueType.Fallback)
    })

    it('is disabled when the fallback time is 0', () => {
      fallbackTime = 0
      fbListener.processCueData(gameplayFrame(CueType.Verse))
      cueHandler.cues.mockClear()

      jest.advanceTimersByTime(60000)

      expect(dispatchedCues()).not.toContain(CueType.Fallback)
    })

    it('switches to a new YARG cue immediately, cancelling the fallback', () => {
      fbListener.processCueData(gameplayFrame(CueType.Verse))
      jest.advanceTimersByTime(FALLBACK_MS + 500) // fallback now active
      cueHandler.cues.mockClear()

      fbListener.processCueData(gameplayFrame(CueType.Chorus))

      expect(dispatchedCues()).toContain(CueType.Chorus)
    })

    it('resumes the real cue and cancels the fallback when YARG sends again', () => {
      fbListener.processCueData(gameplayFrame(CueType.Verse))
      jest.advanceTimersByTime(FALLBACK_MS + 500) // fallback now active
      cueHandler.cues.mockClear()

      // YARG comes back, re-sending the same cue (beat differs so the 30 Hz throttle doesn't swallow it):
      // the real cue takes over immediately rather than being held off by the active fallback.
      fbListener.processCueData(gameplayFrame(CueType.Verse, { beat: 'Strong' }))

      expect(dispatchedCues()).toContain(CueType.Verse)
    })

    it('does not fire while YARG keeps streaming the same cue', () => {
      // YARG holds one cue across a whole section, streaming it continuously. The window must reset
      // on each received cue so the fallback never fires on top of the live cue.
      for (let elapsed = 0; elapsed < FALLBACK_MS * 2 + 500; elapsed += 200) {
        fbListener.processCueData(
          gameplayFrame(CueType.Verse, { beat: elapsed % 400 === 0 ? 'Strong' : 'Off' }),
        )
        jest.advanceTimersByTime(200)
      }

      expect(dispatchedCues()).not.toContain(CueType.Fallback)
    })

    it('triggers the fallback while YARG streams the menu cue during gameplay', () => {
      // A song whose chart never sends a cue streams the menu cue for its whole length. Those are
      // dropped during gameplay, and dropping one must leave the window running so the fallback
      // still takes the rig.
      for (let elapsed = 0; elapsed < FALLBACK_MS * 2; elapsed += 200) {
        fbListener.processCueData(
          gameplayFrame(CueType.Menu, { beat: elapsed % 400 === 0 ? 'Strong' : 'Off' }),
        )
        jest.advanceTimersByTime(200)
      }

      expect(dispatchedCues()).toContain(CueType.Fallback)
      expect(dispatchedCues()).not.toContain(CueType.Menu)
    })

    it.each([CueType.Blackout_Fast, CueType.NoCue])(
      'triggers the fallback while YARG streams %s continuously',
      (cue) => {
        // A song with no real lighting streams a blackout / no-cue every frame. Unlike a real cue,
        // these must not keep resetting the window, so the fallback still takes over.
        for (let elapsed = 0; elapsed < FALLBACK_MS * 2; elapsed += 200) {
          fbListener.processCueData(
            gameplayFrame(cue, { beat: elapsed % 400 === 0 ? 'Strong' : 'Off' }),
          )
          jest.advanceTimersByTime(200)
        }

        expect(dispatchedCues()).toContain(CueType.Fallback)
      },
    )

    it('keeps the Fallback across a keyframe value in the lighting-cue byte', () => {
      fbListener.processCueData(gameplayFrame(CueType.Blackout_Fast))
      jest.advanceTimersByTime(FALLBACK_MS + 500)
      cueHandler.cues.mockClear()

      fbListener.processCueData(gameplayFrame(CueType.Keyframe_Next, { beat: 'Strong' }))
      fbListener.processCueData(gameplayFrame(CueType.Blackout_Fast, { beat: 'Off' }))

      expect(dispatchedCues()).not.toContain(CueType.Blackout_Fast)
    })

    it('suppresses blackout re-sends while the fallback is active', () => {
      fbListener.processCueData(gameplayFrame(CueType.Blackout_Fast))
      jest.advanceTimersByTime(FALLBACK_MS + 500) // fallback now active
      cueHandler.cues.mockClear()

      // YARG keeps streaming the blackout (beat differs so the 30 Hz throttle doesn't swallow it).
      fbListener.processCueData(gameplayFrame(CueType.Blackout_Fast, { beat: 'Strong' }))

      expect(dispatchedCues()).not.toContain(CueType.Blackout_Fast)
    })

    it('resumes a real cue immediately after a blackout fallback', () => {
      fbListener.processCueData(gameplayFrame(CueType.Blackout_Fast))
      jest.advanceTimersByTime(FALLBACK_MS + 500) // fallback now active
      cueHandler.cues.mockClear()

      fbListener.processCueData(gameplayFrame(CueType.Chorus))

      expect(dispatchedCues()).toContain(CueType.Chorus)
    })

    it('treats the first blackout after a real cue as a window reset', () => {
      // A real cue, then a single legitimate blackout: the blackout restarts the window, so the
      // fallback must not fire just because the *real* cue is now older than the window.
      fbListener.processCueData(gameplayFrame(CueType.Verse))
      jest.advanceTimersByTime(FALLBACK_MS - 500)
      fbListener.processCueData(gameplayFrame(CueType.Blackout_Fast)) // first blackout resets window
      jest.advanceTimersByTime(FALLBACK_MS - 500) // older than the window since Verse, but not since the blackout

      expect(dispatchedCues()).not.toContain(CueType.Fallback)
    })
  })

  describe('Fallback picks under Max Cue Time', () => {
    const FALLBACK_MS = 2000
    let registry: CueRegistry
    let registryHandler: RegistryCueHandler
    let pickListener: YargNetworkListener
    let maxCueTimeMs: number

    /** Resolves each Fallback dispatch through a real registry and records the group it picks. */
    class RegistryCueHandler extends MockCueHandler {
      public readonly fallbackPicks: string[] = []
      public override cues = jest.fn(
        async (cueType: CueType, parameters: CueData): Promise<void> => {
          if (cueType !== CueType.Fallback) return
          const cue = registry.getCueImplementation(cueType, parameters.trackMode ?? 'tracked')
          if (cue) this.fallbackPicks.push(cue.id)
        },
      )
      public override expireCueSelection = jest.fn((cueType: CueType): void =>
        registry.expireCueSelection(cueType),
      )
    }

    const fallbackGroup = (id: string): ICueGroup => ({
      id,
      name: id,
      cues: new Map<CueType, INetCue>([
        [
          CueType.Fallback,
          {
            cueId: CueType.Fallback,
            id,
            style: CueStyle.Primary,
            execute: () => {},
            retire: () => {},
          },
        ],
      ]),
    })

    const startPicking = async (groupIds: string[]): Promise<void> => {
      registry = CueRegistry.create()
      for (const id of groupIds) registry.registerGroup(fallbackGroup(id))
      registry.setStageKitPriority('random')
      registry.setCueConsistencyWindow(0)
      registryHandler = new RegistryCueHandler()
      pickListener = new YargNetworkListener(registryHandler, {
        getFallbackCueTimeMs: () => FALLBACK_MS,
        getCueMaxLifetimeMs: () => maxCueTimeMs,
      })
      await pickListener.start()
      pickListener.processCueData({
        ...defaultCueData,
        currentScene: 'Gameplay',
        pauseState: 'Unpaused',
        lightingCue: CueType.Verse,
        beat: 'Off',
        keyframe: 'Off',
      })
    }

    beforeEach(() => {
      jest.useFakeTimers()
      jest.setSystemTime(0)
      jest.spyOn(Math, 'random').mockReturnValue(0)
    })

    afterEach(async () => {
      await pickListener.shutdown()
      jest.useRealTimers()
      jest.restoreAllMocks()
    })

    it('keeps its pick through each re-fire until Max Cue Time has run since the pick, then moves', async () => {
      maxCueTimeMs = 10000
      await startPicking(['a', 'b'])

      // The Fallback takes the look at 2 s, so its Max Cue Time runs out at 12 s.
      jest.advanceTimersByTime(11500)
      const held = registryHandler.fallbackPicks.slice()
      expect(held.length).toBeGreaterThanOrEqual(5)
      expect(new Set(held).size).toBe(1)

      jest.advanceTimersByTime(500)
      const after = registryHandler.fallbackPicks.slice(held.length)
      expect(after.length).toBeGreaterThanOrEqual(1)
      expect(after[0]).not.toBe(held[0])
    })

    it('keeps one implementation for the whole silence at Max Cue Time 0', async () => {
      maxCueTimeMs = 0
      await startPicking(['a', 'b'])

      jest.advanceTimersByTime(60000)

      expect(registryHandler.fallbackPicks.length).toBeGreaterThanOrEqual(20)
      expect(new Set(registryHandler.fallbackPicks).size).toBe(1)
      expect(registryHandler.expireCueSelection).not.toHaveBeenCalled()
    })

    it('stays on the only library carrying the Fallback when Max Cue Time runs out', async () => {
      maxCueTimeMs = 3000
      await startPicking(['a'])

      jest.advanceTimersByTime(20000)

      expect(registryHandler.expireCueSelection).toHaveBeenCalledWith(CueType.Fallback)
      expect(new Set(registryHandler.fallbackPicks)).toEqual(new Set(['a']))
    })
  })

  describe('strobe watchdog', () => {
    let wdListener: YargNetworkListener
    let fallbackTime: number

    beforeEach(async () => {
      jest.useFakeTimers()
      jest.setSystemTime(0)
      fallbackTime = 20000
      wdListener = new YargNetworkListener(cueHandler, {
        getFallbackCueTimeMs: () => fallbackTime,
      })
      await wdListener.start()
    })

    afterEach(async () => {
      await wdListener.shutdown()
      jest.useRealTimers()
    })

    const strobeFrame = (overrides: Partial<CueData> = {}): CueData => ({
      ...defaultCueData,
      currentScene: 'Gameplay',
      pauseState: 'Unpaused',
      lightingCue: CueType.Verse,
      strobeState: 'Strobe_Fastest',
      ...overrides,
    })

    it.each([
      ['in Practice', { currentScene: 'Practice' as const }, 20000],
      ['while paused', { pauseState: 'Paused' as const }, 20000],
      ['with Fallback Time 0', {}, 0],
      ['in Gameplay with the default Fallback Time', {}, 20000],
    ])('stops a strobe after 2 s of silence %s', (_, overrides, fallbackMs) => {
      fallbackTime = fallbackMs
      wdListener.processCueData(strobeFrame(overrides))
      cueHandler.stopActiveStrobe.mockClear()

      jest.advanceTimersByTime(2500)

      expect(cueHandler.stopActiveStrobe).toHaveBeenCalledTimes(1)
    })

    it('leaves a strobe running while packets keep arriving', () => {
      wdListener.processCueData(strobeFrame())
      cueHandler.stopActiveStrobe.mockClear()

      for (let elapsed = 0; elapsed < 6000; elapsed += 500) {
        jest.advanceTimersByTime(500)
        wdListener.processCueData(strobeFrame({ beat: elapsed % 1000 === 0 ? 'Strong' : 'Off' }))
      }

      expect(cueHandler.stopActiveStrobe).not.toHaveBeenCalled()
    })

    it.each([
      CueType.Strobe_Slow,
      CueType.Strobe_Medium,
      CueType.Strobe_Fast,
      CueType.Strobe_Fastest,
      CueType.Strobe_Off,
    ])('dispatches nothing for %s in the lighting-cue byte', (cue) => {
      wdListener.processCueData(strobeFrame({ lightingCue: cue, strobeState: 'Strobe_Off' }))

      expect(cueHandler.cues.mock.calls.map(([dispatched]) => dispatched)).not.toContain(cue)
    })

    it('leaves a strobe running after 1.9 s of silence', () => {
      wdListener.processCueData(strobeFrame())
      cueHandler.stopActiveStrobe.mockClear()

      jest.advanceTimersByTime(1900)

      expect(cueHandler.stopActiveStrobe).not.toHaveBeenCalled()
    })
  })

  describe('star power', () => {
    const FALLBACK_MS = 2000
    let spListener: YargNetworkListener
    let fallbackTime: number

    beforeEach(async () => {
      jest.useFakeTimers()
      jest.setSystemTime(0)
      fallbackTime = FALLBACK_MS
      spListener = new YargNetworkListener(cueHandler, { getFallbackCueTimeMs: () => fallbackTime })
      await spListener.start()
    })

    afterEach(async () => {
      await spListener.shutdown()
      jest.useRealTimers()
    })

    /** A gameplay frame with each listed player's star power on or off. */
    const starPowerFrame = (active: boolean[], overrides: Partial<CueData> = {}): CueData => ({
      ...defaultCueData,
      currentScene: 'Gameplay',
      pauseState: 'Unpaused',
      lightingCue: CueType.Verse,
      beat: 'Off',
      keyframe: 'Off',
      playerStarPower: active.map((isActive) => ({ amount: isActive ? 255 : 0, isActive })),
      starPowerActiveCount: active.filter(Boolean).length,
      ...overrides,
    })

    /** Send one frame a keepalive after the last, so it is forwarded. */
    const send = (frame: CueData): void => {
      jest.advanceTimersByTime(FRAME_KEEPALIVE_MS)
      spListener.processCueData(frame)
    }

    it('hands every forwarded frame to the star power slot, players or none', () => {
      const off = starPowerFrame([false, false])
      const on = starPowerFrame([true, false])
      send(off)
      send(on)
      send({ ...off })

      expect(cueHandler.starPowerFrames.mock.calls.map(([frame]) => frame)).toEqual([off, on, off])
    })

    it('hands the star power slot its frame after the lighting cue and the strobe', () => {
      send(starPowerFrame([false]))
      cueHandler.cues.mockClear()
      cueHandler.starPowerFrames.mockClear()
      send(starPowerFrame([true], { strobeState: 'Strobe_Fast' }))

      expect(cueHandler.cues.mock.calls.map(([cue]) => cue)).toEqual([
        CueType.Verse,
        CueType.Strobe_Fast,
      ])
      expect(cueHandler.starPowerFrames.mock.invocationCallOrder[0]).toBeGreaterThan(
        cueHandler.cues.mock.invocationCallOrder[1]!,
      )
    })

    it('stops star power as the Fallback starts and hands the slot the Fallback as the look', () => {
      const blackout = (): CueData => starPowerFrame([true], { lightingCue: CueType.Blackout_Fast })
      send(starPowerFrame([true]))
      send(blackout())
      cueHandler.stopStarPower.mockClear()
      for (let elapsed = 0; elapsed <= FALLBACK_MS + 600; elapsed += FRAME_KEEPALIVE_MS) {
        send(blackout())
      }
      const fallbackAt = cueHandler.cues.mock.calls.findIndex(([cue]) => cue === CueType.Fallback)
      expect(fallbackAt).toBeGreaterThanOrEqual(0)
      expect(cueHandler.stopStarPower).toHaveBeenCalled()
      expect(cueHandler.stopStarPower.mock.invocationCallOrder[0]).toBeLessThan(
        cueHandler.cues.mock.invocationCallOrder[fallbackAt]!,
      )
      expect(cueHandler.starPowerFrames.mock.calls.at(-1)?.[0].lightingCue).toBe(CueType.Fallback)

      send(starPowerFrame([true]))
      expect(cueHandler.starPowerFrames.mock.calls.at(-1)?.[0].lightingCue).toBe(CueType.Verse)
    })

    it('stops star power once YARG has been silent for the watchdog window', () => {
      fallbackTime = 20000
      send(starPowerFrame([true]))
      cueHandler.stopStarPower.mockClear()

      jest.advanceTimersByTime(DEFAULT_STROBE_WATCHDOG_MS - 100)
      expect(cueHandler.stopStarPower).not.toHaveBeenCalled()

      jest.advanceTimersByTime(600)
      expect(cueHandler.stopStarPower).toHaveBeenCalledTimes(1)
    })

    it('a YARG shutdown resets the session, star power slot included', () => {
      send(starPowerFrame([true]))
      cueHandler.resetSessionState.mockClear()

      deserializePacket(spListener, buildYargShutdownPacket())
      expect(cueHandler.resetSessionState).toHaveBeenCalledTimes(1)
    })
  })

  describe('frame callback', () => {
    it('hands every forwarded frame to the callback, fog included', async () => {
      const frames: CueData[] = []
      const frameListener = new YargNetworkListener(cueHandler, {
        onFrame: (frame) => frames.push(frame),
      })
      const fogOn = { ...defaultCueData, currentScene: 'Gameplay' as const, fogState: true }

      frameListener.processCueData(fogOn)
      frameListener.processCueData(fogOn)
      frameListener.processCueData({ ...fogOn, fogState: false })

      expect(frames.map((frame) => frame.fogState)).toEqual([true, false])
      await frameListener.shutdown()
    })
  })

  describe('venue post-processing', () => {
    let states: string[]
    let ppListener: YargNetworkListener

    function venueFrame(postProcessing: CueData['postProcessing']): CueData {
      return { ...defaultCueData, currentScene: 'Gameplay', postProcessing }
    }

    beforeEach(() => {
      states = []
      ppListener = new YargNetworkListener(cueHandler, {
        onVenuePostProcessing: (state) => {
          states.push(state)
        },
      })
    })

    afterEach(async () => {
      await ppListener.shutdown()
    })

    it('reports a change once and stays quiet on repeats', () => {
      ppListener.processCueData(venueFrame('BlackAndWhite'))
      ppListener.processCueData(venueFrame('BlackAndWhite'))
      expect(states).toEqual(['BlackAndWhite'])

      ppListener.processCueData(venueFrame('SepiaTone'))
      expect(states).toEqual(['BlackAndWhite', 'SepiaTone'])
    })

    it('reads the state off a real packet', () => {
      deserializePacket(ppListener, buildYargPacket({ datagramVersion: 5, playerStarPower: [] }))
      expect(states).toEqual(['Scanlines_Blue'])
    })

    it('clears the effect outside a venue scene', () => {
      const menuFrame: CueData = {
        ...defaultCueData,
        currentScene: 'Menu',
        postProcessing: 'BlackAndWhite',
      }
      ppListener.processCueData(venueFrame('BlackAndWhite'))
      ppListener.processCueData(menuFrame)
      ppListener.processCueData({ ...menuFrame })
      expect(states).toEqual(['BlackAndWhite', 'Default'])
    })

    it('clears the effect when YARG shuts down', () => {
      ppListener.processCueData(venueFrame('BlackAndWhite'))
      deserializePacket(ppListener, buildYargShutdownPacket())
      expect(states).toEqual(['BlackAndWhite', 'Default'])
    })

    it('clears the effect when the listener stops', async () => {
      ppListener.processCueData(venueFrame('Trails'))
      await ppListener.stop()
      expect(states).toEqual(['Trails', 'Default'])
    })
  })

  describe('venue post-processing over a silent YARG', () => {
    let states: string[]
    let quietListener: YargNetworkListener

    const venueFrame: CueData = {
      ...defaultCueData,
      currentScene: 'Gameplay',
      pauseState: 'Unpaused',
      lightingCue: CueType.Verse,
      postProcessing: 'PhotoNegative',
    }

    beforeEach(async () => {
      jest.useFakeTimers()
      jest.setSystemTime(0)
      states = []
      quietListener = new YargNetworkListener(cueHandler, {
        onVenuePostProcessing: (state) => {
          states.push(state)
        },
      })
      await quietListener.start()
      states.length = 0
    })

    afterEach(async () => {
      await quietListener.shutdown()
      jest.useRealTimers()
    })

    it('clears the effect once YARG has been silent for the watchdog window', () => {
      quietListener.processCueData(venueFrame)
      jest.advanceTimersByTime(DEFAULT_STROBE_WATCHDOG_MS - 100)
      expect(states).toEqual(['PhotoNegative'])

      jest.advanceTimersByTime(600)
      expect(states).toEqual(['PhotoNegative', 'Default'])
    })

    it('restores the effect from the first Gameplay frame after the silence', () => {
      quietListener.processCueData(venueFrame)
      jest.advanceTimersByTime(DEFAULT_STROBE_WATCHDOG_MS + 500)

      quietListener.processCueData(venueFrame)
      expect(states).toEqual(['PhotoNegative', 'Default', 'PhotoNegative'])
    })
  })

  describe('keepalive throttling (30 Hz)', () => {
    const keepaliveMs = FRAME_KEEPALIVE_MS

    beforeEach(() => {
      jest.useFakeTimers()
      jest.setSystemTime(0)
    })

    afterEach(() => {
      jest.useRealTimers()
    })

    it('limits inert identical frames to ~30 updates per second', () => {
      const frame: CueData = {
        ...defaultCueData,
        lightingCue: CueType.Frenzy,
        strobeState: 'Strobe_Off',
        beat: 'Off',
        keyframe: 'Off',
      }
      listener.processCueData(frame)
      expect(cueHandler.cues).toHaveBeenCalledTimes(1)

      for (let i = 0; i < 10; i++) {
        listener.processCueData({ ...frame })
      }
      expect(cueHandler.cues).toHaveBeenCalledTimes(1)

      jest.advanceTimersByTime(keepaliveMs + 1)
      listener.processCueData({ ...frame })
      expect(cueHandler.cues).toHaveBeenCalledTimes(2)
    })

    it('forwards level-changed frame immediately even within keepalive window', () => {
      const frameA: CueData = {
        ...defaultCueData,
        lightingCue: CueType.Frenzy,
        strobeState: 'Strobe_Off',
        beat: 'Off',
        keyframe: 'Off',
      }
      const frameB: CueData = {
        ...defaultCueData,
        lightingCue: CueType.Sweep,
        strobeState: 'Strobe_Off',
        beat: 'Off',
        keyframe: 'Off',
      }

      listener.processCueData(frameA)
      listener.processCueData(frameA)
      expect(cueHandler.cues).toHaveBeenCalledTimes(1)

      listener.processCueData(frameB)
      expect(cueHandler.cues).toHaveBeenCalledTimes(2)
      expect(cueHandler.cues).toHaveBeenNthCalledWith(1, CueType.Frenzy, frameA)
      expect(cueHandler.cues).toHaveBeenNthCalledWith(2, CueType.Sweep, frameB)
    })
  })
})
