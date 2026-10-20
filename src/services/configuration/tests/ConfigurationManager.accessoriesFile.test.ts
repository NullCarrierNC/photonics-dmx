import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

const mockGetPath = jest.fn()
jest.mock('electron', () => ({
  app: { getPath: (n: string) => mockGetPath(n) },
}))

import { ConfigurationManager } from '../ConfigurationManager'
import { smokeMachine } from '../../../photonics-dmx/tests/helpers/accessories'
import { ACCESSORIES_SCHEMA_VERSION } from '../../../photonics-dmx/types/accessories'

let appData: string

beforeEach(() => {
  appData = fs.mkdtempSync(path.join(os.tmpdir(), 'photonics-accessories-file-'))
  mockGetPath.mockImplementation((name: string) => (name === 'appData' ? appData : os.tmpdir()))
  fs.mkdirSync(path.join(appData, 'Photonics.rocks'), { recursive: true })
})

afterEach(() => {
  fs.rmSync(appData, { recursive: true, force: true })
})

describe('an accessories.json holding an accessory this build cannot read', () => {
  it('reports the accessory as removed and loads the rest', async () => {
    const good = smokeMachine({ id: 'good' })
    const accessories = [{ ...smokeMachine(), channels: [] }, good]
    fs.writeFileSync(
      path.join(appData, 'Photonics.rocks', 'accessories.json'),
      JSON.stringify({
        version: 1,
        data: { accessories, schemaVersion: ACCESSORIES_SCHEMA_VERSION },
      }),
    )

    const manager = new ConfigurationManager()
    await manager.settled()

    expect(manager.getAccessories()).toEqual([good])
    expect(manager.drainConfigCorruptRecovery()).toEqual([
      expect.objectContaining({ fileName: 'accessories.json', reason: 'entriesRemoved' }),
    ])
  })
})
