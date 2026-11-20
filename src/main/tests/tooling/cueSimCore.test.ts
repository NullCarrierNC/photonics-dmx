import { describe, expect, it } from '@jest/globals'

/* eslint-disable @typescript-eslint/no-require-imports */
const {
  SETTINGS,
  SCENARIOS,
  DOMAINS,
  scenarioFor,
  seededRandom,
  cuesInLibrary,
  listContent,
  motionCuesInLibrary,
  reduceTimeline,
  fingerprintOf,
  renderList,
  parseList,
  compareFingerprints,
  describeMove,
  darkNewCueProblems,
  ODD_ROW_RIGS,
  oddRowRuns,
  oddRowProblems,
  cueVersionProblems,
  cueVersionBases,
  priorCopy,
  fingerprintMergeProblems,
} = require('../../../../tools/cueSimCore.cjs')
/* eslint-enable @typescript-eslint/no-require-imports */

type Light = {
  red: number
  green: number
  blue: number
  intensity: number
  opacity: number
  blendMode: string
} | null
type Sample = { timeMs: number; lights: Record<string, Light>; events: string[] }

const LIGHTS = ['front-1', 'front-2', 'back-3']
const colour = (red: number, green: number, blue: number): Light => ({
  red,
  green,
  blue,
  intensity: 255,
  opacity: 1,
  blendMode: 'replace',
})

/** A timeline where front-1 turns red at 100 ms and blue at `blueAt`, the rest stay dark. */
const timeline = (blueAt: number, blue: Light = colour(0, 0, 255)): Sample[] => {
  const row = (timeMs: number, front1: Light): Sample => ({
    timeMs,
    lights: { 'front-1': front1, 'front-2': null, 'back-3': null },
    events: [],
  })
  return [
    row(0, null),
    row(100, colour(255, 0, 0)),
    row(150, colour(255, 0, 0)),
    row(blueAt, blue),
    row(4000, blue),
  ]
}

describe('cue listing', () => {
  it('keys every cue of a lighting library by domain, library and cue', () => {
    const library = {
      group: { id: 'yarg-fade' },
      cues: [{ cueType: 'Menu' }, { cueType: 'Default' }],
    }
    expect(cuesInLibrary('yarg', 'yarg-fade.json', library)).toEqual([
      { key: 'yarg__yarg-fade__Menu', domain: 'yarg', library: 'yarg-fade', cue: 'Menu' },
      { key: 'yarg__yarg-fade__Default', domain: 'yarg', library: 'yarg-fade', cue: 'Default' },
    ])
  })

  it('names a library by its file when it has no group id, and reads audio cue ids', () => {
    const library = { cues: [{ cueTypeId: 'audio-rock-pulse' }] }
    expect(
      cuesInLibrary('audio', 'audio-rock.json', library).map(({ key }: { key: string }) => key),
    ).toEqual(['audio__audio-rock__audio-rock-pulse'])
  })

  it('skips motion libraries', () => {
    const library = { group: { id: 'yarg-motion-default' }, cues: [{ cueType: 'Menu' }] }
    expect(cuesInLibrary('yarg', 'yarg-motion-default.json', library)).toEqual([])
  })
})

describe('list content', () => {
  it('reads the same for lists holding the same fingerprints in another order and spacing', () => {
    const header = 'duration 4000 bpm 120'
    const a = 'yarg__x__Menu 0123456789ab 0a1b2c.3d4e5f 1a2b.3c4d'
    const b = 'yarg__x__Verse ba9876543210 0a1b2c.3d4e5f 1a2b.3c4d'

    expect(listContent(`${header}\n${a}\n${b}\n`)).toBe(listContent(`${header}\n\n${b} \n${a}`))
    expect(listContent(`${header}\n${a}\n`)).not.toBe(listContent(`${header}\n${b}\n`))
    expect(listContent(null)).toBeNull()
  })
})

