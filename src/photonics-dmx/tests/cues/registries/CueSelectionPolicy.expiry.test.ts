import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import {
  CueGroupCatalog,
  type LightingCueGroupCatalog,
} from '../../../cues/registries/CueGroupCatalog'
import { CueSelectionPolicy } from '../../../cues/registries/CueSelectionPolicy'
import { CueStyle, type INetCue } from '../../../cues/interfaces/INetCue'
import type { ICueGroup } from '../../../cues/interfaces/INetCueGroup'
import { CueType } from '../../../cues/types/cueTypes'

function verseCue(groupId: string) {
  return {
    cueId: CueType.Verse,
    id: `${groupId}-verse`,
    style: CueStyle.Primary,
    execute: () => {},
    retire: () => {},
  } satisfies INetCue
}

const group = (id: string): ICueGroup => ({
  id,
  name: id,
  cues: new Map<CueType, INetCue>([[CueType.Verse, verseCue(id)]]),
})

describe('CueSelectionPolicy cue expiry', () => {
  let catalog: LightingCueGroupCatalog
  let policy: CueSelectionPolicy

  const pickedGroup = (trackMode: 'tracked' | 'autogen' = 'tracked'): string | undefined =>
    policy.selectCue(CueType.Verse, trackMode)?.id.split('-')[0]

  beforeEach(() => {
    catalog = new CueGroupCatalog<CueType, INetCue, ICueGroup>()
    catalog.register(group('g1'))
    catalog.register(group('g2'))
    catalog.setActiveGroups(['g1', 'g2'])
    policy = new CueSelectionPolicy(catalog)
    policy.setStageKitPriority('random')
    jest.spyOn(Math, 'random').mockReturnValue(0)
  })

  it('moves a held cue to another group, then holds it there', () => {
    expect(pickedGroup()).toBe('g1')
    expect(pickedGroup()).toBe('g1')

    policy.expireSelection(CueType.Verse)

    expect(pickedGroup()).toBe('g2')
    expect(pickedGroup()).toBe('g2')
  })

  it('keeps the only group that serves the cue', () => {
    catalog.setActiveGroups(['g1'])
    expect(pickedGroup()).toBe('g1')

    policy.expireSelection(CueType.Verse)

    expect(pickedGroup()).toBe('g1')
  })

  it('keeps the song group under Once Per Song', () => {
    policy.setCueGroupSelectionMode('oncePerSong')
    policy.onSongStart()
    expect(pickedGroup()).toBe('g1')

    policy.expireSelection(CueType.Verse)

    expect(pickedGroup()).toBe('g1')
  })

  it('keeps the Stage Kit group while Stage Kit priority serves tracked cues', () => {
    catalog.designateDefaults({ isStageKit: true }, 'g1')
    policy.setStageKitPriority('prefer-for-tracked')
    expect(pickedGroup()).toBe('g1')

    policy.expireSelection(CueType.Verse)

    expect(pickedGroup()).toBe('g1')
  })

  it('moves a held autogen cue off the Stage Kit group under Prefer for tracked', () => {
    catalog.designateDefaults({ isStageKit: true }, 'g1')
    policy.setStageKitPriority('prefer-for-tracked')
    expect(pickedGroup('autogen')).toBe('g1')

    policy.expireSelection(CueType.Verse)

    expect(pickedGroup('autogen')).toBe('g2')
  })
})
