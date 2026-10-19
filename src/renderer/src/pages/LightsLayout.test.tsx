/** @jest-environment jsdom */
/**
 * Light Layout clears its unsaved-changes flag after a successful save.
 *
 * `isDirty` deep-compares the editor's working config (seeded from the rig read) against the
 * saved rig (from `dmxRigsAtom`). `getDmxRigs()` returns backend-canonical rigs: migration +
 * template-sync materialize defaults (e.g. `config`) the editor never sets. After a save the
 * `dmxRigsAtom` is reloaded from that canonical read (App.tsx's CONTROLLERS_RESTARTED handler), so
 * `handleSaveChanges` adopts the same canonical shape for the editor's config, so the
 * working config equals the normalized saved rig and the flag clears.
 */
import { describe, expect, it, jest, beforeEach, afterEach } from '@jest/globals'
import { screen, fireEvent, act, waitFor, cleanup } from '@testing-library/react'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { resetIpcApiMock } from '@renderer/tests/helpers/ipcApiMock'
import * as ipcApi from '../ipcApi'
import { randomUUID as nodeRandomUUID } from 'node:crypto'
import { activeRigIdAtom, dmxRigsAtom, lightingPrefsAtom, myDmxLightsAtom } from './../atoms'
import { accessoriesAtom } from '../state/accessories'
import { smokeMachine } from '../../../photonics-dmx/tests/helpers/accessories'
import { toastsAtom } from '../hooks/useToast'
import { pageHasUnsavedChanges } from '../hooks/useUnloadGuard'
import {
  ConfigStrobeType,
  DEFAULT_STROBE_CHANNEL_VALUES,
  FixtureTypes,
  type DmxFixture,
  type DmxLight,
  type DmxRig,
  type RgbLight,
} from '../../../photonics-dmx/types'

// jsdom may not expose crypto.randomUUID; mapLightsToNewIdsForSave needs it on the save path.
if (typeof (globalThis.crypto as Crypto | undefined)?.randomUUID !== 'function') {
  Object.defineProperty(globalThis, 'crypto', {
    configurable: true,
    value: { ...(globalThis.crypto ?? {}), randomUUID: nodeRandomUUID },
  })
}

jest.mock(
  '../ipcApi',
  () =>
    jest.requireActual<typeof import('@renderer/tests/helpers/ipcApiMock')>(
      '@renderer/tests/helpers/ipcApiMock',
    ).ipcApiMock,
)

const getDmxRigsMock = jest.mocked(ipcApi.getDmxRigs)
const getDmxRigMock = jest.mocked(ipcApi.getDmxRig)
const saveDmxRigMock = jest.mocked(ipcApi.saveDmxRig)
// Presentational children are irrelevant to the save/dirty flow; stub them to keep the test focused.
jest.mock('../components/LightLayoutPreview', () => ({ __esModule: true, default: () => null }))
jest.mock('../components/Toast', () => ({ __esModule: true, default: () => null }))
// The form is one button that raises the light count by one, as picking the next count does.
// Each render the form commits records the count it shows and whether Save is enabled with it.
const formCommits: Array<{ count: number | null; saveEnabled: boolean }> = []
jest.mock('./LightsLayout/LightsLayoutForm', () => {
  const { useLayoutEffect } = jest.requireActual<typeof import('react')>('react')
  return {
    __esModule: true,
    default: function Form(props: {
      selectedCount: number | null
      setSelectedCount: (n: number) => void
    }) {
      useLayoutEffect(() => {
        const saveEnabled = screen.getByText('Save Changes').matches(':enabled')
        formCommits.push({ count: props.selectedCount, saveEnabled })
      })
      return (
        <button
          type="button"
          onClick={() => props.setSelectedCount((props.selectedCount ?? 0) + 1)}>
          {`count-is-${String(props.selectedCount)}`}
        </button>
      )
    },
  }
})
jest.mock('./LightsLayout/LightChannelAssignmentSection', () => ({
  __esModule: true,
  default: () => null,
}))
jest.mock('./LightsLayout/LightsLayoutIntro', () => ({ __esModule: true, default: () => null }))
// The rig section is its name field, shown with Advanced Mode. The module's other exports stay
// real, so the page's no-templates state draws the real Import Rig button.
jest.mock('./LightsLayout/LightsLayoutRigSection', () => ({
  __esModule: true,
  ...jest.requireActual<object>('./LightsLayout/LightsLayoutRigSection'),
  default: (props: { rigName: string; setRigName: (name: string) => void }) => (
    <input
      aria-label="Rig name"
      value={props.rigName}
      onChange={(event) => props.setRigName(event.target.value)}
    />
  ),
}))

