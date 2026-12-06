// Controllable monotonic clock (the `mock`-prefixed binding is read on every call).
let mockNowMs = 100000
jest.mock('../../../shared/time', () => ({
  monotonicNowMs: () => mockNowMs,
}))

import {
  CueGroupCatalog,
  type LightingCueGroupCatalog,
} from '../../cues/registries/CueGroupCatalog'
import { CueSelectionPolicy, CueStateUpdate } from '../../cues/registries/CueSelectionPolicy'
import { INetCue, CueStyle } from '../../cues/interfaces/INetCue'
import { ICueGroup } from '../../cues/interfaces/INetCueGroup'
import { CueData, CueType } from '../../cues/types/cueTypes'
import { ILightingController } from '../../controllers/sequencer/interfaces'
import { DmxLightManager } from '../../controllers/DmxLightManager'
import { afterEach, beforeEach, describe, it, expect, jest } from '@jest/globals'

class MockCue implements INetCue {
  constructor(
    private _name: string,
    public style: CueStyle = CueStyle.Primary,
  ) {}
  get cueId(): string {
    return this._name
  }
  get id(): string {
    return this._name
  }
  description = 'Mock cue'
  async execute(
    _data: CueData,
    _controller: ILightingController,
    _lightManager: DmxLightManager,
  ): Promise<void> {}
  onStop(): void {}
  onPause(): void {}
  retire(): void {}
}

const cueGroup = (id: string, style: CueStyle, cueTypes: CueType[]): ICueGroup => ({
  id,
  name: id,
  cues: new Map(cueTypes.map((t) => [t, new MockCue(`${id}-${t}`, style)])),
})

