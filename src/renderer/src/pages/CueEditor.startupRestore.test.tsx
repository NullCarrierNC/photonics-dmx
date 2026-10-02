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
import {
  setLastActiveMode,
  setLastFilePathForMode,
} from '../components/cue-editor/hooks/useLastCueFilePath'
import { EFFECTS, NODE_CUES } from '../../../shared/ipcChannels'
import type { NodeCueFile } from '../../../photonics-dmx/cues/types/nodeCueTypes'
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

const restoredPath = '/cues/restored.json'
const otherPath = '/cues/other.json'
const restored: NodeCueFile = {
  ...cueFileOf(cue('restored-cue', 'lighting', 'Restored Cue')),
  group: { id: 'restored', name: 'Restored' },
}
const other: NodeCueFile = {
  ...cueFileOf(cue('other-cue', 'lighting', 'Other Cue')),
  group: { id: 'other', name: 'Other' },
}
const listed = (file: NodeCueFile, path: string) =>
  cueSummary(
    { mode: 'yarg', groupId: file.group.id, path },
    { groupName: file.group.name, cueCount: 1, lightingCueCount: 1 },
  )

/** Settles the startup read of the restored file. */
let finishRestoreRead: () => void = () => {}

beforeEach(() => {
  localStorage.clear()
  setLastActiveMode('yarg-cue')
  setLastFilePathForMode('yarg-cue', restoredPath)
  installWindowApi({
    [NODE_CUES.LIST]: () => ({
      yarg: [listed(restored, restoredPath), listed(other, otherPath)],
      audio: [],
      rb3: [],
    }),
    [EFFECTS.LIST]: () => ({
      yarg: [effectSummary({ mode: 'yarg', groupId: 'FX Group', path: '/effects/fx.json' })],
      audio: [],
    }),
    [NODE_CUES.READ]: (path) =>
      path === restoredPath
        ? new Promise<NodeCueFile>((resolve) => {
            finishRestoreRead = () => resolve(copyOf(restored))
          })
        : copyOf(other),
    [EFFECTS.READ]: () => effectFileOf(effect('fx', 'Effect')),
    [NODE_CUES.GET_CUE_TYPES]: () => [],
    [NODE_CUES.WATCH_EXECUTION]: () => ({ success: true }),
    [NODE_CUES.VALIDATE]: ({ content }) => ({
      valid: true,
      data: content ?? other,
      errors: [],
      mode: 'yarg',
    }),
    [NODE_CUES.SAVE]: ({ filename }) => ({ success: true, path: `/cues/${filename}` }),
  })
})

afterEach(() => cleanup())

function copyOf<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

/** Renders the page and waits until its startup read of the restored file is in flight. */
async function renderWithRestorePending(): Promise<void> {
  renderWithProviders(<CueEditor />)
  await waitFor(() =>
    expect(jest.mocked(window.api.invoke)).toHaveBeenCalledWith(NODE_CUES.READ, restoredPath),
  )
}

async function settleRestoreRead(): Promise<void> {
  await act(async () => {
    finishRestoreRead()
  })
}

describe('Cue Editor startup restore', () => {
  it('opens the last file when nothing is selected first', async () => {
    await renderWithRestorePending()
    await settleRestoreRead()

    expect(await screen.findByRole('button', { name: 'Restored Cue' })).toBeInTheDocument()
  })

  it('leaves a file selected while it loads open', async () => {
    await renderWithRestorePending()
    fireEvent.click(screen.getByText('Other'))
    expect(await screen.findByRole('button', { name: 'Other Cue' })).toBeInTheDocument()

    await settleRestoreRead()

    expect(screen.getByRole('button', { name: 'Other Cue' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Restored Cue' })).toBeNull()
  })

  it('leaves an effect file selected while it loads open', async () => {
    await renderWithRestorePending()
    fireEvent.click(screen.getByRole('switch'))
    fireEvent.click(await screen.findByText('FX Group'))
    expect(await screen.findByRole('button', { name: 'Effect' })).toBeInTheDocument()

    await settleRestoreRead()

    expect(screen.getByRole('button', { name: 'Effect' })).toBeInTheDocument()
    expect(screen.getByText('Effect Editor')).toBeInTheDocument()
  })

  it('stays on another platform picked while it loads', async () => {
    await renderWithRestorePending()
    fireEvent.click(screen.getByRole('button', { name: 'Audio' }))

    await settleRestoreRead()

    expect(screen.getByText('Files (AUDIO)')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Restored Cue' })).toBeNull()
  })

  it('keeps a cue added to the empty editor while it loads', async () => {
    await renderWithRestorePending()
    fireEvent.click(screen.getByRole('button', { name: '+ Add Cue' }))
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument()

    await settleRestoreRead()

    expect(screen.getByText('Unsaved changes')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Restored Cue' })).toBeNull()
  })

  it('keeps a new file created while it loads', async () => {
    await renderWithRestorePending()
    fireEvent.click(screen.getByRole('button', { name: 'New Cue File' }))
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.change(dialog.getByLabelText(/Cue Group ID/), { target: { value: 'fresh' } })
    fireEvent.change(dialog.getByLabelText(/Cue Group Name/), { target: { value: 'Fresh' } })
    fireEvent.change(dialog.getByLabelText(/First Cue Name/), { target: { value: 'Fresh Cue' } })
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('/cues/fresh.json')).toBeInTheDocument()

    await settleRestoreRead()

    expect(screen.getByText('/cues/fresh.json')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Restored Cue' })).toBeNull()
  })
})
