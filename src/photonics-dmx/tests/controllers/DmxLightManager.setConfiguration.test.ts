import { describe, expect, it } from '@jest/globals'
import { DmxLightManager } from '../../controllers/DmxLightManager'
import { DmxPublisher } from '../../controllers/DmxPublisher'
import { OutputFaultHold } from '../../controllers/OutputFaultHold'
import { StrobeStateManager } from '../../controllers/StrobeStateManager'
import { fakeSenderManager } from '../helpers/fakeSenderManager'
import { createMockLightingConfig, rgbLight } from '../helpers/testFixtures'
import type { DmxRig, RGBIO } from '../../types'
import { OutputPacing } from '../../controllers/outputPacing'

const keep = rgbLight({ id: 'keep', channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 } })
const gone = rgbLight({
  id: 'gone',
  position: 2,
  channels: { masterDimmer: 10, red: 11, green: 12, blue: 13 },
  extraChannels: [{ type: 'fixed', channel: 20, value: 255 }],
})

describe('DmxLightManager.setConfiguration', () => {
  it('holds only the placed lights of the new configuration', () => {
    const manager = new DmxLightManager(createMockLightingConfig({ frontLights: [keep, gone] }))

    manager.setConfiguration(
      createMockLightingConfig({ frontLights: [{ ...keep, unplaced: true }] }),
    )

    expect([...manager.getAllDmxLights().keys()]).toEqual([])
  })

  it('stops the publisher writing the fixed channels of a light removed from the rig', () => {
    const sender = fakeSenderManager()
    const publisher = new DmxPublisher(sender, null, new StrobeStateManager(), {
      outputPacing: new OutputPacing(),
      faultHold: new OutputFaultHold(),
    })
    const rig: DmxRig = {
      id: 'R',
      name: 'R',
      active: true,
      config: createMockLightingConfig({ frontLights: [keep, gone] }),
    }
    const lit: RGBIO = {
      red: 255,
      green: 255,
      blue: 255,
      intensity: 255,
      opacity: 1,
      blendMode: 'replace',
    }
    try {
      publisher.updateActiveRigs([rig])
      publisher.updateActiveRigs([
        { ...rig, config: createMockLightingConfig({ frontLights: [keep] }) },
      ])
      publisher.publish(new Map([['keep', lit]]))

      const sends = sender.send.mock.calls.filter(([id]) => id === 'sacn')
      const wire = sends.at(-1)?.[1] as Record<number, number>
      expect(wire[1]).toBe(255)
      expect(wire[20] ?? 0).toBe(0)
    } finally {
      publisher.shutdown()
    }
  })
})
