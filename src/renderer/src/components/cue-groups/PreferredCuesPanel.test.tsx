/** @jest-environment jsdom */
import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { emitIpc } from '@renderer/tests/helpers/ipcListenerStub'
import { RENDERER_RECEIVE } from '../../../../shared/ipcChannels'
import type { PreferredCueEntry } from '../../../../shared/ipcTypes'
import { PreferredCuesPanel, type PreferredCuesDomain } from './PreferredCuesPanel'
import type { PreferredCueGroup } from './preferredCueModel'

jest.mock(
  '../../utils/ipcHelpers',
  () =>
    jest.requireActual<typeof import('@renderer/tests/helpers/ipcListenerStub')>(
      '@renderer/tests/helpers/ipcListenerStub',
    ).ipcListenerStub,
)

const CHANGED = RENDERER_RECEIVE.YARG_CUE_GROUPS_CHANGED

const GROUPS: PreferredCueGroup[] = [
  { id: 'alpha', name: 'Alpha', cueTypes: ['Chorus', 'Verse'] },
  { id: 'beta', name: 'Beta', cueTypes: ['Chorus', 'Verse'] },
  { id: 'gamma', name: 'Gamma', cueTypes: ['Chorus'] },
]

interface Seed {
  enabled?: string[]
  disabled?: Record<string, string[]>
  entries?: PreferredCueEntry[]
}

function fakeDomain(seed: Seed = {}) {
  return {
    key: 'test',
    title: 'Test Preferred Cue List',
    description: 'Favour a group for a cue.',
    getGroups: jest.fn<PreferredCuesDomain['getGroups']>(async () => GROUPS),
    getEnabled: jest.fn<PreferredCuesDomain['getEnabled']>(
      async () => seed.enabled ?? ['alpha', 'beta', 'gamma'],
    ),
    getDisabled: jest.fn<PreferredCuesDomain['getDisabled']>(async () => seed.disabled ?? {}),
    getPreferred: jest.fn<PreferredCuesDomain['getPreferred']>(async () => seed.entries ?? []),
    setPreferred: jest.fn<PreferredCuesDomain['setPreferred']>(async () => ({ success: true })),
    changedEvent: CHANGED,
  } satisfies PreferredCuesDomain
}

function renderPanel(domain: PreferredCuesDomain) {
  return renderWithProviders(<PreferredCuesPanel domain={domain} />)
}

const percentField = (cueType: string, group: string) =>
  screen.getByRole('spinbutton', { name: `Percent for ${cueType} from ${group}` })

const commit = (field: HTMLElement, value: string) => {
  fireEvent.change(field, { target: { value } })
  fireEvent.blur(field)
}

afterEach(() => cleanup())

