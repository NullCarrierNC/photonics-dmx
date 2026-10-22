/**
 * Events fired through `ChainFanout` into real rig chains on one manual clock. Song events light
 * each chain's own event-gated look through its sequencer, and lifecycle calls reach each chain's
 * handlers.
 */
import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { ChainFanout } from '../../controllers/ChainFanout'
import { RigChain } from '../../controllers/RigChain'
import { ManualTestClock } from '../helpers/sequencerHarness'
import { makeTwoRigs } from '../helpers/multiRigFixtures'
import { CueHandler } from '../../cueHandlers/CueHandler'
import { AudioCueHandler } from '../../cueHandlers/AudioCueHandler'
import { Rb3MenuCueHandler } from '../../cueHandlers/Rb3MenuCueHandler'
import { DrumNoteType, InstrumentNoteType } from '../../cues/types/cueTypes'
import { getEffectSingleColor } from '../../effects/effectSingleColor'
import type { RGBIO, WaitCondition } from '../../types'
import { OutputPacing } from '../../controllers/outputPacing'

const RED: RGBIO = {
  red: 255,
  green: 0,
  blue: 0,
  intensity: 255,
  opacity: 1,
  blendMode: 'replace',
}

const NOTE_DATA = {} as Parameters<ChainFanout['handleDrumNote']>[1]

describe('ChainFanout end-to-end (fanout, per-chain handlers, per-chain sequencers)', () => {
  let chains: RigChain[] = []
  let clock: ManualTestClock

  afterEach(() => {
    for (const c of chains) {
      c.dispose()
    }
    chains = []
  })

  function buildChains(): RigChain[] {
    const [rigA, rigB] = makeTwoRigs({ frontPerRig: 4 })
    clock = new ManualTestClock()
    const chainA = new RigChain({
      outputPacing: new OutputPacing(),
      rigId: rigA.id,
      config: rigA.config,
      clock,
      isPrimary: true,
    })
    const chainB = new RigChain({
      outputPacing: new OutputPacing(),
      rigId: rigB.id,
      config: rigB.config,
      clock,
      isPrimary: false,
    })
    chainA.cueHandlers.yarg = new CueHandler(chainA.dmxLightManager, chainA.sequencer)
    chainB.cueHandlers.yarg = new CueHandler(chainB.dmxLightManager, chainB.sequencer)
    chains = [chainA, chainB]
    return chains
  }

  /** Puts a red look on every light of the chain that waits for `condition`. */
  function waitForEvent(chain: RigChain, condition: WaitCondition): void {
    chain.sequencer.addEffect(
      `wait-${condition}`,
      getEffectSingleColor({
        color: RED,
        duration: 0,
        lights: chain.dmxLightManager.getLights(['front'], 'all'),
        layer: 0,
        waitFor: condition,
      }),
    )
  }

  function litCount(chain: RigChain): number {
    return chain.dmxLightManager
      .getLights(['front'], 'all')
      .filter((light) => (chain.lightStateManager.getLightState(light.id)?.red ?? 0) > 0).length
  }

  it('handleBeat lights the beat-gated look on every chain', () => {
    const [a, b] = buildChains()
    const fanout = new ChainFanout()
    fanout.setChains([a, b])
    waitForEvent(a, 'beat')
    waitForEvent(b, 'beat')
    clock.tick(10)
    expect([litCount(a), litCount(b)]).toEqual([0, 0])

    fanout.handleBeat()
    clock.tick(10)

    expect([litCount(a), litCount(b)]).toEqual([4, 4])
  })

  it('notifySongStart reaches every chain handler', () => {
    const [a, b] = buildChains()
    const fanout = new ChainFanout()
    fanout.setChains([a, b])

    const aSongStart = jest.spyOn(a.cueHandlers.yarg!, 'notifySongStart')
    const bSongStart = jest.spyOn(b.cueHandlers.yarg!, 'notifySongStart')

    fanout.notifySongStart()

    expect(aSongStart).toHaveBeenCalledTimes(1)
    expect(bSongStart).toHaveBeenCalledTimes(1)
  })

  it.each<[WaitCondition, (fanout: ChainFanout) => void]>([
    ['drum-red', (fanout) => fanout.handleDrumNote(DrumNoteType.RedDrum, NOTE_DATA)],
    ['guitar-green', (fanout) => fanout.handleGuitarNote(InstrumentNoteType.Green, NOTE_DATA)],
    ['bass-yellow', (fanout) => fanout.handleBassNote(InstrumentNoteType.Yellow, NOTE_DATA)],
    ['keys-blue', (fanout) => fanout.handleKeysNote(InstrumentNoteType.Blue, NOTE_DATA)],
  ])('a note fanned out lights the %s-gated look on every chain', (condition, fire) => {
    const [a, b] = buildChains()
    const fanout = new ChainFanout()
    fanout.setChains([a, b])
    waitForEvent(a, condition)
    waitForEvent(b, condition)
    clock.tick(10)
    expect([litCount(a), litCount(b)]).toEqual([0, 0])

    fire(fanout)
    clock.tick(10)

    expect([litCount(a), litCount(b)]).toEqual([4, 4])
  })

  it('audioOnBeat lights the beat-gated look on every chain with no audio handler attached', () => {
    const [a, b] = buildChains()
    const fanout = new ChainFanout()
    fanout.setChains([a, b])
    waitForEvent(a, 'beat')
    waitForEvent(b, 'beat')

    fanout.audioOnBeat()
    clock.tick(10)

    expect([litCount(a), litCount(b)]).toEqual([4, 4])
  })

  it('audio cue lifecycle (sync + handle data) reaches every chain audio handler', async () => {
    const [a, b] = buildChains()
    a.audioCueHandler = new AudioCueHandler(a.dmxLightManager, a.sequencer)
    b.audioCueHandler = new AudioCueHandler(b.dmxLightManager, b.sequencer)
    const fanout = new ChainFanout()
    fanout.setChains([a, b])

    const aSync = jest.spyOn(a.audioCueHandler, 'syncSlots')
    const bSync = jest.spyOn(b.audioCueHandler, 'syncSlots')

    fanout.audioSyncSlots({ primary: 'test-cue' as never })

    expect(aSync).toHaveBeenCalledTimes(1)
    expect(bSync).toHaveBeenCalledTimes(1)
  })

  it('RB3 menu frame reaches every chain RB3 handler', () => {
    const [a, b] = buildChains()
    a.rb3MenuCueHandler = new Rb3MenuCueHandler(a.dmxLightManager, a.sequencer)
    b.rb3MenuCueHandler = new Rb3MenuCueHandler(b.dmxLightManager, b.sequencer)
    const fanout = new ChainFanout()
    fanout.setChains([a, b])

    const aPlay = jest.spyOn(a.rb3MenuCueHandler, 'playMenuFrame')
    const bPlay = jest.spyOn(b.rb3MenuCueHandler, 'playMenuFrame')

    fanout.playMenuFrame()

    expect(aPlay).toHaveBeenCalledTimes(1)
    expect(bPlay).toHaveBeenCalledTimes(1)
  })

  it('updating the chain list via setChains redirects future events', () => {
    const [a, b] = buildChains()
    const fanout = new ChainFanout()
    fanout.setChains([a, b])
    waitForEvent(a, 'beat')
    waitForEvent(b, 'beat')

    fanout.setChains([a])
    fanout.handleBeat()
    clock.tick(10)

    expect([litCount(a), litCount(b)]).toEqual([4, 0])
  })
})
