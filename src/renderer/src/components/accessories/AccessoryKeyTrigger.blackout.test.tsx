/** @jest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { ipcApiMock, resetIpcApiMock } from '@renderer/tests/helpers/ipcApiMock'
import { resetIpcListenerStub } from '@renderer/tests/helpers/ipcListenerStub'
import { lightingPrefsAtom } from '../../atoms'
import { masterOutputAtom } from '../../state/masterOutput'
import { DEFAULT_PREFERENCES } from '../../../../services/configuration/configurationDefaults'

jest.mock(
  '../../ipcApi',
  () =>
    jest.requireActual<typeof import('@renderer/tests/helpers/ipcApiMock')>(
      '@renderer/tests/helpers/ipcApiMock',
    ).ipcApiMock,
)
jest.mock(
  '../../utils/ipcHelpers',
  () =>
    jest.requireActual<typeof import('@renderer/tests/helpers/ipcListenerStub')>(
      '@renderer/tests/helpers/ipcListenerStub',
    ).ipcListenerStub,
)

import WindowShell from '../WindowShell'
import { AccessoryKeyTrigger } from './AccessoryKeyTrigger'

type Trigger = Parameters<typeof AccessoryKeyTrigger>[0]['trigger']

const F9: Trigger = {
  type: 'key',
  binding: { code: 'F9', ctrl: false, alt: false, shift: false, meta: false },
  mode: 'one-shot',
  scope: 'focused',
}

const BACKTICK_NOTE = 'The backtick is the blackout key, so pressing it here toggles blackout.'

async function renderInWindow(scope: 'focused' | 'disabled') {
  const prefs = { blackoutShortcutKey: 'backquote', blackoutShortcutScope: scope } as const
  ipcApiMock.getPrefs.mockImplementation(async () => ({ ...DEFAULT_PREFERENCES, ...prefs }))
  const onChange = jest.fn((_trigger: Trigger) => {})
  const { store } = renderWithProviders(
    <WindowShell>
      <AccessoryKeyTrigger trigger={F9} onChange={onChange} />
    </WindowShell>,
    { seed: (set) => set(lightingPrefsAtom, prefs) },
  )
  await act(async () => {
    await Promise.resolve()
  })
  const recorder = screen.getByRole('button', { name: 'F9' })
  fireEvent.click(recorder)
  return { onChange, recorder, store }
}

beforeEach(() => {
  resetIpcApiMock()
  resetIpcListenerStub()
})

afterEach(() => cleanup())

describe('recording a key in a window with the backtick as the blackout key', () => {
  it('says the backtick is the blackout key, and its press toggles blackout', async () => {
    const { onChange, recorder, store } = await renderInWindow('focused')

    expect(screen.getByText(BACKTICK_NOTE)).toBeVisible()
    fireEvent.keyDown(recorder, { code: 'Backquote', key: '`' })

    await waitFor(() => expect(store.get(masterOutputAtom).blackout).toBe(true))
    expect(onChange).not.toHaveBeenCalled()
    expect(screen.getByText(BACKTICK_NOTE)).toBeVisible()
  })

  it('records the backtick while the blackout key is disabled', async () => {
    const { onChange, recorder } = await renderInWindow('disabled')

    expect(screen.queryByText(BACKTICK_NOTE)).toBeNull()
    fireEvent.keyDown(recorder, { code: 'Backquote', key: '`' })

    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ binding: expect.objectContaining({ code: 'Backquote' }) }),
    )
  })
})
