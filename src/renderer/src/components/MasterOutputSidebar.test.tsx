/** @jest-environment jsdom */
import { describe, expect, it, jest, beforeEach } from '@jest/globals'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Provider, createStore } from 'jotai'
import MasterOutputSidebar from './MasterOutputSidebar'
import { useMasterOutputSync } from '../hooks/useMasterOutputSync'
import { lightingPrefsAtom } from '../atoms'
import { LIGHT, CONFIG, RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import * as ipcHelpers from '../utils/ipcHelpers'
import {
  installWindowApi,
  type WindowApiAnswers,
  type WindowApiStub,
} from '@renderer/tests/helpers/windowApiStub'
import type { MasterOutputSnapshot } from '../../../photonics-dmx/controllers/MasterOutputState'
import type { ConsoleState } from '../../../shared/ipc/senderTypes'
import { ToastStack } from './Toast'

/**
 * The sidebar renders shared state that WindowShell keeps in step with main, so the two are
 * exercised together here. On their own the buttons would have nothing seeding them.
 */
function Sidebar() {
  useMasterOutputSync()
  return (
    <>
      <MasterOutputSidebar />
      <ToastStack />
    </>
  )
}

const CONSOLE_OPEN: ConsoleState = { active: true, rigId: 'rig' }
const CONSOLE_CLOSED: ConsoleState = { active: false, rigId: null }

const FULL: MasterOutputSnapshot = {
  dimmerPercent: 100,
  blackout: false,
  strobeOutputEnabled: true,
  accessoriesOutputEnabled: true,
}

let answers: WindowApiAnswers
let api: WindowApiStub

/** Main holding `state`, applying each live update to it and saving prefs. */
function mainHolding(state: MasterOutputSnapshot = FULL): void {
  answers[LIGHT.GET_MASTER_OUTPUT] = () => state
  answers[LIGHT.SET_MASTER_OUTPUT] = (request) => ({
    success: true,
    state: { ...state, ...request },
  })
  answers[CONFIG.SAVE_PREFS] = () => ({ success: true })
}

beforeEach(() => {
  jest.clearAllMocks()
  answers = {}
  mainHolding()
  answers[LIGHT.GET_CONSOLE_ACTIVE] = () => CONSOLE_CLOSED
  api = installWindowApi(answers)
})

const callsOn = (channel: string): unknown[] =>
  api.invoke.mock.calls.filter((c) => c[0] === channel).map((c) => c[1])

async function renderSidebar() {
  const store = createStore()
  store.set(lightingPrefsAtom, { masterDimmerPercent: 100, strobeOutputEnabled: true })
  const utils = render(
    <Provider store={store}>
      <Sidebar />
    </Provider>,
  )
  await waitFor(() => expect(api.invoke).toHaveBeenCalledWith(LIGHT.GET_MASTER_OUTPUT, undefined))
  return { ...utils, store }
}

const setsMasterOutput = (): unknown[] => callsOn(LIGHT.SET_MASTER_OUTPUT)
const savedPrefs = (): unknown[] => callsOn(CONFIG.SAVE_PREFS)

describe('MasterOutputSidebar', () => {
  it('seeds itself from main rather than from prefs', async () => {
    mainHolding({
      dimmerPercent: 45,
      blackout: true,
      strobeOutputEnabled: false,
      accessoriesOutputEnabled: true,
    })
    await renderSidebar()

    await waitFor(() => expect(screen.getByText('45%')).toBeTruthy())
    expect(screen.getByText('Blacked Out')).toBeTruthy()
    expect(screen.getByText('Strobes Disabled')).toBeTruthy()
  })

  it('applies a fader move live but only writes prefs when the gesture ends', async () => {
    await renderSidebar()
    const fader = screen.getByLabelText('Master dimmer') as HTMLInputElement

    fireEvent.change(fader, { target: { value: '60' } })

    await waitFor(() => expect(setsMasterOutput()).toContainEqual({ dimmerPercent: 60 }))
    expect(savedPrefs()).toHaveLength(0)

    fireEvent.pointerUp(fader)
    await waitFor(() => expect(savedPrefs()).toContainEqual({ masterDimmerPercent: 60 }))
  })

  it('writes nothing when a key that moves nothing comes up on the fader', async () => {
    await renderSidebar()
    const fader = screen.getByLabelText('Master dimmer') as HTMLInputElement

    fireEvent.keyUp(fader, { key: 'Shift' })
    fireEvent.keyUp(fader, { key: 'Tab' })
    fireEvent.blur(fader)

    expect(savedPrefs()).toHaveLength(0)
  })

  it('toggles blackout live and never persists it', async () => {
    await renderSidebar()

    fireEvent.click(screen.getByText('Blackout (Off)'))

    await waitFor(() => expect(setsMasterOutput()).toContainEqual({ blackout: true }))
    expect(savedPrefs()).toHaveLength(0)
    expect(screen.getByText('Blacked Out')).toBeTruthy()
  })

  it('ignores stale master-output reads when a newer read completes first', async () => {
    const resolvers: Array<(value: MasterOutputSnapshot) => void> = []
    answers[LIGHT.GET_MASTER_OUTPUT] = () =>
      new Promise((resolve) => {
        resolvers.push(resolve)
      })

    let restartHandler: (() => void) | undefined
    const register = jest
      .spyOn(ipcHelpers, 'registerIpcListener')
      .mockImplementation((channel, handler) => {
        if (channel === RENDERER_RECEIVE.CONTROLLERS_RESTARTED) {
          restartHandler = handler as () => void
        }
        return jest.fn()
      })

    const store = createStore()
    store.set(lightingPrefsAtom, { masterDimmerPercent: 100, strobeOutputEnabled: true })
    render(
      <Provider store={store}>
        <Sidebar />
      </Provider>,
    )

    await waitFor(() => expect(resolvers).toHaveLength(1))
    restartHandler?.()
    await waitFor(() => expect(resolvers).toHaveLength(2))

    resolvers[1]!({
      dimmerPercent: 80,
      blackout: false,
      strobeOutputEnabled: true,
      accessoriesOutputEnabled: true,
    })
    await waitFor(() => expect(screen.getByText('80%')).toBeTruthy())

    resolvers[0]!({
      dimmerPercent: 10,
      blackout: false,
      strobeOutputEnabled: true,
      accessoriesOutputEnabled: true,
    })
    await waitFor(() => expect(screen.getByText('80%')).toBeTruthy())
    expect(screen.queryByText('10%')).toBeNull()
    register.mockRestore()
  })

  it('re-fetches master output when controllers restart', async () => {
    const register = jest.spyOn(ipcHelpers, 'registerIpcListener')
    let restartHandler: (() => void) | undefined
    register.mockImplementation((channel, handler) => {
      if (channel === RENDERER_RECEIVE.CONTROLLERS_RESTARTED) {
        restartHandler = handler as () => void
      }
      return jest.fn()
    })

    await renderSidebar()
    expect(callsOn(LIGHT.GET_MASTER_OUTPUT)).toHaveLength(1)

    mainHolding({
      dimmerPercent: 25,
      blackout: true,
      strobeOutputEnabled: false,
      accessoriesOutputEnabled: true,
    })
    restartHandler?.()

    await waitFor(() => expect(callsOn(LIGHT.GET_MASTER_OUTPUT)).toHaveLength(2))
    // The restart restores the dimmer, the blackout flag and the strobe flag together.
    await waitFor(() => expect(screen.getByText('25%')).toBeTruthy())
    expect(screen.getByText('Blacked Out')).toBeTruthy()
    expect(screen.getByText('Strobes Disabled')).toBeTruthy()
    register.mockRestore()
  })

  it('removes the restart listener on unmount', async () => {
    const unsubscribe = jest.fn()
    const register = jest
      .spyOn(ipcHelpers, 'registerIpcListener')
      .mockImplementation((channel) =>
        channel === RENDERER_RECEIVE.CONTROLLERS_RESTARTED ? unsubscribe : jest.fn(),
      )

    const { unmount } = await renderSidebar()

    unmount()

    expect(unsubscribe).toHaveBeenCalled()
    register.mockRestore()
  })

  it('keeps a local interaction that happens while the mount read is still pending', async () => {
    const resolvers: Array<(value: MasterOutputSnapshot) => void> = []
    answers[LIGHT.GET_MASTER_OUTPUT] = () =>
      new Promise((resolve) => {
        resolvers.push(resolve)
      })

    const store = createStore()
    store.set(lightingPrefsAtom, { masterDimmerPercent: 100, strobeOutputEnabled: true })
    render(
      <Provider store={store}>
        <Sidebar />
      </Provider>,
    )
    await waitFor(() => expect(resolvers).toHaveLength(1))

    const fader = screen.getByLabelText('Master dimmer') as HTMLInputElement
    fireEvent.change(fader, { target: { value: '60' } })
    await waitFor(() => expect(screen.getByText('60%')).toBeTruthy())

    // The mount read was in flight before the drag and resolves with a value from before it.
    resolvers[0]!({
      dimmerPercent: 100,
      blackout: false,
      strobeOutputEnabled: true,
      accessoriesOutputEnabled: true,
    })
    await waitFor(() => expect(screen.getByText('60%')).toBeTruthy())
    expect(screen.queryByText('100%')).toBeNull()
  })

  it('ignores an older live response that resolves after a newer one', async () => {
    const setResolvers: Array<() => void> = []
    answers[LIGHT.SET_MASTER_OUTPUT] = (request) =>
      new Promise((resolve) => {
        setResolvers.push(() => resolve({ success: true, state: { ...FULL, ...request } }))
      })

    const store = createStore()
    store.set(lightingPrefsAtom, { masterDimmerPercent: 100, strobeOutputEnabled: true })
    render(
      <Provider store={store}>
        <Sidebar />
      </Provider>,
    )

    const fader = screen.getByLabelText('Master dimmer') as HTMLInputElement
    fireEvent.change(fader, { target: { value: '60' } })
    await waitFor(() => expect(setResolvers).toHaveLength(1))
    fireEvent.change(fader, { target: { value: '70' } })
    await waitFor(() => expect(setResolvers).toHaveLength(2))

    // The newer request (70) settles first, then the older one (60) settles after it.
    setResolvers[1]!()
    await waitFor(() => expect(screen.getByText('70%')).toBeTruthy())

    setResolvers[0]!()
    await waitFor(() => expect(screen.getByText('70%')).toBeTruthy())
    expect(screen.queryByText('60%')).toBeNull()
  })

  it('does not apply a read that resolves after unmount', async () => {
    const resolvers: Array<(value: MasterOutputSnapshot) => void> = []
    answers[LIGHT.GET_MASTER_OUTPUT] = () =>
      new Promise((resolve) => {
        resolvers.push(resolve)
      })

    const store = createStore()
    store.set(lightingPrefsAtom, { masterDimmerPercent: 100, strobeOutputEnabled: true })
    const { unmount } = render(
      <Provider store={store}>
        <Sidebar />
      </Provider>,
    )
    await waitFor(() => expect(resolvers).toHaveLength(1))

    unmount()
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})

    resolvers[0]!({
      dimmerPercent: 42,
      blackout: false,
      strobeOutputEnabled: true,
      accessoriesOutputEnabled: true,
    })
    await Promise.resolve()
    await Promise.resolve()

    expect(errorSpy).not.toHaveBeenCalled()
    errorSpy.mockRestore()
  })

  it('re-reads main when a live update is refused', async () => {
    let failNextSet = false
    answers[LIGHT.SET_MASTER_OUTPUT] = (request) => {
      if (failNextSet) {
        failNextSet = false
        return { success: false, error: 'refused' }
      }
      return { success: true, state: { ...FULL, ...request } }
    }

    const store = createStore()
    store.set(lightingPrefsAtom, { masterDimmerPercent: 100, strobeOutputEnabled: true })
    render(
      <Provider store={store}>
        <Sidebar />
      </Provider>,
    )
    await waitFor(() => expect(api.invoke).toHaveBeenCalledWith(LIGHT.GET_MASTER_OUTPUT, undefined))
    const getCallCount = () => callsOn(LIGHT.GET_MASTER_OUTPUT).length
    const getCallsBefore = getCallCount()

    failNextSet = true
    fireEvent.click(screen.getByText('Blackout (Off)'))

    await waitFor(() => expect(getCallCount()).toBeGreaterThan(getCallsBefore))
  })

  it('says so when the dimmer level it persists is refused, and keeps the live level', async () => {
    answers[CONFIG.SAVE_PREFS] = () => ({ success: false, error: 'disk full' })
    const { store } = await renderSidebar()
    const fader = screen.getByLabelText('Master dimmer') as HTMLInputElement

    fireEvent.change(fader, { target: { value: '30' } })
    fireEvent.pointerUp(fader)

    expect(await screen.findByText('Could not save the master dimmer level.')).toBeTruthy()
    expect(fader.value).toBe('30')
    expect(store.get(lightingPrefsAtom).masterDimmerPercent).toBe(100)
  })

  it('says so when the strobe gate it persists is refused', async () => {
    answers[CONFIG.SAVE_PREFS] = () => Promise.reject(new Error('bridge gone'))
    await renderSidebar()

    fireEvent.click(screen.getByText('Strobes Enabled'))

    expect(await screen.findByText('Could not save the strobe output setting.')).toBeTruthy()
  })

  it('toggles the strobe gate live and persists it', async () => {
    await renderSidebar()

    fireEvent.click(screen.getByText('Strobes Enabled'))

    await waitFor(() => expect(setsMasterOutput()).toContainEqual({ strobeOutputEnabled: false }))
    await waitFor(() => expect(savedPrefs()).toContainEqual({ strobeOutputEnabled: false }))
    expect(screen.getByText('Strobes Disabled')).toBeTruthy()
  })

  it('toggles the accessories gate live and persists it', async () => {
    await renderSidebar()

    fireEvent.click(screen.getByText('Accessories Enabled'))

    await waitFor(() =>
      expect(setsMasterOutput()).toContainEqual({ accessoriesOutputEnabled: false }),
    )
    await waitFor(() => expect(savedPrefs()).toContainEqual({ accessoriesOutputEnabled: false }))
    expect(screen.getByText('Accessories Disabled')).toBeTruthy()
  })

  it('locks the accessories toggle while main holds the DMX Console', async () => {
    answers[LIGHT.GET_CONSOLE_ACTIVE] = () => CONSOLE_OPEN
    await renderSidebar()
    const toggle = screen.getByRole('button', { name: 'Accessories Enabled' })

    await waitFor(() => expect(toggle).toBeDisabled())
    fireEvent.click(toggle)

    expect(setsMasterOutput()).toHaveLength(0)
  })

  it('locks the strobe toggle while main holds the DMX Console, and a click sends nothing', async () => {
    answers[LIGHT.GET_CONSOLE_ACTIVE] = () => CONSOLE_OPEN
    await renderSidebar()
    const toggle = screen.getByRole('button', { name: 'Strobes Enabled' })

    await waitFor(() => expect(toggle).toBeDisabled())
    expect(toggle.title).toBe('The strobe toggle is disabled when the console is enabled.')
    fireEvent.click(toggle)

    expect(setsMasterOutput()).toHaveLength(0)
    expect(savedPrefs()).toHaveLength(0)
    expect(screen.getByText('Strobes Enabled')).toBeTruthy()
  })

  it('unlocks the strobe toggle once the DMX Console closes', async () => {
    let consoleActiveChanged: ((state: ConsoleState) => void) | undefined
    const register = jest
      .spyOn(ipcHelpers, 'registerIpcListener')
      .mockImplementation((channel, handler) => {
        if (channel === RENDERER_RECEIVE.CONSOLE_ACTIVE_CHANGED) {
          consoleActiveChanged = handler as (state: ConsoleState) => void
        }
        return jest.fn()
      })
    await renderSidebar()
    const toggle = screen.getByRole('button', { name: 'Strobes Enabled' })

    act(() => consoleActiveChanged?.(CONSOLE_OPEN))
    expect(toggle).toBeDisabled()
    act(() => consoleActiveChanged?.(CONSOLE_CLOSED))
    expect(toggle).toBeEnabled()

    fireEvent.click(toggle)
    await waitFor(() => expect(setsMasterOutput()).toContainEqual({ strobeOutputEnabled: false }))
    register.mockRestore()
  })

  it('holds the fader with the strobe toggle while main holds the DMX Console', async () => {
    answers[LIGHT.GET_CONSOLE_ACTIVE] = () => CONSOLE_OPEN
    await renderSidebar()
    const fader = screen.getByLabelText('Master dimmer') as HTMLInputElement
    const toggle = screen.getByRole('button', { name: 'Strobes Enabled' })

    await waitFor(() => expect(fader).toBeDisabled())
    expect(toggle).toBeDisabled()
    expect(fader.title).toBe('Global brightness is disabled when the console is enabled.')
    expect(screen.getByRole('button', { name: 'Blackout (Off)' })).toBeEnabled()
  })

  it('frees the fader once main counts the DMX Console inactive, after a close or a failed entry', async () => {
    let consoleActiveChanged: ((state: ConsoleState) => void) | undefined
    const register = jest
      .spyOn(ipcHelpers, 'registerIpcListener')
      .mockImplementation((channel, handler) => {
        if (channel === RENDERER_RECEIVE.CONSOLE_ACTIVE_CHANGED) {
          consoleActiveChanged = handler as (state: ConsoleState) => void
        }
        return jest.fn()
      })
    await renderSidebar()
    const fader = screen.getByLabelText('Master dimmer') as HTMLInputElement

    act(() => consoleActiveChanged?.(CONSOLE_OPEN))
    expect(fader).toBeDisabled()
    act(() => consoleActiveChanged?.(CONSOLE_CLOSED))
    expect(fader).toBeEnabled()

    fireEvent.change(fader, { target: { value: '40' } })
    await waitFor(() => expect(setsMasterOutput()).toContainEqual({ dimmerPercent: 40 }))
    register.mockRestore()
  })

  it('keeps a console change main announces before its first answer arrives', async () => {
    let answerActive!: (state: ConsoleState) => void
    answers[LIGHT.GET_CONSOLE_ACTIVE] = () =>
      new Promise<ConsoleState>((resolve) => {
        answerActive = resolve
      })
    let consoleActiveChanged: ((state: ConsoleState) => void) | undefined
    const register = jest
      .spyOn(ipcHelpers, 'registerIpcListener')
      .mockImplementation((channel, handler) => {
        if (channel === RENDERER_RECEIVE.CONSOLE_ACTIVE_CHANGED) {
          consoleActiveChanged = handler as (state: ConsoleState) => void
        }
        return jest.fn()
      })
    await renderSidebar()
    const toggle = screen.getByRole('button', { name: 'Strobes Enabled' })

    act(() => consoleActiveChanged?.(CONSOLE_OPEN))
    await act(async () => answerActive(CONSOLE_CLOSED))

    expect(toggle).toBeDisabled()
    register.mockRestore()
  })
})
