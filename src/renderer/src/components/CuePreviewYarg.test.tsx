/** @jest-environment jsdom */
/**
 * The cue information grid: the venue post-processing it names, and the pill above it that carries
 * tracked and auto-generated state.
 */
import { describe, expect, it, jest, beforeEach, afterEach } from '@jest/globals'
import { act, screen, cleanup } from '@testing-library/react'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { resetIpcApiMock } from '@renderer/tests/helpers/ipcApiMock'
import * as ipcApi from '../ipcApi'
import { currentCueStateAtom, lightingPrefsAtom, yargListenerEnabledAtom } from '../atoms'
import type { CueData } from '../../../photonics-dmx/cues/types/cueTypes'
import {
  CueType,
  DrumNoteType,
  InstrumentNoteType,
} from '../../../photonics-dmx/cues/types/cueTypes'
import type { CueStateUpdatePayload } from '../../../shared/ipc/eventTypes'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'

jest.mock(
  '../utils/ipcHelpers',
  () =>
    jest.requireActual<typeof import('@renderer/tests/helpers/ipcListenerStub')>(
      '@renderer/tests/helpers/ipcListenerStub',
    ).ipcListenerStub,
)

jest.mock(
  '../ipcApi',
  () =>
    jest.requireActual<typeof import('@renderer/tests/helpers/ipcApiMock')>(
      '@renderer/tests/helpers/ipcApiMock',
    ).ipcApiMock,
)

/** Every case runs with motion switched off, whatever order the suite runs in. */
beforeEach(() => {
  resetIpcApiMock()
  jest.mocked(ipcApi.getActiveYargMotionCue).mockResolvedValue(null)
  jest.mocked(ipcApi.getAvailableYargMotionCues).mockResolvedValue([])
  jest.mocked(ipcApi.getMotionEnabled).mockResolvedValue(false)
  jest.mocked(ipcApi.getYargMotionCueGroups).mockResolvedValue([])
})

import CuePreviewYarg from './CuePreviewYarg'
import {
  emitIpc,
  ipcSubscribers,
  resetIpcListenerStub,
} from '@renderer/tests/helpers/ipcListenerStub'

function cueState(
  cueType: CueType,
  cueStyle: CueStateUpdatePayload['cueStyle'],
  slot: CueStateUpdatePayload['slot'],
  groupName = 'G',
): CueStateUpdatePayload {
  return {
    cueType,
    groupId: groupName.toLowerCase(),
    groupName,
    isFallback: false,
    cueStyle,
    slot,
    counter: 1,
    limit: 0,
  }
}

function cueData(overrides: Partial<CueData> = {}): CueData {
  return {
    datagramVersion: 5,
    platform: 'Windows',
    currentScene: 'Gameplay',
    pauseState: 'Unpaused',
    venueSize: 'Large',
    beatsPerMinute: 120,
    songSection: 'Verse',
    guitarNotes: [],
    bassNotes: [],
    drumNotes: [],
    keysNotes: [],
    vocalNote: 0,
    harmony0Note: 0,
    harmony1Note: 0,
    harmony2Note: 0,
    lightingCue: 'None',
    postProcessing: 'Default',
    fogState: false,
    strobeState: 'Strobe_Off',
    performer: 0,
    trackMode: 'tracked',
    beat: 'Off',
    keyframe: 'Off',
    bonusEffect: false,
    ...overrides,
  } as CueData
}

async function renderWithCueData(
  data: CueData,
  venuePostProcessingEnabled?: boolean,
): Promise<void> {
  renderWithProviders(<CuePreviewYarg />, {
    seed: (set) => {
      set(yargListenerEnabledAtom, true)
      if (venuePostProcessingEnabled !== undefined) {
        set(lightingPrefsAtom, { venuePostProcessingEnabled })
      }
    },
  })
  await act(async () => {
    emitIpc(RENDERER_RECEIVE.CUE_HANDLED, data)
  })
}

describe('CuePreviewYarg post-processing field', () => {
  beforeEach(() => {
    resetIpcListenerStub()
    jest.clearAllMocks()
  })

  afterEach(() => {
    cleanup()
  })

  it('shows the state YARG reports, spelled out', async () => {
    await renderWithCueData(cueData({ postProcessing: 'Scanlines_Blue' }))

    expect(screen.getByText('Post-Processing:')).toBeInTheDocument()
    expect(screen.getByText('Scanlines Blue')).toBeInTheDocument()
  })

  it('shows Default when no effect is running', async () => {
    await renderWithCueData(cueData())
    expect(screen.getByText('Default')).toBeInTheDocument()
  })

  it('no longer carries the Auto-Gen field, which the pill above already reports', async () => {
    await renderWithCueData(cueData({ trackMode: 'autogen' }))

    expect(screen.queryByText('Auto-Gen:')).toBeNull()
    expect(screen.getByText('Auto-Generated')).toBeInTheDocument()
  })
})

