/** @jest-environment jsdom */
import { describe, expect, it, jest } from '@jest/globals'
import { fireEvent, render, screen } from '@testing-library/react'
import CueMetadataForm from './CueMetadataForm'
import { CueType } from '../../../../../photonics-dmx/cues/types/cueTypeCatalog'
import type { NetNodeCueDefinition } from '../../../../../photonics-dmx/cues/types/nodeCueTypes'

function lightingCue(cueType: CueType): NetNodeCueDefinition {
  return {
    id: 'cue',
    name: 'Cue',
    kind: 'lighting',
    cueType,
    style: 'primary',
    nodes: { events: [], actions: [] },
    connections: [],
    layout: { nodePositions: {} },
  }
}

function renderForm(cueType: CueType) {
  const onCueMetadataChange = jest.fn()
  render(
    <CueMetadataForm
      filename="user.json"
      group={null}
      currentCue={lightingCue(cueType)}
      availableCueTypes={[CueType.Chorus, CueType.Strobe_Fast, CueType.StarPower]}
      activeMode="yarg"
      editorMode="cue"
      onGroupChange={jest.fn()}
      onCueMetadataChange={onCueMetadataChange}
    />,
  )
  return { onCueMetadataChange }
}

describe('CueMetadataForm cue style', () => {
  it('offers the style of a look', () => {
    renderForm(CueType.Chorus)
    expect(screen.getByRole('combobox', { name: 'Cue Style' })).toBeDefined()
  })

  it.each([CueType.Strobe_Fast, CueType.StarPower])(
    'shows a %s cue as secondary with no style to pick',
    (cueType) => {
      renderForm(cueType)
      expect(screen.queryByRole('combobox', { name: 'Cue Style' })).toBeNull()
      expect(screen.getByText('Secondary')).toBeDefined()
    },
  )

  it.each([CueType.Strobe_Fast, CueType.StarPower])(
    'makes a cue secondary when its trigger becomes %s',
    (cueType) => {
      const { onCueMetadataChange } = renderForm(CueType.Chorus)
      fireEvent.change(screen.getByRole('combobox', { name: 'Game Event Trigger' }), {
        target: { value: cueType },
      })
      expect(onCueMetadataChange).toHaveBeenCalledWith({ cueType, style: 'secondary' })
    },
  )
})