describe('motion cue listing', () => {
  it('runs each motion cue beside a steady lighting cue of its domain', () => {
    const library = {
      group: { id: 'yarg-motion-default' },
      cues: [{ id: 'motion-still' }, { id: 'motion-nod-slow' }],
    }
    expect(motionCuesInLibrary('yarg', 'yarg-motion-default.json', library)).toEqual([
      {
        key: 'yarg__yarg-motion-default__motion-still',
        domain: 'yarg',
        library: 'yarg-stagekit',
        cue: 'Cool_Automatic',
        motion: { groupId: 'yarg-motion-default', cueId: 'motion-still' },
      },
      expect.objectContaining({ key: 'yarg__yarg-motion-default__motion-nod-slow' }),
    ])
  })

  it('lists nothing for a lighting library', () => {
    const library = { group: { id: 'yarg-fade' }, cues: [{ cueType: 'Menu' }] }
    expect(motionCuesInLibrary('yarg', 'yarg-fade.json', library)).toEqual([])
  })
})

describe('fixed scenario', () => {
  type Step = { at: number; starPower?: boolean[] }
  const starPowerSteps = (steps: Step[]) =>
    steps.filter((step) => step.starPower).map(({ at, starPower }) => ({ at, starPower }))

  it("turns each player's star power on and then off within the run for the star power cue", () => {
    const steps = starPowerSteps(scenarioFor('yarg', 'StarPower'))

    for (let player = 0; player < 4; player++) {
      const on = steps.findIndex((step) => step.starPower?.[player])
      expect(on).toBeGreaterThanOrEqual(0)
      expect(steps.slice(on).some((step) => !step.starPower?.[player])).toBe(true)
    }
    expect(Math.max(...steps.map((step) => step.at))).toBeLessThan(SETTINGS.durationMs)
  })

  it("runs every other cue with its domain's scenario alone", () => {
    expect(scenarioFor('yarg', 'Intro')).toEqual(SCENARIOS.yarg)
    expect(starPowerSteps(SCENARIOS.yarg)).toEqual([])
    expect(scenarioFor('rb3', 'StarPower')).toEqual(SCENARIOS.rb3)
  })

  it('gives every domain the check simulates steps within the run', () => {
    expect(Object.keys(SCENARIOS).sort()).toEqual([...DOMAINS].sort())
    for (const domain of DOMAINS) {
      const steps: Step[] = SCENARIOS[domain]
      expect(steps.length).toBeGreaterThan(0)
      expect(Math.max(...steps.map((step) => step.at))).toBeLessThan(SETTINGS.durationMs)
    }
  })
})

describe('seeded random', () => {
  it('repeats its sequence for the same cue and differs between cues', () => {
    const first = seededRandom('yarg__a__Menu')
    const again = seededRandom('yarg__a__Menu')
    const other = seededRandom('yarg__a__Default')
    const draw = (next: () => number): number[] => [next(), next(), next()]
    const a = draw(first)
    expect(draw(again)).toEqual(a)
    expect(draw(other)).not.toEqual(a)
    expect(a.every((value) => value >= 0 && value < 1)).toBe(true)
  })
})

describe('timeline reduction', () => {
  it('keeps each light only where its state changes', () => {
    const reduced = reduceTimeline(timeline(1100))
    expect(reduced.lights).toEqual(LIGHTS)
    expect(reduced.changes['front-1'].map(([t]: [number, string]) => t)).toEqual([0, 100, 1100])
    expect(reduced.changes['front-2']).toEqual([[0, 'off']])
  })
})

