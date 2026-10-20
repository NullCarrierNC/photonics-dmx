import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { Sequencer } from '../../controllers/sequencer/Sequencer'
import { getCueRegistry } from '../../cues/registries/cueRegistries'
import { setOutputPacing } from '../../controllers/outputPacing'
import { Rb3RightChannel } from '../../listeners/RB3/rb3eTypes'
import { VirtualTime } from '../../sim/VirtualTime'
import { WireRun, type WireSend } from '../../sim/wire/WireRun'
import { makeRig } from '../helpers/multiRigFixtures'

const cleanups: Array<() => void> = []

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
  getCueRegistry('rb3').reset()
  jest.restoreAllMocks()
})

function wireRun(): WireRun {
  getCueRegistry('rb3').registerGroup({ id: 'rb3-stagekit', name: 'RB3 StageKit', cues: new Map() })
  const time = new VirtualTime({ frameStepMs: 10 })
  time.install()
  const run = new WireRun({
    rigs: [makeRig({ id: 'rig', frontCount: 4 })],
    clock: time,
    onSend: () => {},
  })
  cleanups.push(() => {
    run.dispose()
    time.dispose()
  })
  return run
}

describe('WireRun', () => {
  it('hands RB3 cue mode LED and fog edges to the rig sequencer', () => {
    const songEvents = jest.spyOn(Sequencer.prototype, 'handleSongEvent')
    const run = wireRun()

    run.stageKit(0x01, Rb3RightChannel.RedLeds)
    run.stageKit(0x00, Rb3RightChannel.FogOn)

    expect(songEvents.mock.calls).toEqual([['led-1'], ['fog-on']])
  })

  it('ends on a blackout when the publisher sends it inside the output interval', () => {
    const time = new VirtualTime({ frameStepMs: 10 })
    time.install()
    cleanups.push(() => time.dispose())
    const sends: WireSend[] = []
    const run = new WireRun({
      rigs: [makeRig({ id: 'rig', frontCount: 4 })],
      clock: time,
      onSend: (send) => sends.push(send),
      senderRatesHz: { sacn: 10 },
    })

    run.console('rig', { 1: 255 })
    run.dispose()

    expect(sends[0].buffer[1]).toBe(255)
    expect(sends).toHaveLength(2)
    expect(Object.values(sends[1].buffer).every((value) => value === 0)).toBe(true)
  })

  it('puts back the output pacing it found', () => {
    const time = new VirtualTime({ frameStepMs: 10 })
    time.install()
    cleanups.push(() => {
      time.dispose()
      setOutputPacing({ publisherHz: 0, wireHz: 0 })
    })
    setOutputPacing({ publisherHz: 30, wireHz: 7 })
    const run = new WireRun({
      rigs: [makeRig({ id: 'rig', frontCount: 4 })],
      clock: time,
      onSend: () => {},
      outputRateHz: 44,
      senderRatesHz: { sacn: 10 },
    })

    run.dispose()

    expect(setOutputPacing({ publisherHz: 0, wireHz: 0 })).toEqual({ publisherHz: 30, wireHz: 7 })
  })
})