// Imported after the mocks are set up.
const importRigModalRenders: Array<{ defaultName: string }> = []
jest.mock('./LightsLayout/components/ImportRigModal', () => ({
  __esModule: true,
  default: (props: { defaultName: string }) => {
    importRigModalRenders.push({ defaultName: props.defaultName })
    return null
  },
}))

import LightsLayout from './LightsLayout'
import { parseDmxLight } from '../../../photonics-dmx/helpers/fixtureParsing'

const fixture: DmxFixture = {
  id: 'f1',
  position: 0,
  fixture: FixtureTypes.RGB,
  label: 'PAR',
  name: 'PAR',
  isStrobeEnabled: false,
  group: '',
  channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 },
  universe: 0,
}

// The settled editor shape for a single-light, front-only, strobe-None layout: group 'front',
// position 1, and NO strobeValues.
const initialFront: RgbLight = {
  id: 'l1',
  fixtureId: 'f1',
  position: 1,
  fixture: FixtureTypes.RGB,
  label: 'PAR',
  name: 'PAR',
  isStrobeEnabled: false,
  group: 'front',
  channels: { masterDimmer: 1, red: 2, green: 3, blue: 4 },
  universe: 0,
  mount: 'floor',
}

const initialRig: DmxRig = {
  id: 'r1',
  name: 'Rig A',
  active: true,
  config: {
    numLights: 1,
    lightLayout: { id: 'front', label: 'Front only' },
    strobeType: ConfigStrobeType.None,
    frontLights: [initialFront],
    backLights: [],
    strobeLights: [],
  },
}

// Mimics backend normalization on read with a key on every light that the editor's raw config
// lacks, so raw-vs-normalized compares unequal.
function normalizeForTest(rig: DmxRig): DmxRig {
  const addStrobeValues = (lights: DmxLight[]): DmxLight[] =>
    lights.map((l) => ({ ...l, strobeValues: { ...DEFAULT_STROBE_CHANNEL_VALUES } }))
  return {
    ...rig,
    config: {
      ...rig.config,
      frontLights: addStrobeValues(rig.config.frontLights),
      backLights: addStrobeValues(rig.config.backLights),
      strobeLights: addStrobeValues(rig.config.strobeLights),
    },
  }
}

// A second rig on disk with three lights.
const otherRig: DmxRig = {
  id: 'r2',
  name: 'Rig B',
  active: false,
  config: {
    numLights: 3,
    lightLayout: { id: 'front', label: 'Front only' },
    strobeType: ConfigStrobeType.None,
    frontLights: [1, 2, 3].map((position) => ({
      ...initialFront,
      id: `b${position}`,
      position,
      channels: { masterDimmer: 100 + position * 4, red: 0, green: 0, blue: 0 },
    })),
    backLights: [],
    strobeLights: [],
  },
}

let lastSavedRig: DmxRig | null = null

beforeEach(() => {
  lastSavedRig = null
  formCommits.length = 0
  resetIpcApiMock()
  // Reads return the un-normalized rig until a save happens (page loads clean), then the normalized
  // rig, the canonical shape the dirty check compares against.
  getDmxRigsMock.mockImplementation(async () => [
    lastSavedRig ? normalizeForTest(lastSavedRig) : initialRig,
  ])
  getDmxRigMock.mockImplementation(async () =>
    lastSavedRig ? normalizeForTest(lastSavedRig) : initialRig,
  )
  saveDmxRigMock.mockImplementation(async (rig: DmxRig) => {
    lastSavedRig = rig
    return { success: true }
  })
})

