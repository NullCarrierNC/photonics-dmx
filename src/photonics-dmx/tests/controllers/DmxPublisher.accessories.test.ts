import { describe, expect, it } from '@jest/globals'
import { DmxPublisher } from '../../controllers/DmxPublisher'
import { OutputFaultHold } from '../../controllers/OutputFaultHold'
import { fakeSenderManager } from '../helpers/fakeSenderManager'
import { LightStateManager } from '../../controllers/sequencer/LightStateManager'
import { StrobeStateManager } from '../../controllers/StrobeStateManager'
import { MasterOutputState } from '../../controllers/MasterOutputState'
import { AccessoryOutputState } from '../../controllers/AccessoryOutputState'
import { fixedAccessory, smokeMachine } from '../helpers/accessories'
import type { DmxAccessory } from '../../types/accessories'
import {
  ConfigStrobeType,
  FixtureTypes,
  type DmxRig,
  type RGBIO,
  type WireSenderId,
} from '../../types'
import { OutputPacing } from '../../controllers/outputPacing'

const LIGHT_ON: RGBIO = {
  red: 255,
  green: 0,
  blue: 0,
  intensity: 255,
  opacity: 1,
  blendMode: 'replace',
}

const RIG: DmxRig = {
  id: 'rig-1',
  name: 'Rig',
  active: true,
  config: {
    numLights: 1,
    lightLayout: { id: 'front', label: 'Front' },
    strobeType: ConfigStrobeType.None,
    frontLights: [
      {
        id: 'l1',
        fixture: FixtureTypes.RGB,
        fixtureId: 'tpl',
        position: 1,
        name: 'l1',
        label: 'l1',
        isStrobeEnabled: false,
        group: 'front',
        universe: 1,
        mount: 'floor',
        channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 },
      },
    ],
    backLights: [],
    strobeLights: [],
  },
}

const RIGGED: DmxAccessory[] = [smokeMachine(), fixedAccessory()]

function setup(accessories: DmxAccessory[] = RIGGED, wires: WireSenderId[] = ['sacn']) {
  const sender = fakeSenderManager({
    isIpcEnabled: () => true,
    getEnabledWireSenders: () => wires,
  })
  const master = new MasterOutputState()
  const output = new AccessoryOutputState()
  output.setAccessories(accessories)
  const publisher = new DmxPublisher(sender, new LightStateManager(), new StrobeStateManager(), {
    outputPacing: new OutputPacing(),
    faultHold: new OutputFaultHold(),
    masterOutput: master,
    accessoryOutput: output,
  })
  publisher.updateActiveRigs([RIG])
  const wire = (slot: WireSenderId = 'sacn'): Record<number, number> => {
    const calls = sender.send.mock.calls.filter(([id]) => id === slot)
    return calls[calls.length - 1]![1]
  }
  const preview = (adapter: WireSenderId = 'sacn'): Record<number, number> | undefined => {
    const calls = sender.sendIpc.mock.calls
    const payload = calls[calls.length - 1]![0]
    return payload.kind === 'rigs' ? payload.accessories?.[adapter] : undefined
  }
  return { publisher, master, output, sender, wire, preview }
}

const settle = () => Promise.resolve()

