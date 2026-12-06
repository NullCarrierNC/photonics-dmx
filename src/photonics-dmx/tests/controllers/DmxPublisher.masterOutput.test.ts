/** The global output controls in the publish path: master dimmer, blackout latch, strobe gate. */
import { describe, expect, it } from '@jest/globals'
import { DmxPublisher } from '../../controllers/DmxPublisher'
import { OutputFaultHold } from '../../controllers/OutputFaultHold'
import { fakeSenderManager, type FakeSenderManager } from '../helpers/fakeSenderManager'
import { LightStateManager } from '../../controllers/sequencer/LightStateManager'
import { StrobeStateManager } from '../../controllers/StrobeStateManager'
import { MasterOutputState } from '../../controllers/MasterOutputState'
import type { DmxValuesPayload } from '../../../shared/ipcTypes'
import {
  ConfigStrobeType,
  FixtureTypes,
  type DmxLight,
  type DmxRig,
  type ExtraChannel,
  type RGBIO,
  type RgbDmxChannels,
  type RgbMovingHeadDmxChannels,
} from '../../types'
import { OutputPacing } from '../../controllers/outputPacing'

function rgbio(overrides: Partial<RGBIO> = {}): RGBIO {
  return { red: 0, green: 0, blue: 0, intensity: 0, opacity: 1, blendMode: 'replace', ...overrides }
}

type LightSpec = {
  id: string
  extraChannels?: ExtraChannel[]
  strobeValues?: { slow: number; medium: number; fast: number; fastest: number }
  isStrobeEnabled?: boolean
  /** Places the light in the rig's strobe group, which is what `getStrobeLightIds` reads. */
  inStrobeGroup?: boolean
} & (
  | { fixture?: FixtureTypes.RGB; channels: RgbDmxChannels }
  | { fixture: FixtureTypes.RGBMH; channels: RgbMovingHeadDmxChannels }
)

function makeLight({ inStrobeGroup, ...spec }: LightSpec): DmxLight {
  return {
    fixture: FixtureTypes.RGB,
    fixtureId: `tpl-${spec.id}`,
    position: 1,
    name: spec.id,
    label: spec.id,
    isStrobeEnabled: false,
    group: inStrobeGroup === true ? 'strobe' : 'front',
    universe: 1,
    mount: 'floor',
    ...spec,
  }
}

function makeRig(lights: LightSpec[]): DmxRig {
  const front = lights.filter((l) => l.inStrobeGroup !== true).map(makeLight)
  const strobe = lights.filter((l) => l.inStrobeGroup === true).map(makeLight)
  return {
    id: 'rig-1',
    name: 'Rig',
    active: true,
    config: {
      numLights: front.length,
      lightLayout: { id: 'two-rows', label: 'Two Rows (one in front of the other)' },
      strobeType: ConfigStrobeType.AllCapable,
      frontLights: front,
      backLights: [],
      strobeLights: strobe,
    },
  }
}

function setup(
  lights: LightSpec[],
  master: MasterOutputState = new MasterOutputState(),
  strobeManager: StrobeStateManager = new StrobeStateManager(),
): {
  publisher: DmxPublisher
  master: MasterOutputState
  strobeManager: StrobeStateManager
  sender: FakeSenderManager
  wire(): Record<number, number>
  ipc(): Record<number, number>
} {
  const sender = fakeSenderManager({ isIpcEnabled: () => true })
  const publisher = new DmxPublisher(sender, new LightStateManager(), strobeManager, {
    outputPacing: new OutputPacing(),
    faultHold: new OutputFaultHold(),
    masterOutput: master,
  })
  publisher.updateActiveRigs([makeRig(lights)])
  return {
    publisher,
    master,
    strobeManager,
    sender,
    wire(): Record<number, number> {
      const calls = sender.send.mock.calls
      return calls[calls.length - 1]![1] as Record<number, number>
    },
    ipc(): Record<number, number> {
      const calls = sender.sendIpc.mock.calls
      for (let i = calls.length - 1; i >= 0; i--) {
        const payload = calls[i]![0] as DmxValuesPayload
        if (payload.kind === 'rigs') return payload.rigBuffers['rig-1']!
      }
      throw new Error('no rigs IPC payload was dispatched')
    },
  }
}