afterEach(() => cleanup())

function renderPage() {
  return renderWithProviders(<LightsLayout />, {
    seed: (set) => {
      set(activeRigIdAtom, 'r1')
      set(dmxRigsAtom, [initialRig])
      // myValidDmxLightsAtom (the editor's usable fixtures) is derived from myDmxLightsAtom,
      // filtering to fixtures whose channels are all above 0, and the fixture below qualifies.
      set(myDmxLightsAtom, [fixture])
      set(lightingPrefsAtom, {})
    },
  }).store
}

describe('LightsLayout unsaved-changes flag', () => {
  it('clears the flag after a save even when the backend normalizes the saved config', async () => {
    const store = renderPage()

    // Page loads clean: both sides come from the same un-normalized read.
    await waitFor(() => expect(screen.getByText('Save Changes')).toBeEnabled())
    await waitFor(() => expect(pageHasUnsavedChanges()).toBe(false))

    await act(async () => {
      fireEvent.click(screen.getByText('Save Changes'))
    })
    await waitFor(() => expect(saveDmxRigMock).toHaveBeenCalled())

    // Mimic App.tsx's CONTROLLERS_RESTARTED handler reloading only dmxRigsAtom from the (now
    // normalized) backend. handleSaveChanges has already adopted the normalized config for the
    // editor too, so both sides agree and the flag stays clear.
    await act(async () => {
      store.set(dmxRigsAtom, await getDmxRigsMock())
    })

    await waitFor(() => expect(pageHasUnsavedChanges()).toBe(false))
  })
})

describe('LightsLayout against the DMX accessories', () => {
  it('notes an accessory on a rig channel', async () => {
    renderWithProviders(<LightsLayout />, {
      seed: (set) => {
        set(activeRigIdAtom, 'r1')
        set(dmxRigsAtom, [initialRig])
        set(myDmxLightsAtom, [fixture])
        set(lightingPrefsAtom, {})
        set(accessoriesAtom, [
          smokeMachine({ channels: [{ channel: 3, onValue: 255, offValue: 0 }] }),
        ])
      },
    })

    expect(await screen.findByText('Channel 3 is also used by the accessory Fogger.')).toBeVisible()
  })
})

