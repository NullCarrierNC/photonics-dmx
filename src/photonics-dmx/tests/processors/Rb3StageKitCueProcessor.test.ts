/**
 * Drives Rb3StageKitCueProcessor via an EventEmitter (mirroring the RB3E listener) and a mock
 * CueRuntime, asserting the accumulated LED bank state and the dispatched cue frames.
 */
import { EventEmitter } from 'events'
import { describe, expect, it, jest } from '@jest/globals'
import { Rb3StageKitCueProcessor } from '../../processors/Rb3StageKitCueProcessor'
import type { CueRuntime } from '../../cueHandlers/CueRuntime'
import { ChainFanout } from '../../controllers/ChainFanout'
import type { RigChain } from '../../controllers/RigChain'
import { CueType } from '../../cues/types/cueTypes'
import { RB3_STROBE_WATCHDOG_MS } from '../../listeners/RB3/StageKitTypes'
import { Rb3RightChannel } from '../../listeners/RB3/rb3eTypes'
import { parseStageKitData } from '../../listeners/RB3/rb3ePacketParser'
import type { CueData } from '../../cues/types/cueTypes'
import { performance as perfHooks } from 'perf_hooks'

function mockRuntime(): {
  runtime: CueRuntime
  calls: Array<{ cueType: CueType; frame: CueData }>
  events: string[]
} {
  const calls: Array<{ cueType: CueType; frame: CueData }> = []
  const events: string[] = []
  const runtime: CueRuntime = {
    notifySongStart: jest.fn(),
    notifySongEnd: jest.fn(),
    handleBeat: jest.fn(),
    handleMeasure: jest.fn(),
    handleKeyframeFirst: jest.fn(),
    handleKeyframeNext: jest.fn(),
    handleKeyframePrevious: jest.fn(),
    handleCue: jest.fn(async (cueType: CueType, frame: CueData) => {
      calls.push({ cueType, frame })
    }) as CueRuntime['handleCue'],
    handleDrumNote: jest.fn(),
    handleGuitarNote: jest.fn(),
    handleBassNote: jest.fn(),
    handleKeysNote: jest.fn(),
    handleVocalNote: jest.fn(),
    stopActiveStrobe: jest.fn(),
    stopStarPower: jest.fn(),
    resetSessionState: jest.fn(),
    handleSongEvent: jest.fn((condition: string) => {
      events.push(condition)
    }) as CueRuntime['handleSongEvent'],
    requestMotionRepick: jest.fn(),
    expireCueSelection: jest.fn(),
  }
  return { runtime, calls, events }
}

/** A StageKit colour-bank packet (leftChannel is the raw bitmask derived from the positions). */
function colourPacket(color: string, positions: number[], rightChannel: number): unknown {
  const leftChannel = positions.reduce((m, p) => m | (1 << p), 0)
  return {
    positions,
    color,
    fog: false,
    leftChannel,
    rightChannel,
    timestamp: 0,
  }
}

const RC = { red: 0x80, green: 0x40, blue: 0x20, yellow: 0x60 }

function setup(keepaliveMs: number | null = null): {
  emitter: EventEmitter
  proc: Rb3StageKitCueProcessor
  calls: Array<{ cueType: CueType; frame: CueData }>
  events: string[]
  runtime: CueRuntime
} {
  const emitter = new EventEmitter()
  const { runtime, calls, events } = mockRuntime()
  const proc = new Rb3StageKitCueProcessor(runtime, { keepaliveMs })
  proc.startListening(emitter)
  return { emitter, proc, calls, events, runtime }
}

const lastRb3 = (calls: Array<{ cueType: CueType; frame: CueData }>): CueData | undefined =>
  [...calls].reverse().find((c) => c.cueType === CueType.RB3)?.frame