describe('DmxPublisher accessories', () => {
  it('writes a triggered accessory at its off value and a fixed one at its value', () => {
    const { publisher, wire, preview } = setup()

    publisher.publish(new Map([['l1', LIGHT_ON]]))

    expect(wire()).toMatchObject({ 2: 255, 100: 0, 101: 40 })
    expect(preview()).toEqual({ 100: 0, 101: 40 })
  })

  it('sends a firing accessory out without waiting for a light change', async () => {
    const { publisher, output, wire } = setup()
    publisher.publish(new Map([['l1', LIGHT_ON]]))

    output.setFiring('smoke-1', true)
    await settle()

    expect(wire()).toMatchObject({ 2: 255, 100: 255, 101: 40 })
  })

  it('writes the accessory over a light that shares its channel', () => {
    const { publisher, output, wire } = setup([
      smokeMachine({ channels: [{ channel: 2, onValue: 255, offValue: 7 }] }),
    ])

    publisher.publish(new Map([['l1', LIGHT_ON]]))
    expect(wire()[2]).toBe(7)
    output.setFiring('smoke-1', true)
    publisher.publish(new Map([['l1', { ...LIGHT_ON, red: 10 }]]))

    expect(wire()[2]).toBe(255)
  })

  it('holds every accessory channel at 0 while the gate is off', async () => {
    const { publisher, master, output, wire, preview } = setup([
      smokeMachine({ channels: [{ channel: 100, onValue: 255, offValue: 9 }] }),
      fixedAccessory(),
    ])
    output.setFiring('smoke-1', true)
    publisher.publish(new Map([['l1', LIGHT_ON]]))

    master.setAccessoriesOutputEnabled(false)
    await settle()

    expect(wire()).toMatchObject({ 100: 0, 101: 0 })
    expect(preview()).toEqual({ 100: 0, 101: 0 })
  })

  it('blacks out every accessory channel', () => {
    const { publisher, master, output, sender, wire } = setup()
    output.setFiring('smoke-1', true)
    publisher.publish(new Map([['l1', LIGHT_ON]]))

    master.setBlackout(true)

    expect(wire()).toMatchObject({ 100: 0, 101: 0 })
    const calls = sender.sendIpc.mock.calls
    const dark = calls[calls.length - 1]![0]
    expect(dark.kind === 'manual' && dark.buffer).toMatchObject({ 100: 0, 101: 0 })
  })

  it('leaves accessory channels no light dims out of the master dimmer', () => {
    const { publisher, master, output, wire, preview } = setup()
    output.setFiring('smoke-1', true)
    master.setDimmerPercent(50)

    publisher.publish(new Map([['l1', LIGHT_ON]]))

    expect(wire()).toMatchObject({ 1: 128, 100: 255, 101: 40 })
    expect(preview()).toEqual({ 100: 255, 101: 40 })
  })

  it('dims an accessory on a light dimmer channel with the master dimmer, wire and preview', () => {
    const { publisher, master, output, wire, preview } = setup([
      smokeMachine({ channels: [{ channel: 1, onValue: 255, offValue: 0 }] }),
    ])
    output.setFiring('smoke-1', true)
    master.setDimmerPercent(50)

    publisher.publish(new Map([['l1', LIGHT_ON]]))

    expect(wire()[1]).toBe(128)
    expect(preview()).toEqual({ 1: 128 })
  })

  it('leaves a shared channel undimmed when the light and accessory reach different outputs', () => {
    const { publisher, master, output, wire, preview } = setup(
      [
        smokeMachine({
          channels: [{ channel: 1, onValue: 255, offValue: 0 }],
          outputs: ['artnet'],
        }),
      ],
      ['sacn', 'artnet'],
    )
    publisher.updateActiveRigs([{ ...RIG, outputs: ['sacn'] }])
    output.setFiring('smoke-1', true)
    master.setDimmerPercent(50)

    publisher.publish(new Map([['l1', LIGHT_ON]]))

    expect(wire('sacn')[1]).toBe(128)
    expect(wire('artnet')[1]).toBe(255)
    expect(preview('artnet')).toEqual({ 1: 255 })
    expect(preview('sacn')).toBeUndefined()
  })

  it('previews two accessories on one channel of different adapters apart', () => {
    const { publisher, preview } = setup(
      [
        fixedAccessory({ id: 'a', channels: [{ channel: 101, value: 10 }], outputs: ['sacn'] }),
        fixedAccessory({ id: 'b', channels: [{ channel: 101, value: 20 }], outputs: ['artnet'] }),
      ],
      ['sacn', 'artnet'],
    )

    publisher.publish(new Map([['l1', LIGHT_ON]]))

    expect(preview('sacn')).toEqual({ 101: 10 })
    expect(preview('artnet')).toEqual({ 101: 20 })
  })

  it('sends an accessory only to the outputs it is routed to', () => {
    const { publisher, wire } = setup(
      [smokeMachine({ outputs: ['artnet'] }), fixedAccessory()],
      ['sacn', 'artnet'],
    )

    publisher.publish(new Map([['l1', LIGHT_ON]]))

    expect(wire('artnet')).toMatchObject({ 100: 0, 101: 40 })
    expect(wire('sacn')[100]).toBeUndefined()
    expect(wire('sacn')[101]).toBe(40)
  })

  it('zeroes the channels of an accessory that is disabled', async () => {
    const { publisher, output, wire, preview } = setup()
    publisher.publish(new Map([['l1', LIGHT_ON]]))

    output.setAccessories([smokeMachine({ enabled: false }), fixedAccessory({ enabled: false })])
    await settle()

    expect(wire()).toMatchObject({ 100: 0, 101: 0 })
    expect(preview()).toBeUndefined()
  })

  it('sends nothing for an accessory while the console holds the wire', async () => {
    const { publisher, output, sender } = setup()
    publisher.setManualBuffer({ 5: 10 }, { outputs: undefined })
    const sends = sender.send.mock.calls.length

    output.setFiring('smoke-1', true)
    await settle()

    expect(sender.send.mock.calls.length).toBe(sends)
  })

  it('puts a fixed accessory back on the wire when the console lets go', () => {
    const { publisher, wire, preview } = setup()
    publisher.publish(new Map([['l1', LIGHT_ON]]))
    publisher.setManualBuffer({}, { outputs: undefined })
    expect(wire()[101]).toBe(0)

    publisher.clearManualBuffer()

    expect(wire()).toMatchObject({ 2: 255, 101: 40 })
    expect(preview()).toEqual({ 100: 0, 101: 40 })
  })
})