describe('LightsLayout rig name main trims on save', () => {
  it('shows the stored name and leaves the page saved', async () => {
    saveDmxRigMock.mockImplementation(async (rig: DmxRig) => {
      lastSavedRig = { ...rig, name: rig.name.trim() }
      return { success: true }
    })
    const store = renderWithProviders(<LightsLayout />, {
      seed: (set) => {
        set(activeRigIdAtom, 'r1')
        set(dmxRigsAtom, [initialRig])
        set(myDmxLightsAtom, [fixture])
        set(lightingPrefsAtom, { advancedModeEnabled: true })
      },
    }).store
    await waitFor(() => expect(screen.getByText('Save Changes')).toBeEnabled())
    fireEvent.change(screen.getByLabelText('Rig name'), { target: { value: 'Rig A2 ' } })
    expect(pageHasUnsavedChanges()).toBe(true)

    await act(async () => {
      fireEvent.click(screen.getByText('Save Changes'))
    })
    await screen.findByText('Changes saved successfully!')
    await act(async () => {
      store.set(dmxRigsAtom, await getDmxRigsMock())
    })

    expect(screen.getByLabelText('Rig name')).toHaveValue('Rig A2')
    expect(pageHasUnsavedChanges()).toBe(false)
  })

  it('stores the trimmed name when the read after the save fails', async () => {
    getDmxRigsMock.mockImplementation(async () => {
      if (lastSavedRig) throw new Error('read failed')
      return [initialRig]
    })
    const store = renderWithProviders(<LightsLayout />, {
      seed: (set) => {
        set(activeRigIdAtom, 'r1')
        set(dmxRigsAtom, [initialRig])
        set(myDmxLightsAtom, [fixture])
        set(lightingPrefsAtom, { advancedModeEnabled: true })
      },
    }).store
    await waitFor(() => expect(screen.getByText('Save Changes')).toBeEnabled())
    fireEvent.change(screen.getByLabelText('Rig name'), { target: { value: 'Rig A2 ' } })

    await act(async () => {
      fireEvent.click(screen.getByText('Save Changes'))
    })
    await screen.findByText('Changes saved successfully!')

    expect(store.get(dmxRigsAtom).map((rig) => rig.name)).toEqual(['Rig A2'])
    expect(screen.getByLabelText('Rig name')).toHaveValue('Rig A2')
    expect(pageHasUnsavedChanges()).toBe(false)
  })

  it('keeps a name typed while the save runs', async () => {
    let answerSave!: () => void
    saveDmxRigMock.mockImplementation(
      (rig: DmxRig) =>
        new Promise<{ success: true }>((resolve) => {
          answerSave = () => {
            lastSavedRig = { ...rig, name: rig.name.trim() }
            resolve({ success: true })
          }
        }),
    )
    renderWithProviders(<LightsLayout />, {
      seed: (set) => {
        set(activeRigIdAtom, 'r1')
        set(dmxRigsAtom, [initialRig])
        set(myDmxLightsAtom, [fixture])
        set(lightingPrefsAtom, { advancedModeEnabled: true })
      },
    })
    await waitFor(() => expect(screen.getByText('Save Changes')).toBeEnabled())
    fireEvent.change(screen.getByLabelText('Rig name'), { target: { value: 'Rig A2 ' } })
    await act(async () => {
      fireEvent.click(screen.getByText('Save Changes'))
    })
    fireEvent.change(screen.getByLabelText('Rig name'), { target: { value: 'Rig A3' } })
    await act(async () => answerSave())
    await screen.findByText('Changes saved successfully!')

    expect(screen.getByLabelText('Rig name')).toHaveValue('Rig A3')
  })
})

describe('LightsLayout save confirmation', () => {
  afterEach(() => {
    jest.useRealTimers()
  })

  it('hides the confirmation after three seconds and leaves no timer once the page closes', async () => {
    jest.useFakeTimers()
    const view = renderWithProviders(<LightsLayout />, {
      seed: (set) => {
        set(activeRigIdAtom, 'r1')
        set(dmxRigsAtom, [initialRig])
        set(myDmxLightsAtom, [fixture])
        set(lightingPrefsAtom, {})
      },
    })
    await waitFor(() => expect(screen.getByText('Save Changes')).toBeEnabled())

    await act(async () => {
      fireEvent.click(screen.getByText('Save Changes'))
    })
    await screen.findByText('Changes saved successfully!')
    act(() => jest.advanceTimersByTime(3000))
    expect(screen.queryByText('Changes saved successfully!')).toBeNull()

    await act(async () => {
      fireEvent.click(screen.getByText('Save Changes'))
    })
    await screen.findByText('Changes saved successfully!')
    view.unmount()

    expect(jest.getTimerCount()).toBe(0)
  })
})

describe('LightsLayout save that answers after a rig switch', () => {
  it('keeps the rig the user switched to in the editor and holds Save while it waits', async () => {
    let answerSave!: () => void
    saveDmxRigMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          answerSave = () => resolve({ success: true })
        }) as never,
    )
    getDmxRigsMock.mockImplementation(async () => [initialRig, otherRig])
    getDmxRigMock.mockImplementation(async (id: string) => (id === 'r2' ? otherRig : initialRig))
    const { store } = renderWithProviders(<LightsLayout />, {
      seed: (set) => {
        set(activeRigIdAtom, 'r1')
        set(dmxRigsAtom, [initialRig, otherRig])
        set(myDmxLightsAtom, [fixture])
        set(lightingPrefsAtom, {})
      },
    })
    const save = await screen.findByText('Save Changes')
    await waitFor(() => expect(save).toBeEnabled())

    await act(async () => {
      fireEvent.click(save)
    })
    expect(save).toBeDisabled()
    act(() => {
      store.set(activeRigIdAtom, 'r2')
    })
    await screen.findByText('count-is-3')
    await act(async () => answerSave())

    expect(store.get(activeRigIdAtom)).toBe('r2')
    expect(screen.getByText('count-is-3')).toBeInTheDocument()
    await waitFor(() => expect(save).toBeEnabled())
  })
})

