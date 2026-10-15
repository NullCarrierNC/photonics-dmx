import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import { saveAccessoryList } from '../../ipc/accessory-handlers'
import { smokeMachine } from '../../../photonics-dmx/tests/helpers/accessories'
import type { DmxAccessory } from '../../../photonics-dmx/types/accessories'

const sendToAllWindows = jest.fn()
jest.mock('../../utils/windowUtils', () => ({
  sendToAllWindows: (channel: string, payload: unknown) => sendToAllWindows(channel, payload),
}))

function setup() {
  const saveAccessories = jest.fn(async (_accessories: DmxAccessory[]) => {})
  const host = { getConfig: () => ({ getAccessories: () => [], saveAccessories }) }
  return { save: (data: unknown) => saveAccessoryList(host, data), saveAccessories }
}

beforeEach(() => {
  sendToAllWindows.mockClear()
})

describe('saveAccessoryList', () => {
  it('saves a valid list and tells every window', async () => {
    const { save, saveAccessories } = setup()

    expect(await save([smokeMachine()])).toEqual({ success: true })

    expect(saveAccessories).toHaveBeenCalledWith([smokeMachine()])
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
