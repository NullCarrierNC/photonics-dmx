/** @jest-environment jsdom */
import { afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { installWindowApi } from '@renderer/tests/helpers/windowApiStub'
import {
  cue,
  cueFileOf,
  cueSummary,
  effect,
  effectFileOf,
  effectSummary,
} from '@renderer/tests/helpers/cueEditorFiles'
import { EFFECTS, NODE_CUES } from '../../../shared/ipcChannels'
import type {
  EffectFile,
  NetNodeCueDefinition,
  NodeCueFile,
  YargEffectDefinition,
} from '../../../photonics-dmx/cues/types/nodeCueTypes'
import CueEditor from './CueEditor'

jest.mock('reactflow/dist/style.css', () => ({}))

beforeAll(() => {
  // React Flow measures its pane, and jsdom has no ResizeObserver.
  globalThis.ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
})

const note = { id: 'note-1', type: 'notes' as const, note: 'Move me' }
const withNote = <D extends NetNodeCueDefinition | YargEffectDefinition>(definition: D): D => ({
  ...definition,
  nodes: { ...definition.nodes, notes: [note] },
  layout: { nodePositions: { 'note-1': { x: 0, y: 0 } } },
})

const cueFile = cueFileOf(withNote(cue('cue-a', 'lighting', 'A')), cue('cue-b', 'lighting', 'B'))
const effectFile = effectFileOf(withNote(effect('fx-a', 'A')), effect('fx-b', 'B'))
const cuePath = '/cues/g.json'
const effectPath = '/effects/g.json'

let cueSaves: NodeCueFile[] = []
let effectSaves: EffectFile[] = []
// What a file read answers with. A case swaps it to hold or fail the read behind a Discard.
const freshCueFile = (): NodeCueFile => JSON.parse(JSON.stringify(cueFile))
const freshEffectFile = (): EffectFile => JSON.parse(JSON.stringify(effectFile))
let readCueFile: () => NodeCueFile | Promise<NodeCueFile> = freshCueFile
let readEffectFile: () => EffectFile | Promise<EffectFile> = freshEffectFile

beforeEach(() => {
  localStorage.clear()
  cueSaves = []
  effectSaves = []
  readCueFile = freshCueFile
  readEffectFile = freshEffectFile
  installWindowApi({
    [NODE_CUES.LIST]: () => ({
      yarg: [
        cueSummary(
          { mode: 'yarg', groupId: 'Cue Group', path: cuePath },
          { cueCount: 2, lightingCueCount: 2 },
        ),
      ],
      audio: [],
      rb3: [],
    }),
    [EFFECTS.LIST]: () => ({
      yarg: [effectSummary({ mode: 'yarg', groupId: 'Effect Group', path: effectPath })],
      audio: [],
    }),
    [NODE_CUES.READ]: () => readCueFile(),
    [EFFECTS.READ]: () => readEffectFile(),
    [NODE_CUES.GET_CUE_TYPES]: () => [],
    [NODE_CUES.WATCH_EXECUTION]: () => ({ success: true }),
    [NODE_CUES.VALIDATE]: ({ content }) => ({
      valid: true,
      data: content ?? cueFile,
      errors: [],
      mode: 'yarg',
    }),
    [EFFECTS.VALIDATE]: ({ content }) => ({
      valid: true,
      data: content ?? effectFile,
      errors: [],
      mode: 'yarg',
    }),
    [NODE_CUES.SAVE]: ({ content }) => {
      cueSaves.push(content)
      return { success: true, path: cuePath }
    },
    [EFFECTS.SAVE]: ({ content }) => {
      effectSaves.push(content)
      return { success: true, path: effectPath }
    },
  })
})

afterEach(() => cleanup())

function noteElement(): HTMLElement {
  const element = document.querySelector<HTMLElement>('.react-flow__node[data-id="note-1"]')
  if (!element) throw new Error('The note is not on the canvas')
  return element
}

/** Where the canvas draws the note, read from its transform. */
function notePosition(): { x: number; y: number } {
  const match = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)/.exec(noteElement().style.transform)
  if (!match) throw new Error(`Unreadable transform '${noteElement().style.transform}'`)
  return { x: Number(match[1]), y: Number(match[2]) }
}

/** Opens the named file from the sidebar and waits for its first graph on the canvas. */
async function openFile(groupName: string): Promise<void> {
  fireEvent.click(await screen.findByText(groupName))
  await waitFor(() => noteElement())
}

async function openEffectFile(): Promise<void> {
  fireEvent.click(screen.getByRole('switch'))
  await openFile('Effect Group')
}

