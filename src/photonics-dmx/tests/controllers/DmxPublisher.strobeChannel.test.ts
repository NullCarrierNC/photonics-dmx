/**
 * Strobe-channel-specific DmxPublisher tests.
 *
 * Covers the runtime contract added with hardware-strobe-channel support:
 *  - When a strobe cue is active in a Strobe Enabled Lights rig and a light has both
 *    `hasStrobeChannel` (channels.strobeChannel set) and `isStrobeEnabled` (layout-level), the
 *    strobe DMX channel receives the per-cue speed value from `strobeValues`.
 *  - When the cue's RGB enters an off-phase (intensity 0), the publisher latches and replays the
 *    most recent non-zero RGB it saw during the cue, so hardware-strobe lights see a steady colour
 *    while the strobe channel does the chopping.
 *  - When the strobe cue ends, the latch clears, the strobe channel parks at 0, and RGB output
 *    reverts to whatever the cue is producing.
 *  - Lights without a strobe channel (or with isStrobeEnabled off, or in a rig of another strobe
 *    mode) are unaffected by either behaviour.
 */
import { beforeEach, describe, expect, it } from '@jest/globals'
import { DmxPublisher } from '../../controllers/DmxPublisher'
import { OutputFaultHold } from '../../controllers/OutputFaultHold'
import { fakeSenderManager, type FakeSenderManager } from '../helpers/fakeSenderManager'
import { LightStateManager } from '../../controllers/sequencer/LightStateManager'
import { StrobeStateManager } from '../../controllers/StrobeStateManager'
import { MasterOutputState } from '../../controllers/MasterOutputState'
import {
  ConfigStrobeType,
  FixtureTypes,
  type DmxLight,
  type SingleChannelLight,
  type DmxRig,
  type RGBIO,
  type RgbDmxChannels,
} from '../../types'
import { OutputPacing } from '../../controllers/outputPacing'

function makeBlackRgbio(): RGBIO {
  return { red: 0, green: 0, blue: 0, intensity: 0, opacity: 1, blendMode: 'replace' }
}

function makeBrightRgbio(overrides: Partial<RGBIO> = {}): RGBIO {
  return {
    red: 255,
    green: 64,
    blue: 0,
    intensity: 255,
    opacity: 1,
    blendMode: 'replace',
    ...overrides,
  }
}

interface ScenarioContext {
  publisher: DmxPublisher
  sender: FakeSenderManager
  strobe: StrobeStateManager
  rig: DmxRig
  lastBuffer(): Record<number, number>
}

/**
 * Builds a publisher under test with a single front light, on the rig the lights editor saves in
 * `strobeType` mode. `withStrobeChannel` controls whether the light has a hardware strobe channel,
 * and `isStrobeEnabled` is its "Use as strobe".
 */
function setupScenario(options: {
  withStrobeChannel: boolean
  isStrobeEnabled: boolean
  strobeType?: ConfigStrobeType
}): ScenarioContext {
  const strobeType = options.strobeType ?? ConfigStrobeType.AllCapable
  const sender = fakeSenderManager()
  const lightStateManager = new LightStateManager()
  const strobe = new StrobeStateManager()
  const publisher = new DmxPublisher(sender, lightStateManager, strobe, {
    outputPacing: new OutputPacing(),
    faultHold: new OutputFaultHold(),
  })

  const channels: RgbDmxChannels = {
    masterDimmer: 1,
    red: 2,
    green: 3,
    blue: 4,
  }
  if (options.withStrobeChannel) {
    channels.strobeChannel = 5
  }

  const light: DmxLight = {
    id: 'light-1',
    fixtureId: 'tpl-1',
    position: 1,
    name: 'L1',
    label: 'L1',
    fixture: FixtureTypes.RGB,
    isStrobeEnabled: options.isStrobeEnabled,
    group: 'front',
    universe: 1,
    mount: 'floor',
    channels,
    strobeValues: { slow: 30, medium: 90, fast: 180, fastest: 240 },
  }
  const rig: DmxRig = {
    id: 'rig-strobe',
    name: 'Strobe Test',
    active: true,
    config: {
      numLights: 1,
      lightLayout: { id: 'two-rows', label: 'Two Rows (one in front of the other)' },
      strobeType,
      frontLights: [light],
      backLights: [],
      // Strobe Enabled Lights lists every "Use as strobe" light again as a strobe light.
      strobeLights:
        strobeType === ConfigStrobeType.AllCapable && options.isStrobeEnabled ? [light] : [],
    },
  }
  publisher.updateActiveRigs([rig])

  return {
    publisher,
    sender,
    strobe,
    rig,
    lastBuffer(): Record<number, number> {
      const calls = sender.send.mock.calls
      // Calls are (slotId, buffer); the buffer is the second arg.
      return calls[calls.length - 1]![1] as Record<number, number>
    },
  }
}

