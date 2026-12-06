/** @jest-environment jsdom */
import { describe, expect, it, jest, beforeEach, afterEach } from '@jest/globals'
import { useState } from 'react'
import { act, render, screen, waitFor } from '@testing-library/react'
import { Provider, createStore } from 'jotai'
import { EditorSelection, EditorState, StateEffect, type Extension } from '@codemirror/state'
import { EditorView, keymap, showTooltip, type Tooltip } from '@codemirror/view'
import { defaultKeymap } from '@codemirror/commands'
import { jsonParseLinter } from '@codemirror/lang-json'
import { forceLinting, linter, lintGutter } from '@codemirror/lint'
import { useBlackoutShortcut } from './useBlackoutShortcut'
import Modal, { type ModalProps } from '../components/Modal'
import { masterOutputAtom } from '../state/masterOutput'
import { claimEscape, resetEscapeClaims } from '../utils/escClaims'
import { CONFIG, LIGHT, RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import * as ipcHelpers from '../utils/ipcHelpers'
import type { BlackoutShortcutBinding, BlackoutShortcutKey } from '../../../shared/blackoutShortcut'
import { installWindowApi, type WindowApiStub } from '@renderer/tests/helpers/windowApiStub'
import { DEFAULT_PREFERENCES } from '../../../services/configuration/configurationDefaults'
import type { MasterOutputSnapshot } from '../../../photonics-dmx/controllers/MasterOutputState'

const FULL: MasterOutputSnapshot = {
  dimmerPercent: 100,
  blackout: false,
  strobeOutputEnabled: true,
  accessoriesOutputEnabled: true,
}

let api: WindowApiStub

/** A bridge whose stored preferences hold `binding`. */
function installBinding(binding: Partial<BlackoutShortcutBinding>): void {
  api = installWindowApi({
    [CONFIG.GET_PREFS]: () => ({
      ...DEFAULT_PREFERENCES,
      ...(binding.key && { blackoutShortcutKey: binding.key }),
      ...(binding.scope && { blackoutShortcutScope: binding.scope }),
    }),
    [LIGHT.GET_MASTER_OUTPUT]: () => FULL,
    [LIGHT.SET_MASTER_OUTPUT]: (request) => ({ success: true, state: { ...FULL, ...request } }),
  })
}

beforeEach(() => {
  jest.clearAllMocks()
  resetEscapeClaims()
  installBinding({ key: 'escape', scope: 'focused' })
})

afterEach(() => {
  document.body.innerHTML = ''
})

const Harness = () => {
  useBlackoutShortcut()
  return null
}

/** Renders the binding and waits for it to have read its preferences. */
async function mount(binding: Partial<BlackoutShortcutBinding> = {}) {
  installBinding({ key: 'escape', scope: 'focused', ...binding })
  const store = createStore()
  const utils = render(
    <Provider store={store}>
      <Harness />
    </Provider>,
  )
  await waitFor(() => expect(api.invoke).toHaveBeenCalledWith(CONFIG.GET_PREFS, undefined))
  // A macrotask turn settles the whole promise chain the read sets the binding from.
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
  return { ...utils, store }
}

/** The DOM event each key produces on a US layout, so tests press what a user presses. */
const PRESS: Record<BlackoutShortcutKey, KeyboardEventInit> = {
  escape: { key: 'Escape', code: 'Escape' },
  backquote: { key: '`', code: 'Backquote' },
}

function press(
  key: BlackoutShortcutKey,
  target: EventTarget = document.body,
  init: KeyboardEventInit = {},
) {
  const event = new KeyboardEvent('keydown', {
    bubbles: true,
    cancelable: true,
    ...PRESS[key],
    ...init,
  })
  target.dispatchEvent(event)
  return event
}

/** Stands in for every bubble-phase consumer: React Flow, dnd-kit, the modal panel. */
function watchBubblePhase(): jest.Mock {
  const seen = jest.fn()
  document.addEventListener('keydown', seen as (event: Event) => void)
  return seen
}

function Dialog({ children, ...props }: Partial<ModalProps>) {
  const [open, setOpen] = useState(true)
  if (!open) return null
  return (
    <Modal onClose={() => setOpen(false)} panelClassName="" {...props}>
      {children ?? <input aria-label="Name" />}
    </Modal>
  )
}

/** A button that takes itself off the page when clicked, as a toast's Dismiss button does. */
function RemovesItself() {
  const [shown, setShown] = useState(true)
  return shown ? (
    <button type="button" onClick={() => setShown(false)}>
      Remove row
    </button>
  ) : null
}

/** Opens a dialog that takes focus as it opens and unmounts when it closes. */
function openDialog(props: Partial<ModalProps> = {}): HTMLElement {
  render(<Dialog {...props} />)
  return screen.getByRole('dialog')
}

function focusedElement<T extends HTMLElement>(el: T): T {
  document.body.appendChild(el)
  el.focus()
  return el
}

const views: EditorView[] = []

afterEach(() => {
  views.splice(0).forEach((view) => view.destroy())
})

/** A focused CodeMirror editor that can hold several selection ranges. */
function mountEditor(
  doc = '{ "id": "a", "name": "Alpha" }',
  extensions: Extension = [],
): EditorView {
  const parent = focusedElement(document.createElement('div'))
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc,
      extensions: [EditorState.allowMultipleSelections.of(true), extensions],
    }),
  })
  views.push(view)
  view.focus()
  return view
}

