import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

const mockGetPath = jest.fn()
jest.mock('electron', () => ({
  app: { getPath: (n: string) => mockGetPath(n) },
}))

import { ConfigurationManager } from '../ConfigurationManager'
import {
  ConfigStrobeType,
  FixtureTypes,
  type DmxFixture,
  type DmxRig,
} from '../../../photonics-dmx/types'

const STROBE_VALUES = { slow: 10, medium: 100, fast: 200, fastest: 250 }

const TEMPLATE: DmxFixture = {
  id: 'tpl-rgb',
  fixture: FixtureTypes.RGB,
  name: 'PAR 1',
  label: 'PAR 1',
  position: 0,
  isStrobeEnabled: false,
  channels: { masterDimmer: 1, red: 2, green: 3, blue: 4, strobeChannel: 5 },
  strobeValues: STROBE_VALUES,
}

/** A rig whose light snapshot predates the template's strobe channel. */
const STALE_RIG: DmxRig = {
  id: 'rig-1',
  name: 'Rig 1',
  active: true,
  config: {
    numLights: 1,
    lightLayout: { id: 'two-rows', label: 'Two Rows (one in front of the other)' },
    strobeType: ConfigStrobeType.AllCapable,
    frontLights: [
      {
        id: 'l-1',
        fixtureId: 'tpl-rgb',
        position: 1,
        fixture: FixtureTypes.RGB,
        label: 'PAR 1',
        name: 'PAR 1',
        isStrobeEnabled: true,
        group: 'front',
        universe: 1,
        mount: 'floor',
        channels: { masterDimmer: 11, red: 12, green: 13, blue: 14 },
      },
    ],
    backLights: [],
    strobeLights: [],
  },
}

let appData: string
let configDir: string
let managers: ConfigurationManager[] = []

beforeAll(() => {
  appData = fs.mkdtempSync(path.join(os.tmpdir(), 'photonics-rig-sync-'))
  configDir = path.join(appData, 'Photonics.rocks')
  mockGetPath.mockImplementation((name: string) => (name === 'appData' ? appData : os.tmpdir()))
})

afterEach(async () => {
  await Promise.all(managers.map((manager) => manager.settled()))
  managers = []
})

afterAll(() => {
  fs.rmSync(appData, { recursive: true, force: true })
})

function managerOver(rigs: DmxRig[]): ConfigurationManager {
  fs.rmSync(configDir, { recursive: true, force: true })
  fs.mkdirSync(configDir, { recursive: true })
  fs.writeFileSync(
    path.join(configDir, 'lights.json'),
    JSON.stringify({ version: 1, data: { lights: [TEMPLATE] } }),
  )
  fs.writeFileSync(
    path.join(configDir, 'dmxRigs.json'),
    JSON.stringify({ version: 1, data: { schemaVersion: 3, rigs } }),
  )
  const manager = new ConfigurationManager()
  managers.push(manager)
  return manager
}

const storedRigs = (): DmxRig[] =>
  JSON.parse(fs.readFileSync(path.join(configDir, 'dmxRigs.json'), 'utf8')).data.rigs

const firstLight = (rig: DmxRig) => rig.config.frontLights[0]!

describe('ConfigurationManager rig alignment on write', () => {
  it('aligns a rig saved with a stale light snapshot to its template', async () => {
    const config = managerOver([])

    await config.saveDmxRig(STALE_RIG)

    expect(firstLight(storedRigs()[0]).channels).toMatchObject({ strobeChannel: 15 })
    expect(firstLight(config.getDmxRigs()[0])).not.toHaveProperty('strobeValues')
  })

  it('realigns the rigs after one template changes', async () => {
    const config = managerOver([STALE_RIG])

    await config.updateUserLight('tpl-rgb', (stored) => ({ ...stored, name: 'Wash PAR' }))

    expect(firstLight(storedRigs()[0]).name).toBe('Wash PAR')
    expect(firstLight(config.getDmxRigs()[0]).name).toBe('Wash PAR')
  })

  it('answers a save of an inactive rig that realigns an active one as touching an active rig', async () => {
    const config = managerOver([STALE_RIG])
    // The templates land while the rigs realignment that follows them has not run yet.
    jest.spyOn(config, 'syncRigsWithUserLights').mockResolvedValueOnce(false)
    await config.saveUserLights([{ ...TEMPLATE, name: 'Wash PAR' }])
    expect(firstLight(config.getDmxRigs()[0]).name).toBe('PAR 1')

    const other: DmxRig = {
      ...STALE_RIG,
      id: 'rig-2',
      name: 'Rig 2',
      active: false,
      config: { ...STALE_RIG.config, numLights: 0, frontLights: [] },
    }

    const touchedActiveRig = await config.saveDmxRig(other)

    expect(firstLight(config.getDmxRigs()[0]).name).toBe('Wash PAR')
    expect(touchedActiveRig).toBe(true)
  })

  it('answers a save of an inactive rig that leaves the active ones as they are as touching none', async () => {
    const config = managerOver([STALE_RIG])
    const other: DmxRig = {
      ...STALE_RIG,
      id: 'rig-2',
      name: 'Rig 2',
      active: false,
      config: { ...STALE_RIG.config, numLights: 0, frontLights: [] },
    }

    expect(await config.saveDmxRig(other)).toBe(false)
  })
})

