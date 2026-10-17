import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterAll, describe, expect, it, jest } from '@jest/globals'

const mockGetPath = jest.fn<(name: string) => string>()
jest.mock('electron', () => ({
  app: { getPath: (name: string) => mockGetPath(name) },
}))
jest.mock('../../utils/windowUtils', () => ({ sendToAllWindows: jest.fn() }))

import { ConfigurationManager } from '../../../services/configuration/ConfigurationManager'
import { saveAccessoryList, turnOffBlackoutKeyAccessories } from '../../ipc/accessory-handlers'
import { smokeMachine } from '../../../photonics-dmx/tests/helpers/accessories'

const createdDirs: string[] = []

function freshConfig(): ConfigurationManager {
  const appData = fs.mkdtempSync(path.join(os.tmpdir(), 'photonics-accessories-'))
  createdDirs.push(appData)
  mockGetPath.mockImplementation((name) => (name === 'appData' ? appData : os.tmpdir()))
  fs.mkdirSync(path.join(appData, 'Photonics.rocks'), { recursive: true })
  return new ConfigurationManager()
}

afterAll(() => {
  for (const dir of createdDirs) fs.rmSync(dir, { recursive: true, force: true })
})

const BACKTICK = { code: 'Backquote', ctrl: false, alt: false, shift: false, meta: false }

describe('turning off accessories on a new blackout key', () => {
  it('keeps an accessory save that lands first', async () => {
    const config = freshConfig()
    const keyed = smokeMachine({
      triggers: [{ type: 'key', binding: BACKTICK, mode: 'one-shot', scope: 'focused' }],
    })
    const fan = smokeMachine({ id: 'smoke-2', name: 'Fan' })
    await config.saveAccessories([keyed, fan])
    const host = {
      getConfig: () => config,
      setAccessories: jest.fn(),
      getAccessoryRuntime: () => ({
        getStates: () => [],
        test: () => ({ success: true as const }),
        keyEdge: () => {},
      }),
    }

    const renamed = { ...fan, name: 'Hazer' }
    const saving = saveAccessoryList(host, [keyed, renamed])
    const turningOff = turnOffBlackoutKeyAccessories(host, { key: 'backquote', scope: 'focused' })
    await Promise.all([saving, turningOff])

    const stored = [{ ...keyed, enabled: false }, renamed]
    expect(config.getAccessories()).toEqual(stored)
    expect(host.setAccessories).toHaveBeenLastCalledWith(stored)
  })
})