describe('DmxPublisher strobe-channel runtime', () => {
  let ctx: ScenarioContext

  beforeEach(() => {
    ctx = setupScenario({ withStrobeChannel: true, isStrobeEnabled: true })
  })

  it('parks strobe channel at 0 when no strobe cue is active', () => {
    const lights = new Map<string, RGBIO>([['light-1', makeBrightRgbio()]])
    ctx.publisher.publish(lights)

    const buf = ctx.lastBuffer()
    expect(buf[5]).toBe(0)
    expect(buf[2]).toBe(255)
    expect(buf[3]).toBe(64)
  })

  it('writes the per-cue speed value to the strobe channel for the active slot', () => {
    ctx.strobe.setActive('fast', 'net')
    const lights = new Map<string, RGBIO>([['light-1', makeBrightRgbio()]])
    ctx.publisher.publish(lights)

    expect(ctx.lastBuffer()[5]).toBe(180)

    ctx.strobe.setActive('slow', 'net')
    ctx.publisher.publish(lights)
    expect(ctx.lastBuffer()[5]).toBe(30)
  })

  it('writes the strobe channel when the slot changes with no light change', async () => {
    ctx.strobe.setActive('fast', 'net')
    ctx.publisher.publish(new Map<string, RGBIO>([['light-1', makeBrightRgbio()]]))

    ctx.strobe.setActive(null, 'net')
    await Promise.resolve()

    expect(ctx.lastBuffer()[5]).toBe(0)
  })

  it('holds the peak blended color through the cue envelope (fade + primary showing through)', () => {
    // Models the real post-blend stream the publisher sees: stock strobe cues flash opacity,
    // which the blender folds into rgb/intensity. So a strobe-channel light sees: peak white
    // burst -> dimming as opacity fades -> the underlying primary cue when opacity hits 0.
    ctx.strobe.setActive('medium', 'net')
    const peak = makeBrightRgbio() // {255,64,0,i255} — opacity 1 moment
    const fading: RGBIO = {
      red: 128,
      green: 32,
      blue: 0,
      intensity: 128,
      opacity: 1,
      blendMode: 'replace',
    } // opacity ~0.5 baked in
    const primaryShowing: RGBIO = {
      red: 200,
      green: 0,
      blue: 0,
      intensity: 200,
      opacity: 1,
      blendMode: 'replace',
    } // off-phase: underlying primary red

    ctx.publisher.publish(new Map([['light-1', peak]]))
    const f1 = ctx.lastBuffer()
    expect([f1[2], f1[3], f1[1]]).toEqual([255, 64, 255])
    expect(f1[5]).toBe(90)

    ctx.publisher.publish(new Map([['light-1', fading]]))
    const f2 = ctx.lastBuffer()
    // Holds the peak, not the dimmer fading frame.
    expect([f2[2], f2[3], f2[1]]).toEqual([255, 64, 255])

    ctx.publisher.publish(new Map([['light-1', primaryShowing]]))
    const f3 = ctx.lastBuffer()
    // Holds the peak, not the underlying primary.
    expect([f3[2], f3[3], f3[1]]).toEqual([255, 64, 255])
    expect(f3[5]).toBe(90)
  })

  it('promotes to a brighter peak if a later frame exceeds the stored peak', () => {
    ctx.strobe.setActive('slow', 'net')
    const dim: RGBIO = {
      red: 80,
      green: 0,
      blue: 0,
      intensity: 80,
      opacity: 1,
      blendMode: 'replace',
    }
    const brighter = makeBrightRgbio() // max(255,64,0,255)=255 > 80

    ctx.publisher.publish(new Map([['light-1', dim]]))
    expect(ctx.lastBuffer()[1]).toBe(80) // first sample becomes the peak

    ctx.publisher.publish(new Map([['light-1', brighter]]))
    const f2 = ctx.lastBuffer()
    expect([f2[2], f2[3], f2[1]]).toEqual([255, 64, 255]) // promoted

    ctx.publisher.publish(new Map([['light-1', dim]]))
    const f3 = ctx.lastBuffer()
    expect([f3[2], f3[3], f3[1]]).toEqual([255, 64, 255]) // holds the higher peak
  })

  it('clears the peak when the strobe cue ends and lets RGB flow unchanged', () => {
    ctx.strobe.setActive('medium', 'net')
    ctx.publisher.publish(new Map([['light-1', makeBrightRgbio()]])) // peak = {255,64,0,255}
    ctx.publisher.publish(new Map([['light-1', makeBlackRgbio()]])) // holds peak

    ctx.strobe.setActive(null, 'net')
    ctx.publisher.publish(new Map([['light-1', makeBlackRgbio()]]))
    const buf = ctx.lastBuffer()
    expect(buf[2]).toBe(0)
    expect(buf[3]).toBe(0)
    expect(buf[5]).toBe(0)
  })

  it('writes the cue frame as-is when the very first strobe frame is dark (pre-peak)', () => {
    ctx.strobe.setActive('fast', 'net')
    ctx.publisher.publish(new Map<string, RGBIO>([['light-1', makeBlackRgbio()]]))
    const buf = ctx.lastBuffer()
    expect(buf[1]).toBe(0)
    expect(buf[2]).toBe(0)
    expect(buf[5]).toBe(180) // strobe channel still driven even pre-peak
  })

  it('falls back to default strobe values when the light has none configured', () => {
    const sender = fakeSenderManager()
    const strobe = new StrobeStateManager()
    const publisher = new DmxPublisher(sender, new LightStateManager(), strobe, {
      outputPacing: new OutputPacing(),
      faultHold: new OutputFaultHold(),
    })
    const withoutValues = ({ strobeValues: _, ...light }: DmxLight): DmxLight => light
    publisher.updateActiveRigs([
      {
        ...ctx.rig,
        config: {
          ...ctx.rig.config,
          frontLights: ctx.rig.config.frontLights.map(withoutValues),
          strobeLights: ctx.rig.config.strobeLights.map(withoutValues),
        },
      },
    ])

    strobe.setActive('fastest', 'net')
    publisher.publish(new Map<string, RGBIO>([['light-1', makeBrightRgbio()]]))
    const [, buf] = sender.send.mock.calls[0]!
    expect((buf as Record<number, number>)[5]).toBe(255) // DEFAULT_STROBE_CHANNEL_VALUES.fastest
  })
})

