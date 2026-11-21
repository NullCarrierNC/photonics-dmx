/** @jest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { emitIpc } from '@renderer/tests/helpers/ipcListenerStub'
import { RENDERER_RECEIVE } from '../../../../shared/ipcChannels'
import * as ipcApi from '../../ipcApi'
import {
  CueGroupWeightsPanel,
  picksShare,
  type CueGroupWeightsSource,
} from './CueGroupWeightsPanel'

jest.mock(
  '../../ipcApi',
  () =>
    jest.requireActual<typeof import('@renderer/tests/helpers/ipcApiMock')>(
      '@renderer/tests/helpers/ipcApiMock',
    ).ipcApiMock,
)
jest.mock(
  '../../utils/ipcHelpers',
  () =>
    jest.requireActual<typeof import('@renderer/tests/helpers/ipcListenerStub')>(
      '@renderer/tests/helpers/ipcListenerStub',
    ).ipcListenerStub,
)

const CHANGED = RENDERER_RECEIVE.YARG_CUE_GROUPS_CHANGED

const GROUPS = [
  { id: 'alpha', name: 'Alpha' },
  { id: 'beta', name: 'Beta' },
  { id: 'gamma', name: 'Gamma' },
]

function fakeSource(enabled = ['alpha', 'beta']) {
  return {
    key: 'test',
    label: 'test',
    getGroups: jest.fn<CueGroupWeightsSource['getGroups']>(async () => GROUPS),
    getEnabled: jest.fn<CueGroupWeightsSource['getEnabled']>(async () => enabled),
    changedEvent: CHANGED,
  } satisfies CueGroupWeightsSource
}

function renderPanel(source: CueGroupWeightsSource) {
  return renderWithProviders(
    <CueGroupWeightsPanel
      source={source}
      cueDomain="yarg"
      title="Test Group Weights"
      description="Weight the groups."
    />,
  )
}

const weightField = (group: string) =>
  screen.getByRole('spinbutton', { name: `Weight for ${group}` })

const commit = (field: HTMLElement, value: string) => {
  fireEvent.change(field, { target: { value } })
  fireEvent.blur(field)
}

beforeEach(() => {
  jest.mocked(ipcApi.getCueGroupWeights).mockResolvedValue({})
  jest.mocked(ipcApi.setCueGroupWeights).mockResolvedValue({ success: true })
})

afterEach(() => {
  cleanup()
  jest.clearAllMocks()
})

describe('CueGroupWeightsPanel', () => {
  it('lists the enabled groups at the default weight with an equal share each', async () => {
    renderPanel(fakeSource())
    expect(await screen.findByText('Alpha')).toBeInTheDocument()
    expect(screen.queryByText('Gamma')).not.toBeInTheDocument()
    expect(weightField('Alpha')).toHaveValue(50)
    expect(screen.getAllByText('50% of the weight')).toHaveLength(2)
    expect(ipcApi.getCueGroupWeights).toHaveBeenCalledWith('yarg')
  })

  it('lists a group named after an object member at the default weight', async () => {
    const source = fakeSource(['alpha', 'constructor'])
    source.getGroups.mockResolvedValue([...GROUPS, { id: 'constructor', name: 'Builder' }])
    renderPanel(source)
    expect(await screen.findByText('Builder')).toBeInTheDocument()
    expect(weightField('Builder')).toHaveValue(50)
    expect(screen.getAllByText('50% of the weight')).toHaveLength(2)
  })

  it('saves a changed weight with the stored ones and shows the new shares', async () => {
    jest.mocked(ipcApi.getCueGroupWeights).mockResolvedValue({ gamma: 10 })
    renderPanel(fakeSource())
    await screen.findByText('Alpha')

    commit(weightField('Alpha'), '100')

    await waitFor(() =>
      expect(ipcApi.setCueGroupWeights).toHaveBeenCalledWith('yarg', { gamma: 10, alpha: 100 }),
    )
    expect(await screen.findByText('67% of the weight')).toBeInTheDocument()
    expect(screen.getByText('33% of the weight')).toBeInTheDocument()
  })

  it('names a group weighted 0 a last resort', async () => {
    jest.mocked(ipcApi.getCueGroupWeights).mockResolvedValue({ beta: 0 })
    renderPanel(fakeSource())
    expect(await screen.findByText('last resort')).toBeInTheDocument()
    expect(screen.getByText('100% of the weight')).toBeInTheDocument()
  })

  it('resets every group to the default weight', async () => {
    jest.mocked(ipcApi.getCueGroupWeights).mockResolvedValue({ alpha: 90 })
    renderPanel(fakeSource())
    fireEvent.click(await screen.findByRole('button', { name: 'Reset to default weights' }))
    await waitFor(() => expect(ipcApi.setCueGroupWeights).toHaveBeenCalledWith('yarg', {}))
    expect(screen.getByRole('button', { name: 'Reset to default weights' })).toBeDisabled()
  })

  it('resets the shown groups and keeps the weight of a hidden group', async () => {
    jest.mocked(ipcApi.getCueGroupWeights).mockResolvedValue({ alpha: 90, gamma: 80 })
    renderPanel(fakeSource())
    fireEvent.click(await screen.findByRole('button', { name: 'Reset to default weights' }))
    await waitFor(() =>
      expect(ipcApi.setCueGroupWeights).toHaveBeenCalledWith('yarg', { gamma: 80 }),
    )
    expect(screen.getByRole('button', { name: 'Reset to default weights' })).toBeDisabled()
  })

  describe('with the YARG Stage Kit groups shown', () => {
    const YARG_GROUPS = [
      { id: 'yarg-stagekit', name: 'Stage Kit' },
      { id: 'stage-kit-alt-1', name: 'Stage Kit Alt 1' },
      { id: 'yarg-fade', name: 'Fade' },
      { id: 'yarg-sweeps', name: 'Sweeps' },
      { id: 'yarg-wash', name: 'Wash' },
    ]
    const yargSource = () => {
      const source = fakeSource(YARG_GROUPS.map((g) => g.id))
      source.getGroups.mockResolvedValue(YARG_GROUPS)
      return source
    }

    it('shows the Stage Kit groups at 60 and the rest at 50 with reset disabled', async () => {
      renderPanel(yargSource())
      await screen.findByText('Stage Kit')
      expect(weightField('Stage Kit')).toHaveValue(60)
      expect(weightField('Stage Kit Alt 1')).toHaveValue(60)
      for (const name of ['Fade', 'Sweeps', 'Wash']) expect(weightField(name)).toHaveValue(50)
      expect(screen.getAllByText('22% of the weight')).toHaveLength(2)
      expect(screen.getAllByText('19% of the weight')).toHaveLength(3)
      expect(screen.getByRole('button', { name: 'Reset to default weights' })).toBeDisabled()
    })

    it('enables reset for a stored 50 on Stage Kit and resets it to 60', async () => {
      jest.mocked(ipcApi.getCueGroupWeights).mockResolvedValue({ 'yarg-stagekit': 50 })
      renderPanel(yargSource())
      await screen.findByText('Stage Kit')
      expect(weightField('Stage Kit')).toHaveValue(50)

      fireEvent.click(screen.getByRole('button', { name: 'Reset to default weights' }))

      await waitFor(() => expect(ipcApi.setCueGroupWeights).toHaveBeenCalledWith('yarg', {}))
      await waitFor(() => expect(weightField('Stage Kit')).toHaveValue(60))
      expect(screen.getByRole('button', { name: 'Reset to default weights' })).toBeDisabled()
    })
  })

  it('shows a refused save and keeps the stored weight', async () => {
    jest.mocked(ipcApi.setCueGroupWeights).mockResolvedValue({ success: false, error: 'no' })
    renderPanel(fakeSource())
    await screen.findByText('Alpha')

    commit(weightField('Alpha'), '80')

    expect((await screen.findByRole('alert')).textContent).toContain(
      'Could not save the test group weights.',
    )
    await waitFor(() => expect(weightField('Alpha')).toHaveValue(50))
  })

  it('shares the weight among the groups that can win and marks the rest never picked', async () => {
    renderWithProviders(
      <CueGroupWeightsPanel
        source={fakeSource(['alpha', 'beta', 'gamma'])}
        cueDomain="audio"
        title="Test Group Weights"
        description="Weight the groups."
        canWin={(group) => group.id !== 'gamma'}
        shareLabel={picksShare}
      />,
    )
    expect(await screen.findByText('never picked')).toBeInTheDocument()
    expect(screen.getAllByText('about 50% of picks')).toHaveLength(2)
  })

  it('marks every group never picked when none can win', async () => {
    renderWithProviders(
      <CueGroupWeightsPanel
        source={fakeSource()}
        cueDomain="audio"
        title="Test Group Weights"
        description="Weight the groups."
        canWin={() => false}
      />,
    )
    expect(await screen.findByText('Alpha')).toBeInTheDocument()
    expect(screen.getAllByText('never picked')).toHaveLength(2)
  })

  it('asks for a second group while fewer than two are enabled', async () => {
    renderPanel(fakeSource(['alpha']))
    expect(
      await screen.findByText('Enable two or more groups to weight them against each other.'),
    ).toBeInTheDocument()
    expect(screen.queryByRole('spinbutton')).not.toBeInTheDocument()
  })

  it('reads the groups and weights again when the domain changes elsewhere', async () => {
    const source = fakeSource()
    renderPanel(source)
    await screen.findByText('Alpha')

    source.getEnabled.mockResolvedValue(['alpha', 'beta', 'gamma'])
    jest.mocked(ipcApi.getCueGroupWeights).mockResolvedValue({ gamma: 0 })
    emitIpc(CHANGED, undefined)

    expect(await screen.findByText('Gamma')).toBeInTheDocument()
    expect(screen.getByText('last resort')).toBeInTheDocument()
  })
})
