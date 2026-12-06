/**
 * DmxPublisher tests: publish calls sender, updateActiveRigs, empty light map,
 * and home fallback mirroring for inverted moving-head fixtures.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { DmxPublisher } from '../../controllers/DmxPublisher'
import { OutputFaultHold } from '../../controllers/OutputFaultHold'
import { StrobeStateManager } from '../../controllers/StrobeStateManager'
import { fakeSenderManager, type FakeSenderManager } from '../helpers/fakeSenderManager'
import { LightStateManager } from '../../controllers/sequencer/LightStateManager'
import { rgbLight, createMockRGBIP, createMockLightingConfig } from '../helpers/testFixtures'
import { createRecordingPublisher, type RecordingPublisher } from '../helpers/recordingPublisher'
import type { DmxRig, FixtureConfig, LightingConfiguration, RGBIO } from '../../types'
import { ConfigStrobeType, DEFAULT_STROBE_CHANNEL_VALUES, FixtureTypes } from '../../types'
import { mirrorDmxForMovingHeadInvert, percentToDmx } from '../../helpers/dmxHelpers'
import { OutputPacing } from '../../controllers/outputPacing'

describe('DmxPublisher', () => {
  let mockSenderManager: FakeSenderManager
  let mockLightStateManager: LightStateManager
  let publisher: DmxPublisher

  beforeEach(() => {
    mockSenderManager = fakeSenderManager()
    mockLightStateManager = new LightStateManager()
    publisher = new DmxPublisher(
      mockSenderManager,
      mockLightStateManager,
      new StrobeStateManager(),
      { outputPacing: new OutputPacing(), faultHold: new OutputFaultHold() },
    )
  })

  it('publish calls sender send with merged buffer when rigs are active', () => {
    const config = createMockLightingConfig()
    const rig: DmxRig = { id: 'rig1', name: 'Rig 1', active: true, config }
    publisher.updateActiveRigs([rig])

    const lights = new Map<string, import('../../types').RGBIO>()
    lights.set('test-fixture-1', createMockRGBIP({ red: 255, green: 0, blue: 0 }))
    publisher.publish(lights)

    expect(mockSenderManager.send).toHaveBeenCalled()
    const [slotId, buffer] = jest.mocked(mockSenderManager.send).mock.calls[0]
    expect(slotId).toBe('sacn')
    expect(typeof buffer).toBe('object')
  })

  it('updateActiveRigs changes rig configuration', () => {
    const config = createMockLightingConfig()
    publisher.updateActiveRigs([{ id: 'r1', name: 'R1', active: true, config }])
    const lights = new Map<string, import('../../types').RGBIO>()
    lights.set('test-fixture-1', createMockRGBIP())
    publisher.publish(lights)
    expect(mockSenderManager.send).toHaveBeenCalled()
  })

  it('sends nothing for an empty light map', () => {
    const config = createMockLightingConfig()
    publisher.updateActiveRigs([{ id: 'r1', name: 'R1', active: true, config }])
    publisher.publish(new Map())
    publisher.publish(new Map())

    expect(mockSenderManager.send).not.toHaveBeenCalled()
  })

  it('skips out-of-range channel numbers instead of writing unbounded buffer keys', () => {
    const { rgbLight } =
      jest.requireActual<typeof import('../helpers/testFixtures')>('../helpers/testFixtures')
    // A bad config already on disk: red at DMX 5000, masterDimmer negative, green NaN. Blue is the
    // only valid channel and must still publish.
    const badLight = rgbLight({
      channels: { red: 5000, green: NaN, blue: 3, masterDimmer: -4 },
    })
    const config = createMockLightingConfig({ frontLights: [badLight] })
    publisher.updateActiveRigs([{ id: 'r1', name: 'R1', active: true, config }])

    const lights = new Map<string, RGBIO>()
    lights.set('test-fixture-1', createMockRGBIP({ red: 255, green: 128, blue: 64 }))
    publisher.publish(lights)
    publisher.publish(lights) // repeat: the skip must not throw or accumulate keys per frame

    expect(mockSenderManager.send).toHaveBeenCalled()
    for (const call of jest.mocked(mockSenderManager.send).mock.calls) {
      const buffer = call[1] as Record<number, number>
      const keys = Object.keys(buffer).map(Number)
      expect(keys.every((k) => Number.isInteger(k) && k >= 1 && k <= 512)).toBe(true)
      expect(buffer[5000]).toBeUndefined()
      expect(buffer[-4]).toBeUndefined()
    }
  })

  describe('moving head home fallback mirroring', () => {
    function makeMhRig(fixtureConfig: Partial<FixtureConfig>): DmxRig {
      const cfg: FixtureConfig = {
        panHome: 50,
        panMin: 0,
        panMax: 255,
        panRangeDeg: 540,
        panDirectionCW: true,
        panStageDeg: 270,
        tiltHome: 50,
        tiltMin: 0,
        tiltMax: 255,
        tiltRangeDeg: 180,
        tiltStageDeg: 90,
        invertPan: false,
        invertTilt: false,
        ...fixtureConfig,
      }
      const lightingConfig: LightingConfiguration = {
        numLights: 1,
        lightLayout: { id: 'two-rows', label: 'Two Rows (one in front of the other)' },
        strobeType: 'none' as import('../../types').ConfigStrobeType,
        frontLights: [
          {
            id: 'mh-1',
            fixtureId: 'mh-fixture-1',
            name: 'MH 1',
            label: 'MH 1',
            isStrobeEnabled: false,
            universe: 1,
            fixture: FixtureTypes.RGBMH,
            group: 'front',
            position: 1,
            channels: { red: 1, green: 2, blue: 3, masterDimmer: 4, pan: 5, tilt: 6 },
            config: cfg,
          },
        ],
        backLights: [],
        strobeLights: [],
      }
      return { id: 'test-rig', name: 'Test', active: true, config: lightingConfig }
    }

    function publishWithNoPanTilt(rig: DmxRig): Record<number, number> {
      const pub = new DmxPublisher(
        mockSenderManager,
        mockLightStateManager,
        new StrobeStateManager(),
        { outputPacing: new OutputPacing(), faultHold: new OutputFaultHold() },
      )
      pub.updateActiveRigs([rig])
      const lights = new Map<string, RGBIO>()
      lights.set('mh-1', {
        red: 0,
        green: 0,
        blue: 0,
        intensity: 0,
        opacity: 1,
        blendMode: 'replace',
      })
      pub.publish(lights)
      const [, sentBuffer] = jest.mocked(mockSenderManager.send).mock.calls[0]
      return sentBuffer as Record<number, number>
    }

    it('non-inverted fixture: home fallback sends percentToDmx(panHome) directly', () => {
      const rig = makeMhRig({ invertPan: false, invertTilt: false, panHome: 50, tiltHome: 50 })
      const buf = publishWithNoPanTilt(rig)
      const expectedPan = percentToDmx(50, 0, 255)
      const expectedTilt = percentToDmx(50, 0, 255)
      expect(buf[5]).toBe(expectedPan)
      expect(buf[6]).toBe(expectedTilt)
    })

    it('inverted fixture: home fallback mirrors the logical home DMX', () => {
      const rig = makeMhRig({ invertPan: true, invertTilt: true, panHome: 50, tiltHome: 50 })
      const buf = publishWithNoPanTilt(rig)
      const logicalPan = percentToDmx(50, 0, 255)
      const logicalTilt = percentToDmx(50, 0, 255)
      const expectedPan = mirrorDmxForMovingHeadInvert(logicalPan, 0, 255)
      const expectedTilt = mirrorDmxForMovingHeadInvert(logicalTilt, 0, 255)
      expect(buf[5]).toBe(expectedPan)
      expect(buf[6]).toBe(expectedTilt)
    })

    it('inverted fixture: home fallback sends same wire DMX as a live pan/tilt equal to panHome', () => {
      const panHome = 35
      const tiltHome = 60
      const rig = makeMhRig({ invertPan: true, invertTilt: true, panHome, tiltHome })
      const bufFallback = publishWithNoPanTilt(rig)

      const liveSender = fakeSenderManager()
      const pubLive = new DmxPublisher(
        liveSender,
        new LightStateManager(),
        new StrobeStateManager(),
        { outputPacing: new OutputPacing(), faultHold: new OutputFaultHold() },
      )
      pubLive.updateActiveRigs([rig])
      const lightsLive = new Map<string, RGBIO>()
      lightsLive.set('mh-1', {
        red: 0,
        green: 0,
        blue: 0,
        intensity: 0,
        opacity: 1,
        blendMode: 'replace',
        pan: panHome,
        tilt: tiltHome,
      })
      pubLive.publish(lightsLive)
      const [, liveBuf] = liveSender.send.mock.calls[0]

      expect(bufFallback[5]).toBe((liveBuf as Record<number, number>)[5])
      expect(bufFallback[6]).toBe((liveBuf as Record<number, number>)[6])
    })

    it('only invertPan=true: pan is mirrored, tilt is not', () => {
      const panHome = 40
      const tiltHome = 60
      const rig = makeMhRig({ invertPan: true, invertTilt: false, panHome, tiltHome })
      const buf = publishWithNoPanTilt(rig)
      const expectedPan = mirrorDmxForMovingHeadInvert(percentToDmx(panHome, 0, 255), 0, 255)
      const expectedTilt = percentToDmx(tiltHome, 0, 255)
      expect(buf[5]).toBe(expectedPan)
      expect(buf[6]).toBe(expectedTilt)
    })

    it('only invertTilt=true: tilt is mirrored, pan is not', () => {
      const panHome = 40
      const tiltHome = 60
      const rig = makeMhRig({ invertPan: false, invertTilt: true, panHome, tiltHome })
      const buf = publishWithNoPanTilt(rig)
      const expectedPan = percentToDmx(panHome, 0, 255)
      const expectedTilt = mirrorDmxForMovingHeadInvert(percentToDmx(tiltHome, 0, 255), 0, 255)
      expect(buf[5]).toBe(expectedPan)
      expect(buf[6]).toBe(expectedTilt)
    })

    it('non-standard panMin/panMax range: inversion still produces correct wire DMX', () => {
      const panMin = 10
      const panMax = 200
      const panHome = 50
      const rig = makeMhRig({ invertPan: true, invertTilt: false, panMin, panMax, panHome })
      const buf = publishWithNoPanTilt(rig)
      const logicalDmx = percentToDmx(panHome, panMin, panMax)
      const expectedPan = mirrorDmxForMovingHeadInvert(logicalDmx, panMin, panMax)
      expect(buf[5]).toBe(expectedPan)
      expect(buf[5]).toBeGreaterThanOrEqual(panMin)
      expect(buf[5]).toBeLessThanOrEqual(panMax)
    })

    it('only-pan-inverted: home fallback sends same wire DMX as live pan=panHome, tilt=tiltHome', () => {
      const panHome = 30
      const tiltHome = 70
      const rig = makeMhRig({ invertPan: true, invertTilt: false, panHome, tiltHome })
      const bufFallback = publishWithNoPanTilt(rig)

      const liveSender = fakeSenderManager()
      const pubLive = new DmxPublisher(
        liveSender,
        new LightStateManager(),
        new StrobeStateManager(),
        { outputPacing: new OutputPacing(), faultHold: new OutputFaultHold() },
      )
      pubLive.updateActiveRigs([rig])
      const lightsLive = new Map<string, RGBIO>()
      lightsLive.set('mh-1', {
        red: 0,
        green: 0,
        blue: 0,
        intensity: 0,
        opacity: 1,
        blendMode: 'replace',
        pan: panHome,
        tilt: tiltHome,
      })
      pubLive.publish(lightsLive)
      const [, liveBuf] = liveSender.send.mock.calls[0]

      expect(bufFallback[5]).toBe((liveBuf as Record<number, number>)[5])
      expect(bufFallback[6]).toBe((liveBuf as Record<number, number>)[6])
    })
  })

  it('setManualBuffer with empty map sends full-universe blackout (512 channels at 0)', () => {
    mockSenderManager.send.mockClear()
    publisher.setManualBuffer({}, { outputs: undefined })
    // Console mode broadcasts to every enabled slot; our mock advertises one ('sacn').
    expect(mockSenderManager.send).toHaveBeenCalledTimes(1)
    const [slotId, sent] = jest.mocked(mockSenderManager.send).mock.calls[0]
    expect(slotId).toBe('sacn')
    const buf = sent as Record<number, number>
    expect(Object.keys(buf).length).toBe(512)
    for (let ch = 1; ch <= 512; ch++) {
      expect(buf[ch]).toBe(0)
    }
  })

  it('setManualBuffer sends raw buffer and publish is ignored until clearManualBuffer', () => {
    const config = createMockLightingConfig()
    publisher.updateActiveRigs([{ id: 'r1', name: 'R1', active: true, config }])
    mockSenderManager.send.mockClear()

    publisher.setManualBuffer({ 1: 128, 2: 64 }, { outputs: undefined })
    expect(mockSenderManager.send).toHaveBeenCalledWith(
      'sacn',
      expect.objectContaining({ 1: 128, 2: 64 }),
    )

    mockSenderManager.send.mockClear()
    const lights = new Map<string, import('../../types').RGBIO>()
    lights.set('test-fixture-1', createMockRGBIP({ red: 255, green: 0, blue: 0 }))
    publisher.publish(lights)
    expect(mockSenderManager.send).not.toHaveBeenCalled()

    publisher.clearManualBuffer()
    mockSenderManager.send.mockClear()
    publisher.publish(lights)
    expect(mockSenderManager.send).toHaveBeenCalled()
  })

  it('shuts down from the console with one frame, the blackout', () => {
    const config = createMockLightingConfig()
    publisher.updateActiveRigs([{ id: 'r1', name: 'R1', active: true, config }])
    const lights = new Map<string, RGBIO>()
    lights.set('test-fixture-1', createMockRGBIP({ red: 255, green: 0, blue: 0 }))
    publisher.publish(lights)
    publisher.setManualBuffer({ 10: 50 }, { outputs: undefined })
    mockSenderManager.send.mockClear()

    publisher.shutdown()

    expect(mockSenderManager.send.mock.calls).toHaveLength(1)
    const [, frame] = mockSenderManager.send.mock.calls[0]
    expect(Object.keys(frame)).toHaveLength(512)
    expect(Object.values(frame).every((value) => value === 0)).toBe(true)
  })

  it('setManualBuffer stays quiet once the publisher has shut down', () => {
    // The publisher is torn down first now, so the rest of the app shutdown is a window in which a
    // late console message could otherwise re-light the rig after its final blackout.
    const config = createMockLightingConfig()
    publisher.updateActiveRigs([{ id: 'r1', name: 'R1', active: true, config }])
    publisher.shutdown()
    mockSenderManager.send.mockClear()

    publisher.setManualBuffer({ 1: 255, 2: 255 }, { outputs: undefined })

    expect(mockSenderManager.send).not.toHaveBeenCalled()
  })
})

describe('DmxPublisher strobe slot before any light state', () => {
  let recording: RecordingPublisher | null = null
  afterEach(() => {
    recording?.shutdown()
    recording = null
    jest.restoreAllMocks()
  })

  function setup(strobeEnabled: boolean): RecordingPublisher {
    const light = rgbLight({
      id: 'f1',
      fixtureId: 'f1',
      isStrobeEnabled: strobeEnabled,
      channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, strobeChannel: 5 },
    })
    const config = createMockLightingConfig({
      numLights: 1,
      strobeType: ConfigStrobeType.AllCapable,
      frontLights: [light],
      strobeLights: strobeEnabled ? [light] : [],
    })
    return createRecordingPublisher({
      rigs: [{ id: 'rig-a', name: 'A', active: true, config }],
      chains: [{ rigId: 'rig-a', lightStateManager: new LightStateManager() }],
      outputPacing: new OutputPacing(),
    })
  }

  it('sends the strobe channel on the publish the slot starts', async () => {
    recording = setup(true)

    recording.strobeState.setActive('medium', 'net')
    await Promise.resolve()

    expect(recording.last()?.[5]).toBe(DEFAULT_STROBE_CHANNEL_VALUES.medium)
  })

  it('zeroes the strobe channel when the slot releases', async () => {
    recording = setup(true)
    recording.strobeState.setActive('fast', 'net')
    await Promise.resolve()

    recording.strobeState.setActive(null, 'net')
    await Promise.resolve()

    expect(recording.last()?.[5]).toBe(0)
  })

  it('leaves a fixture that is not strobe-enabled off the wire', async () => {
    recording = setup(false)

    recording.strobeState.setActive('medium', 'net')
    await Promise.resolve()

    expect(recording.frames).toHaveLength(0)
  })
})
