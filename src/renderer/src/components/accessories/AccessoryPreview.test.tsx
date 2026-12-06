/** @jest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, cleanup, screen } from '@testing-library/react'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { emitIpc, resetIpcListenerStub } from '@renderer/tests/helpers/ipcListenerStub'
import { RENDERER_RECEIVE } from '../../../../shared/ipcChannels'
import { accessoriesAtom } from '../../state/accessories'
import { fixedAccessory, smokeMachine } from '../../../../photonics-dmx/tests/helpers/accessories'
import { AccessoryChannelsPreview, AccessoryPreviewStrip } from './AccessoryPreview'

jest.mock(
  '../../utils/ipcHelpers',
  () =>
    jest.requireActual<typeof import('@renderer/tests/helpers/ipcListenerStub')>(
      '@renderer/tests/helpers/ipcListenerStub',
    ).ipcListenerStub,
)

const RIGGED = [smokeMachine(), fixedAccessory()]

let frames: FrameRequestCallback[] = []

/** One DMX frame from main with these values on sACN, then the animation frame that draws it. */
function send(sacn: Record<number, number>, artnet?: Record<number, number>): void {
  act(() => {
    emitIpc(RENDERER_RECEIVE.DMX_VALUES, {
      kind: 'rigs',
      rigBuffers: {},
      accessories: artnet ? { sacn, artnet } : { sacn },
    })
    const due = frames
    frames = []
    for (const frame of due) frame(0)
  })
}

beforeEach(() => {
  frames = []
  jest.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
    frames.push(cb)
    return frames.length
  })
})

afterEach(() => {
  cleanup()
  resetIpcListenerStub()
  jest.restoreAllMocks()
})

describe('AccessoryPreviewStrip', () => {
  it('lights a triggered accessory while the wire carries its on value', () => {
    renderWithProviders(<AccessoryPreviewStrip />, {
      seed: (set) => set(accessoriesAtom, RIGGED),
    })
    const chip = screen.getByText('Fogger').closest('li')!

    send({ 100: 0, 101: 40 })
    expect(chip.dataset.firing).toBe('false')
    send({ 100: 255, 101: 40 })

    expect(chip.dataset.firing).toBe('true')
  })

  it('shows a fixed value accessory with the values the wire carries', () => {
    renderWithProviders(<AccessoryPreviewStrip />, {
      seed: (set) => set(accessoriesAtom, RIGGED),
    })

    send({ 100: 0, 101: 40 })

    const chip = screen.getByText('Fogger fan').closest('li')!
    expect(chip).toHaveTextContent('#101=40')
    expect(chip.dataset.firing).toBe('false')
  })

  it('shows nothing while no accessory is enabled', () => {
    const { container } = renderWithProviders(<AccessoryPreviewStrip />, {
      seed: (set) =>
        set(
          accessoriesAtom,
          RIGGED.map((a) => ({ ...a, enabled: false })),
        ),
    })

    expect(container).toBeEmptyDOMElement()
  })
})

describe('AccessoryPreviewStrip on two adapters', () => {
  it('shows each accessory the value its own adapter carries on a shared channel', () => {
    renderWithProviders(<AccessoryPreviewStrip />, {
      seed: (set) =>
        set(accessoriesAtom, [
          fixedAccessory({ id: 'a', name: 'Fan A', outputs: ['sacn'] }),
          fixedAccessory({ id: 'b', name: 'Fan B', outputs: ['artnet'] }),
        ]),
    })

    send({ 101: 10 }, { 101: 20 })

    expect(screen.getByText('Fan A').closest('li')).toHaveTextContent('#101=10')
    expect(screen.getByText('Fan B').closest('li')).toHaveTextContent('#101=20')
  })
})

describe('AccessoryChannelsPreview', () => {
  it('lists each channel with the value the wire carries', () => {
    renderWithProviders(<AccessoryChannelsPreview />, {
      seed: (set) => set(accessoriesAtom, RIGGED),
    })

    send({ 100: 255, 101: 40 })

    const rows = screen.getAllByRole('listitem').map((row) => row.textContent)
    expect(rows).toEqual(['Channel (#100):255', 'Channel (#101):40'])
  })
})
