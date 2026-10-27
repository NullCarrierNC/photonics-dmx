/**
 * ChainFanout tests: a single listener event reaches every chain's matching cue handler
 * exactly once, and per-rig effect operations land on per-rig sequencers.
 */
import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { ChainFanout } from '../../controllers/ChainFanout'
import type { RigChain } from '../../controllers/RigChain'
import type { CueHandler } from '../../cueHandlers/CueHandler'
import type { AudioCueHandler } from '../../cueHandlers/AudioCueHandler'
import type { Rb3MenuCueHandler } from '../../cueHandlers/Rb3MenuCueHandler'
import type { Sequencer } from '../../controllers/sequencer/Sequencer'
import { CueType, DrumNoteType, InstrumentNoteType, type CueData } from '../../cues/types/cueTypes'
import type { AudioCueType } from '../../cues/types/audioCueTypes'
import type { AudioConfig, AudioLightingData } from '../../listeners/Audio/AudioTypes'
import { resetLogConfiguration, setLogSink } from '../../../shared/logger'
import { DEFAULT_AUDIO_CONFIG } from '../../listeners/Audio/AudioConfig'
import { createMockCueData } from '../../../main/ipc/mockCueData'

function makeChainStub(rigId: string, isPrimary: boolean): RigChain {
  const sequencer = {
    onBeat: jest.fn(),
    onMeasure: jest.fn(),
    onKeyframe: jest.fn(),
    schedulePanTiltClear: jest.fn(),
    cancelPanTiltClear: jest.fn(),
    blackout: jest.fn<() => Promise<void>>().mockResolvedValue(undefined),
    removeEffectByLayer: jest.fn(),
    holdOcclusion: jest.fn(),
    handleSongEvent: jest.fn(),
  } as unknown as Sequencer
  const yarg = {
    notifySongStart: jest.fn(),
    notifySongEnd: jest.fn(),
    handleBeat: jest.fn(),
    handleMeasure: jest.fn(),
    handleKeyframeFirst: jest.fn(),
    handleKeyframeNext: jest.fn(),
    handleKeyframePrevious: jest.fn(),
    handleCue: jest.fn<() => Promise<void>>().mockResolvedValue(undefined),
    handleDrumNote: jest.fn(),
    handleGuitarNote: jest.fn(),
    handleBassNote: jest.fn(),
    handleKeysNote: jest.fn(),
    handleVocalNote: jest.fn(),
    resetSessionState: jest.fn(),
    stopActiveStrobe: jest.fn(),
    stopStarPower: jest.fn(),
    stopActiveCue: jest.fn(),
    requestMotionRepick: jest.fn(),
  } as unknown as CueHandler
  const audio = {
    setMotionEnabled: jest.fn(),
    setManualMotionRef: jest.fn(),
    resetMotionTracking: jest.fn(),
    isMotionLayerEnabled: jest.fn().mockReturnValue(true),
    syncSlots: jest.fn(),
    handleAudioData: jest.fn<() => Promise<void>>().mockResolvedValue(undefined),
    stop: jest.fn(),
    clearCurrentCue: jest.fn(),
    destroy: jest.fn(),
  } as unknown as AudioCueHandler
  const rb3Menu = {
    playMenuFrame: jest.fn(),
    clear: jest.fn(),
  } as unknown as Rb3MenuCueHandler
  return {
    rigId,
    isPrimary,
    sequencer,
    cueHandlers: {
      yarg: yarg,
      rb3: null,
    },
    audioCueHandler: audio,
    rb3MenuCueHandler: rb3Menu,
  } as unknown as RigChain
}

