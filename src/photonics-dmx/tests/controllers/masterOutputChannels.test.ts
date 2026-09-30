import { describe, expect, it } from '@jest/globals'
import { hasDimmerChannel } from '../../controllers/masterOutputChannels'
import { rgbLight } from '../helpers/testFixtures'

describe('hasDimmerChannel', () => {
  it('holds for a master address of its own', () => {
    expect(
      hasDimmerChannel(rgbLight({ channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 } })),
    ).toBe(true)
  })

  it('fails for an unassigned master', () => {
    expect(
      hasDimmerChannel(rgbLight({ channels: { masterDimmer: 0, red: 2, green: 3, blue: 4 } })),
    ).toBe(false)
  })

  it('fails for a master address shared with a colour channel', () => {
    expect(
      hasDimmerChannel(rgbLight({ channels: { masterDimmer: 1, red: 1, green: 2, blue: 3 } })),
    ).toBe(false)
  })

  it('fails for a master address shared with an added channel', () => {
    const light = rgbLight({
      channels: { masterDimmer: 4, red: 1, green: 2, blue: 3 },
      extraChannels: [{ type: 'white', channel: 4 }],
    })
    expect(hasDimmerChannel(light)).toBe(false)
  })
})
