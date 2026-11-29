/** @jest-environment jsdom */
import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import * as ipcApi from '../../ipcApi'
import {
  renderHookWithProviders,
  renderWithProviders,
} from '@renderer/tests/helpers/renderWithProviders'
import { ipcApiMock, resetIpcApiMock } from '@renderer/tests/helpers/ipcApiMock'
import { noticeView } from '@renderer/tests/helpers/noticeViews'
import * as ipcHelpers from '../../utils/ipcHelpers'
import type { IpcHandler } from '../../utils/ipcHelpers'
import { RENDERER_RECEIVE } from '../../../../shared/ipcChannels'
import type { NoticeView, PacketFormatWarning } from '../../../../shared/notices'
import { noticesAtom } from '../../hooks/useNotices'
import { confirmRequestAtom, currentPageAtom } from '../../atoms'
import { Pages } from '../../types'
import { toastsAtom } from '../../hooks/useToast'
import { useUnloadGuard } from '../../hooks/useUnloadGuard'
import {
  packetFormatWarningsAtom,
  pairedAdvisories,
  usePacketFormatWarningsSync,
} from '../../hooks/usePacketFormatWarnings'
import PacketFormatBanners from './PacketFormatBanners'

jest.mock(
  '../../ipcApi',
  () =>
    jest.requireActual<typeof import('@renderer/tests/helpers/ipcApiMock')>(
      '@renderer/tests/helpers/ipcApiMock',
    ).ipcApiMock,
)

const advisory = (yargVersions: string[], overrides: Partial<NoticeView> = {}): NoticeView =>
  noticeView({
    id: 710,
    kind: 'advisory',
    severity: 'critical',
    title: 'YARG v6 changed the packet format',
    summary: 'Fixed in 0.8.1.',
    yargVersions,
    linkHost: 'photonics.rocks',
    ...overrides,
  })

function UnsavedEdits(): null {
  useUnloadGuard(true)
  return null
}

function renderWith(
  warnings: PacketFormatWarning[],
  notices: NoticeView[] = [],
  { unsaved = false } = {},
) {
  return renderWithProviders(
    <>
      {unsaved && <UnsavedEdits />}
      <PacketFormatBanners />
    </>,
    {
      seed: (set) => {
        set(packetFormatWarningsAtom, warnings)
        set(noticesAtom, { enabled: true, permissionAnswered: true, notices })
      },
    },
  ).store
}

describe('pairedAdvisories', () => {
  const yarg = (datagramVersion?: number): PacketFormatWarning => ({
    source: 'yarg',
    datagramVersion,
  })

  it('pairs advisories listing the rejected datagram version', () => {
    const notices = [advisory(['6']), advisory(['5'], { id: 711 })]

    expect(pairedAdvisories(yarg(6), notices).map((notice) => notice.id)).toEqual([710])
  })

  it('pairs every advisory naming versions when the rejected packets carried none', () => {
    const notices = [advisory(['6']), advisory(['5'], { id: 711 })]

    expect(pairedAdvisories(yarg(), notices).map((notice) => notice.id)).toEqual([710, 711])
  })

  it('leaves out advisories naming no versions, and other kinds', () => {
    const notices = [advisory([]), noticeView({ id: 720, yargVersions: ['6'] })]

    expect(pairedAdvisories(yarg(6), notices)).toEqual([])
  })

  it('pairs nothing with an RB3E warning', () => {
    expect(pairedAdvisories({ source: 'rb3e' }, [advisory(['6'])])).toEqual([])
  })
})