/** The key bindings and linting the JSON editor loads. */
const JSON_EDITOR_LINTING: Extension = [
  keymap.of(defaultKeymap),
  lintGutter(),
  linter(jsonParseLinter()),
]

/**
 * jsdom has no `Range.getClientRects`. This gives every text range one empty box, so CodeMirror
 * can place a tooltip at a document position.
 */
function measureTextRanges(): void {
  const rect = document.body.getBoundingClientRect()
  const rects: DOMRectList = Object.assign([rect], {
    item: (index: number) => [rect][index] ?? null,
  })
  Object.defineProperty(Range.prototype, 'getClientRects', {
    configurable: true,
    value: () => rects,
  })
}

afterEach(() => {
  Reflect.deleteProperty(Range.prototype, 'getClientRects')
})

function tooltipShowing(view: EditorView): boolean {
  return view.state.facet(showTooltip).some((tooltip) => tooltip !== null)
}

const TOOLTIP: Tooltip = {
  pos: 0,
  create: () => ({ dom: document.createElement('div') }),
}

describe('useBlackoutShortcut', () => {
  describe('with Escape bound', () => {
    it('toggles blackout', async () => {
      const { store } = await mount()

      press('escape')

      await waitFor(() => expect(store.get(masterOutputAtom).blackout).toBe(true))
    })

    it('keeps the press away from everything downstream', async () => {
      const seen = watchBubblePhase()
      await mount()

      const event = press('escape')

      expect(seen).not.toHaveBeenCalled()
      expect(event.defaultPrevented).toBe(true)
    })

    it('leaves Escape pressed inside a dialog to the dialog, which closes', async () => {
      const { store } = await mount()
      const dialog = openDialog()

      act(() => {
        press('escape', dialog)
      })
      await Promise.resolve()

      expect(store.get(masterOutputAtom).blackout).toBe(false)
      expect(screen.queryByRole('dialog')).toBeNull()
    })

    it('closes a dialog on Escape pressed after its focused control is removed', async () => {
      const { store } = await mount()
      render(
        <Dialog>
          <RemovesItself />
        </Dialog>,
      )
      const button = screen.getByRole('button', { name: 'Remove row' })
      button.focus()
      act(() => {
        button.click()
      })
      await act(async () => {
        await Promise.resolve()
      })

      act(() => {
        press('escape', document.activeElement ?? document.body)
      })
      await Promise.resolve()

      expect(store.get(masterOutputAtom).blackout).toBe(false)
      expect(screen.queryByRole('dialog')).toBeNull()
    })

    it('blacks out on Escape pressed with focus outside an open dialog', async () => {
      const { store } = await mount()
      openDialog()

      press('escape', document.body)

      await waitFor(() => expect(store.get(masterOutputAtom).blackout).toBe(true))
      expect(screen.getByRole('dialog')).toBeInTheDocument()
    })

    it('blacks out on Escape inside a dialog that drives output, which stays open', async () => {
      const { store } = await mount()
      const dialog = openDialog({ drivesOutput: true })

      press('escape', dialog)

      await waitFor(() => expect(store.get(masterOutputAtom).blackout).toBe(true))
      expect(screen.getByRole('dialog')).toBeInTheDocument()
    })

    it('blacks out on Escape inside a dialog that is not dismissible, which stays open', async () => {
      const { store } = await mount()
      const dialog = openDialog({ dismissible: false })

      press('escape', dialog)

      await waitFor(() => expect(store.get(masterOutputAtom).blackout).toBe(true))
      expect(screen.getByRole('dialog')).toBeInTheDocument()
    })

    it('leaves Escape to a drag that has claimed it', async () => {
      const { store } = await mount()
      const release = claimEscape()

      press('escape')
      await Promise.resolve()
      expect(store.get(masterOutputAtom).blackout).toBe(false)

      release()
      press('escape')
      await waitFor(() => expect(store.get(masterOutputAtom).blackout).toBe(true))
    })

    it('fires with the focus in a text input', async () => {
      const { store } = await mount()
      const input = focusedElement(document.createElement('input'))

      press('escape', input)

      await waitFor(() => expect(store.get(masterOutputAtom).blackout).toBe(true))
    })

    describe('with the focus in a CodeMirror editor', () => {
      it('blacks out when the editor has nothing for Escape to close', async () => {
        const { store } = await mount()
        const view = mountEditor()

        press('escape', view.contentDOM)

        await waitFor(() => expect(store.get(masterOutputAtom).blackout).toBe(true))
      })

      it.each([
        ['a selection', { selection: EditorSelection.range(2, 9) }],
        [
          'two cursors',
          {
            selection: EditorSelection.create([
              EditorSelection.cursor(1),
              EditorSelection.cursor(5),
            ]),
          },
        ],
      ])('leaves Escape to the editor while it has %s', async (_label, spec) => {
        const seen = watchBubblePhase()
        const { store } = await mount()
        const view = mountEditor()
        view.dispatch(spec)

        press('escape', view.contentDOM)
        await Promise.resolve()

        expect(store.get(masterOutputAtom).blackout).toBe(false)
        expect(seen).toHaveBeenCalled()
      })

      it('blacks out with a tooltip showing and nothing selected', async () => {
        const { store } = await mount()
        const view = mountEditor()
        view.dispatch({ effects: StateEffect.appendConfig.of(showTooltip.of(TOOLTIP)) })
        expect(tooltipShowing(view)).toBe(true)

        press('escape', view.contentDOM)

        await waitFor(() => expect(store.get(masterOutputAtom).blackout).toBe(true))
      })

      it('blacks out with the pointer resting on a lint gutter marker', async () => {
        measureTextRanges()
        const { store } = await mount()
        const view = mountEditor('{ "id": "a", }', JSON_EDITOR_LINTING)
        forceLinting(view)
        const marker = await waitFor(() => {
          const found = view.dom.querySelector('.cm-lint-marker')
          if (!found) throw new Error('the linter has not marked the gutter')
          return found
        })

        expect(tooltipShowing(view)).toBe(false)

        marker.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
        await waitFor(() => expect(tooltipShowing(view)).toBe(true))

        press('escape', view.contentDOM)

        await waitFor(() => expect(store.get(masterOutputAtom).blackout).toBe(true))
      })
    })

    it('ignores a chord, which belongs to somebody else', async () => {
      const { store } = await mount()

      press('escape', document.body, { metaKey: true })
      await Promise.resolve()

      expect(store.get(masterOutputAtom).blackout).toBe(false)
    })
  })

  describe('with the backquote bound', () => {
    it('toggles blackout', async () => {
      const { store } = await mount({ key: 'backquote' })

      press('backquote')

      await waitFor(() => expect(store.get(masterOutputAtom).blackout).toBe(true))
    })

    it('does not answer to Escape any more', async () => {
      const { store } = await mount({ key: 'backquote' })

      press('escape')
      await Promise.resolve()

      expect(store.get(masterOutputAtom).blackout).toBe(false)
    })

    it.each([
      ['a text input', () => document.createElement('input')],
      ['a textarea', () => document.createElement('textarea')],
      ['a select', () => document.createElement('select')],
    ])('stands aside in %s, so the character still arrives', async (_label, create) => {
      const seen = watchBubblePhase()
      const { store } = await mount({ key: 'backquote' })
      const field = focusedElement(create())

      press('backquote', field)
      await Promise.resolve()

      expect(store.get(masterOutputAtom).blackout).toBe(false)
      expect(seen).toHaveBeenCalled()
    })

    it('stands aside inside the JSON editor, including on a nested child', async () => {
      const { store } = await mount({ key: 'backquote' })
      // CodeMirror puts contenteditable on .cm-content and dispatches from the line inside it.
      const editor = focusedElement(document.createElement('div'))
      editor.className = 'cm-content'
      editor.setAttribute('contenteditable', 'true')
      const line = document.createElement('span')
      editor.appendChild(line)

      press('backquote', line)
      await Promise.resolve()

      expect(store.get(masterOutputAtom).blackout).toBe(false)
    })

    it('fires over an element that is explicitly not editable', async () => {
      const { store } = await mount({ key: 'backquote' })
      const widget = focusedElement(document.createElement('div'))
      widget.setAttribute('contenteditable', 'false')

      press('backquote', widget)

      await waitFor(() => expect(store.get(masterOutputAtom).blackout).toBe(true))
    })

    it('fires with a dialog open, which has no use for this key', async () => {
      const { store } = await mount({ key: 'backquote' })
      openDialog()

      press('backquote')

      await waitFor(() => expect(store.get(masterOutputAtom).blackout).toBe(true))
    })

    it('fires mid-drag, when the rig most needs killing', async () => {
      const { store } = await mount({ key: 'backquote' })
      // Escape stays with the drag so it can still cancel. This key was never the drag's.
      claimEscape()

      press('backquote')

      await waitFor(() => expect(store.get(masterOutputAtom).blackout).toBe(true))
    })

    it('fires on shift, which is a tilde on the same physical key', async () => {
      const { store } = await mount({ key: 'backquote' })

      press('backquote', document.body, { key: '~', shiftKey: true })

      await waitFor(() => expect(store.get(masterOutputAtom).blackout).toBe(true))
    })

    it.each([
      ['cmd, which cycles windows on macOS', { metaKey: true }],
      ['ctrl, a terminal-toggle habit', { ctrlKey: true }],
      ['AltGr, which composes characters', { ctrlKey: true, altKey: true }],
      ['a repeat, which would strobe the rig', { repeat: true }],
    ])('ignores %s', async (_label, init) => {
      const { store } = await mount({ key: 'backquote' })

      press('backquote', document.body, init)
      await Promise.resolve()

      expect(store.get(masterOutputAtom).blackout).toBe(false)
    })
  })

  it('binds nothing when the preference is disabled', async () => {
    const seen = watchBubblePhase()
    const { store } = await mount({ scope: 'disabled' })

    press('escape')
    await Promise.resolve()

    expect(store.get(masterOutputAtom).blackout).toBe(false)
    expect(seen).toHaveBeenCalled()
  })

  it('binds for system-wide too, since the OS hook is dropped whenever this window has focus', async () => {
    const { store } = await mount({ scope: 'system-wide' })

    press('escape')

    await waitFor(() => expect(store.get(masterOutputAtom).blackout).toBe(true))
  })

  it('rebinds when the preference changes under it', async () => {
    const handlers = new Map<string, (payload: never) => void>()
    const spy = jest
      .spyOn(ipcHelpers, 'registerIpcListener')
      .mockImplementation((channel, handler) => {
        handlers.set(channel, handler as (payload: never) => void)
        return jest.fn()
      })
    const { store } = await mount()
    await waitFor(() => expect(handlers.has(RENDERER_RECEIVE.BLACKOUT_SHORTCUT_CHANGED)).toBe(true))

    // Inside act, so the listener has actually been rebound before the presses below.
    act(() => {
      handlers.get(RENDERER_RECEIVE.BLACKOUT_SHORTCUT_CHANGED)!({
        key: 'backquote',
        scope: 'focused',
      } as never)
    })

    press('escape')
    await Promise.resolve()
    expect(store.get(masterOutputAtom).blackout).toBe(false)

    press('backquote')
    await waitFor(() => expect(store.get(masterOutputAtom).blackout).toBe(true))
    spy.mockRestore()
  })

  it('stops listening once unmounted', async () => {
    const seen = watchBubblePhase()
    const { unmount, store } = await mount()

    unmount()
    press('escape')
    await Promise.resolve()

    expect(store.get(masterOutputAtom).blackout).toBe(false)
    expect(seen).toHaveBeenCalled()
  })
})