describe('LightsLayout import dialog', () => {
  it('does not build the import dialog until there is an import to name', async () => {
    // The dialog seeds its name field when it mounts. Kept mounted behind an isOpen prop it
    // seeded from nothing, so it later opened empty with Import unavailable. Rendering null while
    // closed hides that from the DOM, so the check is whether it was built at all.
    renderPage()
    await act(async () => {})

    expect(importRigModalRenders).toHaveLength(0)
  })

  it('offers Import Rig before any light templates exist', async () => {
    renderWithProviders(<LightsLayout />, {
      seed: (set) => {
        set(activeRigIdAtom, 'r1')
        set(dmxRigsAtom, [initialRig])
        set(myDmxLightsAtom, [])
        set(lightingPrefsAtom, { advancedModeEnabled: true })
      },
    })

    expect(screen.getByText('You need to configure some lights first.')).toBeInTheDocument()
    const importRig = screen.getByRole('button', { name: 'Import Rig' })
    await waitFor(() => expect(importRig).toBeEnabled())
    fireEvent.click(importRig)
    await waitFor(() => expect(ipcApi.pickRigImportFile).toHaveBeenCalledTimes(1))
  })
})

describe('LightsLayout saves lights the save check accepts', () => {
  const faultsInSavedLights = (): string[] => {
    if (!lastSavedRig) throw new Error('nothing was saved')
    const { frontLights, backLights, strobeLights } = lastSavedRig.config
    return [...frontLights, ...backLights, ...strobeLights].flatMap((light, i) => {
      const faults: string[] = []
      parseDmxLight(light, `lights[${i}]`, (message) => faults.push(message))
      return faults
    })
  }

  async function saveRig(rig: DmxRig): Promise<void> {
    getDmxRigsMock.mockImplementation(async () => [lastSavedRig ?? rig])
    getDmxRigMock.mockImplementation(async () => lastSavedRig ?? rig)
    renderWithProviders(<LightsLayout />, {
      seed: (set) => {
        set(activeRigIdAtom, rig.id)
        set(dmxRigsAtom, [rig])
        set(myDmxLightsAtom, [fixture])
        set(lightingPrefsAtom, {})
      },
    })
    await waitFor(() => expect(screen.getByText('Save Changes')).toBeEnabled())
    await act(async () => {
      fireEvent.click(screen.getByText('Save Changes'))
    })
    await waitFor(() => expect(saveDmxRigMock).toHaveBeenCalled())
  }

  it('saves a layout with strobe off', async () => {
    await saveRig(initialRig)

    expect(faultsInSavedLights()).toEqual([])
  })

  it('saves a dedicated strobe row built from an RGB template as an RGB light', async () => {
    const strobeRow: DmxLight = {
      ...initialFront,
      id: 's1',
      position: 2,
      group: 'strobe',
      isStrobeEnabled: true,
      channels: { masterDimmer: 5, red: 6, green: 7, blue: 8 },
    }
    await saveRig({
      ...initialRig,
      config: {
        ...initialRig.config,
        strobeType: ConfigStrobeType.Dedicated,
        strobeLights: [strobeRow],
      },
    })

    expect(lastSavedRig?.config.strobeLights).toEqual([
      expect.objectContaining({ fixture: FixtureTypes.RGB, isStrobeEnabled: true }),
    ])
    expect(faultsInSavedLights()).toEqual([])
  })
})

