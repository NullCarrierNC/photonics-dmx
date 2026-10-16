/** @jest-environment jsdom */
import { describe, expect, it, jest } from '@jest/globals'
import { screen } from '@testing-library/react'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { ConfigStrobeType, type DmxRig } from '../../../photonics-dmx/types'

const rig: DmxRig = {
  id: 'live',
  name: 'Live rig',
  active: true,
  config: {
    numLights: 0,
    lightLayout: { id: 'front', label: 'Front' },
    strobeType: ConfigStrobeType.None,
    frontLights: [],
    backLights: [],
    strobeLights: [],
  },
}
let mockPreview: { selectedRig: DmxRig | null; rigConfig: DmxRig['config'] | null } = {
  selectedRig: null,
  rigConfig: null,
}

jest.mock('../hooks/useDmxPreview', () => ({ useDmxPreview: () => mockPreview }))
jest.mock('../hooks/useActivePreviewRigs', () => ({ useActivePreviewRigs: () => [] }))
// The disc/stage preview pulls in a three.js font asset jsdom can't load.
jest.mock('../components/LightsDmxPreview', () => ({
  __esModule: true,
  default: () => <div data-testid="preview-card" />,
}))

import DmxPreviewWindow from './DmxPreviewWindow'

describe('DmxPreviewWindow', () => {
  it('shows the selected rig without a pop-out button of its own', () => {
    mockPreview = { selectedRig: rig, rigConfig: rig.config }

    renderWithProviders(<DmxPreviewWindow />)

    expect(screen.getByText('Live rig')).toBeTruthy()
    expect(screen.getByTestId('preview-card')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Open in its own window' })).toBeNull()
  })

  it('says how to get a rig when none is active', () => {
    mockPreview = { selectedRig: null, rigConfig: null }

    renderWithProviders(<DmxPreviewWindow />)

    expect(screen.getByText(/^No rig is active\. Choose one with Active DMX Rig/)).toBeTruthy()
  })
})
