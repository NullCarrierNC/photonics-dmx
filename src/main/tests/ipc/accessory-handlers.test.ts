import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import { saveAccessoryList, testAccessory } from '../../ipc/accessory-handlers'
import { smokeMachine } from '../../../photonics-dmx/tests/helpers/accessories'
import type { DmxAccessory } from '../../../photonics-dmx/types/accessories'

const sendToAllWindows = jest.fn()
jest.mock('../../utils/windowUtils', () => ({
  sendToAllWindows: (channel: string, payload: unknown) => sendToAllWindows(channel, payload),
}))

function setup() {
  const saveAccessories = jest.fn(async (_accessories: DmxAccessory[]) => {})
  const setAccessories = jest.fn((_accessories: readonly DmxAccessory[]) => {})
  const host = {
    getConfig: () => ({ getAccessories: () => [], saveAccessories }),
    setAccessories,
    getAccessoryRuntime: () => ({ getStates: () => [], test: () => ({ success: true as const }) }),
  }
  return {
    save: (data: unknown) => saveAccessoryList(host, data),
    saveAccessories,
    setAccessories,
  }
}

beforeEach(() => {
  sendToAllWindows.mockClear()
})

describe('saveAccessoryList', () => {
  it('saves a valid list, applies it and tells every window', async () => {
    const { save, saveAccessories, setAccessories } = setup()

    expect(await save([smokeMachine()])).toEqual({ success: true })

    expect(saveAccessories).toHaveBeenCalledWith([smokeMachine()])
    expect(setAccessories).toHaveBeenCalledWith([smokeMachine()])
    expect(sendToAllWindows).toHaveBeenCalledWith(RENDERER_RECEIVE.ACCESSORIES_CHANGED, [
      smokeMachine(),
    ])
  })

  it('refuses a malformed list and saves nothing', async () => {
    const { save, saveAccessories } = setup()

    const result = await save([{ ...smokeMachine(), channels: [] }])

    expect(result).toEqual({
      success: false,
      error: 'accessories[0].channels must hold at least one channel',
    })
    expect(saveAccessories).not.toHaveBeenCalled()
    expect(sendToAllWindows).not.toHaveBeenCalled()
  })
})

describe('testAccessory', () => {
  const runtime = {
    getStates: () => [],
    test: jest.fn((_id: string) => ({ success: true as const })),
  }
  const host = { getAccessoryRuntime: () => runtime }

  it('fires the named accessory', () => {
    expect(testAccessory(host, { id: 'smoke-1' })).toEqual({ success: true })
    expect(runtime.test).toHaveBeenCalledWith('smoke-1')
  })

  it('refuses a payload that names no accessory', () => {
    expect(testAccessory(host, { id: '' })).toEqual({
      success: false,
      error: 'Test accessory payload must name an accessory',
    })
  })
})