const RGB_CHANNELS = { masterDimmer: 1, red: 2, green: 3, blue: 4 }
const STROBE_VALUES = { slow: 50, medium: 100, fast: 150, fastest: 200 }

/** Light a fixture emits on one colour, which is that channel times its dimmer when it has one. */
function emitted(buffer: Record<number, number>, colour: number, dimmer?: number): number {
  return dimmer === undefined ? buffer[colour]! : (buffer[colour]! * buffer[dimmer]!) / 255
}

describe('DmxPublisher master dimmer', () => {
  it('dims a fixture with a dimmer channel through that channel alone', () => {
    const master = new MasterOutputState()
    master.setDimmerPercent(50)
    const { publisher, wire, ipc } = setup([{ id: 'l1', channels: RGB_CHANNELS }], master)

    publisher.publish(
      new Map<string, RGBIO>([['l1', rgbio({ red: 200, green: 100, blue: 40, intensity: 255 })]]),
    )

    // Unlike the per-fixture brightness trim, the master reaches the preview too: it is the
    // operator's own level, so the preview would be lying if it showed full output.
    expect(wire()).toEqual({ 1: 128, 2: 200, 3: 100, 4: 40 })
    expect(ipc()).toEqual({ 1: 128, 2: 200, 3: 100, 4: 40 })
    expect(emitted(wire(), 2, 1) / 200).toBeCloseTo(0.5, 2)
  })

  it('dims a fixture whose master address is one of its colour channels through its colour', () => {
    const master = new MasterOutputState()
    master.setDimmerPercent(50)
    const { publisher, wire, ipc } = setup(
      [{ id: 'l1', channels: { masterDimmer: 2, red: 2, green: 3, blue: 4 } }],
      master,
    )

    publisher.publish(
      new Map<string, RGBIO>([['l1', rgbio({ red: 200, green: 100, blue: 40, intensity: 255 })]]),
    )

    expect(wire()).toEqual({ 2: 100, 3: 50, 4: 20 })
    expect(ipc()).toEqual({ 2: 100, 3: 50, 4: 20 })
  })

  it.each([25, 50, 75])(
    'gives fixtures with and without a dimmer channel the same share of light at %i%%',
    (percent) => {
      const master = new MasterOutputState()
      master.setDimmerPercent(percent)
      const { publisher, wire } = setup(
        [
          { id: 'dimmer', channels: RGB_CHANNELS },
          { id: 'rgb', channels: { masterDimmer: 12, red: 12, green: 13, blue: 14 } },
        ],
        master,
      )

      publisher.publish(
        new Map<string, RGBIO>([
          ['dimmer', rgbio({ red: 255, intensity: 255 })],
          ['rgb', rgbio({ red: 255, intensity: 255 })],
        ]),
      )

      expect(emitted(wire(), 2, 1) / 255).toBeCloseTo(percent / 100, 2)
      expect(emitted(wire(), 12) / 255).toBeCloseTo(percent / 100, 2)
    },
  )

  it('leaves pan and tilt alone', () => {
    const master = new MasterOutputState()
    const full = setup([
      {
        id: 'mh',
        fixture: FixtureTypes.RGBMH,
        channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, pan: 5, tilt: 6 },
      },
    ])
    full.publisher.publish(
      new Map<string, RGBIO>([
        ['mh', rgbio({ red: 200, green: 200, blue: 200, intensity: 200, pan: 75, tilt: 25 })],
      ]),
    )
    const undimmed = full.wire()

    master.setDimmerPercent(25)
    const dimmed = setup(
      [
        {
          id: 'mh',
          fixture: FixtureTypes.RGBMH,
          channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, pan: 5, tilt: 6 },
        },
      ],
      master,
    )
    dimmed.publisher.publish(
      new Map<string, RGBIO>([
        ['mh', rgbio({ red: 200, green: 200, blue: 200, intensity: 200, pan: 75, tilt: 25 })],
      ]),
    )
    const buffer = dimmed.wire()

    expect(buffer[1]).toBe(50)
    // Aim is position, not output. A fader must not steer the fixture.
    expect(buffer[5]).toBe(undimmed[5])
    expect(buffer[6]).toBe(undimmed[6])
  })

  it('leaves pinned fixed channels at their constant', () => {
    const master = new MasterOutputState()
    master.setDimmerPercent(10)
    const { publisher, wire } = setup(
      [
        {
          id: 'l1',
          channels: RGB_CHANNELS,
          extraChannels: [{ type: 'fixed', channel: 8, value: 200 }],
        },
      ],
      master,
    )

    publisher.publish(new Map<string, RGBIO>([['l1', rgbio({ red: 200, intensity: 200 })]]))

    // Channel 8 selects a fixture mode. Scaling it would reprogram the light, not dim it.
    expect(wire()[8]).toBe(200)
    expect(wire()[1]).toBe(20)
  })

  it('leaves the hardware strobe-speed channel alone', () => {
    const master = new MasterOutputState()
    master.setDimmerPercent(20)
    const strobeManager = new StrobeStateManager()
    const { publisher, wire } = setup(
      [
        {
          id: 'l1',
          channels: { ...RGB_CHANNELS, strobeChannel: 7 },
          isStrobeEnabled: true,
          strobeValues: STROBE_VALUES,
        },
      ],
      master,
      strobeManager,
    )
    strobeManager.setActive('fast', 'net')

    publisher.publish(
      new Map<string, RGBIO>([['l1', rgbio({ red: 255, green: 255, blue: 255, intensity: 255 })]]),
    )

    // Channel 7 is a rate, not a level: scaling it would slow the strobe rather than dim it.
    expect(wire()[7]).toBe(STROBE_VALUES.fast)
    expect(wire()[1]).toBe(51)
  })

  it('latches the true strobe peak rather than the dimmed one', () => {
    const master = new MasterOutputState()
    master.setDimmerPercent(50)
    const strobeManager = new StrobeStateManager()
    const { publisher, wire } = setup(
      [
        {
          id: 'l1',
          channels: { ...RGB_CHANNELS, strobeChannel: 7 },
          isStrobeEnabled: true,
          strobeValues: STROBE_VALUES,
        },
      ],
      master,
      strobeManager,
    )
    strobeManager.setActive('medium', 'net')

    publisher.publish(new Map<string, RGBIO>([['l1', rgbio({ red: 200, intensity: 200 })]]))
    // Off-phase of the flash: the latch replays the peak, which is then dimmed by the same 50%.
    publisher.publish(new Map<string, RGBIO>([['l1', rgbio({ red: 0, intensity: 0 })]]))

    expect(wire()[1]).toBe(100)

    // Raising the fader mid-strobe reveals the full stored peak, which it could not do if the
    // latch had captured the already-dimmed value.
    master.setDimmerPercent(100)
    publisher.publish(new Map<string, RGBIO>([['l1', rgbio({ red: 0, intensity: 0 })]]))
    expect(wire()[1]).toBe(200)
  })
})