describe('Rb3StageKitCueProcessor', () => {
  it('builds an RB3 frame from a colour-bank packet', () => {
    const { emitter, calls } = setup()
    emitter.emit('stagekit:data', colourPacket('red', [0, 2], RC.red))
    const frame = lastRb3(calls)!
    expect(frame.lightingCue).toBe(CueType.RB3)
    expect(frame.ledBanks).toEqual({ red: 0b101, green: 0, blue: 0, yellow: 0 })
    expect(frame.ledColor).toBe('red')
    expect(frame.ledPositions).toEqual([0, 2])
  })

  it('replaces a colour bank rather than OR-ing it', () => {
    const { emitter, calls } = setup()
    emitter.emit('stagekit:data', colourPacket('red', [0, 1], RC.red))
    emitter.emit('stagekit:data', colourPacket('red', [2], RC.red))
    expect(lastRb3(calls)!.ledBanks!.red).toBe(0b100) // replaced, not 0b111
  })

  it('keeps the other banks when one colour is updated', () => {
    const { emitter, calls } = setup()
    emitter.emit('stagekit:data', colourPacket('red', [0], RC.red))
    emitter.emit('stagekit:data', colourPacket('blue', [1], RC.blue))
    expect(lastRb3(calls)!.ledBanks).toEqual({ red: 0b1, green: 0, blue: 0b10, yellow: 0 })
  })

  it('clears a bank on an empty-position packet for that colour', () => {
    const { emitter, calls } = setup()
    emitter.emit('stagekit:data', colourPacket('red', [0, 1], RC.red))
    emitter.emit('stagekit:data', colourPacket('red', [], RC.red))
    const frame = lastRb3(calls)!
    expect(frame.ledBanks!.red).toBe(0)
    expect(frame.ledColor).toBe('off')
  })

  it.each([
    ['red then blue, red cleared', ['red', 'blue'], 'red', 'blue'],
    ['blue then red, red cleared', ['blue', 'red'], 'red', 'blue'],
    ['red then blue, blue cleared', ['red', 'blue'], 'blue', 'red'],
  ] as const)('names a lit bank in ledColor after %s', (_label, lit, cleared, expected) => {
    const { emitter, calls } = setup()
    emitter.emit('stagekit:data', colourPacket(lit[0], [0], RC[lit[0]]))
    emitter.emit('stagekit:data', colourPacket(lit[1], [1], RC[lit[1]]))
    emitter.emit('stagekit:data', colourPacket(cleared, [], RC[cleared]))

    const frame = lastRb3(calls)!
    expect(frame.ledColor).toBe(expected)
    expect(frame.ledPositions).toEqual([lit.indexOf(expected)])
  })

  it('routes strobe commands to the strobe cue and leaves banks intact', () => {
    const { emitter, calls } = setup()
    emitter.emit('stagekit:data', colourPacket('green', [3], RC.green))
    calls.length = 0
    emitter.emit('stagekit:data', {
      positions: [],
      color: 'off',
      fog: false,
      strobeEffect: 'fast',
      rightChannel: 0x05,
      timestamp: 0,
    })
    expect(calls.some((c) => c.cueType === CueType.Strobe_Fast)).toBe(true)
    // No RB3 recolour dispatched by the strobe packet; the green bank is untouched next time.
    emitter.emit('stagekit:data', colourPacket('red', [0], RC.red))
    expect(lastRb3(calls)!.ledBanks).toEqual({ red: 0b1, green: 0b1000, blue: 0, yellow: 0 })
  })

  it('DisableAll (0xFF) blanks everything and fires Strobe_Off', () => {
    const { emitter, calls } = setup()
    emitter.emit('stagekit:data', colourPacket('red', [0, 1], RC.red))
    calls.length = 0
    emitter.emit('stagekit:data', {
      positions: [],
      color: 'off',
      fog: false,
      strobeEffect: 'off',
      rightChannel: 0xff,
      timestamp: 0,
    })
    expect(calls.some((c) => c.cueType === CueType.Strobe_Off)).toBe(true)
    const frame = lastRb3(calls)!
    expect(frame.ledBanks).toEqual({ red: 0, green: 0, blue: 0, yellow: 0 })
    expect(frame.fogState).toBe(false)
  })

  it('reflects fog state on the frame', () => {
    const { emitter, calls } = setup()
    emitter.emit('stagekit:data', {
      positions: [0],
      color: 'red',
      fog: true,
      leftChannel: 0b1,
      rightChannel: RC.red,
      timestamp: 0,
    })
    expect(lastRb3(calls)!.fogState).toBe(true)
  })

  it('blanks on the menu transition and ignores teardown packets while in a menu', () => {
    const { emitter, calls } = setup()
    emitter.emit('rb3e:gameState', { gameState: 'Menus' })
    expect(calls.some((c) => c.cueType === CueType.Blackout_Fast)).toBe(true)
    calls.length = 0
    // End-of-song teardown traffic: none of these are gameplay evidence.
    emitter.emit('stagekit:data', colourPacket('red', [], RC.red)) // empty bank clear
    emitter.emit('stagekit:data', {
      positions: [],
      color: 'off',
      fog: false,
      strobeEffect: 'off',
      leftChannel: 0,
      rightChannel: 0x07,
      timestamp: 0,
    })
    emitter.emit('stagekit:data', {
      positions: [],
      color: 'off',
      fog: false,
      leftChannel: 0,
      rightChannel: 0xff,
      timestamp: 0,
    })
    expect(calls).toHaveLength(0)
    emitter.emit('rb3e:gameState', { gameState: 'InGame' })
    emitter.emit('stagekit:data', colourPacket('red', [0], RC.red))
    expect(lastRb3(calls)!.ledBanks!.red).toBe(0b1)
  })

  it('a lit colour packet while in a menu exits the menu and renders', () => {
    const { emitter, calls } = setup()
    emitter.emit('rb3e:gameState', { gameState: 'Menus' })
    calls.length = 0
    emitter.emit('stagekit:data', colourPacket('red', [0, 2], RC.red))
    const frame = lastRb3(calls)!
    expect(frame.ledBanks).toEqual({ red: 0b101, green: 0, blue: 0, yellow: 0 })
  })

  it('a screen-name menu entry blanks the rig and clears the accumulated look', () => {
    const { emitter, calls } = setup()
    emitter.emit('stagekit:data', colourPacket('red', [0], RC.red))
    calls.length = 0
    emitter.emit('rb3e:screenName', { screenName: 'song_select_screen' })
    expect(calls.some((c) => c.cueType === CueType.Blackout_Fast)).toBe(true)
    calls.length = 0
    // Re-entering gameplay starts from clean banks: only the new packet's bank is lit.
    emitter.emit('stagekit:data', colourPacket('green', [1], RC.green))
    expect(lastRb3(calls)!.ledBanks).toEqual({ red: 0, green: 0b10, blue: 0, yellow: 0 })
  })

  it('a game-state and a screen-name announcing the same menu blank only once', () => {
    const { emitter, calls } = setup()
    emitter.emit('stagekit:data', colourPacket('red', [0], RC.red))
    calls.length = 0
    emitter.emit('rb3e:gameState', { gameState: 'Menus' })
    emitter.emit('rb3e:screenName', { screenName: 'main_hub_screen' })
    const blackouts = calls.filter((c) => c.cueType === CueType.Blackout_Fast)
    expect(blackouts).toHaveLength(1)
  })

  it('keepalive tick re-dispatches the current look (and strobe when active)', () => {
    const { emitter, proc, calls } = setup(null)
    emitter.emit('rb3e:packet')
    emitter.emit('stagekit:data', {
      positions: [],
      color: 'off',
      fog: false,
      strobeEffect: 'slow',
      rightChannel: 0x03,
      timestamp: 0,
    })
    calls.length = 0
    proc.tick()
    expect(calls.some((c) => c.cueType === CueType.RB3)).toBe(true)
    expect(calls.some((c) => c.cueType === CueType.Strobe_Slow)).toBe(true)
  })

  it('keepalive drops a strobe the console stopped talking about', () => {
    const { runtime, calls } = mockRuntime()
    const emitter = new EventEmitter()
    const proc = new Rb3StageKitCueProcessor(runtime, { keepaliveMs: null, strobeWatchdogMs: 2000 })
    proc.startListening(emitter)
    const nowSpy = jest.spyOn(perfHooks, 'now').mockReturnValue(0)

    emitter.emit('stagekit:data', {
      positions: [],
      color: 'off',
      fog: false,
      strobeEffect: 'fast',
      rightChannel: 0x05,
      timestamp: 0,
    })

    nowSpy.mockReturnValue(1000)
    calls.length = 0
    proc.tick()
    expect(calls.some((c) => c.cueType === CueType.Strobe_Fast)).toBe(true)

    nowSpy.mockReturnValue(2500)
    calls.length = 0
    proc.tick()

    expect(calls.some((c) => c.cueType === CueType.Strobe_Fast)).toBe(false)
    expect(calls.some((c) => c.cueType === CueType.Strobe_Off)).toBe(true)
    expect(runtime.stopActiveStrobe).toHaveBeenCalledTimes(1)

    proc.stopListening()
    nowSpy.mockRestore()
  })

  it('holds a strobe while the game sends packets with no StageKit change', () => {
    const { runtime, calls } = mockRuntime()
    const emitter = new EventEmitter()
    const proc = new Rb3StageKitCueProcessor(runtime, { keepaliveMs: null })
    proc.startListening(emitter)
    const nowSpy = jest.spyOn(perfHooks, 'now').mockReturnValue(0)

    emitter.emit('rb3e:packet')
    emitter.emit('stagekit:data', {
      positions: [],
      color: 'off',
      fog: false,
      strobeEffect: 'fast',
      rightChannel: 0x05,
      timestamp: 0,
    })
    for (let at = 1000; at < 20_000; at += 1000) {
      nowSpy.mockReturnValue(at)
      emitter.emit('rb3e:packet')
    }

    nowSpy.mockReturnValue(19_500)
    calls.length = 0
    proc.tick()

    expect(calls.some((c) => c.cueType === CueType.Strobe_Fast)).toBe(true)
    expect(runtime.stopActiveStrobe).not.toHaveBeenCalled()

    proc.stopListening()
    nowSpy.mockRestore()
  })

  it('holds a strobe through a quiet stretch of a song by default', () => {
    const { runtime, calls } = mockRuntime()
    const emitter = new EventEmitter()
    const proc = new Rb3StageKitCueProcessor(runtime, { keepaliveMs: null })
    proc.startListening(emitter)
    const nowSpy = jest.spyOn(perfHooks, 'now').mockReturnValue(0)

    emitter.emit('stagekit:data', {
      positions: [],
      color: 'off',
      fog: false,
      strobeEffect: 'fast',
      rightChannel: 0x05,
      timestamp: 0,
    })

    nowSpy.mockReturnValue(RB3_STROBE_WATCHDOG_MS - 500)
    calls.length = 0
    proc.tick()
    expect(calls.some((c) => c.cueType === CueType.Strobe_Fast)).toBe(true)
    expect(runtime.stopActiveStrobe).not.toHaveBeenCalled()

    nowSpy.mockReturnValue(RB3_STROBE_WATCHDOG_MS)
    calls.length = 0
    proc.tick()
    expect(calls.some((c) => c.cueType === CueType.Strobe_Off)).toBe(true)
    expect(runtime.stopActiveStrobe).toHaveBeenCalledTimes(1)

    proc.stopListening()
    nowSpy.mockRestore()
  })

  it.each(['pause_screen', 'song_select_screen'])(
    'releases a held strobe when RB3E reports %s',
    (screenName) => {
      const { emitter, proc, calls, runtime } = setup(null)
      emitter.emit('stagekit:data', {
        positions: [],
        color: 'off',
        fog: false,
        strobeEffect: 'fast',
        rightChannel: 0x05,
        timestamp: 0,
      })
      calls.length = 0

      emitter.emit('rb3e:screenName', { screenName })

      expect(runtime.stopActiveStrobe).toHaveBeenCalledTimes(1)
      expect(calls.some((c) => c.cueType === CueType.Strobe_Off)).toBe(true)
      calls.length = 0
      proc.tick()
      expect(calls.some((c) => c.cueType === CueType.Strobe_Fast)).toBe(false)
    },
  )

  it('keeps a strobe running when RB3E repeats the screen it started on', () => {
    const { emitter, proc, calls, runtime } = setup(null)
    emitter.emit('rb3e:screenName', { screenName: 'pause_screen' })
    emitter.emit('rb3e:packet')
    emitter.emit('stagekit:data', {
      positions: [],
      color: 'off',
      fog: false,
      strobeEffect: 'fast',
      rightChannel: 0x05,
      timestamp: 0,
    })

    emitter.emit('rb3e:screenName', { screenName: 'pause_screen' })
    calls.length = 0
    proc.tick()

    expect(runtime.stopActiveStrobe).not.toHaveBeenCalled()
    expect(calls.some((c) => c.cueType === CueType.Strobe_Fast)).toBe(true)
  })

  it('stops dispatching after stopListening', () => {
    const { emitter, proc, calls } = setup()
    proc.stopListening()
    emitter.emit('stagekit:data', colourPacket('red', [0], RC.red))
    expect(calls).toHaveLength(0)
  })

  it('keepalive stays silent until the first packet (no dispatch at startup)', () => {
    const { emitter, proc, calls } = setup(null)
    proc.tick() // no packet yet → nothing dispatched
    expect(calls).toHaveLength(0)
    emitter.emit('stagekit:data', colourPacket('red', [0], RC.red)) // first packet activates
    calls.length = 0
    proc.tick()
    expect(calls.some((c) => c.cueType === CueType.RB3)).toBe(true)
  })

  it('an InGame game-state also activates the keepalive', () => {
    const { emitter, proc, calls } = setup(null)
    emitter.emit('rb3e:gameState', { gameState: 'InGame' })
    proc.tick()
    expect(calls.some((c) => c.cueType === CueType.RB3)).toBe(true)
  })
})