describe('ChainFanout', () => {
  it('dispatches notifySongStart to every chain', () => {
    const a = makeChainStub('a', true)
    const b = makeChainStub('b', false)
    const fanout = new ChainFanout()
    fanout.setChains([a, b])
    fanout.notifySongStart()
    expect(a.cueHandlers.yarg!.notifySongStart).toHaveBeenCalledTimes(1)
    expect(b.cueHandlers.yarg!.notifySongStart).toHaveBeenCalledTimes(1)
  })

  it('skips chains without a YARG handler', () => {
    const a = makeChainStub('a', true)
    const b = makeChainStub('b', false)
    b.cueHandlers.yarg = null
    const fanout = new ChainFanout()
    fanout.setChains([a, b])
    fanout.handleBeat()
    expect(a.cueHandlers.yarg!.handleBeat).toHaveBeenCalledTimes(1)
  })

  it('stopActiveStrobe reaches every chain YARG handler', () => {
    const a = makeChainStub('a', true)
    const b = makeChainStub('b', false)
    const fanout = new ChainFanout()
    fanout.setChains([a, b])
    fanout.stopActiveStrobe()
    expect(a.cueHandlers.yarg!.stopActiveStrobe).toHaveBeenCalledTimes(1)
    expect(b.cueHandlers.yarg!.stopActiveStrobe).toHaveBeenCalledTimes(1)
  })

  it('stopStarPower reaches every chain YARG handler', () => {
    const a = makeChainStub('a', true)
    const b = makeChainStub('b', false)
    const fanout = new ChainFanout()
    fanout.setChains([a, b])
    fanout.stopStarPower()
    expect(a.cueHandlers.yarg!.stopStarPower).toHaveBeenCalledTimes(1)
    expect(b.cueHandlers.yarg!.stopStarPower).toHaveBeenCalledTimes(1)
  })

  it('resetSessionState reaches every chain YARG handler', () => {
    const a = makeChainStub('a', true)
    const b = makeChainStub('b', false)
    const fanout = new ChainFanout()
    fanout.setChains([a, b])
    fanout.resetSessionState()
    expect(a.cueHandlers.yarg!.resetSessionState).toHaveBeenCalledTimes(1)
    expect(b.cueHandlers.yarg!.resetSessionState).toHaveBeenCalledTimes(1)
  })

  it('handleCue awaits every chain (Promise.allSettled)', async () => {
    const a = makeChainStub('a', true)
    const b = makeChainStub('b', false)
    const fanout = new ChainFanout()
    fanout.setChains([a, b])
    await fanout.handleCue('test-cue' as never, { foo: 'bar' } as never)
    expect(a.cueHandlers.yarg!.handleCue).toHaveBeenCalledTimes(1)
    expect(b.cueHandlers.yarg!.handleCue).toHaveBeenCalledTimes(1)
  })

  it('audioOnBeat reaches every chain sequencer', () => {
    const a = makeChainStub('a', true)
    const b = makeChainStub('b', false)
    const fanout = new ChainFanout()
    fanout.setChains([a, b])
    fanout.audioOnBeat()
    expect(a.sequencer.onBeat).toHaveBeenCalledTimes(1)
    expect(b.sequencer.onBeat).toHaveBeenCalledTimes(1)
  })

  it('audioRemoveEffectByLayer reaches every chain sequencer with the supplied layer', () => {
    const a = makeChainStub('a', true)
    const b = makeChainStub('b', false)
    const fanout = new ChainFanout()
    fanout.setChains([a, b])
    fanout.audioRemoveEffectByLayer(3, true)
    expect(a.sequencer.removeEffectByLayer).toHaveBeenCalledWith(3, true)
    expect(b.sequencer.removeEffectByLayer).toHaveBeenCalledWith(3, true)
  })

  it('playMenuFrame / clear dispatch to every chain RB3 menu handler', () => {
    const a = makeChainStub('a', true)
    const b = makeChainStub('b', false)
    const fanout = new ChainFanout()
    fanout.setChains([a, b])
    fanout.playMenuFrame()
    fanout.clear()
    expect(a.rb3MenuCueHandler!.playMenuFrame).toHaveBeenCalledTimes(1)
    expect(b.rb3MenuCueHandler!.playMenuFrame).toHaveBeenCalledTimes(1)
    expect(a.rb3MenuCueHandler!.clear).toHaveBeenCalledTimes(1)
    expect(b.rb3MenuCueHandler!.clear).toHaveBeenCalledTimes(1)
  })

  it('audioIsMotionLayerEnabled reads the first chain with a handler', () => {
    const a = makeChainStub('a', true)
    a.audioCueHandler = null
    const b = makeChainStub('b', false)
    ;(b.audioCueHandler!.isMotionLayerEnabled as jest.Mock).mockReturnValue(false)
    const fanout = new ChainFanout()
    fanout.setChains([a, b])
    expect(fanout.audioIsMotionLayerEnabled()).toBe(false)
  })

  // ── YARG direct-sequencer fanout ──────────────────────────────────────────────────────
  // These bypass the cue handler and drive each chain's sequencer directly. The simulation
  // IPC path uses them to multi-rig-correct ticks that used to call the primary sequencer.

  it('onBeat / onMeasure / onKeyframe reach every chain sequencer', () => {
    const a = makeChainStub('a', true)
    const b = makeChainStub('b', false)
    const fanout = new ChainFanout()
    fanout.setChains([a, b])

    fanout.onBeat()
    fanout.onMeasure()
    fanout.onKeyframe()

    expect(a.sequencer.onBeat).toHaveBeenCalledTimes(1)
    expect(b.sequencer.onBeat).toHaveBeenCalledTimes(1)
    expect(a.sequencer.onMeasure).toHaveBeenCalledTimes(1)
    expect(b.sequencer.onMeasure).toHaveBeenCalledTimes(1)
    expect(a.sequencer.onKeyframe).toHaveBeenCalledTimes(1)
    expect(b.sequencer.onKeyframe).toHaveBeenCalledTimes(1)
  })

  it('schedulePanTiltClear / cancelPanTiltClear reach every chain sequencer', () => {
    const a = makeChainStub('a', true)
    const b = makeChainStub('b', false)
    const fanout = new ChainFanout()
    fanout.setChains([a, b])

    fanout.schedulePanTiltClear()
    fanout.cancelPanTiltClear()

    expect(a.sequencer.schedulePanTiltClear).toHaveBeenCalledTimes(1)
    expect(b.sequencer.schedulePanTiltClear).toHaveBeenCalledTimes(1)
    expect(a.sequencer.cancelPanTiltClear).toHaveBeenCalledTimes(1)
    expect(b.sequencer.cancelPanTiltClear).toHaveBeenCalledTimes(1)
  })

  it('stopActiveCue stops every chain that has a YARG handler', () => {
    const a = makeChainStub('a', true)
    const b = makeChainStub('b', false)
    b.cueHandlers.yarg = null
    const fanout = new ChainFanout()
    fanout.setChains([a, b])

    fanout.stopActiveCue()

    expect(a.cueHandlers.yarg!.stopActiveCue).toHaveBeenCalledTimes(1)
    // chain b has no handler — silent skip, no throw.
  })

  it('blackout awaits every chain sequencer blackout even if one rejects', async () => {
    const a = makeChainStub('a', true)
    const b = makeChainStub('b', false)
    ;(a.sequencer.blackout as jest.Mock).mockImplementation(() => Promise.reject(new Error('boom')))
    const fanout = new ChainFanout()
    fanout.setChains([a, b])

    await fanout.blackout(500)

    // Both chains' blackout were invoked despite chain a's rejection — Promise.allSettled
    // isolates errors so a misbehaving rig can't block its siblings.
    expect(a.sequencer.blackout).toHaveBeenCalledWith(500)
    expect(b.sequencer.blackout).toHaveBeenCalledWith(500)
  })

  it('returns the current chain list via getChains', () => {
    const a = makeChainStub('a', true)
    const b = makeChainStub('b', false)
    const fanout = new ChainFanout()
    fanout.setChains([a, b])
    expect(fanout.getChains()).toEqual([a, b])
  })

  it('mutes and unmutes through each chain sequencer own occlusion hold', () => {
    // Not an ordinary effect submission: the sequencer owns the overlay so the blackout paths that
    // wipe layers can re-assert it rather than leaving the rig visible again.
    const a = makeChainStub('a', true)
    const b = makeChainStub('b', false)
    const fanout = new ChainFanout()
    fanout.setChains([a, b])

    fanout.muteLighting(true)
    expect(a.sequencer.holdOcclusion).toHaveBeenCalledWith(true)
    expect(b.sequencer.holdOcclusion).toHaveBeenCalledWith(true)

    fanout.muteLighting(false)
    expect(a.sequencer.holdOcclusion).toHaveBeenLastCalledWith(false)
    expect(b.sequencer.holdOcclusion).toHaveBeenLastCalledWith(false)
  })
})

