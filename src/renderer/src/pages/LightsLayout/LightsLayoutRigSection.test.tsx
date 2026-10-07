/** @jest-environment jsdom */
import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ConfigStrobeType, type DmxRig } from '../../../../photonics-dmx/types'
import LightsLayoutRigSection from './LightsLayoutRigSection'

function rigNamed(name: string): DmxRig {
  return {
    id: name,
    name,
    active: false,
    config: {
      numLights: 0,
      lightLayout: { id: 'front', label: 'Front only' },
      strobeType: ConfigStrobeType.None,
      frontLights: [],
      backLights: [],
      strobeLights: [],
    },
  }
}

function renderSection(writesHeld: boolean) {
  const props = {
    rigs: [rigNamed('Rig 1'), rigNamed('Rig 2')],
    activeRigId: 'Rig 1',
    setActiveRigId: jest.fn(),
    rigName: 'Rig 1',
    setRigName: jest.fn(),
    onBeforeDiscardingUnsaved: async () => true,
    onNewRig: jest.fn(),
    onDuplicate: jest.fn(),
    onDelete: jest.fn(),
    writesHeld,
  }
  render(<LightsLayoutRigSection {...props} />)
  return props
}

afterEach(() => cleanup())

describe('LightsLayoutRigSection rig writes', () => {
  it.each(['New Rig', 'Duplicate', 'Delete'])('greys %s while rig writes are held', (name) => {
    renderSection(true)
    expect(screen.getByRole('button', { name })).toBeDisabled()
  })

  it('hands New Rig to the page', () => {
    const props = renderSection(false)
    fireEvent.click(screen.getByRole('button', { name: 'New Rig' }))
    expect(props.onNewRig).toHaveBeenCalledTimes(1)
  })
})
