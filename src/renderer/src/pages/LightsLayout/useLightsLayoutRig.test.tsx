/** @jest-environment jsdom */
import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { StrictMode, type ReactNode } from 'react'
import { act, renderHook, waitFor } from '@testing-library/react'
import { createStore, Provider } from 'jotai'
import { resetIpcApiMock } from '@renderer/tests/helpers/ipcApiMock'
import * as ipcApi from '../../ipcApi'
import { toastsAtom } from '../../hooks/useToast'
import { useLightsLayoutRig } from './useLightsLayoutRig'
import type { DmxRig } from '../../../../photonics-dmx/types'
import { createMockLightingConfig } from '../../../../photonics-dmx/tests/helpers/testFixtures'

jest.mock(
  '../../ipcApi',
  () =>
    jest.requireActual<typeof import('@renderer/tests/helpers/ipcApiMock')>(
      '@renderer/tests/helpers/ipcApiMock',
    ).ipcApiMock,
)

const rig = (id: string, active: boolean): DmxRig => ({
  id,
  name: id,
  active,
  config: createMockLightingConfig(),
})

const strict = ({ children }: { children: ReactNode }) => <StrictMode>{children}</StrictMode>

describe('useLightsLayoutRig', () => {
  beforeEach(() => {
    resetIpcApiMock()
    jest.mocked(ipcApi.getDmxRigs).mockResolvedValue([] as never)
    jest.mocked(ipcApi.saveDmxRig).mockResolvedValue({ success: true } as never)
  })

  it('saves one default rig on an empty rig list, even when the effect runs twice', async () => {
    const setActiveRigId = jest.fn()
    renderHook(() => useLightsLayoutRig(null, jest.fn(), setActiveRigId, jest.fn()), {
      wrapper: strict,
    })

    await waitFor(() => expect(setActiveRigId).toHaveBeenCalled())
    await act(async () => {})

    expect(ipcApi.saveDmxRig).toHaveBeenCalledTimes(1)
  })

  it('leaves the rig list empty when the save of the default rig is refused', async () => {
    jest
      .mocked(ipcApi.saveDmxRig)
      .mockResolvedValue({ success: false, error: 'disk full' } as never)
    const setRigs = jest.fn()
    const setActiveRigId = jest.fn()
    renderHook(() => useLightsLayoutRig(null, setRigs, setActiveRigId, jest.fn()))

    await waitFor(() => expect(ipcApi.saveDmxRig).toHaveBeenCalled())
    await act(async () => {})

    expect(setRigs.mock.calls.every(([rigs]) => (rigs as unknown[]).length === 0)).toBe(true)
    expect(setActiveRigId).not.toHaveBeenCalled()
  })

  it('selects the first rig when the selected one is no longer on disk', async () => {
    jest.mocked(ipcApi.getDmxRigs).mockResolvedValue([{ id: 'a', name: 'Rig A' }] as never)
    const setActiveRigId = jest.fn()
    renderHook(() => useLightsLayoutRig('deleted-rig', jest.fn(), setActiveRigId, jest.fn()))

    await waitFor(() => expect(setActiveRigId).toHaveBeenCalledWith('a'))
  })

  it('keeps the selected rig when it is still on disk', async () => {
    jest.mocked(ipcApi.getDmxRigs).mockResolvedValue([
      { id: 'a', name: 'Rig A' },
      { id: 'b', name: 'Rig B' },
    ] as never)
    const setRigs = jest.fn()
    const setActiveRigId = jest.fn()
    renderHook(() => useLightsLayoutRig('b', setRigs, setActiveRigId, jest.fn()))

    await waitFor(() => expect(setRigs).toHaveBeenCalled())
    await act(async () => {})

    expect(setActiveRigId).not.toHaveBeenCalled()
  })

  it('opens the active rig when nothing is selected', async () => {
    jest.mocked(ipcApi.getDmxRigs).mockResolvedValue([rig('spare', false), rig('stage', true)])
    const setActiveRigId = jest.fn()
    renderHook(() => useLightsLayoutRig(null, jest.fn(), setActiveRigId, jest.fn()))

    await waitFor(() => expect(setActiveRigId).toHaveBeenCalledWith('stage'))
  })

  it('moves off an inactive selection onto the active rig when it follows the active rig', async () => {
    jest.mocked(ipcApi.getDmxRigs).mockResolvedValue([rig('spare', false), rig('stage', true)])
    const setActiveRigId = jest.fn()
    renderHook(() =>
      useLightsLayoutRig('spare', jest.fn(), setActiveRigId, jest.fn(), { followActiveRig: true }),
    )

    await waitFor(() => expect(setActiveRigId).toHaveBeenCalledWith('stage'))
  })

  it('keeps an inactive selection while it does not follow the active rig', async () => {
    jest.mocked(ipcApi.getDmxRigs).mockResolvedValue([rig('spare', false), rig('stage', true)])
    const setRigs = jest.fn()
    const setActiveRigId = jest.fn()
    renderHook(() =>
      useLightsLayoutRig('spare', setRigs, setActiveRigId, jest.fn(), { followActiveRig: false }),
    )

    await waitFor(() => expect(setRigs).toHaveBeenCalled())
    await act(async () => {})

    expect(setActiveRigId).not.toHaveBeenCalled()
  })

  it.each([
    [
      'the rig list read fails',
      () => jest.mocked(ipcApi.getDmxRigs).mockRejectedValue(new Error('offline')),
    ],
    [
      'the default rig save is refused',
      () =>
        jest.mocked(ipcApi.saveDmxRig).mockResolvedValue({ success: false, error: 'disk full' }),
    ],
  ])('shows an error toast when %s', async (_case, arrange) => {
    arrange()
    const store = createStore()
    const wrapper = ({ children }: { children: ReactNode }) => (
      <Provider store={store}>{children}</Provider>
    )
    renderHook(() => useLightsLayoutRig(null, jest.fn(), jest.fn(), jest.fn()), { wrapper })

    await waitFor(() => expect(store.get(toastsAtom)).toHaveLength(1))
    expect(store.get(toastsAtom)[0]).toEqual(
      expect.objectContaining({
        type: 'error',
        message: expect.stringMatching(/^Failed to load the rigs\. /),
      }),
    )
  })
})