describe('ConfigurationManager template writes whose rig realignment fails', () => {
  const storedTemplates = (): DmxFixture[] =>
    JSON.parse(fs.readFileSync(path.join(configDir, 'lights.json'), 'utf8')).data.lights

  it('puts the previous templates back when a save cannot reach the rigs', async () => {
    const config = managerOver([STALE_RIG])
    jest.spyOn(config, 'syncRigsWithUserLights').mockRejectedValueOnce(new Error('disk full'))

    await expect(config.saveUserLights([{ ...TEMPLATE, name: 'Wash PAR' }])).rejects.toThrow(
      'disk full',
    )

    expect(config.getUserLights()[0].name).toBe('PAR 1')
    expect(storedTemplates()[0].name).toBe('PAR 1')
  })

  it('puts the previous template back when one template change cannot reach the rigs', async () => {
    const config = managerOver([STALE_RIG])
    jest.spyOn(config, 'syncRigsWithUserLights').mockRejectedValueOnce(new Error('disk full'))

    await expect(
      config.updateUserLight('tpl-rgb', (stored) => ({ ...stored, name: 'Wash PAR' })),
    ).rejects.toThrow('disk full')

    expect(config.getUserLights()[0].name).toBe('PAR 1')
    expect(storedTemplates()[0].name).toBe('PAR 1')
  })

  it('keeps a template change that lands while a failed save puts its templates back', async () => {
    const config = managerOver([STALE_RIG])
    let failSync!: () => void
    jest.spyOn(config, 'syncRigsWithUserLights').mockImplementationOnce(
      () =>
        new Promise<boolean>((_, reject) => {
          failSync = () => reject(new Error('disk full'))
        }),
    )
    const save = config.saveUserLights([{ ...TEMPLATE, label: 'Saved label' }])
    await new Promise((resolve) => setTimeout(resolve, 20))

    await config.updateUserLight('tpl-rgb', (stored) => ({ ...stored, name: 'Wash PAR' }))
    failSync()

    await expect(save).rejects.toThrow('disk full')
    expect(config.getUserLights()[0].name).toBe('Wash PAR')
    expect(storedTemplates()[0].name).toBe('Wash PAR')
  })
})

describe('ConfigurationManager rig strobe values at load', () => {
  const placed = (strobeValues: typeof STROBE_VALUES): DmxRig => ({
    ...STALE_RIG,
    config: {
      ...STALE_RIG.config,
      frontLights: [
        {
          ...firstLight(STALE_RIG),
          fixture: FixtureTypes.RGB,
          channels: { masterDimmer: 11, red: 12, green: 13, blue: 14, strobeChannel: 15 },
          strobeValues,
        },
      ],
    },
  })

  it("drops a light's copy of its template's values and stores the rig without it", async () => {
    const config = managerOver([placed({ ...STROBE_VALUES })])
    await config.settled()

    expect(firstLight(config.getDmxRigs()[0])).not.toHaveProperty('strobeValues')
    expect(firstLight(storedRigs()[0])).not.toHaveProperty('strobeValues')
  })

  it('keeps values that differ from the template', () => {
    const own = { ...STROBE_VALUES, fastest: 120 }
    const config = managerOver([placed(own)])

    expect(firstLight(config.getDmxRigs()[0]).strobeValues).toEqual(own)
  })
})