describe('LightsLayout edits made while a save runs', () => {
  it('keeps the edit in the editor and the page unsaved once the save answers', async () => {
    let answerSave!: () => void
    saveDmxRigMock.mockImplementation(
      (rig: DmxRig) =>
        new Promise<{ success: true }>((resolve) => {
          answerSave = () => {
            lastSavedRig = rig
            resolve({ success: true })
          }
        }),
    )
    renderPage()
    const save = await screen.findByText('Save Changes')
    await waitFor(() => expect(save).toBeEnabled())
    expect(pageHasUnsavedChanges()).toBe(false)

    await act(async () => {
      fireEvent.click(save)
    })
    expect(save).toBeDisabled()
    await act(async () => {
      fireEvent.click(screen.getByText('count-is-1'))
    })
    await waitFor(() => expect(pageHasUnsavedChanges()).toBe(true))
    await act(async () => answerSave())
    await waitFor(() => expect(save).toBeEnabled())

    expect(screen.getByText('count-is-2')).toBeInTheDocument()
    expect(pageHasUnsavedChanges()).toBe(true)
    expect(lastSavedRig?.config.numLights).toBe(1)
  })
})

describe('LightsLayout light count in a rig with dedicated strobes', () => {
  const lightAt = (position: number, master: number, group: 'front' | 'strobe'): RgbLight => ({
    ...initialFront,
    id: `${group}-${position}`,
    position,
    group,
    isStrobeEnabled: group === 'strobe',
    channels: { masterDimmer: master, red: master + 1, green: master + 2, blue: master + 3 },
  })

  const channelsOf = (light: DmxLight): number[] => Object.values(light.channels)

  async function raiseCountAndSave(rig: DmxRig, countShown: string): Promise<DmxRig> {
    getDmxRigsMock.mockImplementation(async () => [lastSavedRig ?? rig])
    getDmxRigMock.mockImplementation(async () => lastSavedRig ?? rig)
    renderWithProviders(<LightsLayout />, {
      seed: (set) => {
        set(activeRigIdAtom, rig.id)
        set(dmxRigsAtom, [rig])
        set(myDmxLightsAtom, [fixture])
        set(lightingPrefsAtom, {})
      },
    })
    const save = await screen.findByText('Save Changes')
    await waitFor(() => expect(save).toBeEnabled())
    await act(async () => {
      fireEvent.click(screen.getByText(countShown))
    })
    await act(async () => {
      fireEvent.click(save)
    })
    await waitFor(() => expect(lastSavedRig).not.toBeNull())
    return lastSavedRig!
  }

  it('addresses a light added to the count clear of the strobe lights', async () => {
    const saved = await raiseCountAndSave(
      {
        ...initialRig,
        config: {
          ...initialRig.config,
          numLights: 4,
          strobeType: ConfigStrobeType.Dedicated,
          frontLights: [1, 2, 3, 4].map((i) => lightAt(i, 1 + (i - 1) * 10, 'front')),
          strobeLights: [lightAt(5, 41, 'strobe')],
        },
      },
      'count-is-4',
    )

    const added = saved.config.frontLights.find((light) => light.position === 5)!
    expect(channelsOf(added)).toEqual([51, 52, 53, 54])
    expect(channelsOf(saved.config.strobeLights[0])).toEqual([41, 42, 43, 44])
  })

  it('addresses the first light of an empty count clear of the strobe lights', async () => {
    const saved = await raiseCountAndSave(
      {
        ...initialRig,
        config: {
          ...initialRig.config,
          numLights: 0,
          strobeType: ConfigStrobeType.Dedicated,
          frontLights: [],
          strobeLights: [lightAt(1, 1, 'strobe')],
        },
      },
      'count-is-null',
    )

    expect(channelsOf(saved.config.frontLights[0])).toEqual([11, 12, 13, 14])
  })
})

