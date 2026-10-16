/** @jest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, waitFor } from '@testing-library/react'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { resetIpcApiMock } from '@renderer/tests/helpers/ipcApiMock'
import { emitIpc, resetIpcListenerStub } from '@renderer/tests/helpers/ipcListenerStub'
import * as ipcApi from '../ipcApi'
import { previewRigIdAtom } from '../atoms'
import { useActivePreviewRigs } from './useActivePreviewRigs'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import type { DmxRig } from '../../../photonics-dmx/types'
import { createMockLightingConfig } from '../../../photonics-dmx/tests/helpers/testFixtures'

jest.mock(
  '../ipcApi',
  () =>
    jest.requireActual<typeof import('@renderer/tests/helpers/ipcApiMock')>(
      '@renderer/tests/helpers/ipcApiMock',
    ).ipcApiMock,
)
jest.mock(
  '../utils/ipcHelpers',
  () =>
    jest.requireActual<typeof import('@renderer/tests/helpers/ipcListenerStub')>(
      '@renderer/tests/helpers/ipcListenerStub',
    ).ipcListenerStub,
)

const activeRig = (id: string): DmxRig => ({
  id,
  name: id,
  active: true,
  config: createMockLightingConfig(),
})

const Harness = () => {
  useActivePreviewRigs()
  return null
}

describe('useActivePreviewRigs', () => {
  beforeEach(() => {
    resetIpcApiMock()
    resetIpcListenerStub()
    localStorage.clear()
    jest
      .mocked(ipcApi.getActiveRigs)
      .mockResolvedValue([activeRig('rig-a'), activeRig('rig-b')] as never)
  })

  afterEach(() => {
    localStorage.clear()
  })

  it('moves a preview rig that is not active to the first active rig', async () => {
    const { store } = renderWithProviders(<Harness />, {
      seed: (set) => set(previewRigIdAtom, 'rig-inactive'),
    })

    await waitFor(() => expect(store.get(previewRigIdAtom)).toBe('rig-a'))
  })

  it('keeps a preview rig that is active', async () => {
    const { store } = renderWithProviders(<Harness />, {
      seed: (set) => set(previewRigIdAtom, 'rig-b'),
    })

    await waitFor(() => expect(ipcApi.getActiveRigs).toHaveBeenCalled())
    await Promise.resolve()
    expect(store.get(previewRigIdAtom)).toBe('rig-b')
  })

  it.each([RENDERER_RECEIVE.CONTROLLERS_RESTARTED, RENDERER_RECEIVE.DMX_RIGS_CHANGED])(
    'moves the preview rig onto the new active rig on %s',
    async (channel) => {
      const { store } = renderWithProviders(<Harness />, {
        seed: (set) => set(previewRigIdAtom, 'rig-b'),
      })
      await waitFor(() => expect(ipcApi.getActiveRigs).toHaveBeenCalledTimes(1))

      jest.mocked(ipcApi.getActiveRigs).mockResolvedValue([activeRig('rig-c')])
      act(() => emitIpc(channel, undefined))

      await waitFor(() => expect(store.get(previewRigIdAtom)).toBe('rig-c'))
    },
  )

  it('clears the preview rig when no rig is active any more', async () => {
    const { store } = renderWithProviders(<Harness />, {
      seed: (set) => set(previewRigIdAtom, 'rig-a'),
    })
    await waitFor(() => expect(ipcApi.getActiveRigs).toHaveBeenCalledTimes(1))

    jest.mocked(ipcApi.getActiveRigs).mockResolvedValue([])
    act(() => emitIpc(RENDERER_RECEIVE.CONTROLLERS_RESTARTED, undefined))

    await waitFor(() => expect(store.get(previewRigIdAtom)).toBeNull())
  })
})
