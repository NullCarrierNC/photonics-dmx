import { describe, expect, it, jest } from '@jest/globals'
import { AccessoryOutputState } from '../../controllers/AccessoryOutputState'
import { fixedAccessory, smokeMachine } from '../helpers/accessories'

describe('AccessoryOutputState', () => {
  it('writes a triggered accessory at its off value, then its on value while firing', () => {
    const output = new AccessoryOutputState()
    output.setAccessories([smokeMachine(), fixedAccessory()])

    expect(output.getRows()).toEqual([
      { channel: 100, value: 0, outputs: undefined },
      { channel: 101, value: 40, outputs: undefined },
    ])
    output.setFiring('smoke-1', true)
    expect(output.getRows()[0]!.value).toBe(255)
  })

  it('never fires a fixed value accessory', () => {
    const output = new AccessoryOutputState()
    output.setAccessories([fixedAccessory()])

    output.setFiring('fan-1', true)

    expect(output.isFiring('fan-1')).toBe(false)
  })

  it('leaves out a disabled accessory and never fires it', () => {
    const output = new AccessoryOutputState()
    output.setAccessories([smokeMachine({ enabled: false })])

    output.setFiring('smoke-1', true)

    expect(output.getRows()).toEqual([])
    expect(output.isFiring('smoke-1')).toBe(false)
  })

  it('stops an accessory that a new list removes', () => {
    const output = new AccessoryOutputState()
    output.setAccessories([smokeMachine()])
    output.setFiring('smoke-1', true)

    output.setAccessories([])
    output.setAccessories([smokeMachine()])

    expect(output.isFiring('smoke-1')).toBe(false)
  })

  it('tells subscribers about a change, and not about a repeat', () => {
    const output = new AccessoryOutputState()
    output.setAccessories([smokeMachine()])
    const listener = jest.fn()
    output.subscribe(listener)

    output.setFiring('smoke-1', true)
    output.setFiring('smoke-1', true)

    expect(listener).toHaveBeenCalledTimes(1)
  })
})
