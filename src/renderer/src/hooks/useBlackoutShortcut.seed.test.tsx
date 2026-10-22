/** @jest-environment jsdom */
import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, waitFor } from '@testing-library/react'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { resetIpcApiMock } from '@renderer/tests/helpers/ipcApiMock'
import { emitIpc, resetIpcListenerStub } from '@renderer/tests/helpers/ipcListenerStub'
import * as ipcApi from '../ipcApi'
import { masterOutputAtom } from '../state/masterOutput'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import { DEFAULT_PREFERENCES } from '../../../services/configuration/configurationDefaults'
import type { AppPreferences } from '../../../services/configuration/configurationDefaults'
import { useBlackoutShortcut } from './useBlackoutShortcut'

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

const Harness = () => {
  useBlackoutShortcut()
  return null
}

const press = (key: string, code: string): void => {
  window.dispatchEvent(new KeyboardEvent('keydown', { key, code, bubbles: true }))
}

describe('useBlackoutShortcut binding', () => {
  beforeEach(() => {
    resetIpcApiMock()
    resetIpcListenerStub()
  })

  it('keeps a binding main announces before its preferences read answers', async () => {
    let answerPrefs!: (prefs: AppPreferences) => void
    jest
      .mocked(ipcApi.getPrefs)
      .mockImplementationOnce(() => new Promise((resolve) => (answerPrefs = resolve)))
    const { store } = renderWithProviders(<Harness />)

    act(() =>
      emitIpc(RENDERER_RECEIVE.BLACKOUT_SHORTCUT_CHANGED, { key: 'backquote', scope: 'focused' }),
    )
    await act(async () => answerPrefs({ ...DEFAULT_PREFERENCES, blackoutShortcutKey: 'escape' }))

    press('Escape', 'Escape')
    await act(async () => {})
    expect(store.get(masterOutputAtom).blackout).toBe(false)
    press('`', 'Backquote')
    await waitFor(() => expect(store.get(masterOutputAtom).blackout).toBe(true))
  })
})