describe('Rb3StageKitCueProcessor song span (notifySongStart / notifySongEnd)', () => {
  it('notifies song start exactly once on the first packet', () => {
    const { emitter, runtime } = setup()
    emitter.emit('stagekit:data', colourPacket('red', [0], RC.red))
    emitter.emit('stagekit:data', colourPacket('red', [1], RC.red))
    expect(runtime.notifySongStart).toHaveBeenCalledTimes(1)
    expect(runtime.notifySongEnd).not.toHaveBeenCalled()
  })

  it.each([
    ['DisableAll', Rb3RightChannel.DisableAll],
    ['strobe off', Rb3RightChannel.StrobeOff],
    ['fog off', Rb3RightChannel.FogOff],
    ['a red bank clear', Rb3RightChannel.RedLeds],
  ])('starts the song on InGame when %s arrives before any menu', (_name, rightChannel) => {
    const { emitter, proc, calls, runtime } = setup(null)
    const { data } = parseStageKitData(
      0,
      rightChannel,
      { strobeState: 'Strobe_Off', fogState: false },
      0,
    )

    emitter.emit('stagekit:data', data)
    proc.tick()
    expect(runtime.notifySongStart).not.toHaveBeenCalled()
    expect(calls).toHaveLength(0)

    emitter.emit('rb3e:gameState', { gameState: 'InGame' })
    expect(runtime.notifySongStart).toHaveBeenCalledTimes(1)
  })

  it('notifies song start on an InGame game-state with no prior menu', () => {
    const { emitter, runtime } = setup()
    emitter.emit('rb3e:gameState', { gameState: 'InGame' })
    expect(runtime.notifySongStart).toHaveBeenCalledTimes(1)
  })

  it('notifies song end on the menu transition and starts a new span on the next song', () => {
    const { emitter, runtime } = setup()
    emitter.emit('stagekit:data', colourPacket('red', [0], RC.red))
    emitter.emit('rb3e:gameState', { gameState: 'Menus' })
    expect(runtime.notifySongEnd).toHaveBeenCalledTimes(1)
    emitter.emit('rb3e:gameState', { gameState: 'InGame' })
    expect(runtime.notifySongStart).toHaveBeenCalledTimes(2)
  })

  it('a screen-name menu entry also ends the span', () => {
    const { emitter, runtime } = setup()
    emitter.emit('stagekit:data', colourPacket('red', [0], RC.red))
    emitter.emit('rb3e:screenName', { screenName: 'main_hub_screen' })
    expect(runtime.notifySongEnd).toHaveBeenCalledTimes(1)
  })

  it('keepalive ticks never fire song notifications', () => {
    const { emitter, proc, runtime } = setup(null)
    emitter.emit('stagekit:data', colourPacket('red', [0], RC.red))
    proc.tick()
    proc.tick()
    expect(runtime.notifySongStart).toHaveBeenCalledTimes(1)
    expect(runtime.notifySongEnd).not.toHaveBeenCalled()
  })

  it('stopListening closes an open span', () => {
    const { emitter, proc, runtime } = setup()
    emitter.emit('stagekit:data', colourPacket('red', [0], RC.red))
    proc.stopListening()
    expect(runtime.notifySongEnd).toHaveBeenCalledTimes(1)
  })
})