describe('new cues that light nothing', () => {
  const white = { red: 255, green: 255, blue: 255, opacity: 1, blendMode: 'replace' }
  const dark = (front1: Light = null): Sample[] =>
    [0, 4000].map((timeMs) => ({
      timeMs,
      lights: { 'front-1': front1, 'front-2': null, 'back-3': null },
      events: [],
    }))
  const simCue = (cue: string) => ({
    key: `yarg__yarg-test__${cue}`,
    domain: 'yarg',
    library: 'yarg-test',
    cue,
  })
  const problems = (cue: string, samples: Sample[], held: string[] = []): string[] =>
    darkNewCueProblems({
      cues: [simCue(cue)],
      reduced: new Map([[simCue(cue).key, reduceTimeline(samples)]]),
      bases: [{ against: 'development', keys: new Set(held) }],
    })

  it('refuses a cue the base lacks whose fixed run lights nothing, naming the cue and base', () => {
    expect(problems('StarPower', dark())).toEqual([
      'yarg__yarg-test__StarPower: new since development, and its fixed run lights nothing',
    ])
  })

  it.each<[string, Light]>([
    ['black', colour(0, 0, 0)],
    ['at zero intensity', { ...white, intensity: 0 }],
    ['at zero opacity', { ...white, intensity: 255, opacity: 0 }],
  ])('reads a light held %s as dark', (_name, state) => {
    expect(problems('StarPower', dark(state))).toHaveLength(1)
  })

  it('accepts a new cue that lights a light', () => {
    expect(problems('StarPower', timeline(1100))).toEqual([])
  })

  it('leaves a dark cue the base already holds alone', () => {
    expect(problems('StarPower', dark(), ['yarg__yarg-test__StarPower'])).toEqual([])
  })

  it('accepts a new cue whose type lights nothing by design', () => {
    expect(problems('Silhouettes_Spotlight', dark())).toEqual([])
  })

  it('holds a cue new against any one of the bases', () => {
    const cue = simCue('StarPower')
    expect(
      darkNewCueProblems({
        cues: [cue],
        reduced: new Map([[cue.key, reduceTimeline(dark())]]),
        bases: [
          { against: 'development', keys: new Set([cue.key]) },
          { against: 'v0.8.0', keys: new Set() },
        ],
      }),
    ).toEqual(['yarg__yarg-test__StarPower: new since v0.8.0, and its fixed run lights nothing'])
  })
})

describe('odd-row rigs', () => {
  type SimCue = { key: string; cue: string; motion?: object }
  type Rig = { frontCount: number; backCount: number; strobeCount: number }
  type Run = SimCue & { rig: Rig; seed: string }
  const stomp: SimCue = { key: 'yarg__yarg-test__Stomp', cue: 'Stomp' }
  const lit = colour(0, 255, 0)
  const lightIds = (rig: Rig): string[] => [
    ...Array.from({ length: rig.frontCount }, (_, i) => `front-${i + 1}`),
    ...Array.from({ length: rig.backCount }, (_, i) => `back-${rig.frontCount + i + 1}`),
    ...Array.from(
      { length: rig.strobeCount },
      (_, i) => `strobe-${rig.frontCount + rig.backCount + i + 1}`,
    ),
  ]
  const samples = (lights: string[], shown: string[]): Sample[] =>
    [0, 4000].map((timeMs) => ({
      timeMs,
      lights: Object.fromEntries(lights.map((id) => [id, shown.includes(id) ? lit : null])),
      events: [],
    }))
  const fixedRig = { frontCount: 4, backCount: 4, strobeCount: 2 }

  /** Timelines of `cue`'s fixed run, lighting `fixedShown`, and of its odd-row runs. */
  const timelines = (cue: SimCue, fixedShown: string[], oddShown: (lights: string[]) => string[]) =>
    new Map([
      [cue.key, reduceTimeline(samples(lightIds(fixedRig), fixedShown))],
      ...oddRowRuns([cue]).map((run: Run): [string, unknown] => {
        const lights = lightIds(run.rig)
        return [run.key, reduceTimeline(samples(lights, oddShown(lights)))]
      }),
    ])

  it('runs each lighting cue on each odd-row rig, seeded as its fixed run', () => {
    const motion = { key: 'yarg__yarg-motion-test__nod', cue: 'Cool_Automatic', motion: {} }
    const runs: Run[] = oddRowRuns([stomp, motion])

    expect(runs.map(({ rig }) => rig)).toEqual(ODD_ROW_RIGS)
    expect(runs.every(({ cue, seed }) => cue === 'Stomp' && seed === stomp.key)).toBe(true)
    expect(new Set([stomp.key, ...runs.map(({ key }) => key)]).size).toBe(runs.length + 1)
  })

  it('names a cue that lights its fixed rig and nothing on an odd-row rig, once per rig', () => {
    expect(
      oddRowProblems({ cues: [stomp], reduced: timelines(stomp, ['front-1'], () => []) }),
    ).toEqual([
      'yarg__yarg-test__Stomp: its fixed run lights the front row, but none of it on 3 front, 3 back and 0 strobe lights',
      'yarg__yarg-test__Stomp: its fixed run lights the front row, but none of it on 5 front, 0 back and 0 strobe lights',
    ])
  })

  it('names both rows of a rig that has both when the fixed run lights both', () => {
    expect(
      oddRowProblems({
        cues: [stomp],
        reduced: timelines(stomp, ['front-1', 'back-5'], () => []),
      }),
    ).toEqual([
      'yarg__yarg-test__Stomp: its fixed run lights the front and back rows, but none of them on 3 front, 3 back and 0 strobe lights',
      'yarg__yarg-test__Stomp: its fixed run lights the front row, but none of it on 5 front, 0 back and 0 strobe lights',
    ])
  })

  it('accepts light in one of the rows a cue is held to', () => {
    const backOnly = (lights: string[]) => lights.filter((id) => id.startsWith('back-'))
    expect(
      oddRowProblems({
        cues: [stomp],
        reduced: timelines(stomp, ['front-1', 'back-5'], backOnly),
      }),
    ).toEqual([
      'yarg__yarg-test__Stomp: its fixed run lights the front row, but none of it on 5 front, 0 back and 0 strobe lights',
    ])
  })

  it('holds a cue that lights the back row alone to the rig with a back row', () => {
    expect(
      oddRowProblems({ cues: [stomp], reduced: timelines(stomp, ['back-5'], () => []) }),
    ).toEqual([
      'yarg__yarg-test__Stomp: its fixed run lights the back row, but none of it on 3 front, 3 back and 0 strobe lights',
    ])
  })

  it('accepts a cue that lights any one light of a row', () => {
    const first = (lights: string[]) => lights.slice(0, 1)
    expect(
      oddRowProblems({ cues: [stomp], reduced: timelines(stomp, ['front-4'], first) }),
    ).toEqual([])
  })

  it('leaves a cue dark on its fixed rig to the rule for new dark cues', () => {
    expect(oddRowProblems({ cues: [stomp], reduced: timelines(stomp, [], () => []) })).toEqual([])
  })

  it('holds no cue whose fixed run lights only strobe lights, as the odd-row rigs have none', () => {
    const strobe = { key: 'yarg__yarg-test__Strobe_Fast', cue: 'Strobe_Fast' }
    expect(
      oddRowProblems({ cues: [strobe], reduced: timelines(strobe, ['strobe-9'], () => []) }),
    ).toEqual([])
  })

  it('holds no cue whose type lights nothing by design', () => {
    const cue = { key: 'yarg__yarg-test__Silhouettes_Spotlight', cue: 'Silhouettes_Spotlight' }
    expect(oddRowProblems({ cues: [cue], reduced: timelines(cue, ['front-1'], () => []) })).toEqual(
      [],
    )
  })
})

