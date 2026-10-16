import { describe, expect, it, jest } from '@jest/globals'
import { loadAccessories } from '../accessoryLoading'
import { smokeMachine } from '../../../photonics-dmx/tests/helpers/accessories'
import type { DmxAccessoriesConfig } from '../../../photonics-dmx/types/accessories'

const stored = (accessories: unknown[]): DmxAccessoriesConfig => ({
  accessories: accessories as DmxAccessoriesConfig['accessories'],
  schemaVersion: 1,
})

describe('loadAccessories', () => {
  it('returns a clean file as it is', () => {
    const data = stored([smokeMachine()])
    const report = jest.fn()

    expect(loadAccessories(data, report)).toBe(data)
    expect(report).not.toHaveBeenCalled()
  })

  it('drops an accessory that fails the parser and keeps the rest', () => {
    const report = jest.fn()
    const good = smokeMachine({ id: 'good' })

    const loaded = loadAccessories(stored([{ ...smokeMachine(), channels: [] }, good]), report)

    expect(loaded.accessories).toEqual([good])
    expect(report).toHaveBeenCalledWith(expect.stringContaining('at least one channel'), 'dropped')
  })

  it('drops a second accessory with an id already loaded', () => {
    const report = jest.fn()

    const loaded = loadAccessories(stored([smokeMachine(), smokeMachine({ name: 'Copy' })]), report)

    expect(loaded.accessories).toEqual([smokeMachine()])
    expect(report).toHaveBeenCalledWith(expect.stringContaining('smoke-1'), 'dropped')
  })
})
