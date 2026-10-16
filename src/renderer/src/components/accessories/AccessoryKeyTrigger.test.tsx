/** @jest-environment jsdom */
import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { cleanup, fireEvent, screen } from '@testing-library/react'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { lightingPrefsAtom } from '../../atoms'
import { AccessoryKeyTrigger } from './AccessoryKeyTrigger'

type Trigger = Parameters<typeof AccessoryKeyTrigger>[0]['trigger']

const F9: Trigger = {
  type: 'key',
  binding: { code: 'F9', ctrl: false, alt: false, shift: false, meta: false },
  mode: 'one-shot',
  scope: 'system-wide',
}

function renderTrigger(trigger: Trigger = F9, blackoutKey: 'escape' | 'backquote' = 'escape') {
  const onChange = jest.fn((_trigger: Trigger) => {})
  renderWithProviders(<AccessoryKeyTrigger trigger={trigger} onChange={onChange} />, {
    seed: (set) =>
      set(lightingPrefsAtom, {
        blackoutShortcutKey: blackoutKey,
        blackoutShortcutScope: 'focused',
      }),
  })
  const recorder = screen.getByRole('button', { name: 'F9' })
  fireEvent.click(recorder)
  return { onChange, recorder }
}

afterEach(() => {
  cleanup()
})

describe('AccessoryKeyTrigger', () => {
  it('records a chord and keeps the system-wide scope', () => {
    const { onChange, recorder } = renderTrigger()

    fireEvent.keyDown(recorder, { code: 'ControlLeft', ctrlKey: true })
    fireEvent.keyDown(recorder, { code: 'KeyS', ctrlKey: true })

    expect(onChange).toHaveBeenCalledWith({
      ...F9,
      binding: { code: 'KeyS', ctrl: true, alt: false, shift: false, meta: false },
    })
  })

  it('moves a bare letter to the focused scope', () => {
    const { onChange, recorder } = renderTrigger()

    fireEvent.keyDown(recorder, { code: 'KeyS' })

    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ scope: 'focused' }))
  })

  it('moves a chord the OS hook cannot name to the focused scope', () => {
    const { onChange, recorder } = renderTrigger()

    fireEvent.keyDown(recorder, { code: 'IntlBackslash', ctrlKey: true })

    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ scope: 'focused' }))
  })

  it('says a chord on a key the OS hook cannot name stays in focus', () => {
    renderWithProviders(
      <AccessoryKeyTrigger
        trigger={{
          ...F9,
          binding: { code: 'Pause', ctrl: true, alt: false, shift: false, meta: false },
          scope: 'focused',
        }}
        onChange={() => {}}
      />,
    )

    expect(screen.getByRole('option', { name: 'System wide' })).toBeDisabled()
    expect(screen.getByText(/System wide cannot take Ctrl\+Pause/)).toBeInTheDocument()
  })

  it('stops recording on Escape and keeps the key it had', () => {
    const { onChange, recorder } = renderTrigger()

    fireEvent.keyDown(recorder, { code: 'Escape' })

    expect(onChange).not.toHaveBeenCalled()
    expect(recorder).toHaveTextContent('F9')
  })

  it('refuses the blackout backtick', () => {
    const { onChange, recorder } = renderTrigger(F9, 'backquote')

    fireEvent.keyDown(recorder, { code: 'Backquote' })

    expect(onChange).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent('The backtick is the blackout key.')
  })

  it.each([
    ['Shift+Backquote', { code: 'Backquote', key: '~', shiftKey: true }],
    ['the ISO backtick key', { code: 'IntlBackslash', key: '`' }],
    ['Shift on the ISO backtick key', { code: 'IntlBackslash', key: '~', shiftKey: true }],
    ['a key that prints a backtick', { code: 'Quote', key: '`' }],
  ])('refuses %s while the backtick is the blackout key', (_name, press) => {
    const { onChange, recorder } = renderTrigger(F9, 'backquote')

    fireEvent.keyDown(recorder, press)

    expect(onChange).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent('The backtick is the blackout key.')
  })

  it('takes a chord on the backtick while it is the blackout key', () => {
    const { onChange, recorder } = renderTrigger(F9, 'backquote')

    fireEvent.keyDown(recorder, { code: 'Backquote', key: '`', ctrlKey: true })

    expect(onChange).toHaveBeenCalled()
  })

  it('takes the backtick while blackout is on Escape', () => {
    const { onChange, recorder } = renderTrigger()

    fireEvent.keyDown(recorder, { code: 'Backquote', key: '`' })

    expect(onChange).toHaveBeenCalled()
  })

  it('offers no held mode system wide and warns that the key is taken', () => {
    renderTrigger()

    const held = screen.getByRole('option', { name: 'While held' })
    expect(held).toBeDisabled()
    expect(screen.getByText(/takes F9 away from every other application/)).toBeInTheDocument()
  })
})
