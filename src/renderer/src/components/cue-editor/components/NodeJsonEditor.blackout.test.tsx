/** @jest-environment jsdom */
import { afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, cleanup, screen, waitFor } from '@testing-library/react'
import { EditorSelection } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { ipcApiMock, resetIpcApiMock } from '@renderer/tests/helpers/ipcApiMock'
import { resetIpcListenerStub } from '@renderer/tests/helpers/ipcListenerStub'
import { masterOutputAtom } from '../../../state/masterOutput'

jest.mock(
  '../../../ipcApi',
  () =>
    jest.requireActual<typeof import('@renderer/tests/helpers/ipcApiMock')>(
      '@renderer/tests/helpers/ipcApiMock',
    ).ipcApiMock,
)
jest.mock(
  '../../../utils/ipcHelpers',
  () =>
    jest.requireActual<typeof import('@renderer/tests/helpers/ipcListenerStub')>(
      '@renderer/tests/helpers/ipcListenerStub',
    ).ipcListenerStub,
)

import * as ipcApi from '../../../ipcApi'
import WindowShell from '../../WindowShell'
import NodeJsonEditor from './NodeJsonEditor'

type Item = { id: string; name: string }

const alpha: Item = { id: 'a', name: 'Alpha' }

// CodeMirror measures text through Range geometry, which jsdom leaves out. An element's empty
// geometry stands in.
beforeAll(() => {
  Range.prototype.getClientRects = () => document.body.getClientRects()
  Range.prototype.getBoundingClientRect = () => document.body.getBoundingClientRect()
})

beforeEach(() => {
  resetIpcApiMock()
  resetIpcListenerStub()
})

afterEach(() => cleanup())

/** The JSON editor and a plain field in a window, with the blackout key left on Escape. */
async function renderInWindow() {
  const { container, store } = renderWithProviders(
    <WindowShell>
      <input aria-label="Cue name" />
      <NodeJsonEditor
        definition={alpha}
        collectionKey="items"
        selectedId="a"
        buildFile={(item: Item) => ({ items: [item] })}
        validate={async () => ({ valid: true })}
        onSave={() => {}}
        onCancel={() => {}}
      />
    </WindowShell>,
  )
  await waitFor(() => expect(ipcApiMock.getPrefs).toHaveBeenCalled())
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
  const editor = container.querySelector<HTMLElement>('.cm-editor')
  const view = editor && EditorView.findFromDOM(editor)
  if (!view) throw new Error('CodeMirror did not mount')
  return { view, store }
}

function pressEscape(target: EventTarget): void {
  const event = new KeyboardEvent('keydown', {
    key: 'Escape',
    code: 'Escape',
    bubbles: true,
    cancelable: true,
  })
  act(() => {
    target.dispatchEvent(event)
  })
}

const askedToBlackOut = () =>
  jest.mocked(ipcApi.setMasterOutput).mock.calls.some(([update]) => update.blackout === true)

describe('Escape in a window holding the JSON editor', () => {
  it('collapses the selection in the editor and leaves the master output alone', async () => {
    const { view, store } = await renderInWindow()
    act(() => {
      view.focus()
      view.dispatch({ selection: EditorSelection.range(2, 9) })
    })

    pressEscape(view.contentDOM)
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)))

    expect(askedToBlackOut()).toBe(false)
    expect(store.get(masterOutputAtom).blackout).toBe(false)
    expect(view.state.selection.main.empty).toBe(true)
  })

  it('blacks out from the editor with nothing selected', async () => {
    const { view, store } = await renderInWindow()
    act(() => {
      view.focus()
      view.dispatch({ selection: EditorSelection.cursor(2) })
    })

    pressEscape(view.contentDOM)

    await waitFor(() => expect(store.get(masterOutputAtom).blackout).toBe(true))
    expect(askedToBlackOut()).toBe(true)
  })

  it('blacks out from a plain field beside the editor', async () => {
    const { store } = await renderInWindow()
    const field = screen.getByRole('textbox', { name: 'Cue name' })
    field.focus()

    pressEscape(field)

    await waitFor(() => expect(store.get(masterOutputAtom).blackout).toBe(true))
    expect(askedToBlackOut()).toBe(true)
  })

  it('blacks out with nothing focused', async () => {
    const { store } = await renderInWindow()

    pressEscape(document.body)

    await waitFor(() => expect(store.get(masterOutputAtom).blackout).toBe(true))
  })
})