/** Drags the note across the canvas with the mouse, as the author does. */
async function moveNote(): Promise<{ x: number; y: number }> {
  await act(async () => {
    fireEvent.mouseDown(noteElement(), { clientX: 10, clientY: 10, button: 0, view: window })
    fireEvent.mouseMove(window, { clientX: 60, clientY: 90, buttons: 1, view: window })
    fireEvent.mouseMove(window, { clientX: 110, clientY: 190, buttons: 1, view: window })
    fireEvent.mouseUp(window, { clientX: 110, clientY: 190, view: window })
    // The drag swallows the click that ends it until the next task.
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
  const moved = notePosition()
  expect(moved).not.toEqual({ x: 0, y: 0 })
  return moved
}

/** Clicks Save and waits for the file to reach main. */
async function save(saves: unknown[]): Promise<void> {
  const before = saves.length
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(saves).toHaveLength(before + 1))
}

function savedCueNote(saves: NodeCueFile[], id: string): unknown {
  const saved = saves.at(-1)?.cues.find((c) => c.id === id)
  return saved?.layout?.nodePositions?.['note-1']
}

function savedEffectNote(saves: EffectFile[], id: string): unknown {
  const saved = saves.at(-1)?.effects.find((e) => e.id === id)
  return saved?.layout?.nodePositions?.['note-1']
}

/** Clicks the named cue or effect in the sidebar and chooses Discard at the prompt. */
async function selectAndDiscard(name: string): Promise<void> {
  fireEvent.click(screen.getByRole('button', { name }))
  const prompt = screen.getByRole('alertdialog')
  await act(async () => {
    fireEvent.click(within(prompt).getByRole('button', { name: 'Discard' }))
  })
}

describe('Cue Editor canvas edits', () => {
  it('saves a moved node after Add Cue', async () => {
    renderWithProviders(<CueEditor />)
    await openFile('Cue Group')
    const moved = await moveNote()

    fireEvent.click(screen.getByRole('button', { name: '+ Add Cue' }))
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument()
    await save(cueSaves)

    expect(cueSaves.at(-1)?.cues).toHaveLength(3)
    expect(savedCueNote(cueSaves, 'cue-a')).toEqual(moved)
  })

  it('saves a moved node after Add Effect', async () => {
    renderWithProviders(<CueEditor />)
    await openEffectFile()
    const moved = await moveNote()

    fireEvent.click(screen.getByRole('button', { name: '+ Add Effect' }))
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument()
    await save(effectSaves)

    expect(effectSaves.at(-1)?.effects).toHaveLength(3)
    expect(savedEffectNote(effectSaves, 'fx-a')).toEqual(moved)
  })

  it('saves a moved node after another cue is removed', async () => {
    renderWithProviders(<CueEditor />)
    await openFile('Cue Group')
    const moved = await moveNote()

    fireEvent.click(screen.getAllByTitle('Remove cue')[1])
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Remove' }))
    await save(cueSaves)

    expect(cueSaves.at(-1)?.cues.map((c) => c.id)).toEqual(['cue-a'])
    expect(savedCueNote(cueSaves, 'cue-a')).toEqual(moved)
  })

  it('asks before selecting another cue, and Cancel keeps the moved node', async () => {
    renderWithProviders(<CueEditor />)
    await openFile('Cue Group')
    const moved = await moveNote()

    fireEvent.click(screen.getByRole('button', { name: 'B' }))
    const prompt = screen.getByRole('alertdialog')
    expect(prompt).toHaveTextContent('You have unsaved changes. Discard them?')
    fireEvent.click(within(prompt).getByRole('button', { name: 'Cancel' }))

    expect(notePosition()).toEqual(moved)
  })

  it('shows a moved node in the JSON view, and an unchanged Apply keeps it', async () => {
    renderWithProviders(<CueEditor />)
    await openFile('Cue Group')
    const moved = await moveNote()

    fireEvent.click(screen.getByTitle('Edit cue JSON'))
    const shown = await waitFor(() =>
      JSON.parse(document.querySelector('.cm-content')?.textContent ?? ''),
    )
    expect(shown.layout.nodePositions['note-1']).toEqual(moved)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Validate' }))
    })
    fireEvent.click(await screen.findByRole('button', { name: 'Apply' }))
    await waitFor(() => noteElement())
    expect(notePosition()).toEqual(moved)
    await save(cueSaves)

    expect(savedCueNote(cueSaves, 'cue-a')).toEqual(moved)
  })

  it('keeps a moved node through an unchanged effect JSON Apply', async () => {
    renderWithProviders(<CueEditor />)
    await openEffectFile()
    const moved = await moveNote()

    fireEvent.click(screen.getByTitle('Edit cue JSON'))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Validate' }))
    })
    fireEvent.click(await screen.findByRole('button', { name: 'Apply' }))
    await waitFor(() => noteElement())
    expect(notePosition()).toEqual(moved)
    await save(effectSaves)

    expect(savedEffectNote(effectSaves, 'fx-a')).toEqual(moved)
  })

  it.each(['Reload', 'Import Cue File', 'New Cue File'])(
    'asks before %s replaces a moved node, and Cancel keeps it',
    async (label) => {
      renderWithProviders(<CueEditor />)
      await openFile('Cue Group')
      const moved = await moveNote()
      const invokes = jest.mocked(window.api.invoke).mock.calls.length

      fireEvent.click(screen.getByRole('button', { name: label }))
      const prompt = screen.getByRole('alertdialog')
      expect(prompt).toHaveTextContent('You have unsaved changes. Discard them?')
      fireEvent.click(within(prompt).getByRole('button', { name: 'Cancel' }))

      expect(jest.mocked(window.api.invoke).mock.calls).toHaveLength(invokes)
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(notePosition()).toEqual(moved)
      expect(screen.getByText('Unsaved changes')).toBeInTheDocument()
    },
  )

  it('Discard after Add Cue puts the moved node back, and Save writes the saved position', async () => {
    renderWithProviders(<CueEditor />)
    await openFile('Cue Group')
    await moveNote()
    fireEvent.click(screen.getByRole('button', { name: '+ Add Cue' }))

    await selectAndDiscard('A')
    await waitFor(() => expect(notePosition()).toEqual({ x: 0, y: 0 }))
    expect(screen.getByText('All changes saved')).toBeInTheDocument()
    await save(cueSaves)

    expect(cueSaves.at(-1)?.cues).toHaveLength(2)
    expect(savedCueNote(cueSaves, 'cue-a')).toEqual({ x: 0, y: 0 })
  })

  it('Discard after Add Effect puts the moved node back, and Save writes the saved position', async () => {
    renderWithProviders(<CueEditor />)
    await openEffectFile()
    await moveNote()
    fireEvent.click(screen.getByRole('button', { name: '+ Add Effect' }))

    await selectAndDiscard('A')
    await waitFor(() => expect(notePosition()).toEqual({ x: 0, y: 0 }))
    await save(effectSaves)

    expect(effectSaves.at(-1)?.effects).toHaveLength(2)
    expect(savedEffectNote(effectSaves, 'fx-a')).toEqual({ x: 0, y: 0 })
  })

  it('Discard from the JSON view puts the moved node back, and Save writes the saved position', async () => {
    renderWithProviders(<CueEditor />)
    await openFile('Cue Group')
    await moveNote()
    fireEvent.click(screen.getByTitle('Edit cue JSON'))
    await waitFor(() => expect(document.querySelector('.cm-content')).not.toBeNull())

    await selectAndDiscard('A')
    await waitFor(() => expect(notePosition()).toEqual({ x: 0, y: 0 }))
    await save(cueSaves)

    expect(savedCueNote(cueSaves, 'cue-a')).toEqual({ x: 0, y: 0 })
  })

  it.each(['Reload', 'New Cue'])(
    'Discard at %s closes a document that was never saved',
    async (label) => {
      renderWithProviders(<CueEditor />)
      await screen.findByText('Cue Group')
      fireEvent.click(screen.getByRole('button', { name: '+ Add Cue' }))
      expect(screen.getByText('Unsaved changes')).toBeInTheDocument()

      await selectAndDiscard(label)

      expect(screen.queryByRole('button', { name: 'New Cue' })).toBeNull()
      expect(screen.getByText('All changes saved')).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Save' }))
      expect(cueSaves).toHaveLength(0)
    },
  )
})