describe.each([ConfigStrobeType.Dedicated, ConfigStrobeType.None])(
  'a "Use as strobe" light with a strobe channel on a %s rig',
  (strobeType) => {
    it('keeps its strobe channel at 0 and follows the cue colour', () => {
      const ctx = setupScenario({ withStrobeChannel: true, isStrobeEnabled: true, strobeType })
      ctx.strobe.setActive('fast', 'net')

      ctx.publisher.publish(new Map<string, RGBIO>([['light-1', makeBrightRgbio()]]))
      expect(ctx.lastBuffer()[5]).toBe(0)
      ctx.publisher.publish(new Map<string, RGBIO>([['light-1', makeBlackRgbio()]]))
      const buf = ctx.lastBuffer()
      expect(buf[5]).toBe(0)
      expect(buf[2]).toBe(0)
      expect(buf[1]).toBe(0)
    })
  },
)

describe('DmxPublisher dedicated STROBE fixtures', () => {
  it('does not engage the RGB+S latch path for dedicated STROBE fixtures', () => {
    // A dedicated STROBE fixture is a separate device class — it has its own strobe channel by
    // design and is not part of the new "RGB light with optional strobe channel" feature. The
    // publisher should leave it alone: no per-cue speed-value write, no RGB latch.
    const sender = fakeSenderManager()
    const strobe = new StrobeStateManager()
    const publisher = new DmxPublisher(sender, new LightStateManager(), strobe, {
      outputPacing: new OutputPacing(),
      faultHold: new OutputFaultHold(),
    })

    const strobeRig: DmxRig = {
      id: 'rig-pure-strobe',
      name: 'Pure',
      active: true,
      config: {
        numLights: 1,
        lightLayout: { id: 'two-rows', label: 'Two Rows (one in front of the other)' },
        strobeType: ConfigStrobeType.Dedicated,
        frontLights: [],
        backLights: [],
        strobeLights: [
          {
            id: 'pure-strobe-1',
            fixtureId: 'tpl-strobe',
            position: 1,
            name: 'S1',
            label: 'S1',
            fixture: FixtureTypes.STROBE,
            isStrobeEnabled: true,
            group: 'strobe',
            universe: 1,
            mount: 'floor',
            channels: {
              masterDimmer: 10,
              strobeChannel: 11,
            },
            // Crucially: NO strobeValues on a dedicated STROBE fixture. Asserts the publisher
            // gates on fixture type rather than just on `hasStrobeChannel`.
          },
        ],
      },
    }
    publisher.updateActiveRigs([strobeRig])
    strobe.setActive('fast', 'net')

    publisher.publish(new Map<string, RGBIO>([['pure-strobe-1', makeBrightRgbio()]]))
    // Calls are (slotId, buffer); buffer is at index [1].
    const buf = sender.send.mock.calls[sender.send.mock.calls.length - 1]![1] as Record<
      number,
      number
    >
    // strobe channel parks at 0 — the new feature is not driving it; dedicated STROBE behaviour
    // is a separate concern handled elsewhere.
    expect(buf[11]).toBe(0)
    // masterDimmer follows the cue normally (no latch override).
    expect(buf[10]).toBe(255)
  })
})

