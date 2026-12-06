import { describe, expect, it, jest } from '@jest/globals'
import {
  reconcileEnabledGroups,
  renameActiveCueRef,
  renameDisabledCues,
  renameGroupWeights,
  renamePreferredCueList,
  renameStoredGroup,
} from '../../controllers/cueGroupReconcile'
import {
  reconcileAndApplyGroups,
  type CueDomainRegistryBinding,
} from '../../controllers/cueDomainBindings'
import type { CueDomainPrefs } from '../../../services/configuration/cueDomainTypes'
import type { ConfigurationManager } from '../../../services/configuration/ConfigurationManager'
import type { ConfigWriteOptions } from '../../../services/configuration/ConfigFile'

describe('reconcileEnabledGroups', () => {
  it('auto-enables registered groups never seen before', () => {
    const { enabled, known } = reconcileEnabledGroups(['a'], ['a'], ['a', 'b'])
    expect(enabled).toEqual(['a', 'b'])
    expect(known).toEqual(['a', 'b'])
  })

  it('does not re-enable a known group the user disabled', () => {
    const { enabled } = reconcileEnabledGroups([], ['a', 'b'], ['a', 'b'])
    expect(enabled).toEqual([])
  })

  it('keeps an enabled group that missed a load, and applies only what is registered', () => {
    const { enabled, active, known } = reconcileEnabledGroups(['a', 'b'], ['a', 'b'], ['a'])
    expect(enabled).toEqual(['a', 'b'])
    expect(active).toEqual(['a'])
    expect(known).toEqual(['a', 'b'])
  })

  it('leaves a disabled group disabled once it loads again after a missed load', () => {
    const missed = reconcileEnabledGroups(['a'], ['a', 'b'], ['a'])
    const back = reconcileEnabledGroups(missed.enabled, missed.known, ['a', 'b'])
    expect(back.enabled).toEqual(['a'])
  })

  it('leaves an enabled group enabled once it loads again after a missed load', () => {
    const missed = reconcileEnabledGroups(['a', 'b'], ['a', 'b'], ['a'])
    const back = reconcileEnabledGroups(missed.enabled, missed.known, ['a', 'b'])
    expect(back.enabled).toEqual(['a', 'b'])
  })

  it('drops an enabled id that was never a known group', () => {
    const { enabled } = reconcileEnabledGroups(['a', 'stray'], ['a'], ['a'])
    expect(enabled).toEqual(['a'])
  })

  it('enables everything on a fresh domain (empty enabled and known)', () => {
    const { enabled } = reconcileEnabledGroups([], [], ['a', 'b', 'c'])
    expect(enabled).toEqual(['a', 'b', 'c'])
  })

  it('treats undefined stored arrays as empty', () => {
    const { enabled, known } = reconcileEnabledGroups(undefined, undefined, ['x'])
    expect(enabled).toEqual(['x'])
    expect(known).toEqual(['x'])
  })

  it('applies nothing when nothing is registered, and remembers the selection', () => {
    const { enabled, active, known } = reconcileEnabledGroups(['a'], ['a'], [])
    expect(enabled).toEqual(['a'])
    expect(active).toEqual([])
    expect(known).toEqual(['a'])
  })

  it('does not duplicate a stored id that is also treated as new (stale knownGroups)', () => {
    // enabled has 'b' but known lacks it, so 'b' is also a "new" group and must appear once.
    const { enabled } = reconcileEnabledGroups(['a', 'b'], ['a'], ['a', 'b'])
    expect(enabled).toEqual(['a', 'b'])
  })

  it('drops duplicate stored ids entirely', () => {
    const { enabled } = reconcileEnabledGroups(['a', 'a', 'b'], ['a', 'b'], ['a', 'b'])
    expect(enabled).toEqual(['a', 'b'])
  })
})

describe('reconcileAndApplyGroups', () => {
  function binding(
    stored: { enabledGroups?: string[]; knownGroups?: string[] },
    registered: string[],
  ) {
    const persist = jest.fn(
      async (_config: unknown, patch: Partial<CueDomainPrefs>, _options?: ConfigWriteOptions) => {
        Object.assign(stored, patch)
      },
    )
    const setEnabled = jest.fn()
    const holdStored = jest.fn()
    const fake = {
      domain: 'yarg',
      getRegisteredIds: () => registered,
      setEnabled,
      holdStored,
      setDisabled: jest.fn(),
      readStored: () => ({ ...stored, disabledCues: {} }),
      persist,
    } as unknown as CueDomainRegistryBinding
    return { fake, persist, setEnabled, holdStored }
  }

  const config = {} as ConfigurationManager

  it('skips the write when the reconcile matches the stored values', async () => {
    const { fake, persist } = binding({ enabledGroups: ['a', 'b'], knownGroups: ['a', 'b'] }, [
      'a',
      'b',
    ])

    await reconcileAndApplyGroups(fake, config)

    expect(persist).not.toHaveBeenCalled()
  })

  it('writes enabled and known in a single automatic call when changed', async () => {
    const { fake, persist, setEnabled } = binding({ enabledGroups: ['a'], knownGroups: ['a'] }, [
      'a',
      'b',
    ])

    await reconcileAndApplyGroups(fake, config)

    expect(persist).toHaveBeenCalledTimes(1)
    expect(persist).toHaveBeenCalledWith(
      config,
      { enabledGroups: ['a', 'b'], knownGroups: ['a', 'b'] },
      { automatic: true },
    )
    expect(setEnabled).toHaveBeenCalledWith(['a', 'b'])
  })

  it('writes when only the known baseline changed', async () => {
    const { fake, persist } = binding({ enabledGroups: ['a'], knownGroups: ['a'] }, ['a', 'c'])

    await reconcileAndApplyGroups(fake, config)

    expect(persist).toHaveBeenCalledTimes(1)
  })

  it('applies only the registered groups of the selection', async () => {
    const { fake, persist, setEnabled } = binding(
      { enabledGroups: ['a', 'b'], knownGroups: ['a', 'b'] },
      ['a'],
    )

    await reconcileAndApplyGroups(fake, config)

    expect(persist).not.toHaveBeenCalled()
    expect(setEnabled).toHaveBeenCalledWith(['a'])
  })

  it('hands the registry the stored selection for groups that register later', async () => {
    const { fake, holdStored } = binding({ enabledGroups: ['a'], knownGroups: ['a', 'b'] }, [
      'a',
      'c',
    ])

    await reconcileAndApplyGroups(fake, config)

    expect(holdStored).toHaveBeenCalledWith(['a', 'c'], ['a', 'b', 'c'])
  })
})

