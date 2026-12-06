/** @jest-environment jsdom */
/**
 * The shared draft fields: what reaches the caller, and when.
 */
import { describe, expect, it, jest } from '@jest/globals'
import type { ReactNode } from 'react'
import { act, fireEvent, screen } from '@testing-library/react'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import * as ipcApi from '../../ipcApi'

jest.mock(
  '../../ipcApi',
  () =>
    jest.requireActual<typeof import('@renderer/tests/helpers/ipcApiMock')>(
      '@renderer/tests/helpers/ipcApiMock',
    ).ipcApiMock,
)

import { useUnloadGuard } from '../../hooks/useUnloadGuard'
import { DraftNumberField, DraftOptionalNumberField, DraftTextField } from './DraftField'

function field(): HTMLInputElement {
  return screen.getByRole('spinbutton') as HTMLInputElement
}

describe('DraftNumberField', () => {
  it('reports on blur, not per keystroke', () => {
    const onCommit = jest.fn<(value: number) => void>()
    renderWithProviders(<DraftNumberField value={5} onCommit={onCommit} />)

    fireEvent.change(field(), { target: { value: '42' } })
    expect(onCommit).not.toHaveBeenCalled()

    fireEvent.blur(field())
    expect(onCommit).toHaveBeenCalledWith(42)
  })

  it('holds the value inside its range', () => {
    const onCommit = jest.fn<(value: number) => void>()
    renderWithProviders(<DraftNumberField value={5} min={1} max={10} onCommit={onCommit} />)

    fireEvent.change(field(), { target: { value: '99' } })
    fireEvent.blur(field())

    expect(onCommit).toHaveBeenCalledWith(10)
  })

  it('puts the committed value back when the field is cleared', () => {
    const onCommit = jest.fn<(value: number) => void>()
    renderWithProviders(<DraftNumberField value={5} onCommit={onCommit} />)

    fireEvent.change(field(), { target: { value: '' } })
    fireEvent.blur(field())

    expect(onCommit).not.toHaveBeenCalled()
    expect(field()).toHaveValue(5)
  })

  it('rounds to whole numbers by default', () => {
    const onCommit = jest.fn<(value: number) => void>()
    renderWithProviders(<DraftNumberField value={5} onCommit={onCommit} />)

    fireEvent.change(field(), { target: { value: '7.6' } })
    fireEvent.blur(field())

    expect(onCommit).toHaveBeenCalledWith(8)
  })

  it('keeps the decimal places a field asks for', () => {
    const onCommit = jest.fn<(value: number) => void>()
    renderWithProviders(<DraftNumberField value={1} decimals={2} onCommit={onCommit} />)

    fireEvent.change(field(), { target: { value: '0.256' } })
    fireEvent.blur(field())

    expect(onCommit).toHaveBeenCalledWith(0.26)
  })

  it('says nothing when the value comes back the same', () => {
    const onCommit = jest.fn<(value: number) => void>()
    renderWithProviders(<DraftNumberField value={5} onCommit={onCommit} />)

    fireEvent.change(field(), { target: { value: '5' } })
    fireEvent.blur(field())

    expect(onCommit).not.toHaveBeenCalled()
  })

  it('reports an unchanged value typed again where the field asks it to', () => {
    const onCommit = jest.fn<(value: number) => void>()
    renderWithProviders(<DraftNumberField value={5} commitWhenUnchanged onCommit={onCommit} />)

    fireEvent.change(field(), { target: { value: '' } })
    fireEvent.change(field(), { target: { value: '5' } })
    fireEvent.blur(field())

    expect(onCommit).toHaveBeenCalledWith(5)
  })

  it('says nothing when a field that reports unchanged values is only focused and left', () => {
    const onCommit = jest.fn<(value: number) => void>()
    renderWithProviders(<DraftNumberField value={5} commitWhenUnchanged onCommit={onCommit} />)

    field().focus()
    fireEvent.blur(field())

    expect(onCommit).not.toHaveBeenCalled()
  })

  it('reports on Enter', () => {
    const onCommit = jest.fn<(value: number) => void>()
    renderWithProviders(<DraftNumberField value={5} onCommit={onCommit} />)

    field().focus()
    fireEvent.change(field(), { target: { value: '9' } })
    fireEvent.keyDown(field(), { key: 'Enter' })

    expect(onCommit).toHaveBeenCalledWith(9)
  })
})

