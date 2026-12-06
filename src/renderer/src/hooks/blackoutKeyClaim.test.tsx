/** @jest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, cleanup } from '@testing-library/react'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { resetIpcApiMock } from '@renderer/tests/helpers/ipcApiMock'
import { resetIpcListenerStub } from '@renderer/tests/helpers/ipcListenerStub'
import * as ipcApi from '../ipcApi'
import { accessoriesAtom } from '../state/accessories'
import { masterOutputAtom } from '../state/masterOutput'
import { useAccessoryKeyTriggers } from './useAccessoryKeyTriggers'
import { useBlackoutShortcut } from './useBlackoutShortcut'
import { smokeMachine } from '../../../photonics-dmx/tests/helpers/accessories'
import { DEFAULT_PREFERENCES } from '../../../services/configuration/configurationDefaults'
import type { DmxAccessory } from '../../../photonics-dmx/types/accessories'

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

const sendEdge = jest.mocked(ipcApi.sendAccessoryKeyEdge)

const backtickAccessory = (id: string): DmxAccessory =>
  smokeMachine({
    id,
    triggers: [
      {
        type: 'key',
        binding: { code: 'Backquote', ctrl: false, alt: false, shift: false, meta: false },
        mode: 'one-shot',
        scope: 'focused',
      },
    ],
  })

function AccessoryKeysFirst(): null {
  useAccessoryKeyTriggers()
  useBlackoutShortcut()
  return null
}

function BlackoutFirst(): null {
  useBlackoutShortcut()
  useAccessoryKeyTriggers()
  return null
}

async function mount(Harness: () => null) {
  const utils = renderWithProviders(<Harness />, {
    seed: (set) => set(accessoriesAtom, [backtickAccessory('smoke-1')]),
  })
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
  return utils
}

function pressBacktick(): void {
  document.body.dispatchEvent(
    new KeyboardEvent('keydown', { key: '`', code: 'Backquote', bubbles: true, cancelable: true }),
  )
}

beforeEach(() => {
  resetIpcApiMock()
  resetIpcListenerStub()
  jest.mocked(ipcApi.getPrefs).mockResolvedValue({
    ...DEFAULT_PREFERENCES,
    blackoutShortcutKey: 'backquote',
    blackoutShortcutScope: 'focused',
  })
})

afterEach(() => {
  cleanup()
})

describe('the blackout key against accessory keys', () => {
  it.each([
    ['accessory keys mounted first', AccessoryKeysFirst],
    ['blackout mounted first', BlackoutFirst],
  ])('takes a backtick press alone with %s', async (_name, Harness) => {
    const { store } = await mount(Harness)

    pressBacktick()

    expect(store.get(masterOutputAtom).blackout).toBe(true)
    expect(sendEdge).not.toHaveBeenCalled()
  })

  it('takes a backtick press alone after the accessory list changes', async () => {
    const { store } = await mount(AccessoryKeysFirst)
    act(() => store.set(accessoriesAtom, [backtickAccessory('smoke-2')]))

    pressBacktick()

    expect(store.get(masterOutputAtom).blackout).toBe(true)
    expect(sendEdge).not.toHaveBeenCalled()
  })
})