describe('fingerprints', () => {
  it('match for the same timeline', () => {
    const a = fingerprintOf(reduceTimeline(timeline(1100)))
    const b = fingerprintOf(reduceTimeline(timeline(1100)))
    expect(a).toEqual(b)
  })

  it('move only the digests of the light and the windows a change touches', () => {
    const before = fingerprintOf(reduceTimeline(timeline(1100)))
    const after = fingerprintOf(reduceTimeline(timeline(1100, colour(0, 255, 0))))
    expect(after.digest).not.toBe(before.digest)
    expect(after.lights.map((d: string, i: number) => d !== before.lights[i])).toEqual([
      true,
      false,
      false,
    ])
    const moved = after.windows.map((d: string, i: number) => d !== before.windows[i])
    expect(moved.indexOf(true)).toBe(Math.floor(1100 / SETTINGS.windowMs))
  })

  it('round-trip through the committed list', () => {
    const entries = new Map([
      ['yarg__a__Menu', fingerprintOf(reduceTimeline(timeline(1100)))],
      ['rb3__b__Default', fingerprintOf(reduceTimeline(timeline(2000)))],
    ])
    const parsed = parseList(renderList(entries))
    expect(parsed.settingsMatch).toBe(true)
    expect(parsed.malformed).toEqual([])
    expect(parsed.entries).toEqual(entries)
  })

  it('report a list recorded under other simulation settings', () => {
    const text = renderList(new Map()).replace(`bpm ${SETTINGS.bpm}`, 'bpm 90')
    expect(parseList(text).settingsMatch).toBe(false)
  })
})