describe('CuePreviewYarg post-processing chip', () => {
  beforeEach(() => {
    resetIpcListenerStub()
    jest.clearAllMocks()
  })

  afterEach(() => {
    cleanup()
  })

  it('goes green while a look alters the rig', async () => {
    await renderWithCueData(cueData({ postProcessing: 'SepiaTone' }), true)

    const chip = screen.getByText('Sepia Tone').parentElement
    expect(chip?.className).toContain('bg-emerald-200')
  })

  it('stays on the light background with no look running', async () => {
    await renderWithCueData(cueData({ postProcessing: 'Default' }), true)

    const chip = screen.getByText('Default').parentElement
    expect(chip?.className).toContain('bg-gray-100')
    expect(chip?.className).not.toContain('bg-emerald-200')
  })

  it('stays light for a look with no lighting analogue, while still naming it', async () => {
    await renderWithCueData(cueData({ postProcessing: 'Mirror' }), true)

    const chip = screen.getByText('Mirror').parentElement
    expect(chip?.className).toContain('bg-gray-100')
  })

  it('drops the chip when the lights ignore post-processing', async () => {
    await renderWithCueData(cueData({ postProcessing: 'SepiaTone' }), false)

    const value = screen.getByText('Sepia Tone')
    expect(value.parentElement?.className).not.toContain('rounded-sm')
    expect(value.parentElement?.className).not.toContain('bg-emerald-200')
  })
})

/** The pips under one instrument heading, in render order. */
function pipsUnder(instrument: string): HTMLElement[] {
  const heading = screen.getByText(instrument)
  const container = heading.parentElement
  if (!container) throw new Error(`no container for ${instrument}`)
  return Array.from(container.querySelectorAll<HTMLElement>('div.w-6'))
}

/** A pip is lit when it carries the white note text rather than the dimmed background. */
const litUnder = (instrument: string): string[] =>
  pipsUnder(instrument)
    .filter((pip) => pip.className.includes('text-white'))
    .map((pip) => pip.textContent ?? '')

