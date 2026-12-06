/** @jest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, cleanup, fireEvent } from '@testing-library/react'
import { renderHookWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { resetIpcApiMock } from '@renderer/tests/helpers/ipcApiMock'
import * as ipcApi from '../ipcApi'
import { accessoriesAtom } from '../state/accessories'
import { fixedAccessory, smokeMachine } from '../../../photonics-dmx/tests/helpers/accessories'
import type { AccessoryKeyBinding } from '../../../photonics-dmx/types/accessories'
import { useAccessoryKeyTriggers } from './useAccessoryKeyTriggers'

jest.mock(
  '../ipcApi',
  () =>
    jest.requireActual<typeof import('@renderer/tests/helpers/ipcApiMock')>(
      '@renderer/tests/helpers/ipcApiMock',
    ).ipcApiMock,
)

const sendEdge = jest.mocked(ipcApi.sendAccessoryKeyEdge)

const key = (code: string, mods: Partial<AccessoryKeyBinding> = {}): AccessoryKeyBinding => ({
  code,
  ctrl: false,
  alt: false,
  shift: false,
  meta: false,
  ...mods,
})

function mount(binding: AccessoryKeyBinding, enabled = true) {
  return renderHookWithProviders(() => useAccessoryKeyTriggers(), {
    seed: (set) =>
      set(accessoriesAtom, [
        smokeMachine({
          enabled,
          triggers: [
            { type: 'fog' },
            { type: 'key', binding, mode: 'while-held', scope: 'focused' },
          ],
        }),
      ]),
  })
}

beforeEach(() => {
  resetIpcApiMock()
})

afterEach(() => {
  cleanup()
  document.body.innerHTML = ''
})

describe('useAccessoryKeyTriggers', () => {
  it('sends the press and the release of a bound key', () => {
    mount(key('KeyS'))

    fireEvent.keyDown(document.body, { code: 'KeyS' })
    fireEvent.keyUp(document.body, { code: 'KeyS' })

    expect(sendEdge.mock.calls).toEqual([
      ['smoke-1', 1, key('KeyS'), 'down'],
      ['smoke-1', 1, key('KeyS'), 'up'],
    ])
  })

  it('matches a chord only with exactly its modifiers', () => {
    mount(key('KeyS', { ctrl: true }))

    fireEvent.keyDown(document.body, { code: 'KeyS' })
    fireEvent.keyDown(document.body, { code: 'KeyS', ctrlKey: true, shiftKey: true })
    expect(sendEdge).not.toHaveBeenCalled()
    fireEvent.keyDown(document.body, { code: 'KeyS', ctrlKey: true })

    expect(sendEdge).toHaveBeenCalledWith('smoke-1', 1, key('KeyS', { ctrl: true }), 'down')
  })

  it('ignores the repeats of a held key', () => {
    mount(key('F9'))

    fireEvent.keyDown(document.body, { code: 'F9' })
    fireEvent.keyDown(document.body, { code: 'F9', repeat: true })

    expect(sendEdge).toHaveBeenCalledTimes(1)
  })

  it('leaves a typed key to a text field but not a function key', () => {
    const field = document.body.appendChild(document.createElement('input'))
    mount(key('KeyS'))
    fireEvent.keyDown(field, { code: 'KeyS' })
    expect(sendEdge).not.toHaveBeenCalled()

    cleanup()
    mount(key('F9'))
    fireEvent.keyDown(field, { code: 'F9' })
    expect(sendEdge).toHaveBeenCalledTimes(1)
  })

  it('fires nothing while a key is being recorded', () => {
    const recorder = document.body.appendChild(document.createElement('button'))
    recorder.setAttribute('data-key-recorder', '')
    mount(key('F9'))

    fireEvent.keyDown(recorder, { code: 'F9' })

    expect(sendEdge).not.toHaveBeenCalled()
  })

  it('lets go of a held key when the window loses focus', () => {
    mount(key('F9'))
    fireEvent.keyDown(document.body, { code: 'F9' })

    act(() => {
      window.dispatchEvent(new Event('blur'))
    })

    expect(sendEdge).toHaveBeenLastCalledWith('smoke-1', 1, key('F9'), 'up')
  })

  it('keeps a held key held while another accessory changes', () => {
    const smoke = smokeMachine({
      triggers: [{ type: 'key', binding: key('KeyS'), mode: 'while-held', scope: 'focused' }],
    })
    const fan = fixedAccessory()
    const { store } = renderHookWithProviders(() => useAccessoryKeyTriggers(), {
      seed: (set) => set(accessoriesAtom, [smoke, fan]),
    })
    fireEvent.keyDown(document.body, { code: 'KeyS' })

    act(() =>
      store.set(accessoriesAtom, [smoke, { ...fan, channels: [{ channel: 101, value: 80 }] }]),
    )
    expect(sendEdge.mock.calls).toEqual([['smoke-1', 0, key('KeyS'), 'down']])

    fireEvent.keyUp(document.body, { code: 'KeyS' })
    expect(sendEdge.mock.calls).toEqual([
      ['smoke-1', 0, key('KeyS'), 'down'],
      ['smoke-1', 0, key('KeyS'), 'up'],
    ])
  })

  it('fires a trigger on its new key after a rebind', () => {
    const heldOn = (code: string) =>
      ({ type: 'key', binding: key(code), mode: 'while-held', scope: 'focused' }) as const
    const smoke = smokeMachine({ triggers: [heldOn('KeyS')] })
    const { store } = renderHookWithProviders(() => useAccessoryKeyTriggers(), {
      seed: (set) => set(accessoriesAtom, [smoke]),
    })

    act(() => store.set(accessoriesAtom, [{ ...smoke, triggers: [heldOn('KeyD')] }]))
    fireEvent.keyDown(document.body, { code: 'KeyS' })
    fireEvent.keyDown(document.body, { code: 'KeyD' })

    expect(sendEdge.mock.calls).toEqual([['smoke-1', 0, key('KeyD'), 'down']])
  })

  it('lets go of a held key on unmount', () => {
    const { unmount } = mount(key('F9'))
    fireEvent.keyDown(document.body, { code: 'F9' })

    unmount()

    expect(sendEdge).toHaveBeenLastCalledWith('smoke-1', 1, key('F9'), 'up')
  })

  it('binds nothing for a disabled accessory', () => {
    mount(key('F9'), false)

    fireEvent.keyDown(document.body, { code: 'F9' })

    expect(sendEdge).not.toHaveBeenCalled()
  })
})
