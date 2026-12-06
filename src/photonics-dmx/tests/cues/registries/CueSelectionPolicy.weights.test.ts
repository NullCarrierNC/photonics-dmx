import * as fs from 'fs'
import * as path from 'path'
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import {
  CueGroupCatalog,
  type LightingCueGroupCatalog,
} from '../../../cues/registries/CueGroupCatalog'
import { CueSelectionPolicy } from '../../../cues/registries/CueSelectionPolicy'
import { CueStyle, type INetCue } from '../../../cues/interfaces/INetCue'
import type { ICueGroup } from '../../../cues/interfaces/INetCueGroup'
import { CueType } from '../../../cues/types/cueTypes'

class MockCue implements INetCue {
  constructor(private readonly name: string) {}
  get cueId(): string {
    return this.name
  }
  get id(): string {
    return this.name
  }
  style = CueStyle.Primary
  description = 'Mock cue'
  async execute(): Promise<void> {}
  onStop(): void {}
  onPause(): void {}
  retire(): void {}
}

const group = (id: string, cueTypes: CueType[]): ICueGroup => ({
  id,
  name: id,
  cues: new Map<CueType, INetCue>(cueTypes.map((t) => [t, new MockCue(`${id}-${t}`)])),
})

describe('CueSelectionPolicy group weights', () => {
  let catalog: LightingCueGroupCatalog
  let policy: CueSelectionPolicy

  beforeEach(() => {
    catalog = new CueGroupCatalog<CueType, INetCue, ICueGroup>()
    catalog.register(group('groupA', [CueType.Chorus, CueType.Verse]))
    catalog.register(group('groupB', [CueType.Chorus, CueType.Verse]))
    catalog.register(group('groupC', [CueType.Chorus]))
    catalog.setActiveGroups(['groupA', 'groupB', 'groupC'])
    policy = new CueSelectionPolicy(catalog)
    policy.setStageKitPriority('random')
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('picks a fresh cue by group weight', () => {
    policy.setGroupWeights({ groupA: 10, groupB: 80, groupC: 10 })
    jest.spyOn(Math, 'random').mockReturnValue(0.85)
    expect(policy.selectCue(CueType.Chorus)!.cueId).toBe('groupB-Chorus')
  })

  it('shares the weights out over the groups that have the cue', () => {
    policy.setGroupWeights({ groupA: 20, groupB: 20, groupC: 60 })
    jest.spyOn(Math, 'random').mockReturnValue(0.49)
    expect(policy.selectCue(CueType.Verse)!.cueId).toBe('groupA-Verse')
  })

  it('serves a cue from a group weighted 0 when no other active group has it', () => {
    policy.setGroupWeights({ groupA: 0, groupB: 0, groupC: 0 })
    catalog.setActiveGroups(['groupC'])
    expect(policy.selectCue(CueType.Chorus)!.cueId).toBe('groupC-Chorus')
  })

  it('keeps an expired cue in its group when the only other group with it is weighted 0', () => {
    policy.setGroupWeights({ groupA: 50, groupB: 0 })
    expect(policy.selectCue(CueType.Verse)!.cueId).toBe('groupA-Verse')

    policy.expireSelection(CueType.Verse)

    expect(policy.selectCue(CueType.Verse)!.cueId).toBe('groupA-Verse')
  })

  it('moves an expired cue to another group weighted above 0', () => {
    policy.setGroupWeights({ groupA: 50, groupB: 50, groupC: 0 })
    jest.spyOn(Math, 'random').mockReturnValue(0)
    expect(policy.selectCue(CueType.Chorus)!.cueId).toBe('groupA-Chorus')

    policy.expireSelection(CueType.Chorus)

    expect(policy.selectCue(CueType.Chorus)!.cueId).toBe('groupB-Chorus')
  })

  it('rolls the Preferred Cue List before the weights', () => {
    policy.setGroupWeights({ groupA: 100, groupB: 0, groupC: 0 })
    policy.setPreferredCueList([{ cueType: CueType.Chorus, groupId: 'groupB', percent: 50 }])
    jest.spyOn(Math, 'random').mockReturnValue(0.1)
    expect(policy.selectCue(CueType.Chorus)!.cueId).toBe('groupB-Chorus')
  })

  it('picks among candidates by weight for a caller that rotates groups', () => {
    policy.setGroupWeights({ groupA: 0, groupB: 50 })
    expect(policy.pickGroup(['groupA', 'groupB'])).toBe('groupB')
    expect(policy.pickGroup([])).toBeUndefined()
  })

  it('keeps the weights through a reset', () => {
    policy.setGroupWeights({ groupA: 0, groupB: 50, groupC: 0 })
    policy.reset()
    policy.setStageKitPriority('random')
    jest.spyOn(Math, 'random').mockReturnValue(0)
    expect(policy.selectCue(CueType.Chorus)!.cueId).toBe('groupB-Chorus')
  })
})

const BUNDLED_YARG = path.resolve(
  __dirname,
  '../../../../../resources/defaults/node-data/cues/yarg',
)

interface BundledGroupFile {
  group: { id: string; isDefault?: boolean; isStageKit?: boolean }
  cues: { cueType: CueType; style: CueStyle }[]
}

/** A bundled YARG group's cue types and styles, each cue named `group:cueType`. */
function registerBundled(catalog: LightingCueGroupCatalog, file: string): void {
  const data: BundledGroupFile = JSON.parse(
    fs.readFileSync(path.join(BUNDLED_YARG, `${file}.json`), 'utf8'),
  )
  const id = data.group.id
  const cues = new Map<CueType, INetCue>(
    data.cues.map(({ cueType, style }) => [
      cueType,
      { cueId: cueType, id: `${id}:${cueType}`, style, execute: async () => {}, retire: () => {} },
    ]),
  )
  catalog.register({ id, name: id, cues })
  catalog.designateDefaults(data.group, id)
}

describe('CueSelectionPolicy group weights under Once Per Song', () => {
  let catalog: LightingCueGroupCatalog
  let policy: CueSelectionPolicy

  const groupOf = (cueType: CueType): string | undefined =>
    policy.selectCue(cueType)?.id.split(':')[0]

  beforeEach(() => {
    catalog = new CueGroupCatalog<CueType, INetCue, ICueGroup>()
    for (const file of ['yarg-fade', 'yarg-stagekit', 'stage-kit-alt-1']) {
      registerBundled(catalog, file)
    }
    catalog.setActiveGroups(['yarg-fade', 'yarg-stagekit', 'stage-kit-alt-1'])
    policy = new CueSelectionPolicy(catalog)
    policy.setStageKitPriority('random')
    policy.setGroupWeights({ 'yarg-fade': 0, 'yarg-stagekit': 50 })
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('locks the song to a group above 0 when it opens on a cue only a group weighted 0 has', () => {
    policy.setCueGroupSelectionMode('oncePerSong')
    const random = jest.spyOn(Math, 'random')
    for (const roll of [0, 0.5, 0.999]) {
      random.mockReturnValue(roll)
      policy.onSongStart()

      expect(groupOf(CueType.Verse)).toBe('yarg-fade')
      expect(groupOf(CueType.Verse)).toBe('yarg-fade')
      expect(groupOf(CueType.Intro)).toBe('yarg-stagekit')
      expect(groupOf(CueType.Default)).toBe('yarg-stagekit')
      expect(groupOf(CueType.Harmony)).toBe('yarg-stagekit')
      expect(groupOf(CueType.Verse)).toBe('yarg-fade')

      policy.onSongEnd()
    }
  })

  it('locks the song to the group of an opener a group above 0 has', () => {
    policy.setCueGroupSelectionMode('oncePerSong')
    policy.onSongStart()
    jest.spyOn(Math, 'random').mockReturnValue(0.999)

    expect(groupOf(CueType.Intro)).toBe('yarg-stagekit')
    expect(groupOf(CueType.Harmony)).toBe('yarg-stagekit')
    expect(groupOf(CueType.Sweep)).toBe('yarg-stagekit')
  })

  it('leaves a mid-song switch to Once Per Song unlocked while a group weighted 0 plays', () => {
    policy.onSongStart()
    jest.spyOn(Math, 'random').mockReturnValue(0.999)
    expect(groupOf(CueType.Verse)).toBe('yarg-fade')

    policy.setCueGroupSelectionMode('oncePerSong')

    expect(groupOf(CueType.Intro)).toBe('yarg-stagekit')
    expect(groupOf(CueType.Harmony)).toBe('yarg-stagekit')
  })

  it('locks the song to its opener group when every group is weighted 0', () => {
    policy.setGroupWeights({ 'yarg-fade': 0, 'yarg-stagekit': 0, 'stage-kit-alt-1': 0 })
    policy.setCueGroupSelectionMode('oncePerSong')
    policy.onSongStart()
    jest.spyOn(Math, 'random').mockReturnValue(0.999)

    expect(groupOf(CueType.Verse)).toBe('yarg-fade')
    expect(groupOf(CueType.Intro)).toBe('yarg-fade')
    expect(groupOf(CueType.Harmony)).toBe('yarg-fade')
  })
})
