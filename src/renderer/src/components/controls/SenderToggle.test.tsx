/** @jest-environment jsdom */
/**
 * One output sender's on/off row: the preference gate, the switch, and what it sends when clicked.
 */
import { describe, expect, it, jest, beforeEach, afterEach } from '@jest/globals'
import { screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { atom } from 'jotai'
import { lightingPrefsAtom, sendersNotReachingNetworkAtom } from '../../atoms'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { resetIpcApiMock } from '@renderer/tests/helpers/ipcApiMock'
import * as ipcApi from '../../ipcApi'

jest.mock(
  '../../ipcApi',
  () =>
    jest.requireActual<typeof import('@renderer/tests/helpers/ipcApiMock')>(
      '@renderer/tests/helpers/ipcApiMock',
    ).ipcApiMock,
)

jest.mock('../RoutedRigsHint', () => ({
  RoutedRigsHint: () => null,
}))

import SenderToggle from './SenderToggle'

const disableSender = jest.mocked(ipcApi.disableSender)

const runningAtom = atom(false)

function renderToggle(
  opts: {
    running?: boolean
    notReachingNetwork?: string
    statusBar?: boolean
    sacnEnabled?: boolean
    notReady?: boolean
    enable?: () => unknown
  } = {},
) {
  return renderWithProviders(
    <SenderToggle
      senderId="sacn"
      label="sACN Out"
      runningAtom={runningAtom}
      prefsFlag="sacnEnabled"
      notReady={opts.notReady}
      statusBar={opts.statusBar}
      enable={opts.enable ?? (async () => ({ success: true }))}
    />,
    {
      seed: (set) => {
        set(runningAtom, opts.running ?? false)
        if (opts.notReachingNetwork !== undefined) {
          set(sendersNotReachingNetworkAtom, { sacn: opts.notReachingNetwork })
        }
        set(lightingPrefsAtom, {
          dmxOutputConfig: {
            sacnEnabled: opts.sacnEnabled ?? true,
            artNetEnabled: false,
            enttecProEnabled: false,
            openDmxEnabled: false,
          },
        })
      },
    },
  ).store
}

describe('SenderToggle', () => {
  beforeEach(() => {
    resetIpcApiMock()
  })

  afterEach(() => cleanup())

  it('is not offered when the sender is off in preferences', () => {
    renderToggle({ sacnEnabled: false })

    expect(screen.queryByRole('switch', { name: 'sACN Out' })).toBeNull()
  })

  it('sends what the sender needs to start', async () => {
    const enable = jest.fn(async () => ({ success: true }))
    const store = renderToggle({ enable })

    fireEvent.click(screen.getByRole('switch', { name: 'sACN Out' }))

    await waitFor(() => expect(enable).toHaveBeenCalledTimes(1))
    expect(store.get(runningAtom)).toBe(true)
  })

  it('stops the sender when it is already running', async () => {
    renderToggle({ running: true })

    fireEvent.click(screen.getByRole('switch', { name: 'sACN Out' }))

    await waitFor(() => expect(disableSender).toHaveBeenCalledWith({ sender: 'sacn' }))
  })

  it('puts the switch back when the sender refuses to start', async () => {
    const store = renderToggle({
      enable: async () => ({ success: false, error: 'port in use' }),
    })

    fireEvent.click(screen.getByRole('switch', { name: 'sACN Out' }))

    await waitFor(() => expect(store.get(runningAtom)).toBe(false))
  })

  it('holds the switch while its request is in flight', async () => {
    let finish!: (result: unknown) => void
    renderToggle({
      enable: () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    })
    const button = screen.getByRole('switch', { name: 'sACN Out' }) as HTMLButtonElement

    fireEvent.click(button)
    await waitFor(() => expect(button.disabled).toBe(true))
    fireEvent.click(button)
    finish({ success: true })

    await waitFor(() => expect(button.disabled).toBe(false))
    expect(disableSender).not.toHaveBeenCalled()
  })

  it('blocks the switch while the sender is not ready to start', () => {
    renderToggle({ notReady: true })

    expect((screen.getByRole('switch', { name: 'sACN Out' }) as HTMLButtonElement).disabled).toBe(
      true,
    )
  })

  it('stops a running sender that is not ready to start', async () => {
    const store = renderToggle({ running: true, notReady: true })

    fireEvent.click(screen.getByRole('switch', { name: 'sACN Out' }))

    await waitFor(() => expect(disableSender).toHaveBeenCalledWith({ sender: 'sacn' }))
    expect(store.get(runningAtom)).toBe(false)
  })

  it('says why a running sender is not reaching the network', () => {
    renderToggle({ running: true, notReachingNetwork: 'send ENOBUFS 239.255.0.1:5568' })

    const row = screen.getByTitle(/^Not reaching the network: send ENOBUFS 239\.255\.0\.1:5568\./)
    expect(row.contains(screen.getByRole('switch', { name: 'sACN Out' }))).toBe(true)
  })

  it.each([
    ['its row', false],
    ['the status bar', true],
  ])('draws the switch amber in %s, with why, while it is not reaching the network', (_, bar) => {
    renderToggle({
      running: true,
      statusBar: bar,
      notReachingNetwork: 'send ENOBUFS 239.255.0.1:5568',
    })

    const toggle = screen.getByRole('switch', { name: 'sACN Out' })
    expect(toggle).toHaveClass('bg-amber-500')
    expect(screen.getByTitle(/^Not reaching the network: send ENOBUFS/).contains(toggle)).toBe(true)
  })

  it('turns the status bar label amber while the sender is not reaching the network', () => {
    renderToggle({
      running: true,
      statusBar: true,
      notReachingNetwork: 'send ENOBUFS 239.255.0.1:5568',
    })

    expect(screen.getByText('sACN Out')).toHaveClass('text-amber-400')
  })

  it('says nothing about the network once the sender is off', () => {
    renderToggle({ running: false, notReachingNetwork: 'send ENOBUFS 239.255.0.1:5568' })

    expect(screen.queryByTitle(/Not reaching the network/)).toBeNull()
  })

  it('announces itself as a switch and whether it is on', () => {
    renderToggle({ running: true })

    expect(screen.getByRole('switch', { name: 'sACN Out' }).getAttribute('aria-checked')).toBe(
      'true',
    )
  })
})