describe('LightsLayout before the rig read answers', () => {
  it('shows the form locked and takes no edit until the rig arrives', async () => {
    let answerRead!: () => void
    getDmxRigMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          answerRead = () => resolve(initialRig)
        }),
    )
    renderPage()
    await waitFor(() => expect(getDmxRigMock).toHaveBeenCalled())

    expect(screen.getByText('Loading the rig…')).toBeInTheDocument()
    const count = screen.getByText(/^count-is-/)
    expect(count).toBeDisabled()
    expect(screen.getByText('Save Changes')).toBeDisabled()
    fireEvent.click(count)
    await act(async () => answerRead())

    expect(screen.queryByText('Loading the rig…')).toBeNull()
    expect(screen.getByText('count-is-1')).toBeEnabled()
  })

  it('edits and saves the rig once its read answers', async () => {
    renderPage()
    const count = await screen.findByText('count-is-1')
    await waitFor(() => expect(count).toBeEnabled())

    await act(async () => {
      fireEvent.click(count)
    })
    await act(async () => {
      fireEvent.click(screen.getByText('Save Changes'))
    })

    await waitFor(() => expect(lastSavedRig?.config.numLights).toBe(2))
    expect(lastSavedRig?.id).toBe(initialRig.id)
  })
})

describe('LightsLayout unlocking once the rig read answers', () => {
  const countsShownWithSaveEnabled = (): Array<number | null> =>
    formCommits.filter((commit) => commit.saveEnabled).map((commit) => commit.count)

  it('enables Save only in a render whose form shows the rig', async () => {
    renderPage()
    await waitFor(() => expect(screen.getByText('Save Changes')).toBeEnabled())

    expect([...new Set(countsShownWithSaveEnabled())]).toEqual([1])
  })

  it('enables Save after a rig switch only in a render whose form shows the new rig', async () => {
    getDmxRigsMock.mockImplementation(async () => [initialRig, otherRig])
    getDmxRigMock.mockImplementation(async (id: string) => (id === 'r2' ? otherRig : initialRig))
    const store = renderPage()
    await waitFor(() => expect(screen.getByText('Save Changes')).toBeEnabled())
    formCommits.length = 0

    act(() => {
      store.set(activeRigIdAtom, 'r2')
    })
    await waitFor(() => expect(screen.getByText('count-is-3')).toBeEnabled())

    expect([...new Set(countsShownWithSaveEnabled())]).toEqual([3])
  })

  it('holds Save on a return to a rig until that return read answers', async () => {
    let answerReturnRead!: () => void
    let readsOfFirst = 0
    getDmxRigsMock.mockImplementation(async () => [initialRig, otherRig])
    getDmxRigMock.mockImplementation((id: string) => {
      if (id === 'r2') return new Promise<DmxRig>(() => {})
      readsOfFirst += 1
      if (readsOfFirst === 1) return Promise.resolve(initialRig)
      return new Promise<DmxRig>((resolve) => {
        answerReturnRead = () => resolve(initialRig)
      })
    })
    const store = renderPage()
    await waitFor(() => expect(screen.getByText('Save Changes')).toBeEnabled())
    fireEvent.click(screen.getByText('count-is-1'))

    act(() => {
      store.set(activeRigIdAtom, 'r2')
    })
    act(() => {
      store.set(activeRigIdAtom, 'r1')
    })
    await waitFor(() => expect(readsOfFirst).toBe(2))

    expect(screen.getByText('Save Changes')).toBeDisabled()
    expect(screen.getByText('count-is-2')).toBeDisabled()
    await act(async () => answerReturnRead())
    await waitFor(() => expect(screen.getByText('count-is-1')).toBeEnabled())
    expect(screen.getByText('Save Changes')).toBeEnabled()
  })
})

describe('LightsLayout save whose restart fails', () => {
  it('says the lights did not restart and shows no saved confirmation', async () => {
    saveDmxRigMock.mockImplementation(async (rig: DmxRig) => {
      lastSavedRig = rig
      return { success: true, restartError: 'sender failed' }
    })
    const store = renderPage()
    await waitFor(() => expect(screen.getByText('Save Changes')).toBeEnabled())

    await act(async () => {
      fireEvent.click(screen.getByText('Save Changes'))
    })
    await waitFor(() => expect(store.get(toastsAtom)).toHaveLength(1))

    expect(store.get(toastsAtom)[0]).toEqual(
      expect.objectContaining({
        message: 'Saved, but the lights did not restart. sender failed',
        type: 'error',
      }),
    )
    expect(screen.queryByText('Changes saved successfully!')).toBeNull()
  })
})