describe('PreferredCuesPanel', () => {
  it('starts with an empty list', async () => {
    renderPanel(fakeDomain())
    expect(await screen.findByText('No preferred cues. Add one below.')).toBeInTheDocument()
  })

  it('shows a failed load and reads the list again on Retry', async () => {
    const domain = fakeDomain()
    domain.getPreferred.mockRejectedValueOnce(new Error('load boom'))
    renderPanel(domain)
    expect((await screen.findByRole('alert')).textContent).toContain('load boom')

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('No preferred cues. Add one below.')).toBeInTheDocument()
  })

  it('groups entries by cue type, naming the source group beside the cue', async () => {
    renderPanel(
      fakeDomain({
        entries: [
          { cueType: 'Verse', groupId: 'beta', percent: 25 },
          { cueType: 'Chorus', groupId: 'gamma', percent: 30 },
          { cueType: 'Chorus', groupId: 'alpha', percent: 20 },
        ],
      }),
    )

    const sections = await screen.findAllByRole('region')
    expect(sections.map((s) => within(s).getByRole('heading').textContent)).toEqual([
      'Chorus',
      'Verse',
    ])
    expect(within(sections[0]!).getByText(/from Gamma/)).toBeInTheDocument()
    expect(within(sections[0]!).getByText('50% preferred, 50% random')).toBeInTheDocument()
    expect(percentField('Chorus', 'Gamma')).toHaveValue(30)
    expect(percentField('Verse', 'Beta')).toHaveValue(25)
  })

  it('marks an entry whose group is disabled as skipped and leaves its share out', async () => {
    renderPanel(
      fakeDomain({
        enabled: ['alpha'],
        entries: [
          { cueType: 'Chorus', groupId: 'alpha', percent: 20 },
          { cueType: 'Chorus', groupId: 'beta', percent: 30 },
        ],
      }),
    )

    expect(await screen.findByText('Skipped while the group is disabled')).toBeInTheDocument()
    expect(screen.getByText('20% preferred, 80% random')).toBeInTheDocument()
  })

  it('marks an entry whose cue is disabled in its group as skipped', async () => {
    renderPanel(
      fakeDomain({
        disabled: { alpha: ['Chorus'] },
        entries: [{ cueType: 'Chorus', groupId: 'alpha', percent: 20 }],
      }),
    )
    expect(
      await screen.findByText('Skipped while the cue is disabled in this group'),
    ).toBeInTheDocument()
  })

  it('adds an entry from the chosen cue and group at 50 percent', async () => {
    const domain = fakeDomain({ entries: [{ cueType: 'Chorus', groupId: 'alpha', percent: 20 }] })
    renderPanel(domain)
    const cue = await screen.findByRole('combobox', { name: 'Cue' })

    fireEvent.change(cue, { target: { value: 'Chorus' } })
    const group = screen.getByRole('combobox', { name: 'Group' })
    expect(within(group).queryByRole('option', { name: 'Alpha' })).toBeNull()
    fireEvent.change(group, { target: { value: 'gamma' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))

    await waitFor(() =>
      expect(domain.setPreferred).toHaveBeenCalledWith([
        { cueType: 'Chorus', groupId: 'alpha', percent: 20 },
        { cueType: 'Chorus', groupId: 'gamma', percent: 50 },
      ]),
    )
    expect(await screen.findByText(/from Gamma/)).toBeInTheDocument()
  })

  it('starts a new entry at what is left when less than 50 percent is', async () => {
    const domain = fakeDomain({ entries: [{ cueType: 'Chorus', groupId: 'alpha', percent: 80 }] })
    renderPanel(domain)
    fireEvent.change(await screen.findByRole('combobox', { name: 'Cue' }), {
      target: { value: 'Chorus' },
    })
    fireEvent.change(screen.getByRole('combobox', { name: 'Group' }), {
      target: { value: 'beta' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))

    await waitFor(() =>
      expect(domain.setPreferred).toHaveBeenCalledWith([
        { cueType: 'Chorus', groupId: 'alpha', percent: 80 },
        { cueType: 'Chorus', groupId: 'beta', percent: 20 },
      ]),
    )
  })

  it('offers no add for a cue type that already totals 100 percent', async () => {
    renderPanel(fakeDomain({ entries: [{ cueType: 'Verse', groupId: 'alpha', percent: 100 }] }))
    fireEvent.change(await screen.findByRole('combobox', { name: 'Cue' }), {
      target: { value: 'Verse' },
    })
    expect(screen.getByText(/Verse entries already add up to 100%/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled()
  })

  it('saves a new percent', async () => {
    const domain = fakeDomain({ entries: [{ cueType: 'Chorus', groupId: 'alpha', percent: 20 }] })
    renderPanel(domain)
    await screen.findByText(/from Alpha/)

    commit(percentField('Chorus', 'Alpha'), '45')

    await waitFor(() =>
      expect(domain.setPreferred).toHaveBeenCalledWith([
        { cueType: 'Chorus', groupId: 'alpha', percent: 45 },
      ]),
    )
  })

  it('refuses a percent that takes its cue type past 100 and keeps the stored one', async () => {
    const domain = fakeDomain({
      entries: [
        { cueType: 'Chorus', groupId: 'alpha', percent: 60 },
        { cueType: 'Chorus', groupId: 'beta', percent: 30 },
      ],
    })
    renderPanel(domain)
    await screen.findByText(/from Beta/)

    commit(percentField('Chorus', 'Beta'), '50')

    expect((await screen.findByRole('alert')).textContent).toContain('This change would make 110%')
    await waitFor(() => expect(percentField('Chorus', 'Beta')).toHaveValue(30))
    expect(domain.setPreferred).not.toHaveBeenCalled()
  })

  it('removes an entry', async () => {
    const domain = fakeDomain({
      entries: [
        { cueType: 'Chorus', groupId: 'alpha', percent: 20 },
        { cueType: 'Verse', groupId: 'beta', percent: 10 },
      ],
    })
    renderPanel(domain)

    fireEvent.click(await screen.findByRole('button', { name: 'Remove Chorus from Alpha' }))

    await waitFor(() =>
      expect(domain.setPreferred).toHaveBeenCalledWith([
        { cueType: 'Verse', groupId: 'beta', percent: 10 },
      ]),
    )
  })

  it('shows a refused save and keeps the list it had', async () => {
    const domain = fakeDomain({ entries: [{ cueType: 'Chorus', groupId: 'alpha', percent: 20 }] })
    domain.setPreferred.mockResolvedValue({ success: false, error: 'nope' })
    renderPanel(domain)

    fireEvent.click(await screen.findByRole('button', { name: 'Remove Chorus from Alpha' }))

    expect((await screen.findByRole('alert')).textContent).toContain(
      'Could not save the Preferred Cue List.',
    )
    expect(screen.getByText(/from Alpha/)).toBeInTheDocument()
  })

  it('shows extra settings under each cue type heading', async () => {
    renderWithProviders(
      <PreferredCuesPanel
        domain={fakeDomain({
          entries: [
            { cueType: 'Chorus', groupId: 'alpha', percent: 20 },
            { cueType: 'Verse', groupId: 'beta', percent: 10 },
          ],
        })}
        cueTypeExtras={(cueType) => <span>Extras for {cueType}</span>}
      />,
    )

    const sections = await screen.findAllByRole('region')
    expect(within(sections[0]!).getByText('Extras for Chorus')).toBeInTheDocument()
    expect(within(sections[1]!).getByText('Extras for Verse')).toBeInTheDocument()
  })

  it('reads the list again on any of the changes the domain names', async () => {
    const domain = { ...fakeDomain(), changedEvent: [CHANGED, RENDERER_RECEIVE.NODE_CUES_CHANGED] }
    renderPanel(domain)
    await screen.findByText('No preferred cues. Add one below.')

    domain.getPreferred.mockResolvedValue([{ cueType: 'Verse', groupId: 'beta', percent: 15 }])
    emitIpc(RENDERER_RECEIVE.NODE_CUES_CHANGED, undefined)

    expect(await screen.findByText(/from Beta/)).toBeInTheDocument()
  })

  it('reads the list again when the domain announces a change', async () => {
    const domain = fakeDomain()
    renderPanel(domain)
    await screen.findByText('No preferred cues. Add one below.')

    domain.getPreferred.mockResolvedValue([{ cueType: 'Verse', groupId: 'beta', percent: 15 }])
    emitIpc(CHANGED, undefined)

    expect(await screen.findByText(/from Beta/)).toBeInTheDocument()
  })
})