describe('DmxPublisher blackout', () => {
  const MOVING_HEAD: LightSpec = {
    id: 'mh',
    fixture: FixtureTypes.RGBMH,
    channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, pan: 5, tilt: 6 },
    extraChannels: [{ type: 'fixed', channel: 8, value: 200 }],
  }

  it('zeroes every channel, aim and mode included, and sends nothing more until released', () => {
    const master = new MasterOutputState()
    const { publisher, sender, wire } = setup([MOVING_HEAD], master)

    publisher.publish(
      new Map<string, RGBIO>([
        ['mh', rgbio({ red: 255, green: 255, blue: 255, intensity: 255, pan: 75, tilt: 25 })],
      ]),
    )
    const lit = wire()
    expect(lit[2]).toBe(255)
    expect(lit[5]).toBeGreaterThan(0)
    expect(lit[8]).toBe(200)

    master.setBlackout(true)
    const dark = wire()

    expect(Object.keys(dark)).toHaveLength(512)
    expect(Object.values(dark).every((value) => value === 0)).toBe(true)

    sender.send.mockClear()
    publisher.publish(
      new Map<string, RGBIO>([['mh', rgbio({ red: 100, intensity: 255, pan: 75, tilt: 25 })]]),
    )
    expect(sender.send).not.toHaveBeenCalled()

    // The release sends the look as it is now, aim and mode with it.
    master.setBlackout(false)
    expect(wire()).toMatchObject({ 2: 100, 5: lit[5], 6: lit[6], 8: 200 })
  })

  it('applies a level moved during the blackout, and the next move after the release', () => {
    const master = new MasterOutputState()
    const { publisher, wire } = setup([{ id: 'l1', channels: RGB_CHANNELS }], master)
    publisher.publish(new Map<string, RGBIO>([['l1', rgbio({ red: 200, intensity: 255 })]]))

    master.setBlackout(true)
    master.setDimmerPercent(50)
    master.setBlackout(false)
    expect(wire()[1]).toBe(128)

    // One update moving the level and the strobe gate together, with no flash running.
    master.update({ dimmerPercent: 100, strobeOutputEnabled: false })
    expect(wire()[1]).toBe(255)
  })

  it('keeps a console buffer set while blacked out for the release', () => {
    const master = new MasterOutputState()
    const { publisher, sender, wire } = setup([{ id: 'l1', channels: RGB_CHANNELS }], master)
    master.setBlackout(true)
    sender.send.mockClear()

    publisher.setManualBuffer({ 1: 200, 2: 100 }, { outputs: undefined })
    expect(sender.send).not.toHaveBeenCalled()

    master.setBlackout(false)
    expect(wire()).toMatchObject({ 1: 200, 2: 100 })
  })

  it('gives a wire sender that starts while blacked out the zero universe', () => {
    const master = new MasterOutputState()
    const { publisher, sender } = setup([{ id: 'l1', channels: RGB_CHANNELS }], master)
    publisher.publish(new Map<string, RGBIO>([['l1', rgbio({ red: 200, intensity: 200 })]]))
    master.setBlackout(true)
    sender.send.mockClear()

    publisher.onWireSenderStarted('artnet')

    expect(sender.send).toHaveBeenCalledTimes(1)
    const [wireId, frame] = sender.send.mock.calls[0]!
    expect(wireId).toBe('artnet')
    expect(Object.keys(frame)).toHaveLength(512)
    expect(Object.values(frame).every((value) => value === 0)).toBe(true)
  })

  it('shows the preview dark and still while blacked out', () => {
    const master = new MasterOutputState()
    const { publisher, sender } = setup([{ id: 'l1', channels: RGB_CHANNELS }], master)
    publisher.publish(new Map<string, RGBIO>([['l1', rgbio({ red: 200, intensity: 200 })]]))

    master.setBlackout(true)
    const calls = sender.sendIpc.mock.calls
    const dark = calls[calls.length - 1]![0] as DmxValuesPayload
    expect(dark.kind).toBe('manual')
    expect(dark.kind === 'manual' && Object.values(dark.buffer).every((v) => v === 0)).toBe(true)

    sender.sendIpc.mockClear()
    publisher.publish(new Map<string, RGBIO>([['l1', rgbio({ red: 255, intensity: 255 })]]))
    expect(sender.sendIpc).not.toHaveBeenCalled()
  })

  it('parks the hardware strobe channel until released', () => {
    const master = new MasterOutputState()
    const strobeManager = new StrobeStateManager()
    const { publisher, wire } = setup(
      [
        {
          id: 'l1',
          channels: { ...RGB_CHANNELS, strobeChannel: 7 },
          isStrobeEnabled: true,
          strobeValues: STROBE_VALUES,
        },
      ],
      master,
      strobeManager,
    )
    strobeManager.setActive('fast', 'net')
    publisher.publish(
      new Map<string, RGBIO>([['l1', rgbio({ red: 255, green: 255, blue: 255, intensity: 255 })]]),
    )
    expect(wire()[7]).toBe(STROBE_VALUES.fast)

    master.setBlackout(true)
    expect(wire()[7]).toBe(0)

    master.setBlackout(false)
    expect(wire()[7]).toBe(STROBE_VALUES.fast)
  })

  it('restores the fader position when released', () => {
    const master = new MasterOutputState()
    master.setDimmerPercent(40)
    const { publisher, wire } = setup([{ id: 'l1', channels: RGB_CHANNELS }], master)

    publisher.publish(new Map<string, RGBIO>([['l1', rgbio({ red: 200, intensity: 200 })]]))
    expect(wire()[1]).toBe(80)

    master.setBlackout(true)
    expect(wire()[1]).toBe(0)

    master.setBlackout(false)
    expect(wire()[1]).toBe(80)
  })

  it('re-emits on an idle rig rather than waiting for the next cue', () => {
    const master = new MasterOutputState()
    const { publisher, sender, wire } = setup([{ id: 'l1', channels: RGB_CHANNELS }], master)

    publisher.publish(new Map<string, RGBIO>([['l1', rgbio({ red: 200, intensity: 200 })]]))
    const sendsWhileLit = sender.send.mock.calls.length

    // Nothing publishes between songs, so the blackout has to push a frame of its own.
    master.setBlackout(true)

    expect(sender.send.mock.calls.length).toBeGreaterThan(sendsWhileLit)
    expect(wire()[2]).toBe(0)
  })

  it('blacks out the DMX console, which the master dimmer deliberately does not touch', () => {
    const master = new MasterOutputState()
    master.setDimmerPercent(50)
    const { publisher, wire } = setup([{ id: 'l1', channels: RGB_CHANNELS }], master)

    // The console is a raw per-channel takeover and calibration depends on reading back the number
    // that was typed, so the fader is excluded by design.
    publisher.setManualBuffer({ 1: 200, 2: 100 }, { outputs: undefined })
    expect(wire()[1]).toBe(200)
    expect(wire()[2]).toBe(100)

    // Blackout is a safety control, so it applies here too.
    master.setBlackout(true)
    expect(wire()[1]).toBe(0)
    expect(wire()[2]).toBe(0)

    master.setBlackout(false)
    expect(wire()[1]).toBe(200)
  })
})

