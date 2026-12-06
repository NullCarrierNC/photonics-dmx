/** @jest-environment jsdom */
import { describe, expect, it, jest } from '@jest/globals'
import { fireEvent, render, screen } from '@testing-library/react'
import type { StopEffectLogicNode } from '../../../../../../../photonics-dmx/cues/types/nodeCueTypes'
import StopEffectLogicEditor from './StopEffectLogicEditor'

const raisers = [
  { value: 'burst-1', label: 'Burst (burst-1): Star Power Burst' },
  { value: 'breathe-1', label: 'Breathe (breathe-1): Star Power Breathe' },
]

function renderStop(raiserId = '') {
  const updateNode = jest.fn()
  const node: StopEffectLogicNode = {
    id: 'stop',
    type: 'logic',
    logicType: 'stop-effect',
    raiserId,
  }
  render(<StopEffectLogicEditor node={node} availableRaisers={raisers} updateNode={updateNode} />)
  return updateNode
}

const picker = () => screen.getByRole('combobox', { name: 'Effect Raiser' })

describe('StopEffectLogicEditor', () => {
  it("offers the cue's effect raisers after an empty choice", () => {
    renderStop()

    const options = Array.from(picker().querySelectorAll('option')).map((o) => o.textContent)
    expect(options).toEqual([
      '-- Select Effect Raiser --',
      'Burst (burst-1): Star Power Burst',
      'Breathe (breathe-1): Star Power Breathe',
    ])
    expect(picker()).toHaveValue('')
  })

  it('writes the chosen raiser id', () => {
    const updateNode = renderStop()

    fireEvent.change(picker(), { target: { value: 'breathe-1' } })

    expect(updateNode).toHaveBeenLastCalledWith({ raiserId: 'breathe-1' })
  })

  it('keeps showing a stored id the cue has no raiser for, with a warning', () => {
    renderStop('gone')

    expect(picker()).toHaveValue('gone')
    expect(picker()).not.toHaveAttribute('aria-invalid')
    expect(picker()).toHaveAccessibleDescription(
      "'gone' is not an effect raiser here, so this stops nothing",
    )
  })

  it('asks for a raiser while none is chosen', () => {
    renderStop()

    expect(screen.getByText('Select an effect raiser')).toBeInTheDocument()
  })
})