describe('DraftNumberField invalid styling', () => {
  const classes = { className: 'ok', classNameWhenInvalid: 'bad' }

  it('shows the invalid class while the committed value sits outside the range', () => {
    renderWithProviders(
      <DraftNumberField value={0} min={1} max={512} onCommit={() => {}} {...classes} />,
    )

    expect(field().className).toBe('bad')
  })

  it('clears the invalid class as soon as the typed number is usable, before any commit', () => {
    const onCommit = jest.fn<(value: number) => void>()
    renderWithProviders(
      <DraftNumberField value={0} min={1} max={512} onCommit={onCommit} {...classes} />,
    )

    fireEvent.change(field(), { target: { value: '7' } })

    expect(field().className).toBe('ok')
    expect(onCommit).not.toHaveBeenCalled()
  })

  it('shows the invalid class while the field is emptied', () => {
    renderWithProviders(
      <DraftNumberField value={5} min={1} max={512} onCommit={() => {}} {...classes} />,
    )

    fireEvent.change(field(), { target: { value: '' } })

    expect(field().className).toBe('bad')
  })
})

describe('DraftNumberField refused commits', () => {
  it('puts the committed value back when the commit is refused', () => {
    renderWithProviders(<DraftNumberField value={5} onCommit={() => false} />)

    fireEvent.change(field(), { target: { value: '42' } })
    fireEvent.blur(field())

    expect(field()).toHaveValue(5)
  })

  it('puts the committed value back when a pending commit is refused', async () => {
    let answer!: (accepted: boolean) => void
    const pending = new Promise<boolean>((resolve) => {
      answer = resolve
    })
    renderWithProviders(<DraftNumberField value={5} onCommit={() => pending} />)

    fireEvent.change(field(), { target: { value: '42' } })
    fireEvent.blur(field())
    expect(field()).toHaveValue(42)
    await act(async () => answer(false))

    expect(field()).toHaveValue(5)
  })

  it('keeps the number when the commit is accepted', async () => {
    renderWithProviders(<DraftNumberField value={5} onCommit={() => Promise.resolve(true)} />)

    fireEvent.change(field(), { target: { value: '42' } })
    fireEvent.blur(field())
    await act(async () => {})

    expect(field()).toHaveValue(42)
  })

  it('leaves a newer entry alone when a refusal lands late', async () => {
    let answer!: (accepted: boolean) => void
    const pending = new Promise<boolean>((resolve) => {
      answer = resolve
    })
    renderWithProviders(<DraftNumberField value={5} onCommit={() => pending} />)

    fireEvent.change(field(), { target: { value: '42' } })
    fireEvent.blur(field())
    fireEvent.focus(field())
    fireEvent.change(field(), { target: { value: '7' } })
    await act(async () => answer(false))

    expect(field()).toHaveValue(7)
  })
})

describe('DraftNumberField stored values', () => {
  it('shows the number the commit answers that it stored', async () => {
    renderWithProviders(
      <DraftNumberField value={40} min={0} onCommit={() => Promise.resolve(40)} />,
    )

    fireEvent.change(field(), { target: { value: '0' } })
    fireEvent.blur(field())
    await act(async () => {})

    expect(field()).toHaveValue(40)
  })

  it('leaves a newer entry alone when the stored number lands late', async () => {
    let answer!: (stored: number) => void
    const pending = new Promise<number>((resolve) => {
      answer = resolve
    })
    renderWithProviders(<DraftNumberField value={40} min={0} onCommit={() => pending} />)

    fireEvent.change(field(), { target: { value: '0' } })
    fireEvent.blur(field())
    fireEvent.focus(field())
    fireEvent.change(field(), { target: { value: '7' } })
    await act(async () => answer(40))

    expect(field()).toHaveValue(7)
  })
})