describe('Rb3StageKitCueProcessor wait-gate edges (handleSongEvent)', () => {
  it('fires led-N on the rising edge and led-N-off on the falling edge, exactly once', () => {
    const { emitter, events } = setup()
    emitter.emit('stagekit:data', colourPacket('red', [2], RC.red)) // LED 3 lights
    expect(events).toEqual(['led-3'])
    emitter.emit('stagekit:data', colourPacket('red', [2], RC.red)) // held → no edge
    expect(events).toEqual(['led-3'])
    emitter.emit('stagekit:data', colourPacket('red', [], RC.red)) // LED 3 clears
    expect(events).toEqual(['led-3', 'led-3-off'])
  })

  it('fires an edge only for positions that actually changed', () => {
    const { emitter, events } = setup()
    emitter.emit('stagekit:data', colourPacket('red', [0, 2], RC.red)) // LEDs 1 and 3
    expect(events).toEqual(['led-1', 'led-3'])
    events.length = 0
    emitter.emit('stagekit:data', colourPacket('red', [2, 4], RC.red)) // 1 off, 3 held, 5 on
    expect(events).toEqual(['led-1-off', 'led-5'])
  })

  it('detects edges across colour banks via the aggregate mask', () => {
    const { emitter, events } = setup()
    emitter.emit('stagekit:data', colourPacket('green', [2], RC.green)) // LED 3 via green
    expect(events).toEqual(['led-3'])
    events.length = 0
    emitter.emit('stagekit:data', colourPacket('red', [2], RC.red)) // LED 3 also via red → still lit
    expect(events).toEqual([]) // no edge; aggregate unchanged
  })

  it('fires fog edges and emits nothing on the keepalive tick', () => {
    const { emitter, proc, events } = setup(null)
    emitter.emit('stagekit:data', {
      positions: [0],
      color: 'red',
      fog: true,
      leftChannel: 0b1,
      rightChannel: RC.red,
      timestamp: 0,
    })
    expect(events).toEqual(['led-1', 'fog-on'])
    events.length = 0
    proc.tick() // keepalive, no state change
    expect(events).toEqual([])
  })

  it('DisableAll emits off-edges for every lit position and fog-off', () => {
    const { emitter, events } = setup()
    emitter.emit('stagekit:data', {
      positions: [0, 2],
      color: 'red',
      fog: true,
      leftChannel: 0b101,
      rightChannel: RC.red,
      timestamp: 0,
    })
    events.length = 0
    emitter.emit('stagekit:data', {
      positions: [],
      color: 'off',
      fog: false,
      strobeEffect: 'off',
      rightChannel: 0xff,
      timestamp: 0,
    })
    expect(events).toEqual(['led-1-off', 'led-3-off', 'fog-off'])
  })

  it('fans the edge through a real ChainFanout to every chain sequencer', () => {
    // End-to-end wiring: processor → ChainFanout.handleSongEvent → each sequencer.handleSongEvent
    // (which forwards to SongEventHandler.handleEvent, the same mechanism drum/vocal waits already use).
    const seqA = { handleSongEvent: jest.fn() }
    const seqB = { handleSongEvent: jest.fn() }
    const fanout = new ChainFanout()
    fanout.setChains([
      {
        rigId: 'a',
        isPrimary: true,
        sequencer: seqA,
        cueHandlers: { yarg: null, rb3: null },
      } as unknown as RigChain,
      {
        rigId: 'b',
        isPrimary: false,
        sequencer: seqB,
        cueHandlers: {
          yarg: null,
          rb3: null,
        },
      } as unknown as RigChain,
    ])
    const proc = new Rb3StageKitCueProcessor(fanout, { keepaliveMs: null })
    const emitter = new EventEmitter()
    proc.startListening(emitter)
    emitter.emit('stagekit:data', colourPacket('red', [2], RC.red))
    expect(seqA.handleSongEvent).toHaveBeenCalledWith('led-3')
    expect(seqB.handleSongEvent).toHaveBeenCalledWith('led-3')
  })
})
