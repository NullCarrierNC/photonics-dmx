/** @jest-environment jsdom */
import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { ipcApiMock, refused, resetIpcApiMock } from '@renderer/tests/helpers/ipcApiMock'
import {
  audioListenerEnabledAtom,
  rb3eListenerEnabledAtom,
  yargListenerEnabledAtom,
} from '../atoms'
import * as ipcApi from '../ipcApi'
import ListenerToggle from './ListenerToggle'
import AudioToggle from './AudioToggle'
import AudioSmoothingSettings from './AudioSmoothingSettings'
import { installWindowApi } from '@renderer/tests/helpers/windowApiStub'
import { ToastStack } from './Toast'

jest.mock(
  '../ipcApi',
  () =>
    jest.requireActual<typeof import('@renderer/tests/helpers/ipcApiMock')>(
      '@renderer/tests/helpers/ipcApiMock',
    ).ipcApiMock,
)

jest.mock('../hooks/useAudioConfigFields', () => ({
  useAudioConfigFields: () => ({
    values: { smoothing: { enabled: true, alpha: 0.7 } },
    isSaving: false,
    save: () => Promise.resolve(),
    set: () => {},
    commit: () => Promise.resolve(),
  }),
}))

beforeEach(() => {
  resetIpcApiMock()
  installWindowApi()
})

const switchNamed = (name: string) => screen.getByRole('switch', { name })

