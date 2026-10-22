import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

const mockGetPath = jest.fn()
jest.mock('electron', () => ({
  app: { getPath: (n: string) => mockGetPath(n) },
}))

import { PreferencesConfigFile } from '../PreferencesConfigFile'
import { DEFAULT_PREFERENCES } from '../configurationDefaults'
import { DmxPublisher } from '../../../photonics-dmx/controllers/DmxPublisher'
import { OutputFaultHold } from '../../../photonics-dmx/controllers/OutputFaultHold'
import { LightStateManager } from '../../../photonics-dmx/controllers/sequencer/LightStateManager'
import { StrobeStateManager } from '../../../photonics-dmx/controllers/StrobeStateManager'
import {
  ConfigStrobeType,
  FixtureTypes,
  type DmxRig,
  type RGBIO,
} from '../../../photonics-dmx/types'
import {
  DMX_OUTPUT_REFRESH_RATE_HZ_MAX,
  DMX_OUTPUT_REFRESH_RATE_HZ_MIN,
} from '../../../shared/dmxOutputRefresh'
import { fakeSenderManager } from '../../../photonics-dmx/tests/helpers/fakeSenderManager'
import { ManualPublisherTiming } from '../../../photonics-dmx/tests/helpers/manualPublisherTiming'
import { OutputPacing } from '../../../photonics-dmx/controllers/outputPacing'

let appData = ''

beforeEach(() => {
  appData = fs.mkdtempSync(path.join(os.tmpdir(), 'photonics-rate-'))
  mockGetPath.mockImplementation((name: string) => (name === 'appData' ? appData : os.tmpdir()))
})

afterEach(() => {
  fs.rmSync(appData, { recursive: true, force: true })
})

const RIG: DmxRig = {
  id: 'rig-1',
  name: 'Rig',
  active: true,
  config: {
    numLights: 1,
    lightLayout: { id: 'two-rows', label: 'Two Rows' },
    strobeType: ConfigStrobeType.None,
    frontLights: [
      {
        id: 'l1',
        fixtureId: 'tpl-1',
        position: 1,
        name: 'L1',
        label: 'L1',
        fixture: FixtureTypes.RGB,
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

const light = (red: number): RGBIO => ({
  red,
  green: 0,
  blue: 0,
  intensity: red,
  opacity: 1,
  blendMode: 'replace',
})

/** A publisher built from a stored prefs file the way the controller graph builds it. */
function publisherFromStoredRate(storedHz: number) {
  const configDir = path.join(appData, 'Photonics.rocks')
  fs.mkdirSync(configDir, { recursive: true })
  fs.writeFileSync(
    path.join(configDir, 'prefs.json'),
    JSON.stringify({
      version: 7,
      data: { ...DEFAULT_PREFERENCES, globalDmxPublishingRateHz: storedHz },
    }),
  )
  const prefs = new PreferencesConfigFile().get()
  // The publisher reuses its slot buffers, so each send is read as it is made.
  const redSent: number[] = []
  const senders = fakeSenderManager({
    send: (_slot, buffer) => {
      redSent.push(buffer[2] ?? 0)
      return Promise.resolve(true)
    },
  })
  const timing = new ManualPublisherTiming()
  const publisher = new DmxPublisher(senders, new LightStateManager(), new StrobeStateManager(), {
    outputPacing: new OutputPacing(),
    faultHold: new OutputFaultHold(),
    outputRateHz: prefs.globalDmxPublishingRateHz ?? DMX_OUTPUT_REFRESH_RATE_HZ_MAX,
    timing,
  })
  publisher.updateActiveRigs([RIG])
  return { publisher, timing, redSent }
}

describe('a stored publishing rate below the slowest the settings offer', () => {
  it.each([1, 0.001])(
    'at %p Hz puts a stop-path blackout on the wire within one frame at the slowest rate',
    (storedHz) => {
      const { publisher, timing, redSent } = publisherFromStoredRate(storedHz)
      publisher.publish(new Map([['l1', light(255)]]))
      timing.advance(10)

      publisher.publish(new Map([['l1', light(0)]]))
      timing.advance(1000 / DMX_OUTPUT_REFRESH_RATE_HZ_MIN)

      expect(redSent).toEqual([255, 0])
      publisher.shutdown()
    },
  )
})