describe('DmxPublisher single channel lights in a dedicated strobe row', () => {
  function setupSingle(): {
    master: MasterOutputState
    strobe: StrobeStateManager
    publish(state: RGBIO): Record<number, number>
  } {
    const sender = fakeSenderManager()
    const strobe = new StrobeStateManager()
    const master = new MasterOutputState()
    const publisher = new DmxPublisher(sender, new LightStateManager(), strobe, {
      outputPacing: new OutputPacing(),
      faultHold: new OutputFaultHold(),
      masterOutput: master,
    })
    const light: SingleChannelLight = {
      id: 'single-1',
      fixtureId: 'tpl-single',
      position: 1,
      name: 'D1',
      label: 'D1',
      fixture: FixtureTypes.SINGLE,
      isStrobeEnabled: true,
      group: 'strobe',
      universe: 1,
      mount: 'floor',
      channels: { masterDimmer: 10 },
    }
    publisher.updateActiveRigs([
      {
        id: 'rig-single',
        name: 'Single',
        active: true,
        config: {
          numLights: 0,
          lightLayout: { id: 'two-rows', label: 'Two Rows (one in front of the other)' },
          strobeType: ConfigStrobeType.Dedicated,
          frontLights: [],
          backLights: [],
          strobeLights: [light],
        },
      },
    ])
    return {
      master,
      strobe,
      publish(state) {
        publisher.publish(new Map<string, RGBIO>([['single-1', state]]))
        return sender.send.mock.calls[sender.send.mock.calls.length - 1]![1] as Record<
          number,
          number
        >
      },
    }
  }

  it('chops its one channel with the cue', () => {
    const ctx = setupSingle()
    ctx.strobe.setActive('fast', 'net')

    expect(ctx.publish(makeBrightRgbio())).toEqual({ 10: 255 })
    expect(ctx.publish(makeBlackRgbio())).toEqual({ 10: 0 })
  })

  it('goes dark under Strobes Disabled', () => {
    const ctx = setupSingle()
    ctx.strobe.setActive('fast', 'net')
    ctx.master.setStrobeOutputEnabled(false)

    expect(ctx.publish(makeBrightRgbio())[10]).toBe(0)
  })
})

describe('DmxPublisher strobe-channel guards', () => {
  it('lights without a strobe channel keep flashing RGB (no latch override applied)', () => {
    const ctx = setupScenario({ withStrobeChannel: false, isStrobeEnabled: true })
    ctx.strobe.setActive('medium', 'net')

    ctx.publisher.publish(new Map<string, RGBIO>([['light-1', makeBrightRgbio()]]))
    ctx.publisher.publish(new Map<string, RGBIO>([['light-1', makeBlackRgbio()]]))

    // No strobe channel address allocated and RGB follows the cue's off-phase, not the latch.
    const buf = ctx.lastBuffer()
    expect(buf[5]).toBeUndefined()
    expect(buf[2]).toBe(0)
    expect(buf[1]).toBe(0)
  })

  it('lights with strobeChannel but isStrobeEnabled false do not engage the strobe-channel path', () => {
    const ctx = setupScenario({ withStrobeChannel: true, isStrobeEnabled: false })
    ctx.strobe.setActive('fast', 'net')

    ctx.publisher.publish(new Map<string, RGBIO>([['light-1', makeBrightRgbio()]]))
    ctx.publisher.publish(new Map<string, RGBIO>([['light-1', makeBlackRgbio()]]))

    const buf = ctx.lastBuffer()
    // Strobe channel parks at 0 — light isn't participating in the strobe cue.
    expect(buf[5]).toBe(0)
    // No latch override: off-phase goes dark.
    expect(buf[2]).toBe(0)
    expect(buf[1]).toBe(0)
  })
})