describe('PacketFormatBanners', () => {
  beforeEach(() => {
    resetIpcApiMock()
  })

  it('names the game sending a format this version does not recognise', () => {
    renderWith([{ source: 'yarg' }, { source: 'rb3e' }])

    expect(
      screen.getByText(
        'YARG is sending network data in a format this version of Photonics does not recognise.',
      ),
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        'RB3E is sending network data in a format this version of Photonics does not recognise.',
      ),
    ).toBeInTheDocument()
  })

  it('shows a matching advisory under the warning, with its link', async () => {
    renderWith([{ source: 'yarg', datagramVersion: 6 }], [advisory(['6'])])

    expect(screen.getByText('YARG v6 changed the packet format')).toBeInTheDocument()
    expect(screen.getByText('Fixed in 0.8.1.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Open photonics.rocks' }))
    await waitFor(() => expect(ipcApiMock.openNoticeLink).toHaveBeenCalledWith(710))
  })

  it('checks for updates on the Notifications page and reports it in a toast', async () => {
    jest.mocked(ipcApi.checkForNotices).mockResolvedValue({ outcome: 'failed' })
    const store = renderWith([{ source: 'yarg' }])

    fireEvent.click(screen.getByRole('button', { name: 'Check for Updates' }))

    await waitFor(() => expect(store.get(currentPageAtom)).toBe(Pages.Notifications))

    await waitFor(() =>
      expect(store.get(toastsAtom).map((toast) => toast.message)).toEqual([
        "Couldn't reach photonics.rocks. Showing saved notifications.",
      ]),
    )
  })

  it('checks nothing when the user stays on unsaved DMX Setup edits', async () => {
    const store = renderWith([{ source: 'yarg' }], [], { unsaved: true })
    act(() => store.set(currentPageAtom, Pages.DmxSetup))

    fireEvent.click(screen.getByRole('button', { name: 'Check for Updates' }))
    await act(async () => store.get(confirmRequestAtom)!.resolve(false))

    expect(store.get(currentPageAtom)).toBe(Pages.DmxSetup)
    expect(ipcApiMock.checkForNotices).not.toHaveBeenCalled()
  })

  it('stays dismissed for the session when the warning comes again', () => {
    const store = renderWith([{ source: 'yarg' }])

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss the YARG packet format warning' }))
    act(() => store.set(packetFormatWarningsAtom, [{ source: 'yarg', datagramVersion: 7 }]))

    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})

describe('usePacketFormatWarningsSync', () => {
  it('shows the warnings main announces and clears the banner when main withdraws them', () => {
    let handler: IpcHandler<PacketFormatWarning[]> | undefined
    jest.spyOn(ipcHelpers, 'registerIpcListener').mockImplementation((channel, listener) => {
      if (channel === RENDERER_RECEIVE.PACKET_FORMAT_WARNINGS) handler = listener
      return jest.fn()
    })
    const { store } = renderHookWithProviders(() => usePacketFormatWarningsSync())
    renderWithProviders(<PacketFormatBanners />, { store })

    act(() => handler!([{ source: 'rb3e' }, { source: 'yarg', datagramVersion: 7 }]))
    expect(store.get(packetFormatWarningsAtom)).toEqual([
      { source: 'rb3e' },
      { source: 'yarg', datagramVersion: 7 },
    ])
    expect(screen.getAllByRole('alert')).toHaveLength(2)

    act(() => handler!([]))

    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    jest.restoreAllMocks()
  })

  it('shows a warning main raised before the window opened', async () => {
    jest.mocked(ipcApi.getPacketFormatWarnings).mockResolvedValue([{ source: 'rb3e' }])
    jest.spyOn(ipcHelpers, 'registerIpcListener').mockReturnValue(jest.fn())
    const { store } = renderHookWithProviders(() => usePacketFormatWarningsSync())

    await waitFor(() => expect(store.get(packetFormatWarningsAtom)).toEqual([{ source: 'rb3e' }]))
    jest.restoreAllMocks()
  })

  it('keeps an announcement that lands before the read answers', async () => {
    let answer: (warnings: PacketFormatWarning[]) => void = () => {}
    jest.mocked(ipcApi.getPacketFormatWarnings).mockReturnValue(
      new Promise((resolve) => {
        answer = resolve
      }),
    )
    let handler: IpcHandler<PacketFormatWarning[]> | undefined
    jest.spyOn(ipcHelpers, 'registerIpcListener').mockImplementation((channel, listener) => {
      if (channel === RENDERER_RECEIVE.PACKET_FORMAT_WARNINGS) handler = listener
      return jest.fn()
    })
    const { store } = renderHookWithProviders(() => usePacketFormatWarningsSync())

    act(() => handler!([]))
    await act(async () => answer([{ source: 'yarg' }]))

    expect(store.get(packetFormatWarningsAtom)).toEqual([])
    jest.restoreAllMocks()
  })
})
