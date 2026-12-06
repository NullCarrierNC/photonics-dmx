import { describe, expect, it, jest } from '@jest/globals'
import { MotionCueSimulator } from '../../controllers/MotionCueSimulator'
import type { ChainFanout } from '../../../photonics-dmx/controllers/ChainFanout'
import type { INetCue } from '../../../photonics-dmx/cues/interfaces/INetCue'
import type { CueData } from '../../../photonics-dmx/cues/types/cueTypes'

function fanoutStub(chains: unknown[] = []) {
  return {
    getChains: () => chains,
    schedulePanTiltClear: jest.fn(),
  } as unknown as ChainFanout
}

function cueStub() {
  return { onStopEveryRig: jest.fn(), execute: jest.fn() } as unknown as INetCue & {
    onStopEveryRig: jest.Mock
    execute: jest.Mock
  }
}

describe('MotionCueSimulator', () => {
  it('runs the active YARG cue once per chain', async () => {
    const chains = [
      { sequencer: 's1', dmxLightManager: 'l1' },
      { sequencer: 's2', dmxLightManager: 'l2' },
    ]
    const sim = new MotionCueSimulator({ getChainFanout: () => fanoutStub(chains) })
    const cue = cueStub()
    sim.setNetCue('yarg', cue)
    await sim.runNet('yarg', {} as never)
    expect(cue.execute).toHaveBeenCalledTimes(2)
  })

  it('runs the active RB3 cue once per chain and clears it on reset', async () => {
    const chains = [
      { sequencer: 's1', dmxLightManager: 'l1' },
      { sequencer: 's2', dmxLightManager: 'l2' },
    ]
    const sim = new MotionCueSimulator({ getChainFanout: () => fanoutStub(chains) })
    const cue = cueStub()
    sim.setNetCue('rb3', cue)
    await sim.runNet('rb3', {} as never)
    expect(cue.execute).toHaveBeenCalledTimes(2)

    sim.reset()
    expect(cue.onStopEveryRig).toHaveBeenCalledTimes(1)
    await sim.runNet('rb3', {} as never)
    expect(cue.execute).toHaveBeenCalledTimes(2) // no further runs after reset
  })

  it('reset() stops the active cue so it no longer runs (the restart fix)', async () => {
    const sim = new MotionCueSimulator({ getChainFanout: () => fanoutStub([{ sequencer: 's' }]) })
    const cue = cueStub()
    sim.setNetCue('yarg', cue)
    expect(sim.hasNetCueActive('yarg')).toBe(true)

    sim.reset()

    expect(cue.onStopEveryRig).toHaveBeenCalledTimes(1)
    expect(sim.hasNetCueActive('yarg')).toBe(false)
    await sim.runNet('yarg', {} as never)
    expect(cue.execute).not.toHaveBeenCalled() // nothing runs against the torn-down chains
  })

  it('stop() clears state AND schedules a pan/tilt clear (unlike reset)', () => {
    const fanout = fanoutStub()
    const sim = new MotionCueSimulator({ getChainFanout: () => fanout })
    sim.setNetCue('yarg', cueStub())
    sim.stop()
    expect(sim.hasNetCueActive('yarg')).toBe(false)
    expect(fanout.schedulePanTiltClear as jest.Mock).toHaveBeenCalledTimes(1)
  })

  it('runs every other chain and domain when one chain throws', async () => {
    const chains = [
      { rigId: 'a', sequencer: 's1', dmxLightManager: 'l1' },
      { rigId: 'b', sequencer: 's2', dmxLightManager: 'l2' },
    ]
    const sim = new MotionCueSimulator({ getChainFanout: () => fanoutStub(chains) })
    const yarg = cueStub()
    yarg.execute.mockImplementationOnce(() => {
      throw new Error('rig a failed')
    })
    const rb3 = cueStub()
    sim.setNetCue('yarg', yarg)
    sim.setNetCue('rb3', rb3)

    await sim.runAll({} as CueData)

    expect(yarg.execute).toHaveBeenCalledTimes(2)
    expect(rb3.execute).toHaveBeenCalledTimes(2)
  })
})
