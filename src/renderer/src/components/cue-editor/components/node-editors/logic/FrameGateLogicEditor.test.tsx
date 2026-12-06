/** @jest-environment jsdom */
import { describe, expect, it, jest } from '@jest/globals'
import { fireEvent, render, screen } from '@testing-library/react'
import type { FrameGateLogicNode } from '../../../../../../../photonics-dmx/cues/types/nodeCueTypes'
import FrameGateLogicEditor from './FrameGateLogicEditor'

const variables = [{ name: 'open_ms', type: 'number', scope: 'cue' as const }]

function renderGate(over: Partial<FrameGateLogicNode> = {}) {
  const updateNode = jest.fn()
  const node: FrameGateLogicNode = {
    id: 'fg',
    type: 'logic',
    logicType: 'frame-gate',
    divisor: { source: 'literal', value: 4 },
    ...over,
  }
  render(
    <FrameGateLogicEditor node={node} availableVariables={variables} updateNode={updateNode} />,
  )
  return updateNode
}

const timeBase = () => screen.getByRole('combobox', { name: 'Time base' })

describe('FrameGateLogicEditor', () => {
  it('counts frames with only a divisor when no time base is set', () => {
    renderGate()

    expect(timeBase()).toHaveDisplayValue('Frames')
    expect(screen.getByLabelText('Divisor (fire every N frames)')).toBeInTheDocument()
    expect(screen.queryByRole('spinbutton', { name: /^Open fraction/ })).not.toBeInTheDocument()
  })

  it('writes the ms time base when chosen', () => {
    const updateNode = renderGate()

    fireEvent.change(timeBase(), { target: { value: 'ms' } })

    expect(updateNode).toHaveBeenLastCalledWith({ timeBase: 'ms' })
  })

  it('clears the time base and the open span fields when frames is chosen', () => {
    const updateNode = renderGate({ timeBase: 'ms', assignOpenMs: 'open_ms' })

    fireEvent.change(timeBase(), { target: { value: 'frames' } })

    expect(updateNode).toHaveBeenLastCalledWith({
      timeBase: undefined,
      openFraction: undefined,
      assignOpenMs: undefined,
    })
  })

  it('shows the period and the open span fields on the ms time base', () => {
    const updateNode = renderGate({ timeBase: 'ms', divisor: { source: 'literal', value: 200 } })

    expect(screen.getByLabelText('Period (fire once every N ms)')).toHaveValue(200)
    expect(screen.getByRole('spinbutton', { name: /^Open fraction/ })).toHaveAttribute(
      'placeholder',
      'Default',
    )
    fireEvent.change(screen.getByLabelText(/^Assign Open Span To/), {
      target: { value: 'open_ms' },
    })
    expect(updateNode).toHaveBeenLastCalledWith({ assignOpenMs: 'open_ms' })
  })
})