describe('ChainFanout while input dispatch is held', () => {
  const cueData = createMockCueData()

  function heldFanout(): { fanout: ChainFanout; chain: RigChain } {
    const chain = makeChainStub('a', true)
    chain.cueHandlers.rb3 = makeChainStub('b', false).cueHandlers.yarg
    const fanout = new ChainFanout(null, () => true)
    fanout.setChains([chain])
    return { fanout, chain }
  }

  it('drops every input event before it reaches a handler or sequencer', async () => {
    const { fanout, chain } = heldFanout()

    for (const domain of ['yarg', 'rb3'] as const) {
      const runtime = fanout.cueRuntime(domain)
      runtime.notifySongStart()
      runtime.handleBeat()
      runtime.handleMeasure()
      runtime.handleKeyframeNext()
      await runtime.handleCue(CueType.Frenzy, cueData)
      runtime.handleDrumNote(DrumNoteType.Kick, cueData)
      runtime.handleGuitarNote(InstrumentNoteType.Green, cueData)
      runtime.handleVocalNote(cueData)
      runtime.handleSongEvent('fog-on')
      runtime.requestMotionRepick()
    }
    fanout.handleSongEvent('fog-on')
    fanout.onBeat()
    fanout.onMeasure()
    fanout.onKeyframe()
    fanout.playMenuFrame()
    fanout.audioSyncSlots({ primary: 'p' })
    fanout.audioOnBeat()
    const frame = { timestamp: 0, overallLevel: 1, bpm: null, beatDetected: true, energy: 1 }
    await fanout.audioHandleData(frame, DEFAULT_AUDIO_CONFIG, { primary: 'p' }, 3)

    for (const handler of [chain.cueHandlers.yarg!, chain.cueHandlers.rb3!]) {
      for (const method of Object.values(handler)) {
        if (method !== handler.stopActiveCue && method !== handler.stopActiveStrobe) {
          expect(method).not.toHaveBeenCalled()
        }
      }
    }
    expect(chain.sequencer.onBeat).not.toHaveBeenCalled()
    expect(chain.sequencer.handleSongEvent).not.toHaveBeenCalled()
    expect(chain.rb3MenuCueHandler!.playMenuFrame).not.toHaveBeenCalled()
    expect(chain.audioCueHandler!.syncSlots).not.toHaveBeenCalled()
    expect(chain.audioCueHandler!.handleAudioData).not.toHaveBeenCalled()
  })

  it('passes the stops, the clears and the blackout', async () => {
    const { fanout, chain } = heldFanout()

    fanout.stopActiveCue('yarg')
    fanout.stopActiveCue('rb3')
    fanout.cueRuntime('yarg').stopActiveStrobe()
    fanout.cueRuntime('yarg').stopStarPower()
    fanout.cueRuntime('yarg').resetSessionState()
    fanout.audioClearCurrentCue()
    fanout.audioStop()
    fanout.clear()
    await fanout.blackout(0)

    expect(chain.cueHandlers.yarg!.stopActiveCue).toHaveBeenCalledTimes(1)
    expect(chain.cueHandlers.rb3!.stopActiveCue).toHaveBeenCalledTimes(1)
    expect(chain.cueHandlers.yarg!.stopActiveStrobe).toHaveBeenCalledTimes(1)
    expect(chain.cueHandlers.yarg!.stopStarPower).toHaveBeenCalledTimes(1)
    expect(chain.cueHandlers.yarg!.resetSessionState).toHaveBeenCalledTimes(1)
    expect(chain.audioCueHandler!.clearCurrentCue).toHaveBeenCalledTimes(1)
    expect(chain.audioCueHandler!.stop).toHaveBeenCalledTimes(1)
    expect(chain.rb3MenuCueHandler!.clear).toHaveBeenCalledTimes(1)
    expect(chain.sequencer.blackout).toHaveBeenCalledWith(0)
  })
})