describe('DraftTextField', () => {
  it('puts the committed value back when the commit is refused', async () => {
    renderWithProviders(<DraftTextField value="one" onCommit={() => Promise.resolve(false)} />)
    const input = screen.getByRole('textbox')

    fireEvent.change(input, { target: { value: 'two' } })
    fireEvent.blur(input)
    await act(async () => {})

    expect(input).toHaveValue('one')
  })

  it('reports on blur, not per keystroke', () => {
    const onCommit = jest.fn<(value: string) => void>()
    renderWithProviders(<DraftTextField value="one" onCommit={onCommit} />)
    const input = screen.getByRole('textbox')

    fireEvent.change(input, { target: { value: '10.0.0.1' } })
    expect(onCommit).not.toHaveBeenCalled()

    fireEvent.blur(input)
    expect(onCommit).toHaveBeenCalledWith('10.0.0.1')
  })
})

describe('a draft field focused while its value changes elsewhere', () => {
  it('shows the new text and writes nothing back when left untyped', () => {
    const onCommit = jest.fn<(value: string) => void>()
    const view = renderWithProviders(<DraftTextField value="old" onCommit={onCommit} />)
    const input = screen.getByRole('textbox') as HTMLInputElement

    fireEvent.focus(input)
    view.rerender(<DraftTextField value="new" onCommit={onCommit} />)
    fireEvent.blur(input)

    expect(input.value).toBe('new')
    expect(onCommit).not.toHaveBeenCalled()
  })

  it('shows the new number and writes nothing back when left untyped', () => {
    const onCommit = jest.fn<(value: number) => void>()
    const view = renderWithProviders(<DraftNumberField value={5} onCommit={onCommit} />)

    fireEvent.focus(field())
    view.rerender(<DraftNumberField value={8} onCommit={onCommit} />)
    fireEvent.blur(field())

    expect(field().value).toBe('8')
    expect(onCommit).not.toHaveBeenCalled()
  })

  it('keeps what the user typed over the change', () => {
    const onCommit = jest.fn<(value: string) => void>()
    const view = renderWithProviders(<DraftTextField value="old" onCommit={onCommit} />)
    const input = screen.getByRole('textbox') as HTMLInputElement

    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'typed' } })
    view.rerender(<DraftTextField value="new" onCommit={onCommit} />)
    fireEvent.blur(input)

    expect(onCommit).toHaveBeenCalledWith('typed')
  })
})

describe('a draft field that reports on unmount, removed while it holds typed text', () => {
  it('reports the typed number to the handler it last rendered with', () => {
    const first: number[] = []
    const last: number[] = []
    const view = renderWithProviders(
      <DraftNumberField commitOnUnmount value={5} onCommit={(value) => void first.push(value)} />,
    )

    fireEvent.change(field(), { target: { value: '42' } })
    view.rerender(
      <DraftNumberField commitOnUnmount value={5} onCommit={(value) => void last.push(value)} />,
    )
    view.unmount()

    expect(first).toEqual([])
    expect(last).toEqual([42])
  })

  it('reports the typed text', () => {
    const reported: string[] = []
    const view = renderWithProviders(
      <DraftTextField
        commitOnUnmount
        value="old"
        onCommit={(value) => void reported.push(value)}
      />,
    )

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'new' } })
    view.unmount()

    expect(reported).toEqual(['new'])
  })

  it('reports a number once when it was blurred first', () => {
    const reported: number[] = []
    const view = renderWithProviders(
      <DraftNumberField
        commitOnUnmount
        value={5}
        onCommit={(value) => void reported.push(value)}
      />,
    )

    fireEvent.change(field(), { target: { value: '42' } })
    fireEvent.blur(field())
    view.unmount()

    expect(reported).toEqual([42])
  })

  it('reports nothing when left untyped', () => {
    const reported: number[] = []
    const view = renderWithProviders(
      <DraftNumberField
        commitOnUnmount
        value={5}
        onCommit={(value) => void reported.push(value)}
      />,
    )

    fireEvent.focus(field())
    view.unmount()

    expect(reported).toEqual([])
  })
})