describe('Cue Editor discard prompt', () => {
  const kinds = [
    ['cue', () => openFile('Cue Group')],
    ['effect', () => openEffectFile()],
  ] as const

  /** Makes the next read of the open file wait until the returned release is called. */
  function holdNextRead(kind: 'cue' | 'effect'): () => Promise<void> {
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    if (kind === 'cue') readCueFile = () => held.then(freshCueFile)
    else readEffectFile = () => held.then(freshEffectFile)
    return async () => act(async () => release())
  }

  it.each(kinds)('holds its buttons while Discard reads the %s file', async (kind, open) => {
    renderWithProviders(<CueEditor />)
    await open()
    await moveNote()
    const release = holdNextRead(kind)

    fireEvent.click(screen.getByRole('button', { name: 'B' }))
    const prompt = screen.getByRole('alertdialog')
    await act(async () => {
      fireEvent.click(within(prompt).getByRole('button', { name: 'Discard' }))
    })
    expect(within(prompt).getByRole('button', { name: 'Discard' })).toBeDisabled()
    expect(within(prompt).getByRole('button', { name: 'Cancel' })).toBeDisabled()
    fireEvent.keyDown(prompt, { key: 'Escape' })
    expect(screen.getByRole('alertdialog')).toBe(prompt)
    await release()

    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    expect(screen.getByText('All changes saved')).toBeInTheDocument()
    expect(document.querySelector('.react-flow__node[data-id="note-1"]')).toBeNull()
  })

  it.each(kinds)(
    'keeps the %s edits when Discard cannot read the file and Cancel follows',
    async (kind, open) => {
      renderWithProviders(<CueEditor />)
      await open()
      const moved = await moveNote()
      const unreadable = (): never => {
        throw new Error('file is locked')
      }
      if (kind === 'cue') readCueFile = unreadable
      else readEffectFile = unreadable

      await selectAndDiscard('B')
      const prompt = screen.getByRole('alertdialog')
      expect(within(prompt).getByRole('button', { name: 'Cancel' })).toBeEnabled()
      fireEvent.click(within(prompt).getByRole('button', { name: 'Cancel' }))

      expect(screen.queryByRole('alertdialog')).toBeNull()
      expect(notePosition()).toEqual(moved)
      expect(screen.getByText('Unsaved changes')).toBeInTheDocument()
    },
  )
})