describe('ChainFanout with a rig that throws', () => {
  it.each<[string, (fanout: ChainFanout) => unknown, (chain: RigChain) => unknown]>([
    ['notifySongStart', (f) => f.notifySongStart(), (c) => c.cueHandlers.yarg!.notifySongStart],
    ['notifySongEnd', (f) => f.notifySongEnd(), (c) => c.cueHandlers.yarg!.notifySongEnd],
    ['handleBeat', (f) => f.handleBeat(), (c) => c.cueHandlers.yarg!.handleBeat],
    ['handleMeasure', (f) => f.handleMeasure(), (c) => c.cueHandlers.yarg!.handleMeasure],
    [
      'handleKeyframeFirst',
      (f) => f.handleKeyframeFirst(),
      (c) => c.cueHandlers.yarg!.handleKeyframeFirst,
    ],
    [
      'handleKeyframeNext',
      (f) => f.handleKeyframeNext(),
      (c) => c.cueHandlers.yarg!.handleKeyframeNext,
    ],
    [
      'handleKeyframePrevious',
      (f) => f.handleKeyframePrevious(),
      (c) => c.cueHandlers.yarg!.handleKeyframePrevious,
    ],
    ['stopActiveStrobe', (f) => f.stopActiveStrobe(), (c) => c.cueHandlers.yarg!.stopActiveStrobe],
    ['stopStarPower', (f) => f.stopStarPower(), (c) => c.cueHandlers.yarg!.stopStarPower],
    [
      'resetSessionState',
      (f) => f.resetSessionState(),
      (c) => c.cueHandlers.yarg!.resetSessionState,
    ],
    [
      'handleDrumNote',
      (f) => f.handleDrumNote(DrumNoteType.RedDrum, {} as CueData),
      (c) => c.cueHandlers.yarg!.handleDrumNote,
    ],
    [
      'handleGuitarNote',
      (f) => f.handleGuitarNote(InstrumentNoteType.Green, {} as CueData),
      (c) => c.cueHandlers.yarg!.handleGuitarNote,
    ],
    [
      'handleBassNote',
      (f) => f.handleBassNote(InstrumentNoteType.Green, {} as CueData),
      (c) => c.cueHandlers.yarg!.handleBassNote,
    ],
    [
      'handleKeysNote',
      (f) => f.handleKeysNote(InstrumentNoteType.Green, {} as CueData),
      (c) => c.cueHandlers.yarg!.handleKeysNote,
    ],
    [
      'handleVocalNote',
      (f) => f.handleVocalNote({} as CueData),
      (c) => c.cueHandlers.yarg!.handleVocalNote,
    ],
    [
      'requestMotionRepick',
      (f) => f.cueRuntime('yarg').requestMotionRepick(),
      (c) => c.cueHandlers.yarg!.requestMotionRepick,
    ],
    ['handleSongEvent', (f) => f.handleSongEvent('fog-on'), (c) => c.sequencer.handleSongEvent],
    [
      'runtime handleSongEvent',
      (f) => f.cueRuntime('rb3').handleSongEvent('fog-on'),
      (c) => c.sequencer.handleSongEvent,
    ],
    ['stopActiveCue', (f) => f.stopActiveCue(), (c) => c.cueHandlers.yarg!.stopActiveCue],
    ['onBeat', (f) => f.onBeat(), (c) => c.sequencer.onBeat],
    ['onMeasure', (f) => f.onMeasure(), (c) => c.sequencer.onMeasure],
    ['onKeyframe', (f) => f.onKeyframe(), (c) => c.sequencer.onKeyframe],
    [
      'schedulePanTiltClear',
      (f) => f.schedulePanTiltClear(),
      (c) => c.sequencer.schedulePanTiltClear,
    ],
    ['cancelPanTiltClear', (f) => f.cancelPanTiltClear(), (c) => c.sequencer.cancelPanTiltClear],
    ['muteLighting', (f) => f.muteLighting(true), (c) => c.sequencer.holdOcclusion],
    [
      'audioSetMotionEnabled',
      (f) => f.audioSetMotionEnabled(true),
      (c) => c.audioCueHandler!.setMotionEnabled,
    ],
    [
      'audioSetManualMotionRef',
      (f) => f.audioSetManualMotionRef(null),
      (c) => c.audioCueHandler!.setManualMotionRef,
    ],
    [
      'audioResetMotionTracking',
      (f) => f.audioResetMotionTracking(),
      (c) => c.audioCueHandler!.resetMotionTracking,
    ],
    [
      'audioSyncSlots',
      (f) => f.audioSyncSlots({ primary: 'BasicWash' as AudioCueType }),
      (c) => c.audioCueHandler!.syncSlots,
    ],
    ['audioStop', (f) => f.audioStop(), (c) => c.audioCueHandler!.stop],
    [
      'audioClearCurrentCue',
      (f) => f.audioClearCurrentCue(),
      (c) => c.audioCueHandler!.clearCurrentCue,
    ],
    ['audioDestroy', (f) => f.audioDestroy(), (c) => c.audioCueHandler!.destroy],
    ['audioOnBeat', (f) => f.audioOnBeat(), (c) => c.sequencer.onBeat],
    [
      'audioRemoveEffectByLayer',
      (f) => f.audioRemoveEffectByLayer(3),
      (c) => c.sequencer.removeEffectByLayer,
    ],
    ['playMenuFrame', (f) => f.playMenuFrame(), (c) => c.rb3MenuCueHandler!.playMenuFrame],
    ['clear', (f) => f.clear(), (c) => c.rb3MenuCueHandler!.clear],
  ])('%s reaches every other rig', (_, call, target) => {
    const a = makeChainStub('a', true)
    const b = makeChainStub('b', false)
    a.cueHandlers.rb3 = a.cueHandlers.yarg
    b.cueHandlers.rb3 = b.cueHandlers.yarg
    jest.mocked(target(a) as () => void).mockImplementation(() => {
      throw new Error('rig a failed')
    })
    const fanout = new ChainFanout()
    fanout.setChains([a, b])
    const reachedB = target(b)

    expect(() => call(fanout)).not.toThrow()
    expect(reachedB).toHaveBeenCalledTimes(1)
  })

  it('audioDestroy leaves no audio handler on any rig', () => {
    const a = makeChainStub('a', true)
    const b = makeChainStub('b', false)
    jest.mocked(a.audioCueHandler!.destroy).mockImplementation(() => {
      throw new Error('rig a failed')
    })
    const fanout = new ChainFanout()
    fanout.setChains([a, b])

    fanout.audioDestroy()

    expect(a.audioCueHandler).toBeNull()
    expect(b.audioCueHandler).toBeNull()
    expect(fanout.audioRunningMotionCue()).toEqual({
      ref: null,
      source: 'cleared',
      manualFallback: false,
    })
  })
})

