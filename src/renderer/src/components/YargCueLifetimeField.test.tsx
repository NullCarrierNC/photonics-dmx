/** @jest-environment jsdom */
import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { renderWithProviders } from '@renderer/tests/helpers/renderWithProviders'
import { resetIpcApiMock } from '@renderer/tests/helpers/ipcApiMock'
import * as ipcApi from '../ipcApi'
import YargCueLifetimeField from './YargCueLifetimeField'

jest.mock(
  '../ipcApi',
  () =>
    jest.requireActual<typeof import('@renderer/tests/helpers/ipcApiMock')>(
      '@renderer/tests/helpers/ipcApiMock',
    ).ipcApiMock,
)

const load = jest.mocked(ipcApi.getYargCueMaxLifetimeMs)
const save = jest.mocked(ipcApi.setYargCueMaxLifetimeMs)

async function renderField(): Promise<HTMLInputElement> {
  renderWithProviders(<YargCueLifetimeField className="" />)
  await waitFor(() => expect(load).toHaveBeenCalled())
  const field = screen.getByLabelText('YARG Cue Max Lifetime')
  if (!(field instanceof HTMLInputElement)) throw new Error('the lifetime field is not an input')
  await waitFor(() => expect(field).toHaveValue(45))
  return field
}

describe('YargCueLifetimeField', () => {
  beforeEach(() => {
    resetIpcApiMock()
    load.mockResolvedValue({ success: true, lifetimeMs: 45000 })
    save.mockResolvedValue({ success: true, lifetimeMs: 30000 })
  })

  it('shows the stored lifetime in seconds and saves a new one in milliseconds', async () => {
    const field = await renderField()

    fireEvent.change(field, { target: { value: '30' } })
    fireEvent.blur(field)

    await waitFor(() => expect(save).toHaveBeenCalledWith(30000))
    await waitFor(() => expect(field).toHaveValue(30))
  })

  it('says Stage Kit priority keeps tracked songs in the Stage Kit group', async () => {
    await renderField()

    expect(
      screen.getByText(/Prefer for tracked, tracked songs keep the Stage Kit group/),
    ).toBeInTheDocument()
  })

  it('shows the saved lifetime again when the save is refused', async () => {
    save.mockResolvedValue({ success: false, error: 'read only' })
    const field = await renderField()

    fireEvent.change(field, { target: { value: '30' } })
    fireEvent.blur(field)

    await waitFor(() => expect(field).toHaveValue(45))
    expect(screen.getByRole('alert')).toHaveTextContent('Could not save the cue max lifetime.')
  })

  it.each([
    ['refused', () => load.mockResolvedValue({ success: false, error: 'read only' })],
    ['rejected', () => load.mockRejectedValue(new Error('offline'))],
  ])('disables the field and says so when the read is %s', async (_, failRead) => {
    failRead()
    renderWithProviders(<YargCueLifetimeField className="" />)
    await screen.findByText('Could not load this setting.')

    const field = screen.getByLabelText('YARG Cue Max Lifetime')
    expect(field).toBeDisabled()
    expect(field).toHaveAccessibleDescription('Could not load this setting.')
  })
})
