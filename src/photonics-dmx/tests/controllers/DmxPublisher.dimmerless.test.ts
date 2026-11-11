import { afterEach, beforeEach, describe, expect, it } from '@jest/globals'
import { resetLogConfiguration, setLogSink, setMinLogLevel } from '../../../shared/logger'
import { DmxPublisher } from '../../controllers/DmxPublisher'
import { OutputFaultHold } from '../../controllers/OutputFaultHold'
import { MasterOutputState } from '../../controllers/MasterOutputState'
import { LightStateManager } from '../../controllers/sequencer/LightStateManager'
import { StrobeStateManager } from '../../controllers/StrobeStateManager'
import { OutputPacing } from '../../controllers/outputPacing'
import { fakeSenderManager } from '../helpers/fakeSenderManager'
import { getColor } from '../../helpers/dmxHelpers'
import type { DmxValuesPayload } from '../../../shared/ipcTypes'
import {
  ConfigStrobeType,
  FixtureTypes,
  type DmxLight,
  type DmxRig,
  type ExtraChannel,
  type RGBIO,
  type RgbDmxChannels,
} from '../../types'

/** A 3-channel par whose master address is its red address, so it has no dimmer of its own. */
const DIMMERLESS: RgbDmxChannels = { masterDimmer: 1, red: 1, green: 2, blue: 3 }
const WHITE_ON_4: ExtraChannel[] = [{ type: 'white', channel: 4 }]

function light(id: string, channels: RgbDmxChannels, extraChannels?: ExtraChannel[]): DmxLight {
  return {
    id,
    fixtureId: `tpl-${id}`,
    position: 1,
    name: id,
    label: id,
    fixture: FixtureTypes.RGB,
    isStrobeEnabled: false,
    group: 'front',
    universe: 1,
    mount: 'floor',
    channels,
    ...(extraChannels ? { extraChannels } : {}),
  }
}

function setup(lights: DmxLight[], master = new MasterOutputState()) {
  const sender = fakeSenderManager({ isIpcEnabled: () => true })
  const publisher = new DmxPublisher(sender, new LightStateManager(), new StrobeStateManager(), {
    outputPacing: new OutputPacing(),
    faultHold: new OutputFaultHold(),
    masterOutput: master,
  })
  const rig: DmxRig = {
    id: 'rig-1',
    name: 'Rig',
    active: true,
    config: {
      numLights: lights.length,
      lightLayout: { id: 'front', label: 'Front only' },
      strobeType: ConfigStrobeType.None,
      frontLights: lights,
      backLights: [],
      strobeLights: [],
    },
  }
  publisher.updateActiveRigs([rig])
  return {
    publish(states: Record<string, RGBIO>): void {
      publisher.publish(new Map(Object.entries(states)))
    },
    wire(): Record<number, number> {
      const calls = sender.send.mock.calls
      return calls[calls.length - 1]![1] as Record<number, number>
    },
    ipc(): Record<number, number> {
      const calls = sender.sendIpc.mock.calls
      const payload = calls[calls.length - 1]![0] as DmxValuesPayload
      if (payload.kind !== 'rigs') throw new Error('no rigs IPC payload was dispatched')
      return payload.rigBuffers['rig-1']!
    },
  }
}

describe('DmxPublisher on a fixture with no dimmer of its own', () => {
  it('carries red at low on its red channel at the low level', () => {
    const { publish, wire } = setup([light('par', DIMMERLESS)])

    publish({ par: getColor('red', 'low') })

    expect(wire()[1]).toBe(40)
    expect([wire()[2], wire()[3]]).toEqual([0, 0])
  })

  it('shows blue at high as blue alone on a par with a white channel', () => {
    const { publish, wire } = setup([light('par', DIMMERLESS, WHITE_ON_4)])

    publish({ par: getColor('blue', 'high') })

    expect(wire()[1]).toBe(0)
    expect(wire()[3]).toBe(200)
    expect([wire()[2], wire()[4]]).toEqual([0, 0])
  })

  it.each(['low', 'medium', 'high', 'max'] as const)(
    'emits red at %s as a par with a dimmer does',
    (level) => {
      const { publish, wire } = setup([
        light('dimmed', { masterDimmer: 11, red: 12, green: 13, blue: 14 }),
        light('par', DIMMERLESS),
      ])

      publish({ dimmed: getColor('red', level), par: getColor('red', level) })

      expect(wire()[1]).toBe(Math.round((wire()[12]! * wire()[11]!) / 255))
    },
  )

  it('stays dark at intensity 0 while the cue holds a colour', () => {
    const { publish, wire } = setup([light('par', DIMMERLESS)])

    publish({
      par: { red: 255, green: 120, blue: 0, intensity: 0, opacity: 1, blendMode: 'replace' },
    })

    expect([wire()[1], wire()[2], wire()[3]]).toEqual([0, 0, 0])
  })

  it('rounds its scaled colour to the nearest DMX step', () => {
    const { publish, wire } = setup([light('par', DIMMERLESS)])

    publish({
      par: { red: 130, green: 0, blue: 0, intensity: 100, opacity: 1, blendMode: 'replace' },
    })

    expect(wire()[1]).toBe(51)
  })

  it('takes the master level once, on its colour', () => {
    const master = new MasterOutputState()
    master.setDimmerPercent(50)
    const { publish, wire, ipc } = setup([light('par', DIMMERLESS)], master)

    publish({ par: getColor('red', 'high') })

    expect(wire()[1]).toBe(100)
    expect(ipc()[1]).toBe(100)
  })
})

describe('DmxPublisher on a fixture with no valid master address', () => {
  let warnings: string[] = []

  beforeEach(() => {
    warnings = []
    setMinLogLevel('warn')
    setLogSink((entry) => {
      if (entry.level === 'warn') warnings.push(entry.message)
    })
  })

  afterEach(() => resetLogConfiguration())

  it('carries the cue colour as it stands and reports the master address', () => {
    const { publish, wire, ipc } = setup([
      light('par', { masterDimmer: 0, red: 1, green: 2, blue: 3 }),
    ])

    publish({ par: getColor('red', 'high') })

    expect(wire()).toEqual({ 1: 255, 2: 0, 3: 0 })
    expect(ipc()).toEqual({ 1: 255, 2: 0, 3: 0 })
    expect(warnings).toEqual([
      'Light par: channel "masterDimmer" = 0 is outside DMX 1-512; skipping',
    ])
  })
})