describe('ChainFanout audio data with a rig whose cue fails', () => {
  const sendAudio = (
    fanout: ChainFanout,
    primary = 'BasicWash',
    secondary: string | null = null,
    strobe: string | null = null,
  ): Promise<void> =>
    fanout.audioHandleData(
      {} as AudioLightingData,
      {} as AudioConfig,
      {
        primary: primary as AudioCueType,
        secondary: secondary as AudioCueType | null,
        strobe: strobe as AudioCueType | null,
      },
      3,
    )

  const setup = () => {
    const a = makeChainStub('rig-a', true)
    const b = makeChainStub('rig-b', false)
    const failing = jest.mocked(a.audioCueHandler!.handleAudioData)
    failing.mockRejectedValue(new Error('cue would not load'))
    const fanout = new ChainFanout()
    fanout.setChains([a, b])
    const errors: string[] = []
    setLogSink((entry) => {
      if (entry.level === 'error') errors.push(entry.message)
    })
    return { fanout, failing, sibling: b.audioCueHandler!.handleAudioData, errors }
  }

  afterEach(() => resetLogConfiguration())

  it('reports the failing rig once and dispatches the other rigs', async () => {
    const { fanout, sibling, errors } = setup()

    await sendAudio(fanout)
    await sendAudio(fanout)

    expect(sibling).toHaveBeenCalledTimes(2)
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain('rig-a')
    expect(errors[0]).toContain('BasicWash')
  })

  it('reports the failure again after the rig has run its cues', async () => {
    const { fanout, failing, errors } = setup()

    await sendAudio(fanout)
    failing.mockResolvedValueOnce(undefined)
    await sendAudio(fanout)
    await sendAudio(fanout)

    expect(errors).toHaveLength(2)
  })

  it('reports a different failing primary on the same rig', async () => {
    const { fanout, errors } = setup()

    await sendAudio(fanout)
    await sendAudio(fanout, 'Strobe')

    expect(errors).toHaveLength(2)
  })

  it('reports a failing primary once across secondary and strobe changes', async () => {
    const { fanout, errors } = setup()

    await sendAudio(fanout)
    await sendAudio(fanout, 'BasicWash', 'Sparkle')
    await sendAudio(fanout, 'BasicWash', 'Sparkle', 'Strobe')
    await sendAudio(fanout, 'BasicWash', null, 'Strobe')

    expect(errors).toHaveLength(1)
  })
})