describe('DmxPublisher strobe output gate', () => {
  const STROBE_LIGHT: LightSpec = {
    id: 'strobe1',
    channels: { ...RGB_CHANNELS, strobeChannel: 7 },
    isStrobeEnabled: true,
    strobeValues: STROBE_VALUES,
    inStrobeGroup: true,
  }

  it('publishes strobe-driven lights dark and parks the strobe channel', () => {
    const master = new MasterOutputState()
    master.setStrobeOutputEnabled(false)
    const strobeManager = new StrobeStateManager()
    const { publisher, wire } = setup([STROBE_LIGHT], master, strobeManager)
    strobeManager.setActive('fast', 'net')

    publisher.publish(
      new Map<string, RGBIO>([
        ['strobe1', rgbio({ red: 255, green: 255, blue: 255, intensity: 255 })],
      ]),
    )

    // The flash is already baked into rgb/intensity by the blender, so holding the strobe back
    // means publishing the light dark rather than passing the flashing values through.
    expect(wire()[1]).toBe(0)
    expect(wire()[2]).toBe(0)
    expect(wire()[3]).toBe(0)
    expect(wire()[4]).toBe(0)
    // And the hardware chop is disarmed at the same time.
    expect(wire()[7]).toBe(0)
  })

  it('passes the strobe through untouched while the gate is open', () => {
    const strobeManager = new StrobeStateManager()
    const { publisher, wire } = setup([STROBE_LIGHT], new MasterOutputState(), strobeManager)
    strobeManager.setActive('fast', 'net')

    publisher.publish(
      new Map<string, RGBIO>([
        ['strobe1', rgbio({ red: 255, green: 255, blue: 255, intensity: 255 })],
      ]),
    )

    expect(wire()[1]).toBe(255)
    expect(wire()[7]).toBe(STROBE_VALUES.fast)
  })

  it('leaves lights the strobe does not drive alone', () => {
    const master = new MasterOutputState()
    master.setStrobeOutputEnabled(false)
    const strobeManager = new StrobeStateManager()
    const { publisher, wire } = setup(
      [
        STROBE_LIGHT,
        { id: 'front1', channels: { masterDimmer: 11, red: 12, green: 13, blue: 14 } },
      ],
      master,
      strobeManager,
    )
    strobeManager.setActive('fast', 'net')

    publisher.publish(
      new Map<string, RGBIO>([
        ['strobe1', rgbio({ red: 255, intensity: 255 })],
        ['front1', rgbio({ red: 180, intensity: 200 })],
      ]),
    )

    expect(wire()[2]).toBe(0)
    // The rest of the rig keeps running its cue, and only the strobe is held back.
    expect(wire()[11]).toBe(200)
    expect(wire()[12]).toBe(180)
  })

  it('does nothing when no strobe is running', () => {
    const master = new MasterOutputState()
    master.setStrobeOutputEnabled(false)
    const { publisher, wire } = setup([STROBE_LIGHT], master)

    publisher.publish(new Map<string, RGBIO>([['strobe1', rgbio({ red: 200, intensity: 200 })]]))

    // The gate suppresses an active strobe cue, not the fixture: with no strobe running these
    // lights are showing an ordinary cue and must keep showing it.
    expect(wire()[1]).toBe(200)
    expect(wire()[2]).toBe(200)
  })

  it('composes with the master dimmer on the rest of the rig', () => {
    const master = new MasterOutputState()
    master.setStrobeOutputEnabled(false)
    master.setDimmerPercent(50)
    const strobeManager = new StrobeStateManager()
    const { publisher, wire } = setup(
      [
        STROBE_LIGHT,
        { id: 'front1', channels: { masterDimmer: 11, red: 12, green: 13, blue: 14 } },
      ],
      master,
      strobeManager,
    )
    strobeManager.setActive('medium', 'net')

    publisher.publish(
      new Map<string, RGBIO>([
        ['strobe1', rgbio({ red: 255, intensity: 255 })],
        ['front1', rgbio({ red: 200, intensity: 200 })],
      ]),
    )

    expect(wire()[2]).toBe(0)
    expect(wire()[11]).toBe(100)
  })
})