describe('renameStoredGroup', () => {
  it('gives the new id the place of an enabled old id', () => {
    expect(renameStoredGroup(['a', 'b'], ['a', 'b'], 'a', 'z')).toEqual({
      enabled: ['z', 'b'],
      known: ['z', 'b'],
    })
  })

  it('keeps the new id disabled when the old id was disabled', () => {
    expect(renameStoredGroup(['b', 'z'], ['a', 'b', 'z'], 'a', 'z')).toEqual({
      enabled: ['b'],
      known: ['z', 'b'],
    })
  })

  it('answers null for an id the domain never knew', () => {
    expect(renameStoredGroup(['b'], ['b'], 'a', 'z')).toBeNull()
  })
})

describe('renameGroupWeights', () => {
  it('moves the old id weight to the new id', () => {
    expect(renameGroupWeights({ a: 80, b: 20 }, 'a', 'z')).toEqual({ b: 20, z: 80 })
  })

  it('leaves the weights alone for an id with no weight stored', () => {
    expect(renameGroupWeights({ b: 20 }, 'a', 'z')).toBeNull()
    expect(renameGroupWeights(undefined, 'a', 'z')).toBeNull()
    expect(renameGroupWeights({ b: 20 }, 'constructor', 'z')).toBeNull()
  })
})

describe('renameDisabledCues', () => {
  it('moves the old id disabled cues to the new id', () => {
    expect(renameDisabledCues({ a: ['Verse'], b: ['Chorus'] }, 'a', 'z')).toEqual({
      b: ['Chorus'],
      z: ['Verse'],
    })
  })

  it('keeps an empty entry, which leaves every cue of the group on', () => {
    expect(renameDisabledCues({ a: [] }, 'a', 'z')).toEqual({ z: [] })
  })

  it('leaves the map alone when the old id has no entry', () => {
    expect(renameDisabledCues({ b: ['Chorus'] }, 'a', 'z')).toBeNull()
    expect(renameDisabledCues({ b: ['Chorus'] }, 'constructor', 'z')).toBeNull()
  })

  it('keeps the new id own entry and leaves the old id entry where it is', () => {
    expect(renameDisabledCues({ a: ['Verse'], z: ['Stomp'] }, 'a', 'z')).toBeNull()
  })
})

describe('renamePreferredCueList', () => {
  it('moves every entry naming the old id, in place', () => {
    expect(
      renamePreferredCueList(
        [
          { cueType: 'Stomp', groupId: 'a', percent: 40 },
          { cueType: 'Stomp', groupId: 'b', percent: 20 },
          { cueType: 'Verse', groupId: 'a', percent: 10 },
        ],
        'a',
        'z',
      ),
    ).toEqual([
      { cueType: 'Stomp', groupId: 'z', percent: 40 },
      { cueType: 'Stomp', groupId: 'b', percent: 20 },
      { cueType: 'Verse', groupId: 'z', percent: 10 },
    ])
  })

  it('keeps an entry the new id already has for the cue type, and the old id entry beside it', () => {
    expect(
      renamePreferredCueList(
        [
          { cueType: 'Stomp', groupId: 'a', percent: 40 },
          { cueType: 'Stomp', groupId: 'z', percent: 30 },
          { cueType: 'Verse', groupId: 'a', percent: 10 },
        ],
        'a',
        'z',
      ),
    ).toEqual([
      { cueType: 'Stomp', groupId: 'a', percent: 40 },
      { cueType: 'Stomp', groupId: 'z', percent: 30 },
      { cueType: 'Verse', groupId: 'z', percent: 10 },
    ])
  })

  it('answers null when no entry moves', () => {
    expect(renamePreferredCueList(undefined, 'a', 'z')).toBeNull()
    expect(
      renamePreferredCueList([{ cueType: 'Stomp', groupId: 'b', percent: 40 }], 'a', 'z'),
    ).toBeNull()
    expect(
      renamePreferredCueList(
        [
          { cueType: 'Stomp', groupId: 'a', percent: 40 },
          { cueType: 'Stomp', groupId: 'z', percent: 30 },
        ],
        'a',
        'z',
      ),
    ).toBeNull()
  })
})

describe('renameActiveCueRef', () => {
  it('moves a manual motion pick in the old id to the new id', () => {
    expect(renameActiveCueRef({ groupId: 'a', cueId: 'sweep' }, 'a', 'z')).toEqual({
      groupId: 'z',
      cueId: 'sweep',
    })
  })

  it('answers null for a pick in another group, or no pick', () => {
    expect(renameActiveCueRef({ groupId: 'b', cueId: 'sweep' }, 'a', 'z')).toBeNull()
    expect(renameActiveCueRef(null, 'a', 'z')).toBeNull()
    expect(renameActiveCueRef(undefined, 'a', 'z')).toBeNull()
  })
})