describe('CueSelectionPolicy', () => {
  let catalog: LightingCueGroupCatalog
  let policy: CueSelectionPolicy
  let seen: CueStateUpdate[]

  const registerPair = (style: CueStyle): void => {
    catalog.register(cueGroup('groupA', style, [CueType.Chorus, CueType.Verse]))
    catalog.register(cueGroup('groupB', style, [CueType.Chorus, CueType.Verse]))
  }

  beforeEach(() => {
    mockNowMs = 100000
    catalog = new CueGroupCatalog<CueType, INetCue, ICueGroup>()
    policy = new CueSelectionPolicy(catalog)
    seen = []
    policy.setStateUpdateCallback((state) => seen.push(state))
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  describe('selection ladder', () => {
    it('serves from an active group and falls back to the default', () => {
      catalog.register(cueGroup('a', CueStyle.Primary, [CueType.Chorus]))
      catalog.register(cueGroup('def', CueStyle.Primary, [CueType.Default]))
      catalog.setDefaultGroup('def')
      catalog.setActiveGroups(['a'])

      expect(policy.selectCue(CueType.Chorus)!.cueId).toBe('a-Chorus')
      const fallback = policy.selectCue(CueType.Default)
      expect(fallback!.cueId).toBe('def-Default')
      expect(seen[1].isFallback).toBe(true)
    })

    it('returns null when nothing implements the cue', () => {
      catalog.register(cueGroup('a', CueStyle.Primary, [CueType.Chorus]))
      expect(policy.selectCue(CueType.BigRockEnding)).toBeNull()
    })

    it('prefers the stage kit group for tracked songs and skips it when simulated', () => {
      registerPair(CueStyle.Primary)
      catalog.setStageKitGroup('groupA')

      expect(policy.selectCue(CueType.Chorus, 'tracked')!.cueId).toBe('groupA-Chorus')

      policy.setStageKitPriority('never')
      policy.setCueConsistencyWindow(0)
      const groups = new Set<string>()
      for (let i = 0; i < 40; i++) {
        groups.add(policy.selectCue(CueType.Chorus, 'tracked')!.cueId)
        policy.selectCue(CueType.Verse, 'tracked')
      }
      expect(groups.size).toBe(2)
    })

    it('keeps a held cue on its group at a window of 0, whatever the roll', () => {
      registerPair(CueStyle.Primary)
      policy.setCueConsistencyWindow(0)
      let flip = 0
      jest.spyOn(Math, 'random').mockImplementation(() => (flip++ % 2 === 0 ? 0 : 0.99))

      const first = policy.selectCue(CueType.Chorus)!
      for (let i = 0; i < 30; i++) {
        expect(policy.selectCue(CueType.Chorus)).toBe(first)
      }
    })

    it('rolls again at a window of 0 when the chart calls a cue after another', () => {
      registerPair(CueStyle.Primary)
      policy.setCueConsistencyWindow(0)
      jest
        .spyOn(Math, 'random')
        .mockReturnValueOnce(0)
        .mockReturnValueOnce(0)
        .mockReturnValueOnce(0.99)

      expect(policy.selectCue(CueType.Chorus)!.cueId).toBe('groupA-Chorus')
      policy.selectCue(CueType.Verse)
      expect(policy.selectCue(CueType.Chorus)!.cueId).toBe('groupB-Chorus')
    })

    it('pins the selection inside the consistency window', () => {
      registerPair(CueStyle.Primary)
      policy.setCueConsistencyWindow(2000)

      const first = policy.selectCue(CueType.Chorus)!
      for (let i = 0; i < 10; i++) {
        expect(policy.selectCue(CueType.Chorus)!.cueId).toBe(first.cueId)
      }
    })

    it('locks a single group for the whole song in oncePerSong mode', () => {
      registerPair(CueStyle.Primary)
      policy.setCueGroupSelectionMode('oncePerSong')
      policy.onSongStart()
      policy.setCueConsistencyWindow(0)

      const first = policy.selectCue(CueType.Chorus)
      const lockedGroup = seen[0].groupId
      expect(first).toBe(catalog.getGroup(lockedGroup)?.cues.get(CueType.Chorus))
      for (let i = 0; i < 10; i++) {
        policy.selectCue(CueType.Chorus)
        policy.selectCue(CueType.Verse)
      }
      expect(seen.every((u) => u.groupId === lockedGroup)).toBe(true)

      policy.onSongEnd()
      const chorusCues = ['groupA', 'groupB'].map((id) =>
        catalog.getGroup(id)?.cues.get(CueType.Chorus),
      )
      expect(chorusCues).toContain(policy.selectCue(CueType.Chorus))
    })

    it('does not lock on a fallback selection, even once the default group turns active again', () => {
      // A fallback selection can only ever come from a group that getRandomCueFromActiveGroups
      // did NOT already treat as a normal active candidate, i.e. one that is registered but not
      // currently active (see getActiveGroupsImplementing). If it later becomes active for a
      // shared cue type, the lock must still be free to seed at random between it and any other
      // active group, rather than having already been pinned to it by the earlier fallback pick.
      const trials = 30
      const groupsSeenForChorus = new Set<string>()

      for (let i = 0; i < trials; i++) {
        const trialCatalog = new CueGroupCatalog<CueType, INetCue, ICueGroup>()
        const trialPolicy = new CueSelectionPolicy(trialCatalog)
        trialCatalog.register(cueGroup('groupA', CueStyle.Primary, [CueType.Chorus, CueType.Verse]))
        trialCatalog.register(
          cueGroup('def', CueStyle.Primary, [CueType.Chorus, CueType.Verse, CueType.BigRockEnding]),
        )
        trialCatalog.setDefaultGroup('def')
        // Only 'def' implements BigRockEnding, and it starts inactive, so this can only resolve
        // as a fallback.
        trialCatalog.setActiveGroups(['groupA'])
        trialPolicy.setCueGroupSelectionMode('oncePerSong')
        trialPolicy.onSongStart()

        const fallback = trialPolicy.selectCue(CueType.BigRockEnding)
        expect(fallback!.cueId).toBe('def-BigRockEnding')

        // The user (or a group-rotation feature) re-enables the default group mid-song.
        trialCatalog.setActiveGroups(['groupA', 'def'])
        const chorus = trialPolicy.selectCue(CueType.Chorus)!
        groupsSeenForChorus.add(chorus.cueId.startsWith('groupA') ? 'groupA' : 'def')
      }

      // Wrongly seeding the lock from the earlier fallback would force every trial onto 'def'.
      expect(groupsSeenForChorus.has('groupA')).toBe(true)
    })
  })

  describe('once per song lock', () => {
    const rollFor = (cueType: CueType, groupId: string): number => {
      const pool = catalog.getActiveGroupsImplementing(cueType)
      return (pool.indexOf(groupId) + 0.5) / pool.length
    }

    beforeEach(() => {
      catalog.register(
        cueGroup('kit', CueStyle.Primary, [
          CueType.Verse,
          CueType.Strobe_Fast,
          CueType.StarPower,
          CueType.Fallback,
        ]),
      )
      catalog.register(cueGroup('alt', CueStyle.Primary, [CueType.Verse]))
      catalog.setActiveGroups(['kit', 'alt'])
      policy.setStageKitPriority('never')
      policy.setCueGroupSelectionMode('oncePerSong')
      policy.onSongStart()
    })

    it('seeds the lock from the first lighting cue when a strobe resolves before it', () => {
      jest
        .spyOn(Math, 'random')
        .mockReturnValueOnce(rollFor(CueType.Strobe_Fast, 'kit'))
        .mockReturnValueOnce(rollFor(CueType.Verse, 'alt'))

      expect(policy.selectCue(CueType.Strobe_Fast)!.cueId).toBe('kit-Strobe_Fast')
      expect(policy.selectCue(CueType.Verse)!.cueId).toBe('alt-Verse')
    })

    it('seeds the lock from the first lighting cue when star power resolves before it', () => {
      jest
        .spyOn(Math, 'random')
        .mockReturnValueOnce(rollFor(CueType.StarPower, 'kit'))
        .mockReturnValueOnce(rollFor(CueType.Verse, 'alt'))

      expect(policy.selectCue(CueType.StarPower)!.cueId).toBe('kit-StarPower')
      expect(policy.selectCue(CueType.Verse)!.cueId).toBe('alt-Verse')
    })

    it('seeds the lock from the first lighting cue when the Fallback cue resolves before it', () => {
      jest
        .spyOn(Math, 'random')
        .mockReturnValueOnce(rollFor(CueType.Fallback, 'kit'))
        .mockReturnValueOnce(rollFor(CueType.Verse, 'alt'))

      expect(policy.selectCue(CueType.Fallback)!.cueId).toBe('kit-Fallback')
      expect(policy.selectCue(CueType.Verse)!.cueId).toBe('alt-Verse')
    })

    it('leaves the song lock to the live cues when a simulated cue resolves first', () => {
      jest
        .spyOn(Math, 'random')
        .mockReturnValueOnce(rollFor(CueType.Verse, 'kit'))
        .mockReturnValueOnce(rollFor(CueType.Verse, 'alt'))

      expect(policy.selectCue(CueType.Verse, 'simulated')!.cueId).toBe('kit-Verse')
      expect(policy.selectCue(CueType.Verse, 'tracked')!.cueId).toBe('alt-Verse')
    })
  })

  describe('mid-song switch to once per song', () => {
    const rollFor = (cueType: CueType, groupId: string): number => {
      const pool = catalog.getActiveGroupsImplementing(cueType)
      return (pool.indexOf(groupId) + 0.5) / pool.length
    }

    beforeEach(() => {
      catalog.register(
        cueGroup('kit', CueStyle.Primary, [CueType.Verse, CueType.Chorus, CueType.Fallback]),
      )
      catalog.register(cueGroup('alt', CueStyle.Primary, [CueType.Verse, CueType.Chorus]))
      catalog.setActiveGroups(['kit', 'alt'])
      policy.setStageKitPriority('never')
      policy.setCueConsistencyWindow(0)
      policy.onSongStart()
    })

    it('locks the song on the group of the cue playing at the switch', () => {
      jest.spyOn(Math, 'random').mockReturnValue(rollFor(CueType.Verse, 'alt'))
      expect(policy.selectCue(CueType.Verse)!.cueId).toBe('alt-Verse')
      policy.expireSelection(CueType.Verse)

      policy.setCueGroupSelectionMode('oncePerSong')
      jest.spyOn(Math, 'random').mockReturnValue(rollFor(CueType.Chorus, 'kit'))

      expect(policy.selectCue(CueType.Chorus)!.cueId).toBe('alt-Chorus')
      expect(policy.selectCue(CueType.Verse)!.cueId).toBe('alt-Verse')
      policy.expireSelection(CueType.Verse)
      expect(policy.selectCue(CueType.Verse)!.cueId).toBe('alt-Verse')
    })

    it('rolls the next song fresh after a mid-song lock', () => {
      jest.spyOn(Math, 'random').mockReturnValue(rollFor(CueType.Verse, 'alt'))
      policy.selectCue(CueType.Verse)
      policy.setCueGroupSelectionMode('oncePerSong')
      policy.onSongEnd()

      policy.onSongStart()
      jest.spyOn(Math, 'random').mockReturnValue(rollFor(CueType.Chorus, 'kit'))
      expect(policy.selectCue(CueType.Chorus)!.cueId).toBe('kit-Chorus')
      jest.spyOn(Math, 'random').mockReturnValue(rollFor(CueType.Verse, 'alt'))
      expect(policy.selectCue(CueType.Verse)!.cueId).toBe('kit-Verse')
    })

    it('seeds the lock from the next lighting cue when the Fallback cue is playing', () => {
      jest.spyOn(Math, 'random').mockReturnValue(rollFor(CueType.Fallback, 'kit'))
      policy.selectCue(CueType.Fallback)
      policy.setCueGroupSelectionMode('oncePerSong')

      jest.spyOn(Math, 'random').mockReturnValue(rollFor(CueType.Verse, 'alt'))
      expect(policy.selectCue(CueType.Verse)!.cueId).toBe('alt-Verse')
      jest.spyOn(Math, 'random').mockReturnValue(rollFor(CueType.Chorus, 'kit'))
      expect(policy.selectCue(CueType.Chorus)!.cueId).toBe('alt-Chorus')
    })

    it('holds the song to the group of a cue back on the consistency window after the Fallback', () => {
      policy.setCueConsistencyWindow(2500)
      const play = (cueType: CueType, groupId: string, atMs: number): string => {
        mockNowMs = 100000 + atMs
        jest.spyOn(Math, 'random').mockReturnValue(rollFor(cueType, groupId))
        return policy.selectCue(cueType)!.cueId
      }
      play(CueType.Verse, 'alt', 0)
      play(CueType.Fallback, 'kit', 500)
      policy.setCueGroupSelectionMode('oncePerSong')

      expect(play(CueType.Verse, 'kit', 1000)).toBe('alt-Verse')
      expect(play(CueType.Chorus, 'kit', 9000)).toBe('alt-Chorus')
      expect(play(CueType.Verse, 'kit', 18000)).toBe('alt-Verse')
    })

    it('engages no lock for a switch between songs', () => {
      jest.spyOn(Math, 'random').mockReturnValue(rollFor(CueType.Verse, 'alt'))
      policy.selectCue(CueType.Verse)
      policy.onSongEnd()
      policy.setCueGroupSelectionMode('oncePerSong')

      jest.spyOn(Math, 'random').mockReturnValue(rollFor(CueType.Chorus, 'kit'))
      expect(policy.selectCue(CueType.Chorus)!.cueId).toBe('kit-Chorus')
      jest.spyOn(Math, 'random').mockReturnValue(rollFor(CueType.Verse, 'kit'))
      expect(policy.selectCue(CueType.Verse)!.cueId).toBe('kit-Verse')
      jest.spyOn(Math, 'random').mockReturnValue(rollFor(CueType.Chorus, 'alt'))
      expect(policy.selectCue(CueType.Chorus)!.cueId).toBe('alt-Chorus')
    })

    it('seeds the lock from the next fresh pick when a forced group is playing', () => {
      policy.selectFromGroup(CueType.Verse, 'alt')
      policy.setCueGroupSelectionMode('oncePerSong')

      jest.spyOn(Math, 'random').mockReturnValue(rollFor(CueType.Chorus, 'kit'))
      expect(policy.selectCue(CueType.Chorus)!.cueId).toBe('kit-Chorus')
      expect(policy.selectFromGroup(CueType.Verse, 'alt')!.cueId).toBe('alt-Verse')
      jest.spyOn(Math, 'random').mockReturnValue(rollFor(CueType.Verse, 'alt'))
      expect(policy.selectCue(CueType.Verse)!.cueId).toBe('kit-Verse')
    })

    it('seeds the lock from the next fresh pick when the Stage Kit group is playing', () => {
      catalog.setStageKitGroup('alt')
      policy.setStageKitPriority('prefer-for-tracked')
      expect(policy.selectCue(CueType.Verse)!.cueId).toBe('alt-Verse')
      policy.setCueGroupSelectionMode('oncePerSong')

      jest.spyOn(Math, 'random').mockReturnValue(rollFor(CueType.Chorus, 'kit'))
      expect(policy.selectCue(CueType.Chorus, 'autogen')!.cueId).toBe('kit-Chorus')
      jest.spyOn(Math, 'random').mockReturnValue(rollFor(CueType.Verse, 'alt'))
      expect(policy.selectCue(CueType.Verse, 'autogen')!.cueId).toBe('kit-Verse')
    })
  })

  describe('simulated dispatch', () => {
    beforeEach(() => {
      registerPair(CueStyle.Primary)
      policy.setStageKitPriority('never')
      policy.setCueConsistencyWindow(10000)
    })

    it('leaves the first live cue of a simulated cue type to its own roll', () => {
      const pool = catalog.getActiveGroupsImplementing(CueType.Verse)
      jest.spyOn(Math, 'random').mockReturnValueOnce(0.99).mockReturnValueOnce(0)

      expect(policy.selectCue(CueType.Verse, 'simulated')!.cueId).toBe(`${pool[1]}-Verse`)
      expect(policy.selectCue(CueType.Verse, 'tracked')!.cueId).toBe(`${pool[0]}-Verse`)
    })

    it('leaves the live slot state and its cue state report to live cues', () => {
      policy.selectFromGroup(CueType.Chorus, 'groupA', 'tracked')
      policy.selectFromGroup(CueType.Verse, 'groupB', 'simulated')

      expect(policy.roleSnapshots().lastPrimaryCue).toMatchObject({
        name: CueType.Chorus,
        group: 'groupA',
        counter: 1,
      })
      expect(policy.getCueState(CueType.Verse)).toBeNull()
      expect(seen.map((u) => u.groupId)).toEqual(['groupA', 'groupB'])
    })

    it('keeps a simulated cue on its group while the Stage Kit group serves it', () => {
      catalog.setStageKitGroup('groupA')
      policy.setStageKitPriority('prefer-for-tracked')
      let flip = 0
      jest.spyOn(Math, 'random').mockImplementation(() => (flip++ % 2 === 0 ? 0.99 : 0))

      const first = policy.selectCue(CueType.Verse, 'simulated')!
      for (let i = 0; i < 30; i++) {
        expect(policy.selectCue(CueType.Verse, 'simulated')).toBe(first)
      }
    })

    it('keeps a simulated cue on its group across simulated dispatches', () => {
      let flip = 0
      jest.spyOn(Math, 'random').mockImplementation(() => (flip++ % 2 === 0 ? 0 : 0.99))

      const first = policy.selectCue(CueType.Verse, 'simulated')!
      for (let i = 0; i < 30; i++) {
        expect(policy.selectCue(CueType.Verse, 'simulated')).toBe(first)
      }
    })
  })

  describe('cue state report', () => {
    const sweepState: CueStateUpdate = {
      cueType: CueType.Sweep,
      groupId: 'sec',
      isFallback: false,
      cueStyle: 'secondary',
      slot: 'secondary',
      counter: 1,
      limit: 50,
    }

    beforeEach(() => {
      catalog.register(cueGroup('prim', CueStyle.Primary, [CueType.Sweep]))
      catalog.register(cueGroup('sec', CueStyle.Secondary, [CueType.Sweep]))
      policy.setStageKitPriority('never')
      policy.selectFromGroup(CueType.Sweep, 'sec', 'tracked')
    })

    it('reports the slot of the group that last served a cue type the groups style apart', () => {
      const reports = [0, 0.99].map((roll) => {
        jest.spyOn(Math, 'random').mockReturnValue(roll)
        return policy.getCueState(CueType.Sweep)
      })

      expect(reports).toEqual([sweepState, sweepState])
    })

    it('reports the slot holding a cue type once its consistency tracking is cleared', () => {
      policy.clearCueConsistencyTracking(CueType.Sweep)
      jest.spyOn(Math, 'random').mockReturnValue(0)

      expect(policy.getCueState(CueType.Sweep)).toEqual(sweepState)
    })
  })

  describe('role accounting', () => {
    it('counts consecutive resolutions and restarts on cue type change', () => {
      catalog.register(cueGroup('only', CueStyle.Primary, [CueType.Chorus, CueType.Verse]))

      policy.selectCue(CueType.Chorus)
      policy.selectCue(CueType.Chorus)
      policy.selectCue(CueType.Verse)

      expect(seen.map((u) => u.counter)).toEqual([1, 2, 1])
      expect(seen[0].limit).toBe(100)
    })

    it('tracks the two roles independently', () => {
      catalog.register(cueGroup('p', CueStyle.Primary, [CueType.Chorus]))
      catalog.register(cueGroup('s', CueStyle.Secondary, [CueType.Verse]))

      policy.selectCue(CueType.Chorus)
      policy.selectCue(CueType.Verse)
      policy.selectCue(CueType.Chorus)

      expect(seen.map((u) => [u.cueStyle, u.counter, u.limit])).toEqual([
        ['primary', 1, 100],
        ['secondary', 1, 50],
        ['primary', 2, 100],
      ])
    })

    it('keeps star power in a slot of its own beside the secondary overlay and the look', () => {
      catalog.register(cueGroup('p', CueStyle.Primary, [CueType.Chorus]))
      catalog.register(cueGroup('s', CueStyle.Secondary, [CueType.Stomp, CueType.StarPower]))

      policy.selectCue(CueType.Stomp)
      policy.selectCue(CueType.StarPower)
      policy.selectCue(CueType.Chorus)
      policy.selectCue(CueType.Stomp)
      policy.selectCue(CueType.StarPower)

      expect(seen.map((u) => [u.cueType, u.slot, u.cueStyle, u.counter])).toEqual([
        [CueType.Stomp, 'secondary', 'secondary', 1],
        [CueType.StarPower, 'star-power', 'secondary', 1],
        [CueType.Chorus, 'primary', 'primary', 1],
        [CueType.Stomp, 'secondary', 'secondary', 2],
        [CueType.StarPower, 'star-power', 'secondary', 2],
      ])
      expect(policy.roleSnapshots().lastStarPowerCue).toEqual({
        name: CueType.StarPower,
        group: 's',
        counter: 2,
        isFallback: false,
      })
      expect(policy.getCueState(CueType.StarPower)?.slot).toBe('star-power')
    })

    it('keeps star power on its group at a window of 0 across other cues', () => {
      catalog.register(cueGroup('a', CueStyle.Primary, [CueType.Chorus, CueType.StarPower]))
      catalog.register(cueGroup('b', CueStyle.Primary, [CueType.Chorus, CueType.StarPower]))
      policy.setCueConsistencyWindow(0)
      let flip = 0
      jest.spyOn(Math, 'random').mockImplementation(() => (flip++ % 2 === 0 ? 0 : 0.99))

      const first = policy.selectCue(CueType.StarPower)!
      for (let i = 0; i < 10; i++) {
        policy.selectCue(CueType.Chorus)
        mockNowMs += 1000
        expect(policy.selectCue(CueType.StarPower)).toBe(first)
      }
    })

    it('selectFromGroup records state against the role', () => {
      registerPair(CueStyle.Secondary)

      for (let i = 0; i < 60; i++) {
        policy.selectFromGroup(CueType.Chorus, 'groupA')
      }

      expect(seen.every((u) => u.groupId === 'groupA')).toBe(true)
      expect(seen[59].counter).toBe(60)
      expect(policy.getCueState(CueType.Chorus)).toMatchObject({ groupId: 'groupA', counter: 60 })
    })

    it('selectFromGroup falls back to the default group', () => {
      catalog.register(cueGroup('a', CueStyle.Primary, [CueType.Chorus]))
      catalog.register(cueGroup('def', CueStyle.Primary, [CueType.Default]))
      catalog.setDefaultGroup('def')

      const cue = policy.selectFromGroup(CueType.Default, 'a')
      expect(cue!.cueId).toBe('def-Default')
      expect(seen[0].isFallback).toBe(true)
    })

    it('getCueState mirrors the last emitted update and resetRoleState clears it', () => {
      catalog.register(cueGroup('only', CueStyle.Primary, [CueType.Chorus]))

      policy.selectCue(CueType.Chorus)
      policy.selectCue(CueType.Chorus)

      expect(policy.getCueState(CueType.Chorus)).toEqual(seen[1])
      expect(policy.getCueState(CueType.Verse)).toBeNull()

      policy.resetRoleState()
      expect(policy.getCueState(CueType.Chorus)).toBeNull()
      expect(policy.roleSnapshots().lastPrimaryCue).toMatchObject({ name: null, counter: 0 })
    })
  })

  describe('group stability', () => {
    it('keeps the primary group for 101 resolutions inside the consistency window', () => {
      registerPair(CueStyle.Primary)
      policy.setCueConsistencyWindow(2000)

      for (let i = 0; i < 101; i++) {
        policy.selectCue(CueType.Chorus)
      }

      expect(seen.every((u) => u.groupId === seen[0].groupId)).toBe(true)
      expect(seen[100].counter).toBe(101)
    })

    it('keeps the secondary group across a long run', () => {
      registerPair(CueStyle.Secondary)
      policy.setCueConsistencyWindow(2000)

      for (let i = 0; i < 51; i++) {
        policy.selectCue(CueType.Chorus)
      }

      expect(seen.every((u) => u.groupId === seen[0].groupId)).toBe(true)
      expect(seen[50].counter).toBe(51)
    })

    it('holds the locked group across a long run', () => {
      registerPair(CueStyle.Secondary)
      policy.setCueGroupSelectionMode('oncePerSong')
      policy.onSongStart()

      for (let i = 0; i < 51; i++) {
        policy.selectCue(CueType.Chorus)
      }

      expect(seen.every((u) => u.groupId === seen[0].groupId)).toBe(true)
      expect(seen[50].counter).toBe(51)
    })

    it('holds the stage kit group across a long run', () => {
      catalog.register(cueGroup('kit', CueStyle.Secondary, [CueType.Chorus]))
      catalog.register(cueGroup('other', CueStyle.Secondary, [CueType.Chorus]))
      catalog.setStageKitGroup('kit')

      for (let i = 0; i < 51; i++) {
        policy.selectCue(CueType.Chorus, 'tracked')
      }

      expect(seen.every((u) => u.groupId === 'kit')).toBe(true)
      expect(seen[50].counter).toBe(51)
    })

    it('keeps the pin alive while resolutions keep arriving', () => {
      registerPair(CueStyle.Primary)
      policy.setCueConsistencyWindow(2000)

      policy.selectCue(CueType.Chorus)
      for (let i = 0; i < 5; i++) {
        mockNowMs += 1500
        policy.selectCue(CueType.Chorus)
      }

      expect(seen.every((u) => u.groupId === seen[0].groupId)).toBe(true)
    })

    it('allows a re-roll once the window expires after another cue', () => {
      registerPair(CueStyle.Primary)
      policy.setCueConsistencyWindow(2000)

      jest.spyOn(Math, 'random').mockReturnValue(0)
      policy.selectCue(CueType.Chorus)
      policy.selectCue(CueType.Verse)
      const pinned = seen[0].groupId
      const candidates = catalog.getActiveGroupsImplementing(CueType.Chorus)
      const otherIndex = candidates.findIndex((groupId) => groupId !== pinned)

      mockNowMs += 2001
      jest.spyOn(Math, 'random').mockReturnValue(otherIndex / candidates.length)
      policy.selectCue(CueType.Chorus)

      expect(seen[2].groupId).toBe(candidates[otherIndex])
    })

    it('stays on the current group when the stage kit priority changes', () => {
      registerPair(CueStyle.Primary)
      policy.setCueConsistencyWindow(2000)
      jest.spyOn(Math, 'random').mockReturnValue(0)

      for (let i = 0; i < 100; i++) {
        policy.selectCue(CueType.Chorus)
      }
      const held = seen[0].groupId

      policy.setStageKitPriority('never')
      policy.selectCue(CueType.Chorus)

      expect(seen[100].groupId).toBe(held)
    })
  })

  describe('Preferred Cue List', () => {
    const registerThree = (): void => {
      for (const id of ['groupA', 'groupB', 'groupC']) {
        catalog.register(cueGroup(id, CueStyle.Primary, [CueType.Chorus, CueType.Verse]))
      }
      catalog.setActiveGroups(['groupA', 'groupB', 'groupC'])
    }

    /** Selects Verse then Chorus, so Chorus is a fresh pick once the window is 0. */
    const freshChorus = (): string => {
      policy.selectCue(CueType.Verse)
      return policy.selectCue(CueType.Chorus)!.cueId
    }

    it('serves the preferred group when the roll lands in its share', () => {
      registerThree()
      policy.setCueConsistencyWindow(0)
      policy.setPreferredCueList([{ cueType: CueType.Chorus, groupId: 'groupB', percent: 30 }])
      jest
        .spyOn(Math, 'random')
        .mockReturnValueOnce(0) // Verse
        .mockReturnValueOnce(0.29) // preferred roll
      expect(freshChorus()).toBe('groupB-Chorus')
    })

    it('falls through to the random pick when the roll misses', () => {
      registerThree()
      policy.setCueConsistencyWindow(0)
      policy.setPreferredCueList([{ cueType: CueType.Chorus, groupId: 'groupB', percent: 30 }])
      jest
        .spyOn(Math, 'random')
        .mockReturnValueOnce(0) // Verse
        .mockReturnValueOnce(0.3) // preferred roll misses
        .mockReturnValueOnce(0) // random pick
      expect(freshChorus()).toBe('groupA-Chorus')
    })

    it('splits one roll between the entries for a cue type', () => {
      registerThree()
      policy.setCueConsistencyWindow(0)
      policy.setPreferredCueList([
        { cueType: CueType.Chorus, groupId: 'groupC', percent: 30 },
        { cueType: CueType.Chorus, groupId: 'groupB', percent: 20 },
      ])
      const random = jest.spyOn(Math, 'random')

      random.mockReturnValueOnce(0).mockReturnValueOnce(0.25)
      expect(freshChorus()).toBe('groupC-Chorus')
      random.mockReturnValueOnce(0).mockReturnValueOnce(0.45)
      expect(freshChorus()).toBe('groupB-Chorus')
      random.mockReturnValueOnce(0).mockReturnValueOnce(0.5).mockReturnValueOnce(0)
      expect(freshChorus()).toBe('groupA-Chorus')
    })

    it('skips an entry whose group is inactive or has the cue disabled', () => {
      registerThree()
      policy.setCueConsistencyWindow(0)
      policy.setPreferredCueList([
        { cueType: CueType.Chorus, groupId: 'groupC', percent: 30 },
        { cueType: CueType.Chorus, groupId: 'groupB', percent: 20 },
      ])
      catalog.setActiveGroups(['groupA', 'groupB'])
      const random = jest.spyOn(Math, 'random')

      random.mockReturnValueOnce(0).mockReturnValueOnce(0.1)
      expect(freshChorus()).toBe('groupB-Chorus')

      catalog.setDisabledCues({ groupB: [CueType.Chorus] })
      random.mockReturnValueOnce(0).mockReturnValueOnce(0)
      expect(freshChorus()).toBe('groupA-Chorus')
      expect(random).toHaveBeenCalledTimes(4)
    })

    it('keeps a selection inside the consistency window without rolling', () => {
      registerThree()
      policy.setCueConsistencyWindow(2000)
      jest.spyOn(Math, 'random').mockReturnValue(0)
      policy.selectCue(CueType.Chorus)
      policy.selectCue(CueType.Verse)

      policy.setPreferredCueList([{ cueType: CueType.Chorus, groupId: 'groupB', percent: 100 }])
      expect(policy.selectCue(CueType.Chorus)!.cueId).toBe('groupA-Chorus')

      mockNowMs += 2001
      policy.selectCue(CueType.Verse)
      expect(policy.selectCue(CueType.Chorus)!.cueId).toBe('groupB-Chorus')
    })

    it('keeps a held cue on its group at a window of 0', () => {
      registerThree()
      policy.setCueConsistencyWindow(0)
      jest.spyOn(Math, 'random').mockReturnValue(0)
      policy.selectCue(CueType.Chorus)

      policy.setPreferredCueList([{ cueType: CueType.Chorus, groupId: 'groupB', percent: 100 }])
      for (let i = 0; i < 30; i++) {
        expect(policy.selectCue(CueType.Chorus)!.cueId).toBe('groupA-Chorus')
      }
    })

    it('leaves tracked cues to the stage kit group', () => {
      registerThree()
      catalog.setStageKitGroup('groupA')
      policy.setCueConsistencyWindow(0)
      policy.setPreferredCueList([{ cueType: CueType.Chorus, groupId: 'groupB', percent: 100 }])

      expect(policy.selectCue(CueType.Chorus, 'tracked')!.cueId).toBe('groupA-Chorus')
      expect(policy.selectCue(CueType.Verse, 'autogen')).not.toBeNull()
      expect(policy.selectCue(CueType.Chorus, 'autogen')!.cueId).toBe('groupB-Chorus')
    })

    it('seeds the once-per-song lock from a preferred pick', () => {
      registerThree()
      policy.setCueGroupSelectionMode('oncePerSong')
      policy.onSongStart()
      policy.setPreferredCueList([{ cueType: CueType.Chorus, groupId: 'groupC', percent: 100 }])
      jest.spyOn(Math, 'random').mockReturnValue(0)

      expect(policy.selectCue(CueType.Chorus)!.cueId).toBe('groupC-Chorus')
      expect(policy.selectCue(CueType.Verse)!.cueId).toBe('groupC-Verse')
    })

    it('survives a reset', () => {
      registerThree()
      policy.setPreferredCueList([{ cueType: CueType.Chorus, groupId: 'groupC', percent: 100 }])
      policy.reset()

      expect(policy.selectCue(CueType.Chorus, 'autogen')!.cueId).toBe('groupC-Chorus')
    })
  })

  describe('consistency management', () => {
    it('drops the pin for a group that is cleared or deactivated', () => {
      registerPair(CueStyle.Primary)
      policy.setCueConsistencyWindow(2000)

      policy.selectCue(CueType.Chorus)
      const pinned = seen[0].groupId
      const other = pinned === 'groupA' ? 'groupB' : 'groupA'

      catalog.setActiveGroups([other])
      policy.clearGroupConsistencyTracking(pinned)

      policy.selectCue(CueType.Chorus)
      expect(seen[1].groupId).toBe(other)
    })

    it('reports tracked cues through getConsistencyStatus', () => {
      catalog.register(cueGroup('only', CueStyle.Primary, [CueType.Chorus]))
      policy.setCueConsistencyWindow(2000)

      policy.selectCue(CueType.Chorus)

      const status = policy.getConsistencyStatus()
      expect(status.windowMs).toBe(2000)
      expect(status.trackedCues).toHaveLength(1)
      expect(status.trackedCues[0]).toMatchObject({
        cueType: CueType.Chorus,
        lastGroupId: 'only',
        isWithinWindow: true,
      })

      policy.clearCueConsistencyTracking(CueType.Chorus)
      expect(policy.getConsistencyStatus().trackedCues).toHaveLength(0)
    })

    it('reset restores defaults but keeps the consistency window', () => {
      registerPair(CueStyle.Primary)
      policy.setCueConsistencyWindow(1234)
      policy.setStageKitPriority('never')
      policy.setCueGroupSelectionMode('oncePerSong')
      policy.onSongStart()
      policy.selectCue(CueType.Chorus)

      policy.reset()

      expect(policy.getCueConsistencyWindow()).toBe(1234)
      expect(policy.getStageKitPriority()).toBe('prefer-for-tracked')
      expect(policy.roleSnapshots().lastPrimaryCue).toMatchObject({ name: null, counter: 0 })
      expect(policy.getConsistencyStatus().trackedCues).toHaveLength(0)
    })
  })
})
