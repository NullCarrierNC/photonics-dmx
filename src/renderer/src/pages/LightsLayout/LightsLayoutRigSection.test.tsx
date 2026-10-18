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

function renderSection(writesHeld: boolean, rigLoaded = true) {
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
    onImport: jest.fn(),
    onExport: jest.fn(),
    writesHeld,
    rigLoaded,
  }
  render(<LightsLayoutRigSection {...props} />)
  return props
}

afterEach(() => cleanup())

describe('LightsLayoutRigSection rig writes', () => {
  it.each(['New Rig', 'Duplicate', 'Delete', 'Import Rig'])(
    'greys %s while rig writes are held',
    (name) => {
      renderSection(true)
      expect(screen.getByRole('button', { name })).toBeDisabled()
    },
  )

  it('keeps Export Rig available while rig writes are held', () => {
    renderSection(true)
    expect(screen.getByRole('button', { name: 'Export Rig' })).toBeEnabled()
  })

  it.each([
    ['New Rig', 'onNewRig'],
    ['Import Rig', 'onImport'],
    ['Export Rig', 'onExport'],
  ] as const)('hands %s to the page', (name, handler) => {
    const props = renderSection(false)
    fireEvent.click(screen.getByRole('button', { name }))
    expect(props[handler]).toHaveBeenCalledTimes(1)
  })
})

describe('LightsLayoutRigSection rig name', () => {
  it('locks the name until the rig read answers', () => {
    renderSection(false, false)
    expect(screen.getByPlaceholderText('Rig Name')).toBeDisabled()
  })

  it('offers the name once the rig read answers', () => {
    renderSection(false)
    expect(screen.getByPlaceholderText('Rig Name')).toBeEnabled()
  })
})