describe('CuePreviewYarg instrument notes', () => {
  // The pips clear 100 ms after the last note, so a real clock lets a slow run clear them first.
  beforeEach(() => {
    jest.useFakeTimers()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it.each([
    ['Guitar', 'guitarNotes'],
    ['Bass', 'bassNotes'],
    ['Keys', 'keysNotes'],
  ] as const)('lights the %s frets the cue reports', async (instrument, field) => {
    await renderWithCueData(
      cueData({ [field]: [InstrumentNoteType.Red, InstrumentNoteType.Blue] } as Partial<CueData>),
    )

    expect(litUnder(instrument)).toEqual(['R', 'B'])
  })

  it('offers all five frets whether lit or not', async () => {
    await renderWithCueData(cueData({ guitarNotes: [InstrumentNoteType.Green] }))

    expect(pipsUnder('Guitar').map((pip) => pip.textContent)).toEqual(['G', 'R', 'Y', 'B', 'O'])
  })

  it('lights nothing when no notes are reported', async () => {
    await renderWithCueData(cueData())

    expect(litUnder('Guitar')).toEqual([])
    expect(litUnder('Bass')).toEqual([])
    expect(litUnder('Keys')).toEqual([])
  })

  it('keeps one instrument dark while another plays', async () => {
    await renderWithCueData(cueData({ guitarNotes: [InstrumentNoteType.Green] }))

    expect(litUnder('Guitar')).toEqual(['G'])
    expect(litUnder('Bass')).toEqual([])
  })
})

describe('CuePreviewYarg drum notes', () => {
  // The pips clear 100 ms after the last note, so a real clock lets a slow run clear them first.
  beforeEach(() => {
    jest.useFakeTimers()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('shows the pads and the cymbals with the kick', async () => {
    await renderWithCueData(cueData())

    expect(pipsUnder('Drums').map((pip) => pip.textContent)).toEqual([
      'G',
      'R',
      'Y',
      'B',
      'GC',
      'YC',
      'BC',
      'KD',
    ])
  })

  it('lights a pad without lighting its cymbal', async () => {
    await renderWithCueData(cueData({ drumNotes: [DrumNoteType.YellowDrum] }))

    expect(litUnder('Drums')).toEqual(['Y'])
  })

  it('lights a cymbal without lighting its pad', async () => {
    await renderWithCueData(cueData({ drumNotes: [DrumNoteType.YellowCymbal] }))

    expect(litUnder('Drums')).toEqual(['YC'])
  })

  it('lights the kick', async () => {
    await renderWithCueData(cueData({ drumNotes: [DrumNoteType.Kick] }))

    expect(litUnder('Drums')).toEqual(['KD'])
  })
})

describe('CuePreviewYarg primary cue row', () => {
  beforeEach(() => {
    resetIpcListenerStub()
    jest.clearAllMocks()
    jest.useFakeTimers()
  })

  afterEach(() => {
    cleanup()
    jest.useRealTimers()
  })

  it('clears the cue name once and leaves it clear while the state still holds it', () => {
    const { store } = renderWithProviders(<CuePreviewYarg />, {
      seed: (set) => set(yargListenerEnabledAtom, true),
    })

    // The grid only renders once a cue frame has arrived.
    act(() => {
      emitIpc(RENDERER_RECEIVE.CUE_HANDLED, cueData())
    })
    act(() => {
      store.set(currentCueStateAtom, cueState(CueType.Chorus, 'primary', 'primary'))
    })
    expect(screen.queryByText('Chorus')).toBeInTheDocument()

    // The clear timer fires. The atom still holds the cue, so a row that re-read its own state
    // here would set the name straight back and keep flipping.
    act(() => {
      jest.advanceTimersByTime(400)
    })
    expect(screen.queryByText('Chorus')).toBeNull()

    act(() => {
      jest.advanceTimersByTime(2000)
    })
    expect(screen.queryByText('Chorus')).toBeNull()
  })
})

describe('CuePreviewYarg cue rows', () => {
  beforeEach(() => {
    resetIpcListenerStub()
    jest.clearAllMocks()
  })

  afterEach(() => {
    cleanup()
  })

  /** The cue name shown beside a row label, or null when the row is not there. */
  function rowCue(label: string): string | null {
    const heading = screen.queryByText(`${label}:`)
    return heading ? heading.nextElementSibling?.textContent ?? '' : null
  }

  it('shows star power in its own row and leaves the secondary overlay in place', () => {
    const { store } = renderWithProviders(<CuePreviewYarg />, {
      seed: (set) => set(yargListenerEnabledAtom, true),
    })
    act(() => {
      emitIpc(RENDERER_RECEIVE.CUE_HANDLED, cueData())
    })

    act(() => {
      store.set(currentCueStateAtom, cueState(CueType.Chorus, 'primary', 'primary'))
    })
    act(() => {
      store.set(currentCueStateAtom, cueState(CueType.Sweep, 'secondary', 'secondary'))
    })
    act(() => {
      store.set(currentCueStateAtom, cueState(CueType.StarPower, 'secondary', 'star-power'))
    })

    expect(rowCue('Primary')).toBe('Chorus')
    expect(rowCue('Secondary')).toBe('Sweep - G')
    expect(rowCue('Star Power')).toBe('StarPower - G')
  })

  it('keeps the title on the primary group while star power plays from another', () => {
    const { store } = renderWithProviders(<CuePreviewYarg />, {
      seed: (set) => set(yargListenerEnabledAtom, true),
    })
    act(() => {
      emitIpc(RENDERER_RECEIVE.CUE_HANDLED, cueData())
    })

    act(() => {
      store.set(currentCueStateAtom, cueState(CueType.Verse, 'primary', 'primary', 'Wash'))
    })
    act(() => {
      store.set(
        currentCueStateAtom,
        cueState(CueType.StarPower, 'secondary', 'star-power', 'Stage Kit'),
      )
    })

    expect(screen.getByRole('heading', { level: 3 })).toHaveTextContent('Current Cue Group: Wash')
    expect(rowCue('Primary')).toBe('Verse')
    expect(rowCue('Star Power')).toBe('StarPower - Stage Kit')
  })
})

describe('CuePreviewYarg beat indicator', () => {
  beforeEach(() => {
    jest.useFakeTimers()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('stays lit while beats keep arriving faster than the clear', async () => {
    // Each beat schedules its own clear and cancels the one before it, so a stream arriving
    // inside the window holds the indicator lit rather than blinking it.
    renderWithProviders(<CuePreviewYarg />, {
      seed: (set) => set(yargListenerEnabledAtom, true),
    })
    const send = (beat: CueData['beat']): void => {
      emitIpc(RENDERER_RECEIVE.CUE_HANDLED, cueData({ beat }))
    }

    await act(async () => {
      send('Strong')
    })
    // Beats 100ms apart, which is inside the 200ms clear the first one armed.
    for (const beat of ['Weak', 'Strong', 'Weak'] as const) {
      await act(async () => {
        jest.advanceTimersByTime(100)
        send(beat)
      })
    }
    await act(async () => {
      jest.advanceTimersByTime(100)
    })

    // Still showing the beat rather than having been blanked by an older beat's clear.
    expect(screen.queryByText('Waiting for beat...')).toBeNull()
  })
})

/** The panel, plus a way to hand it one cue frame. */
function renderPanelWithSender(): (data: CueData) => Promise<void> {
  renderWithProviders(<CuePreviewYarg />, {
    seed: (set) => set(yargListenerEnabledAtom, true),
  })
  return async (data: CueData) => {
    await act(async () => {
      emitIpc(RENDERER_RECEIVE.CUE_HANDLED, data)
    })
  }
}

describe('CuePreviewYarg indicators against a note stream', () => {
  beforeEach(() => {
    resetIpcListenerStub()
    jest.clearAllMocks()
    jest.useFakeTimers()
  })

  afterEach(() => {
    cleanup()
    jest.useRealTimers()
  })

  it('clears the beat once the beats stop, while notes keep arriving', async () => {
    const send = renderPanelWithSender()
    await send(cueData({ beat: 'Strong' }))

    // A played note carries no beat of its own, so the beat it follows still has to expire.
    await act(async () => {
      jest.advanceTimersByTime(100)
    })
    await send(cueData({ guitarNotes: [InstrumentNoteType.Green] }))
    await act(async () => {
      jest.advanceTimersByTime(300)
    })

    expect(screen.getByText('Waiting for beat...')).toBeInTheDocument()
  })

  it('clears the measure once the measures stop, while notes keep arriving', async () => {
    const send = renderPanelWithSender()
    await send(cueData({ beat: 'Measure' }))

    await act(async () => {
      jest.advanceTimersByTime(100)
    })
    await send(cueData({ guitarNotes: [InstrumentNoteType.Red] }))
    await act(async () => {
      jest.advanceTimersByTime(400)
    })

    expect(screen.getByText('Waiting for measure...')).toBeInTheDocument()
  })

  it('clears the keyframe once the keyframes stop, while notes keep arriving', async () => {
    const send = renderPanelWithSender()
    await send(cueData({ keyframe: 'Next' }))

    await act(async () => {
      jest.advanceTimersByTime(100)
    })
    await send(cueData({ guitarNotes: [InstrumentNoteType.Blue] }))
    await act(async () => {
      jest.advanceTimersByTime(400)
    })

    expect(screen.queryByText('Next')).toBeNull()
  })
})

describe('CuePreviewYarg when the cue data stops', () => {
  beforeEach(() => {
    resetIpcListenerStub()
    jest.clearAllMocks()
    jest.useFakeTimers()
  })

  afterEach(() => {
    cleanup()
    jest.useRealTimers()
  })

  const yargError = async (payload: { type: string; autoDisabled?: boolean }): Promise<void> => {
    await act(async () => {
      emitIpc(RENDERER_RECEIVE.YARG_ERROR, { message: '', ...payload })
    })
  }

  it('holds the details through a long quiet stretch in a song', async () => {
    const send = renderPanelWithSender()
    await send(cueData({ postProcessing: 'Scanlines_Blue' }))

    await act(async () => {
      jest.advanceTimersByTime(5 * 60_000)
    })

    expect(screen.getByText('Scanlines Blue')).toBeInTheDocument()
  })

  it('holds the details while the song is paused', async () => {
    const send = renderPanelWithSender()
    await send(cueData({ pauseState: 'Paused', postProcessing: 'Scanlines_Blue' }))

    await act(async () => {
      jest.advanceTimersByTime(5 * 60_000)
    })

    expect(screen.getByText('Scanlines Blue')).toBeInTheDocument()
  })

  it('goes back to waiting a minute after the last frame outside a song', async () => {
    const send = renderPanelWithSender()
    await send(cueData({ currentScene: 'Score', postProcessing: 'Scanlines_Blue' }))

    await act(async () => {
      jest.advanceTimersByTime(59_000)
    })
    expect(screen.getByText('Scanlines Blue')).toBeInTheDocument()

    await act(async () => {
      jest.advanceTimersByTime(2000)
    })
    expect(screen.getByText('No active YARG cue')).toBeInTheDocument()
  })

  it('goes back to waiting as soon as YARG shuts down', async () => {
    const send = renderPanelWithSender()
    await send(cueData({ postProcessing: 'Scanlines_Blue' }))

    await yargError({ type: 'yarg-shutdown' })

    expect(screen.getByText('No active YARG cue')).toBeInTheDocument()
  })

  it('goes back to waiting when the listener stops on an error', async () => {
    const send = renderPanelWithSender()
    await send(cueData({ postProcessing: 'Scanlines_Blue' }))

    await yargError({ type: 'runtime-error', autoDisabled: true })

    expect(screen.getByText('No active YARG cue')).toBeInTheDocument()
  })

  it('keeps the details through a warning', async () => {
    const send = renderPanelWithSender()
    await send(cueData({ postProcessing: 'Scanlines_Blue' }))

    await yargError({ type: 'datagram-version-newer' })

    expect(screen.getByText('Scanlines Blue')).toBeInTheDocument()
  })

  it('holds the details while frames keep arriving', async () => {
    const send = renderPanelWithSender()
    await send(cueData({ postProcessing: 'Scanlines_Blue' }))

    for (let frame = 0; frame < 3; frame += 1) {
      await act(async () => {
        jest.advanceTimersByTime(4000)
      })
      await send(cueData({ postProcessing: 'Scanlines_Blue' }))
    }

    expect(screen.getByText('Scanlines Blue')).toBeInTheDocument()
  })

  it('shows a beat the next song opens on, after YARG restarts', async () => {
    const send = renderPanelWithSender()
    await send(cueData({ beat: 'Strong' }))

    await yargError({ type: 'yarg-shutdown' })
    await act(async () => {
      jest.advanceTimersByTime(300)
    })
    await send(cueData({ beat: 'Strong' }))

    expect(screen.getByText('Strong')).toBeInTheDocument()
  })
})

describe('CuePreviewYarg max cue time', () => {
  beforeEach(() => {
    resetIpcListenerStub()
    jest.clearAllMocks()
    jest.useFakeTimers()
  })

  afterEach(() => {
    cleanup()
    jest.useRealTimers()
  })

  const schedule = async (deadlineMs: number | null, pending: boolean): Promise<void> => {
    await act(async () => {
      emitIpc(RENDERER_RECEIVE.YARG_CUE_LIFETIME_DEADLINE, { deadlineMs, pending })
    })
  }

  const tick = async (ms: number): Promise<void> => {
    await act(async () => {
      jest.advanceTimersByTime(ms)
    })
  }

  /** The value beside the Max Cue Time label, or null when the line is not there. */
  function maxCueTime(): string | null {
    const label = screen.queryByText('Max Cue Time:')
    return label ? label.nextElementSibling?.textContent ?? '' : null
  }

  it('counts down the seconds left on the held cue', async () => {
    const send = renderPanelWithSender()
    await send(cueData())
    await schedule(Date.now() + 12_000, false)

    expect(maxCueTime()).toBe('12s')

    await tick(1000)
    expect(maxCueTime()).toBe('11s')

    await tick(3000)
    expect(maxCueTime()).toBe('8s')
  })

  it('reads next beat once the time is up', async () => {
    const send = renderPanelWithSender()
    await send(cueData())
    await schedule(Date.now() + 2000, false)
    await schedule(Date.now(), true)

    expect(maxCueTime()).toBe('next beat')

    await tick(3000)
    expect(maxCueTime()).toBe('next beat')
  })

  it('reads next beat once its deadline passes with no newer push', async () => {
    const send = renderPanelWithSender()
    await send(cueData())
    await schedule(Date.now() + 2000, false)
    expect(maxCueTime()).toBe('2s')

    await tick(2000)
    expect(maxCueTime()).toBe('next beat')

    await tick(5000)
    expect(maxCueTime()).toBe('next beat')
  })

  it('counts down again when a new countdown follows a passed deadline', async () => {
    const send = renderPanelWithSender()
    await send(cueData())
    await schedule(Date.now() + 1000, false)
    await tick(1000)
    expect(maxCueTime()).toBe('next beat')

    await schedule(Date.now() + 12_000, false)
    expect(maxCueTime()).toBe('12s')

    await tick(1000)
    expect(maxCueTime()).toBe('11s')
  })

  it('drops the line when the countdown is cleared', async () => {
    const send = renderPanelWithSender()
    await send(cueData())
    await schedule(Date.now() + 12_000, false)
    expect(maxCueTime()).toBe('12s')

    await schedule(null, false)
    expect(maxCueTime()).toBeNull()

    await tick(2000)
    expect(maxCueTime()).toBeNull()
  })

  it('shows nothing before a countdown arrives', async () => {
    const send = renderPanelWithSender()
    await send(cueData())

    expect(maxCueTime()).toBeNull()
  })

  it('shows the countdown main holds when the panel opens mid-hold', async () => {
    jest
      .mocked(ipcApi.getYargCueLifetime)
      .mockResolvedValue({ deadlineMs: Date.now() + 9000, pending: false })
    const send = renderPanelWithSender()
    await send(cueData())

    expect(maxCueTime()).toBe('9s')
    expect(ipcApi.getYargCueLifetime).toHaveBeenCalledTimes(1)
  })

  it('shows next beat when the panel opens on a hold waiting for its beat', async () => {
    jest.mocked(ipcApi.getYargCueLifetime).mockResolvedValue({ deadlineMs: null, pending: true })
    const send = renderPanelWithSender()
    await send(cueData())

    expect(maxCueTime()).toBe('next beat')
  })

  it('keeps a push that arrives before the read answers', async () => {
    const answers: Array<(payload: { deadlineMs: number | null; pending: boolean }) => void> = []
    jest
      .mocked(ipcApi.getYargCueLifetime)
      .mockReturnValue(new Promise((resolve) => answers.push(resolve)))
    const send = renderPanelWithSender()
    await send(cueData())
    await schedule(Date.now() + 12_000, false)

    await act(async () => {
      answers[0]?.({ deadlineMs: Date.now() + 3000, pending: false })
    })

    expect(maxCueTime()).toBe('12s')
  })

  it('reads the countdown again each time the listener starts', async () => {
    const { store } = renderWithProviders(<CuePreviewYarg />, {
      seed: (set) => set(yargListenerEnabledAtom, true),
    })
    expect(ipcApi.getYargCueLifetime).toHaveBeenCalledTimes(1)

    await act(async () => {
      store.set(yargListenerEnabledAtom, false)
    })
    expect(ipcApi.getYargCueLifetime).toHaveBeenCalledTimes(1)

    await act(async () => {
      store.set(yargListenerEnabledAtom, true)
    })
    expect(ipcApi.getYargCueLifetime).toHaveBeenCalledTimes(2)
  })

  it('stays hidden in simulation', async () => {
    renderWithProviders(<CuePreviewYarg simulationMode />, {
      seed: (set) => set(yargListenerEnabledAtom, true),
    })
    await act(async () => {
      emitIpc(RENDERER_RECEIVE.CUE_HANDLED, cueData())
    })
    await schedule(Date.now() + 12_000, false)

    expect(maxCueTime()).toBeNull()
    expect(ipcApi.getYargCueLifetime).not.toHaveBeenCalled()
  })

  it('forgets the countdown when the listener stops', async () => {
    const { store } = renderWithProviders(<CuePreviewYarg />, {
      seed: (set) => set(yargListenerEnabledAtom, true),
    })
    await act(async () => {
      emitIpc(RENDERER_RECEIVE.CUE_HANDLED, cueData())
    })
    await schedule(Date.now() + 12_000, false)
    expect(maxCueTime()).toBe('12s')

    await act(async () => {
      store.set(yargListenerEnabledAtom, false)
    })
    await act(async () => {
      store.set(yargListenerEnabledAtom, true)
    })
    await act(async () => {
      emitIpc(RENDERER_RECEIVE.CUE_HANDLED, cueData())
    })

    expect(maxCueTime()).toBeNull()
  })

  it('stops listening for the countdown on unmount', () => {
    const { unmount } = renderWithProviders(<CuePreviewYarg />, {
      seed: (set) => set(yargListenerEnabledAtom, true),
    })
    expect(ipcSubscribers(RENDERER_RECEIVE.YARG_CUE_LIFETIME_DEADLINE)).toHaveLength(1)

    unmount()

    expect(ipcSubscribers(RENDERER_RECEIVE.YARG_CUE_LIFETIME_DEADLINE)).toHaveLength(0)
  })
})