describe('DmxPublisher strobe output gate as a strobe ends', () => {
  const WHITE = rgbio({ red: 255, green: 255, blue: 255, intensity: 255 })
  const BLUE = rgbio({ blue: 255, intensity: 120 })
  const STROBE_GROUP_LIGHT: LightSpec = {
    id: 'strobe1',
    channels: RGB_CHANNELS,
    isStrobeEnabled: true,
    inStrobeGroup: true,
  }
  const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

  /** A rig whose one front light is also its strobe light, as on an AllCapable rig. */
  function strobeRig(rigId: string, lightId: string, address: number): DmxRig {
    const light = makeLight({
      id: lightId,
      channels: { masterDimmer: address, red: address + 1, green: address + 2, blue: address + 3 },
      isStrobeEnabled: true,
    })
    const rig = makeRig([])
    return {
      ...rig,
      id: rigId,
      config: { ...rig.config, numLights: 1, frontLights: [light], strobeLights: [light] },
    }
  }

  /** One chain per rig, as the app runs them, with strobes disabled. */
  function chains(rigs: DmxRig[]) {
    const master = new MasterOutputState()
    master.setStrobeOutputEnabled(false)
    const strobeManager = new StrobeStateManager()
    const sender = fakeSenderManager()
    const publisher = new DmxPublisher(sender, null, strobeManager, {
      outputPacing: new OutputPacing(),
      faultHold: new OutputFaultHold(),
      masterOutput: master,
    })
    const lsms = rigs.map(() => new LightStateManager())
    publisher.setRigChains(rigs.map((rig, i) => ({ rigId: rig.id, lightStateManager: lsms[i]! })))
    publisher.updateActiveRigs(rigs)
    /** A frame from rig `i`'s chain, as its clock tick publishes one. */
    const frame = (i: number, lightId: string, state: RGBIO): void => {
      lsms[i]!.setLightState(lightId, state)
      lsms[i]!.publishLightStates()
    }
    const wire = (): Record<number, number> => sender.send.mock.calls.at(-1)![1]
    return { master, strobeManager, sender, publisher, frame, wire }
  }

  it('keeps the strobe light dark when the slot is released before the next frame', async () => {
    const { strobeManager, publisher, frame, wire } = chains([strobeRig('rig-1', 's1', 1)])
    strobeManager.setActive('fast', 'net')
    frame(0, 's1', WHITE)
    await flush()

    strobeManager.setActive(null, 'net')
    await flush()

    expect(wire()).toMatchObject({ 1: 0, 2: 0, 3: 0, 4: 0 })
    publisher.shutdown()
  })

  it('shows the look on the first frame after the strobe ends', async () => {
    const { strobeManager, publisher, frame, wire } = chains([strobeRig('rig-1', 's1', 1)])
    strobeManager.setActive('fast', 'net')
    frame(0, 's1', WHITE)
    strobeManager.setActive(null, 'net')
    await flush()

    frame(0, 's1', BLUE)
    await flush()

    expect(wire()).toMatchObject({ 1: 120, 2: 0, 4: 255 })
    publisher.shutdown()
  })

  it('keeps the last flash dark when strobes are disabled before the next frame', async () => {
    const { master, strobeManager, publisher, frame, wire } = chains([strobeRig('rig-1', 's1', 1)])
    master.setStrobeOutputEnabled(true)
    strobeManager.setActive('fast', 'net')
    frame(0, 's1', WHITE)
    strobeManager.setActive(null, 'net')
    await flush()

    master.setStrobeOutputEnabled(false)

    expect(wire()).toMatchObject({ 1: 0, 2: 0, 3: 0, 4: 0 })
    publisher.shutdown()
  })

  it("holds each rig's flash dark until that rig's own next frame", async () => {
    const { strobeManager, publisher, frame, wire } = chains([
      strobeRig('rig-1', 's1', 1),
      strobeRig('rig-2', 's2', 11),
    ])
    strobeManager.setActive('fast', 'net')
    frame(0, 's1', WHITE)
    frame(1, 's2', WHITE)
    strobeManager.setActive(null, 'net')
    await flush()

    frame(0, 's1', BLUE)
    await flush()

    expect(wire()).toMatchObject({ 1: 120, 4: 255, 11: 0, 12: 0, 13: 0, 14: 0 })
    publisher.shutdown()
  })

  it('keeps the strobe light dark when the slot is released on a single light stream', async () => {
    const master = new MasterOutputState()
    master.setStrobeOutputEnabled(false)
    const strobeManager = new StrobeStateManager()
    const { publisher, wire } = setup([STROBE_GROUP_LIGHT], master, strobeManager)
    strobeManager.setActive('fast', 'net')
    publisher.publish(new Map([['strobe1', WHITE]]))

    strobeManager.setActive(null, 'net')
    await flush()

    expect(wire()).toMatchObject({ 1: 0, 2: 0, 3: 0, 4: 0 })
    publisher.publish(new Map([['strobe1', BLUE]]))
    expect(wire()).toMatchObject({ 1: 120, 4: 255 })
  })
})