describe('toggle switches', () => {
  it('names the YARG listener switch and reports whether it is on', () => {
    renderWithProviders(<ListenerToggle listener="yarg" />, {
      seed: (set) => set(yargListenerEnabledAtom, true),
    })
    expect(switchNamed('Enable YARG')).toHaveAttribute('aria-checked', 'true')
  })

  it('names the RB3E listener switch and reports whether it is on', () => {
    renderWithProviders(<ListenerToggle listener="rb3" />)
    expect(switchNamed('Enable RB3E')).toHaveAttribute('aria-checked', 'false')
  })

  it('names the audio listener and game mode switches', async () => {
    ipcApiMock.getAudioEnabled.mockResolvedValue(true as never)
    ipcApiMock.getAudioGameMode.mockResolvedValue({ enabled: true } as never)
    renderWithProviders(<AudioToggle />, { seed: (set) => set(audioListenerEnabledAtom, true) })
    expect(switchNamed('Enable Audio')).toHaveAttribute('aria-checked', 'true')
    await waitFor(() => expect(switchNamed('Game mode')).toHaveAttribute('aria-checked', 'true'))
  })

  it('rings the listener switch on keyboard focus only', () => {
    renderWithProviders(<ListenerToggle listener="yarg" />)
    expect(switchNamed('Enable YARG')).toHaveClass(
      'focus-visible:ring-2',
      'focus-visible:ring-blue-500',
    )
    expect(switchNamed('Enable YARG')).not.toHaveClass('focus:ring-2')
  })

  it('turns audio on without touching the other listeners', async () => {
    renderWithProviders(<AudioToggle />)

    fireEvent.click(switchNamed('Enable Audio'))

    await waitFor(() => expect(switchNamed('Enable Audio')).not.toBeDisabled())
    expect(ipcApiMock.setAudioEnabled).toHaveBeenCalledWith(true)
    expect(switchNamed('Enable Audio')).toHaveAttribute('aria-checked', 'true')
    expect(ipcApiMock.disableYarg).not.toHaveBeenCalled()
    expect(ipcApiMock.disableRb3).not.toHaveBeenCalled()
  })

  it.each([
    ['YARG', yargListenerEnabledAtom],
    ['RB3E', rb3eListenerEnabledAtom],
  ] as const)('holds the audio switch while the %s listener runs', (_name, other) => {
    renderWithProviders(<AudioToggle />, { seed: (set) => set(other, true) })

    fireEvent.click(switchNamed('Enable Audio'))

    expect(switchNamed('Enable Audio')).toBeDisabled()
    expect(ipcApiMock.setAudioEnabled).not.toHaveBeenCalled()
  })

  it('says why main refused to start audio', async () => {
    jest
      .mocked(ipcApi.setAudioEnabled)
      .mockResolvedValueOnce(refused('Close the DMX Console before enabling an input.'))
    renderWithProviders(
      <>
        <AudioToggle />
        <ToastStack />
      </>,
    )

    fireEvent.click(switchNamed('Enable Audio'))

    expect(
      await screen.findByText('Audio: Close the DMX Console before enabling an input.'),
    ).toBeInTheDocument()
    expect(switchNamed('Enable Audio')).toHaveAttribute('aria-checked', 'false')
  })

  it.each([
    ['YARG', yargListenerEnabledAtom],
    ['RB3E', rb3eListenerEnabledAtom],
  ] as const)('stops running audio while the %s listener also runs', async (_name, other) => {
    renderWithProviders(<AudioToggle />, {
      seed: (set) => {
        set(audioListenerEnabledAtom, true)
        set(other, true)
      },
    })

    fireEvent.click(switchNamed('Enable Audio'))

    await waitFor(() => expect(ipcApiMock.setAudioEnabled).toHaveBeenCalledWith(false))
    expect(switchNamed('Enable Audio')).toHaveAttribute('aria-checked', 'false')
  })

  it('names the smoothing switch and reports whether it is on', () => {
    renderWithProviders(<AudioSmoothingSettings />)
    expect(switchNamed('Enable Smoothing')).toHaveAttribute('aria-checked', 'true')
  })

  it('rings the smoothing switch on keyboard focus only', () => {
    renderWithProviders(<AudioSmoothingSettings />)
    expect(switchNamed('Enable Smoothing')).toHaveClass(
      'focus-visible:ring-2',
      'focus-visible:ring-blue-500',
    )
    expect(switchNamed('Enable Smoothing')).not.toHaveClass('focus:ring-2')
  })

  it.each([
    ['yarg', 'Enable YARG', 'enableYarg', 'disableYarg'],
    ['rb3', 'Enable RB3E', 'enableRb3', 'disableRb3'],
  ] as const)(
    'turns the %s listener on and off',
    async (listener, name, enableCall, disableCall) => {
      renderWithProviders(<ListenerToggle listener={listener} />)

      fireEvent.click(switchNamed(name))
      expect(ipcApiMock[enableCall]).toHaveBeenCalledTimes(1)
      expect(switchNamed(name)).toHaveAttribute('aria-checked', 'true')
      await waitFor(() => expect(switchNamed(name)).toBeEnabled())

      fireEvent.click(switchNamed(name))
      expect(ipcApiMock[disableCall]).toHaveBeenCalledTimes(1)
      expect(switchNamed(name)).toHaveAttribute('aria-checked', 'false')
    },
  )

  it.each([
    ['yarg', 'Enable YARG', 'enableYarg'],
    ['rb3', 'Enable RB3E', 'enableRb3'],
  ] as const)('holds the %s switch until main answers', async (listener, name, enableCall) => {
    let answer!: () => void
    jest
      .mocked(ipcApiMock[enableCall])
      .mockImplementationOnce(
        () => new Promise((resolve) => (answer = () => resolve({ success: true }))),
      )
    renderWithProviders(<ListenerToggle listener={listener} />)

    fireEvent.click(switchNamed(name))
    expect(switchNamed(name)).toBeDisabled()

    answer()
    await waitFor(() => expect(switchNamed(name)).toBeEnabled())
    expect(switchNamed(name)).toHaveAttribute('aria-checked', 'true')
  })

  it.each([
    ['yarg', 'Enable YARG', 'enableYarg'],
    ['rb3', 'Enable RB3E', 'enableRb3'],
  ] as const)('puts the %s switch back when main refuses', async (listener, name, enableCall) => {
    jest.mocked(ipcApi[enableCall]).mockResolvedValueOnce(refused('shutting down'))
    renderWithProviders(<ListenerToggle listener={listener} />)

    fireEvent.click(switchNamed(name))

    await waitFor(() => expect(switchNamed(name)).toHaveAttribute('aria-checked', 'false'))
  })

  it('turns the switch back on when main refuses the stop', async () => {
    jest.mocked(ipcApi.disableYarg).mockRejectedValueOnce(new Error('channel gone'))
    renderWithProviders(<ListenerToggle listener="yarg" />, {
      seed: (set) => set(yargListenerEnabledAtom, true),
    })

    fireEvent.click(switchNamed('Enable YARG'))

    await waitFor(() => expect(switchNamed('Enable YARG')).toHaveAttribute('aria-checked', 'true'))
  })

  it.each([
    ['yarg', 'Enable YARG', rb3eListenerEnabledAtom],
    ['rb3', 'Enable RB3E', yargListenerEnabledAtom],
    ['yarg', 'Enable YARG', audioListenerEnabledAtom],
    ['rb3', 'Enable RB3E', audioListenerEnabledAtom],
  ] as const)('holds the %s switch while another listener runs', (listener, name, other) => {
    renderWithProviders(<ListenerToggle listener={listener} />, {
      seed: (set) => set(other, true),
    })

    expect(switchNamed(name)).toBeDisabled()
  })

  it.each([
    ['yarg', 'Enable YARG', yargListenerEnabledAtom, rb3eListenerEnabledAtom, 'disableYarg'],
    ['rb3', 'Enable RB3E', rb3eListenerEnabledAtom, yargListenerEnabledAtom, 'disableRb3'],
    ['yarg', 'Enable YARG', yargListenerEnabledAtom, audioListenerEnabledAtom, 'disableYarg'],
    ['rb3', 'Enable RB3E', rb3eListenerEnabledAtom, audioListenerEnabledAtom, 'disableRb3'],
  ] as const)(
    'stops the running %s listener while another listener also runs',
    (listener, name, own, other, disableCall) => {
      renderWithProviders(<ListenerToggle listener={listener} />, {
        seed: (set) => {
          set(own, true)
          set(other, true)
        },
      })

      fireEvent.click(switchNamed(name))

      expect(ipcApiMock[disableCall]).toHaveBeenCalled()
      expect(switchNamed(name)).toHaveAttribute('aria-checked', 'false')
    },
  )
})