describe('a draft field removed while it holds typed text', () => {
  it('drops the typed number', () => {
    const reported: number[] = []
    const view = renderWithProviders(
      <DraftNumberField value={5} onCommit={(value) => void reported.push(value)} />,
    )

    fireEvent.change(field(), { target: { value: '42' } })
    view.unmount()

    expect(reported).toEqual([])
  })
})

/** A page with no committed edits that guards its unsaved changes. */
function GuardedPage({ children }: { children: ReactNode }) {
  useUnloadGuard(false)
  return <>{children}</>
}

/** Whether closing the window now would bring up the Leave or Stay prompt. */
function unloadIsRefused(): boolean {
  const event = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(event)
  return event.defaultPrevented
}

describe('a draft field on a page that guards unsaved changes', () => {
  it('counts a typed number as unsaved until it is committed', () => {
    const view = renderWithProviders(
      <GuardedPage>
        <DraftNumberField value={5} onCommit={() => {}} />
      </GuardedPage>,
    )
    expect(unloadIsRefused()).toBe(false)

    fireEvent.change(field(), { target: { value: '9' } })
    expect(unloadIsRefused()).toBe(true)
    expect(jest.mocked(ipcApi.reportUnsavedChanges)).toHaveBeenLastCalledWith(true)

    fireEvent.blur(field())
    expect(unloadIsRefused()).toBe(false)
    view.unmount()
  })

  it('counts typed text as unsaved until it is committed', () => {
    const view = renderWithProviders(
      <GuardedPage>
        <DraftTextField value="old" onCommit={() => {}} />
      </GuardedPage>,
    )
    const input = screen.getByRole('textbox')

    fireEvent.change(input, { target: { value: 'new' } })
    expect(unloadIsRefused()).toBe(true)

    fireEvent.blur(input)
    expect(unloadIsRefused()).toBe(false)
    view.unmount()
  })

  it('does not count a typed number that commits to the value already held', () => {
    const view = renderWithProviders(
      <GuardedPage>
        <DraftNumberField value={5} onCommit={() => {}} />
      </GuardedPage>,
    )

    fireEvent.change(field(), { target: { value: '05' } })

    expect(unloadIsRefused()).toBe(false)
    view.unmount()
  })

  it('counts an emptied optional number as unsaved until it is committed as off', () => {
    const onCommit = jest.fn<(value: number | undefined) => void>()
    const view = renderWithProviders(
      <GuardedPage>
        <DraftOptionalNumberField value={50} onCommit={onCommit} />
      </GuardedPage>,
    )

    fireEvent.change(field(), { target: { value: '' } })
    expect(unloadIsRefused()).toBe(true)

    fireEvent.blur(field())
    expect(onCommit).toHaveBeenCalledWith(undefined)
    expect(unloadIsRefused()).toBe(false)
    view.unmount()
  })

  it('does not count emptying an optional number that is already off', () => {
    const view = renderWithProviders(
      <GuardedPage>
        <DraftOptionalNumberField value={undefined} onCommit={() => {}} />
      </GuardedPage>,
    )

    fireEvent.change(field(), { target: { value: '7' } })
    fireEvent.change(field(), { target: { value: '' } })

    expect(unloadIsRefused()).toBe(false)
    view.unmount()
  })
})