describe('DmxPublisher following the master output', () => {
  const STROBE_LIGHT: LightSpec = {
    id: 'l1',
    channels: { ...RGB_CHANNELS, strobeChannel: 7 },
    isStrobeEnabled: true,
    strobeValues: STROBE_VALUES,
    inStrobeGroup: true,
  }

  function lit() {
    const strobeManager = new StrobeStateManager()
    const ctx = setup([STROBE_LIGHT], new MasterOutputState(), strobeManager)
    strobeManager.setActive('fast', 'net')
    ctx.publisher.publish(new Map<string, RGBIO>([['l1', rgbio({ red: 200, intensity: 200 })]]))
    ctx.sender.send.mockClear()
    return ctx
  }

  it.each<[string, (master: MasterOutputState) => void, Record<number, number>]>([
    ['the dimmer level', (master) => master.setDimmerPercent(40), { 1: 80 }],
    ['blackout', (master) => master.setBlackout(true), { 1: 0, 2: 0, 7: 0 }],
    ['the strobe gate', (master) => master.setStrobeOutputEnabled(false), { 1: 0, 2: 0, 7: 0 }],
  ])('re-emits when %s changes', (_control, change, expected) => {
    const { master, sender, wire } = lit()

    change(master)

    expect(sender.send).toHaveBeenCalledTimes(1)
    expect(wire()).toMatchObject(expected)
  })

  it('re-emits when blackout is released', () => {
    const { master, sender, wire } = lit()
    master.setBlackout(true)
    sender.send.mockClear()

    master.setBlackout(false)

    expect(sender.send).toHaveBeenCalledTimes(1)
    expect(wire()).toMatchObject({ 1: 200, 7: STROBE_VALUES.fast })
  })

  it('sends nothing for a control set to the value it already has', () => {
    const { master, sender } = lit()

    master.setDimmerPercent(100)
    master.setBlackout(false)
    master.setStrobeOutputEnabled(true)

    expect(sender.send).not.toHaveBeenCalled()
  })

  it('sends nothing once shut down', () => {
    const { master, publisher, sender } = lit()
    publisher.shutdown()
    sender.send.mockClear()

    master.setBlackout(true)

    expect(sender.send).not.toHaveBeenCalled()
  })
})