describe('comparison', () => {
  it('reports moved, new and missing cues', () => {
    const one = fingerprintOf(reduceTimeline(timeline(1100)))
    const two = fingerprintOf(reduceTimeline(timeline(2000)))
    const expected = new Map([
      ['yarg__a__Menu', one],
      ['yarg__a__Gone', one],
    ])
    const actual = new Map([
      ['yarg__a__Menu', two],
      ['yarg__a__New', one],
    ])
    expect(compareFingerprints(expected, actual)).toEqual({
      moved: ['yarg__a__Menu'],
      added: ['yarg__a__New'],
      missing: ['yarg__a__Gone'],
    })
  })

  it('describes a moved cue by where it first differs and what its lights show now', () => {
    const before = fingerprintOf(reduceTimeline(timeline(1100)))
    const reduced = reduceTimeline(timeline(1100, colour(0, 255, 0)))
    const lines: string[] = describeMove('yarg__a__Menu', before, fingerprintOf(reduced), reduced)
    const text = lines.join('\n')
    expect(text).toContain('yarg__a__Menu')
    expect(text).toContain('first differs between 1000 and 1250 ms')
    expect(text).toContain('front-1')
    expect(text).toContain('1100 ms rgb 0,255,0')
    expect(text).not.toContain('front-2')
    expect(text).not.toContain(before.digest)
  })
})

describe('cueVersion guard', () => {
  const file = (cueVersion: number | undefined, colourName: string): string =>
    JSON.stringify({ cueVersion, bundled: true, cues: [{ colour: colourName }] }, null, 2)
  const path = 'resources/defaults/node-data/cues/yarg/yarg-fade.json'

  it('refuses a changed file whose cueVersion did not rise', () => {
    expect(cueVersionProblems([{ path, base: file(3, 'red'), current: file(3, 'blue') }])).toEqual([
      expect.stringContaining(path),
    ])
  })

  it('treats a missing cueVersion as 0', () => {
    expect(
      cueVersionProblems([{ path, base: file(undefined, 'red'), current: file(0, 'blue') }]),
    ).toHaveLength(1)
    expect(
      cueVersionProblems([{ path, base: file(undefined, 'red'), current: file(1, 'blue') }]),
    ).toEqual([])
  })

  it('accepts a raised cueVersion, a formatting-only change, a new file and a deleted one', () => {
    expect(
      cueVersionProblems([
        { path, base: file(3, 'red'), current: file(4, 'blue') },
        { path, base: file(3, 'red'), current: JSON.stringify(JSON.parse(file(3, 'red'))) },
        { path, base: null, current: file(1, 'red') },
        { path, base: file(1, 'red'), current: null },
      ]),
    ).toEqual([])
  })

  it('refuses a file that is not valid JSON', () => {
    expect(cueVersionProblems([{ path, base: file(3, 'red'), current: '{' }])).toEqual([
      expect.stringContaining(path),
    ])
  })
})

describe('cueVersion bases', () => {
  const ZERO = '0'.repeat(40)
  const HEAD = 'a'.repeat(40)
  const BRANCH_BASE = 'b'.repeat(40)
  const RELEASE = 'c'.repeat(40)
  const input = (overrides: Record<string, unknown> = {}) => ({
    pushed: null,
    staged: false,
    namedBase: ZERO,
    hasCommit: () => true,
    upstreamOf: () => null,
    mergeBase: (_commit: string, other: string) => (other === 'development' ? BRANCH_BASE : other),
    commitOf: (ref: string) => ({ HEAD, 'v1.0.0': RELEASE })[ref] ?? null,
    releaseBefore: () => 'v1.0.0',
    ...overrides,
  })
  const release = {
    what: 'the working tree',
    commit: null,
    base: RELEASE,
    against: 'the release before HEAD (v1.0.0)',
  }

  it('holds HEAD off development to the release before it when CI names no commit', () => {
    const { bases, problems } = cueVersionBases(input())

    expect(bases).toContainEqual(release)
    expect(bases).toContainEqual(expect.objectContaining({ base: BRANCH_BASE }))
    expect(problems).toEqual([])
  })

  it('holds HEAD on development to the release before it when CI names no commit', () => {
    const { bases, problems } = cueVersionBases(input({ mergeBase: () => HEAD }))

    expect(bases).toContainEqual(release)
    expect(problems).toEqual([])
  })

  it('holds HEAD off development to its branch base once when there is no release before it', () => {
    const { bases, problems } = cueVersionBases(input({ releaseBefore: () => null }))

    expect(bases).toEqual([
      { what: 'the working tree', commit: null, base: HEAD, against: 'the last commit' },
      {
        what: 'the working tree',
        commit: null,
        base: BRANCH_BASE,
        against: 'where HEAD meets development',
      },
    ])
    expect(problems).toEqual([])
  })

  it('holds HEAD once to a release tagged at its branch base', () => {
    const { bases } = cueVersionBases(
      input({ commitOf: (ref: string) => ({ HEAD, 'v1.0.0': BRANCH_BASE })[ref] ?? null }),
    )

    expect(bases.map(({ base }: { base: string }) => base)).toEqual([HEAD, BRANCH_BASE])
  })

  it('holds HEAD to the release before it when CI names a commit the clone lacks', () => {
    const { bases, problems, notes } = cueVersionBases(
      input({ namedBase: 'f'.repeat(40), hasCommit: () => false }),
    )

    expect(bases).toContainEqual(release)
    expect(problems).toEqual([])
    expect(notes).toEqual([expect.stringContaining('CUE_VERSION_BASE_REF names ffffffff')])
  })
})

