/** @jest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, waitFor } from '@testing-library/react'
import * as ipcApi from '../ipcApi'
import { renderHookWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { ipcApiMock, resetIpcApiMock } from '@renderer/tests/helpers/ipcApiMock'
import { noticeView } from '@renderer/tests/helpers/noticeViews'
import * as ipcHelpers from '../utils/ipcHelpers'
import type { IpcHandler } from '../utils/ipcHelpers'
import type { IpcEventMap } from '../../../shared/ipcTypes'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import type { NoticeCheckResult } from '../../../shared/notices'
import { toastsAtom } from './useToast'
import { noticesAtom, useCheckForNotices, useNoticesSync } from './useNotices'
import { currentPageAtom } from '../atoms'
import { Pages } from '../types'

jest.mock(
  '../ipcApi',
  () =>
    jest.requireActual<typeof import('@renderer/tests/helpers/ipcApiMock')>(
      '@renderer/tests/helpers/ipcApiMock',
    ).ipcApiMock,
)

type NoticeChannel =
  | typeof RENDERER_RECEIVE.NOTICES_CHANGED
  | typeof RENDERER_RECEIVE.NOTICES_OPEN_PAGE

const handlers: { [C in NoticeChannel]?: IpcHandler<IpcEventMap[C]> } = {}
const order: string[] = []

beforeEach(() => {
  resetIpcApiMock()
  delete handlers[RENDERER_RECEIVE.NOTICES_CHANGED]
  delete handlers[RENDERER_RECEIVE.NOTICES_OPEN_PAGE]
  order.length = 0
  jest.spyOn(ipcHelpers, 'registerIpcListener').mockImplementation((channel, handler) => {
    order.push(channel)
    if (channel === RENDERER_RECEIVE.NOTICES_CHANGED) {
      handlers[channel] = handler
    } else if (channel === RENDERER_RECEIVE.NOTICES_OPEN_PAGE) {
      handlers[channel] = handler
    }
    return jest.fn()
  })
})

afterEach(() => {
  jest.restoreAllMocks()
})

function announce<C extends NoticeChannel>(channel: C, payload: IpcEventMap[C]): void {
  const handler: IpcHandler<IpcEventMap[C]> | undefined = handlers[channel]
  act(() => handler!(payload))
}

describe('useNoticesSync', () => {
  it('reads the notices once its listeners are up', async () => {
    const snapshot = { enabled: true, permissionAnswered: true, notices: [noticeView()] }
    ipcApiMock.getNotices.mockImplementation(async () => {
      order.push('read')
      return snapshot
    })
    const { store } = renderHookWithProviders(() => useNoticesSync())

    await waitFor(() => expect(store.get(noticesAtom)).toEqual(snapshot))
    expect(order.at(-1)).toBe('read')
    expect(order).toContain(RENDERER_RECEIVE.NOTICES_OPEN_PAGE)
  })

  it('follows the notices main announces', async () => {
    const { store } = renderHookWithProviders(() => useNoticesSync())
    await waitFor(() => expect(ipcApiMock.getNotices).toHaveBeenCalled())
    const snapshot = { enabled: true, permissionAnswered: true, notices: [noticeView({ id: 720 })] }

    announce(RENDERER_RECEIVE.NOTICES_CHANGED, snapshot)

    expect(store.get(noticesAtom)).toEqual(snapshot)
  })

  it('keeps an announcement over a read that answers after it', async () => {
    let answer: (value: unknown) => void = () => {}
    ipcApiMock.getNotices.mockImplementation(() => new Promise((resolve) => (answer = resolve)))
    const { store } = renderHookWithProviders(() => useNoticesSync())
    const announced = {
      enabled: true,
      permissionAnswered: true,
      notices: [noticeView({ id: 720 })],
    }

    announce(RENDERER_RECEIVE.NOTICES_CHANGED, announced)
    await act(async () => answer({ enabled: true, permissionAnswered: true, notices: [] }))

    expect(store.get(noticesAtom)).toEqual(announced)
  })

  it('shows the Notifications page when Help, Check for Updates is chosen', async () => {
    const { store } = renderHookWithProviders(() => useNoticesSync())

    announce(RENDERER_RECEIVE.NOTICES_OPEN_PAGE, undefined)

    expect(store.get(currentPageAtom)).toBe(Pages.Notifications)
  })

  it('checks once the Notifications page shows and reports it in a toast', async () => {
    jest.mocked(ipcApi.checkForNotices).mockResolvedValue({ outcome: 'new', count: 2 })
    const { store } = renderHookWithProviders(() => useNoticesSync())

    announce(RENDERER_RECEIVE.NOTICES_OPEN_PAGE, undefined)

    await waitFor(() =>
      expect(store.get(toastsAtom).map((toast) => toast.message)).toEqual(['2 new notifications']),
    )
  })
})

describe('useCheckForNotices', () => {
  it.each<[NoticeCheckResult, string, string]>([
    [{ outcome: 'new', count: 2 }, '2 new notifications', 'info'],
    [{ outcome: 'up-to-date' }, "You're up to date. No new notifications.", 'success'],
    [
      { outcome: 'failed' },
      "Couldn't reach photonics.rocks. Showing saved notifications.",
      'warning',
    ],
    [{ outcome: 'disabled' }, 'Notifications are turned off in Preferences.', 'info'],
    [
      { outcome: 'not-asked' },
      'Checking starts once you allow it under Notifications on the Advanced tab of Preferences.',
      'info',
    ],
  ])('ends a check that answers %j with one toast', async (result, message, type) => {
    jest.mocked(ipcApi.checkForNotices).mockResolvedValue(result)
    const { result: hook, store } = renderHookWithProviders(() => useCheckForNotices())

    await act(() => hook.current.check())

    expect(store.get(toastsAtom)).toEqual([expect.objectContaining({ message, type })])
    expect(hook.current.checking).toBe(false)
  })

  it('points at the Notifications question while it is on screen', async () => {
    jest.mocked(ipcApi.checkForNotices).mockResolvedValue({ outcome: 'not-asked' })
    const { result: hook, store } = renderHookWithProviders(() => useCheckForNotices(), {
      seed: (set) => set(noticesAtom, { enabled: true, permissionAnswered: false, notices: [] }),
    })

    await act(() => hook.current.check())

    expect(store.get(toastsAtom).map((toast) => toast.message)).toEqual([
      'Checking starts once you answer the Notifications question.',
    ])
  })

  it('reports a check that could not reach main as a failure', async () => {
    jest.mocked(ipcApi.checkForNotices).mockRejectedValue(new Error('gone'))
    const { result: hook, store } = renderHookWithProviders(() => useCheckForNotices())

    await act(() => hook.current.check())

    expect(store.get(toastsAtom).map((toast) => toast.message)).toEqual([
      "Couldn't reach photonics.rocks. Showing saved notifications.",
    ])
  })
})
