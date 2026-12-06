/** @jest-environment jsdom */
import { describe, expect, it, jest, afterEach, beforeEach } from '@jest/globals'
import { screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { installWindowApi } from '@renderer/tests/helpers/windowApiStub'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import {
  audioListenerEnabledAtom,
  lightingPrefsAtom,
  rb3eListenerEnabledAtom,
  yargListenerEnabledAtom,
  previewRigIdAtom,
} from '../atoms'
import { LIGHT } from '../../../shared/ipcChannels'
import {
  cueSimulationAnswers,
  listingGroups,
  offeringVerse,
  storingSettings,
  verseGroup,
} from '@renderer/tests/helpers/cueSimulationAnswers'

let starPowerTaken = true

const answers = cueSimulationAnswers()
listingGroups(answers, [verseGroup('alpha', 'Alpha')])
offeringVerse(answers)
storingSettings(answers, {
  registryType: 'YARG',
  groupId: 'alpha',
  effectId: 'Verse',
  venueSize: 'Small',
  bpm: 120,
  instrument: 'guitar',
})
answers[LIGHT.SIMULATE_STAR_POWER] = () =>
  starPowerTaken ? { success: true } : { success: false, error: 'refused' }
const api = installWindowApi(answers)

jest.mock('@renderer/hooks/useDmxPreview', () => ({
  useDmxPreview: () => ({ selectedRig: null, rigConfig: null }),
}))

jest.mock('@renderer/components/LiveDmxPreview', () => ({
  LiveLightsDmxPreview: () => null,
  DockedLightsDmxPreview: () => null,
  LiveLightsDmxChannelsPreview: () => null,
}))

import CueSimulation from './CueSimulation'

async function renderPage(): Promise<void> {
  renderWithProviders(<CueSimulation />, {
    seed: (set) => {
      set(lightingPrefsAtom, {})
      set(audioListenerEnabledAtom, false)
      set(rb3eListenerEnabledAtom, false)
      set(yargListenerEnabledAtom, false)
      set(previewRigIdAtom, null)
    },
  })
  fireEvent.click(panel())
  await waitFor(() => expect(toggle(1)).not.toBeDisabled())
}

const panel = () => screen.getByRole('button', { name: 'Instruments & Star Power' })

const players = () => screen.getByRole('combobox', { name: 'Players' })

const toggle = (player: number) =>
  screen.getByRole('button', { name: `Player ${player} star power` })

const starPowerSends = () =>
  api.invoke.mock.calls
    .filter(([channel]) => channel === LIGHT.SIMULATE_STAR_POWER)
    .map(([, payload]) => payload)

describe('Cue Simulation star power', () => {
  beforeEach(() => {
    starPowerTaken = true
    api.invoke.mockClear()
    // The panel remembers whether it was open, so each test opens it itself.
    localStorage.clear()
  })

  afterEach(() => {
    cleanup()
  })

  it("switches a player's star power on and off with the simulation context", async () => {
    await renderPage()

    fireEvent.click(toggle(2))
    await waitFor(() => expect(toggle(2)).toHaveAttribute('aria-pressed', 'true'))
    fireEvent.click(toggle(2))
    await waitFor(() => expect(toggle(2)).toHaveAttribute('aria-pressed', 'false'))

    expect(starPowerSends()).toEqual([
      expect.objectContaining({ player: 2, active: true, cueGroup: 'alpha', venueSize: 'Small' }),
      expect.objectContaining({ player: 2, active: false }),
    ])
    expect(toggle(1)).toHaveAttribute('aria-pressed', 'false')
  })

  it('puts a toggle back when main refuses the switch', async () => {
    starPowerTaken = false
    await renderPage()

    fireEvent.click(toggle(3))

    await waitFor(() => expect(starPowerSends()).toHaveLength(1))
    await waitFor(() => expect(toggle(3)).toHaveAttribute('aria-pressed', 'false'))
  })

  it('keeps a lit player lit while the panel is closed and opened again', async () => {
    await renderPage()
    fireEvent.click(toggle(2))
    await waitFor(() => expect(toggle(2)).toHaveAttribute('aria-pressed', 'true'))

    fireEvent.click(panel())
    expect(screen.queryByRole('button', { name: 'Player 2 star power' })).toBeNull()
    fireEvent.click(panel())

    expect(toggle(2)).toHaveAttribute('aria-pressed', 'true')
    expect(starPowerSends()).toHaveLength(1)
  })

  it("sends the song's player count and offers only its players", async () => {
    await renderPage()

    fireEvent.change(players(), { target: { value: '2' } })
    expect(toggle(2)).not.toBeDisabled()
    expect(toggle(3)).toBeDisabled()
    expect(toggle(4)).toBeDisabled()
    fireEvent.click(toggle(2))
    await waitFor(() => expect(toggle(2)).toHaveAttribute('aria-pressed', 'true'))

    expect(starPowerSends()).toEqual([expect.objectContaining({ player: 2, players: 2 })])
  })

  it('holds the player count while a player has star power', async () => {
    await renderPage()
    fireEvent.click(toggle(1))
    await waitFor(() => expect(toggle(1)).toHaveAttribute('aria-pressed', 'true'))

    expect(players()).toBeDisabled()
    fireEvent.click(toggle(1))
    await waitFor(() => expect(players()).not.toBeDisabled())
  })

  it('shows every player off again after Stop Test Cue', async () => {
    await renderPage()
    fireEvent.click(toggle(1))
    fireEvent.click(toggle(4))
    await waitFor(() => expect(toggle(4)).toHaveAttribute('aria-pressed', 'true'))

    fireEvent.click(screen.getByRole('button', { name: 'Stop Test Cue' }))

    await waitFor(() => expect(toggle(1)).toHaveAttribute('aria-pressed', 'false'))
    expect(toggle(4)).toHaveAttribute('aria-pressed', 'false')
  })
})