describe('prior copy of a file the base does not have', () => {
  const path = 'resources/defaults/node-data/cues/yarg/yarg-added.json'
  const copies: Record<string, string> = { HEAD: 'edited', second: 'added' }
  const input = (overrides: Record<string, unknown> = {}) => ({
    path,
    base: 'base',
    commit: 'third',
    current: 'edited again',
    lastChange: () => 'third',
    parentOf: (commit: string) => ({ third: 'second', second: 'first' })[commit] ?? null,
    contentAt: (ref: string) => copies[ref] ?? null,
    ...overrides,
  })

  it('is the copy before the last commit since the base that changed it', () => {
    expect(priorCopy(input())).toEqual({ at: 'second', content: 'added' })
  })

  it("is HEAD's copy when the working tree changes it", () => {
    expect(priorCopy(input({ commit: null }))).toEqual({ at: 'HEAD', content: 'edited' })
  })

  it('is the copy before the commit that removed it for a file the range re-adds', () => {
    const history: Record<string, string> = { third: 'second', removed: 'shipped' }
    const prior = priorCopy(
      input({
        lastChange: (base: string | null, tip: string) =>
          base === null ? { second: 'removed' }[tip] ?? null : 'third',
        parentOf: (commit: string) => history[commit] ?? null,
        contentAt: (ref: string) => ({ shipped: 'old' })[ref] ?? null,
      }),
    )

    expect(prior).toEqual({ at: 'shipped', content: 'old' })
  })

  it('is none for a file added in its only commit since the base', () => {
    expect(priorCopy(input({ lastChange: () => 'second' }))).toBeNull()
    expect(priorCopy(input({ lastChange: () => null }))).toBeNull()
  })
})

describe('fingerprints recorded in merges', () => {
  const ACCEPTED = '1'.repeat(40)
  const OTHER = '2'.repeat(40)
  const lists: Record<string, string> = {
    first: 'settings\na 1\n',
    second: 'settings\na 2\n',
    [ACCEPTED]: 'settings\na 3\n',
    [OTHER]: 'settings\na 4\n',
  }
  const input = (accepted: Set<string>) => ({
    bases: [{ what: 'the working tree', commit: null, base: 'b'.repeat(40), against: 'v1.0.0' }],
    mergesIn: () => [
      { sha: ACCEPTED, parents: ['first', 'second'] },
      { sha: OTHER, parents: ['first', 'second'] },
    ],
    remergeTouchesList: () => true,
    listAt: (commit: string) => lists[commit] ?? null,
    accepted,
  })
  const refused = (sha: string) =>
    `the working tree: merge ${sha.slice(0, 8)} records cue fingerprints neither parent holds`

  it('refuses each merge whose list neither parent holds', () => {
    expect(fingerprintMergeProblems(input(new Set()))).toEqual([refused(ACCEPTED), refused(OTHER)])
  })

  it('accepts a merge the accepted set names and refuses every other', () => {
    expect(fingerprintMergeProblems(input(new Set([ACCEPTED])))).toEqual([refused(OTHER)])
  })
})
