import * as fs from 'fs'
import * as path from 'path'
import { describe, expect, it, jest } from '@jest/globals'
import { getCueRegistry } from '../../cues/registries/cueRegistries'
import { CueSimulator } from '../../sim/CueSimulator'
import type { ScenarioEntry, SimLightSample, SimTimeline } from '../../sim/types'
import { readCaptureWindow } from '../../sim/capture/captureSource'
import {
  BeatByte,
  DrumNotesByte,
  GuitarBassKeyboardNotesByte,
  KeyFrameByte,
  PostProcessingByte,
  SceneIndexByte,
  StrobeByte,
  VenueSizeByte,
} from '../../listeners/YARG/yargTypes'
import { buildYargPacket } from '../helpers/yargPacket'

// Each case loads the library and runs a few seconds of virtual time.
jest.setTimeout(60000)

const LIBRARIES = ['yarg-wash', 'yarg-sweeps', 'yarg-symmetry', 'yarg-stagekit']

/** The first Stomp's keyframes, a lit and a dark step apart. */
const KEYFRAME_MS = 600
/** Where a re-pick takes over the running section, well past the last keyframe. */
const REPICK_MS = 1800
/** Where a fresh Stomp section starts, after Intro takes over at the re-pick time. */
const FRESH_STOMP_MS = 2600
/** How far into a step the look is read, once a wipe has crossed. */
const SETTLED_MS = 550

const shown = (light: SimLightSample | null | undefined): number =>
  light ? Math.max(light.red, light.green, light.blue) * (light.intensity / 255) * light.opacity : 0

function meanLevel(timeline: SimTimeline, at: number): number {
  const sample = [...timeline.samples].reverse().find((s) => s.timeMs <= at)!
  const ids = [...timeline.lightOrder.front, ...timeline.lightOrder.back]
  return ids.reduce((sum, id) => sum + shown(sample.lights[id]), 0) / ids.length
}

/**
 * A Stomp that sees `keyframes` keyframes and then a second Stomp with none. A re-pick sends Stomp
 * again, which stops the running Stomp and starts it afresh while the handler keeps counting the
 * section's frames, as a lifetime re-pick does. A fresh section puts Intro between the two.
 */
async function secondStomp(
  library: string,
  keyframes: number,
  second: 're-pick' | 'fresh',
): Promise<{ timeline: SimTimeline; secondAt: number }> {
  const secondAt = second === 're-pick' ? REPICK_MS : FRESH_STOMP_MS
  const scenario: ScenarioEntry[] = [
    ...Array.from({ length: keyframes }, (_, i) => ({
      at: (i + 1) * KEYFRAME_MS,
      event: 'keyframe-next',
    })),
    ...(second === 'fresh' ? [{ at: REPICK_MS, cue: 'Intro' }] : []),
    { at: secondAt, cue: 'Stomp' },
  ]
  const sim = await CueSimulator.create({
    library,
    frontCount: 4,
    backCount: 4,
    bpm: 100,
    venue: 'Large',
    sampleIntervalMs: 25,
  })
  try {
    sim.setCue('Stomp')
    sim.loadScenario(scenario)
    return { timeline: await sim.run(secondAt + SETTLED_MS + 50), secondAt }
  } finally {
    sim.dispose()
  }
}

const STOMP_BYTE = 4
/** The menu between the two songs, which the listener reads as a song end and a song start. */
const MENU_FROM_MS = 1500
const NEXT_SONG_MS = 2200

/**
 * A capture of one song's Stomp that sees a keyframe and ends dark, the menu, then the next song
 * opening on Stomp with no keyframe. It replays through the real listener, which sends its
 * song-start chart blackout cue through the cue handler when the scene comes back to Gameplay. The
 * menu frames keep the Stomp byte, so that cue is the only cue type change between the two Stomps.
 */
function songBoundaryCapture(): Buffer {
  const lines: Record<string, unknown>[] = [
    {
      format: 'photonics-game-capture',
      version: 1,
      source: 'yarg',
      port: 36107,
      recordedAt: '2026-01-01T00:00:00.000Z',
      note: 'synthetic',
    },
  ]
  for (let t = 0; t <= NEXT_SONG_MS + SETTLED_MS + 50; t += 50) {
    const inMenu = t >= MENU_FROM_MS && t < NEXT_SONG_MS
    const datagram = buildYargPacket({
      datagramVersion: 5,
      scene: inMenu ? SceneIndexByte.Menu : SceneIndexByte.Gameplay,
      venue: VenueSizeByte.Large,
      bpm: 100,
      guitarNotes: GuitarBassKeyboardNotesByte.None,
      bassNotes: GuitarBassKeyboardNotesByte.None,
      drumNotes: DrumNotesByte.None,
      keysNotes: GuitarBassKeyboardNotesByte.None,
      vocalNote: 0,
      harmony0Note: 0,
      harmony1Note: 0,
      harmony2Note: 0,
      lightingCue: STOMP_BYTE,
      postProcessing: PostProcessingByte.Default,
      fogState: false,
      strobe: StrobeByte.Strobe_Off,
      beat: BeatByte.Off,
      keyframe: t === KEYFRAME_MS ? KeyFrameByte.KeyframeNext : KeyFrameByte.Off,
      bonusEffect: false,
      playerStarPower: [{ amount: 0, isActive: false }],
    })
    lines.push({ t, s: 0, d: datagram.toString('base64') })
  }
  return Buffer.from(lines.map((line) => JSON.stringify(line)).join('\n') + '\n')
}

/**
 * One cue played from one library, seeing `keyframes` keyframes before its look is read, and one
 * more on its first frame when `firstFrameKeyframe` is set.
 */
interface Step {
  library: string
  cue: string
  keyframes: number
  firstFrameKeyframe?: boolean
}

/**
 * Plays each step after the last on one rig, as a song does when its cues come from different
 * enabled cue groups, and gives the mean level at the end of each step.
 */
async function levelsAcrossLibraries(steps: Step[]): Promise<number[]> {
  const sim = await CueSimulator.create({
    library: steps[0].library,
    frontCount: 4,
    backCount: 4,
    bpm: 100,
    venue: 'Large',
    sampleIntervalMs: 25,
  })
  const registry = getCueRegistry('yarg')
  const resolve = registry.getCueImplementationFromGroup.bind(registry)
  let library = steps[0].library
  const resolving = jest
    .spyOn(registry, 'getCueImplementationFromGroup')
    .mockImplementation((cueType, _group, trackMode) => resolve(cueType, library, trackMode))
  try {
    sim.setCue(steps[0].cue)
    const levels: number[] = []
    for (const [i, step] of steps.entries()) {
      library = step.library
      sim.loadScenario([
        ...(i > 0 ? [{ at: 0, cue: step.cue }] : []),
        ...(step.firstFrameKeyframe ? [{ at: 0, event: 'keyframe-next' }] : []),
        ...Array.from({ length: step.keyframes }, (_, k) => ({
          at: (k + 1) * KEYFRAME_MS,
          event: 'keyframe-next',
        })),
      ])
      const timeline = await sim.run(step.keyframes * KEYFRAME_MS + SETTLED_MS + 50)
      levels.push(meanLevel(timeline, Infinity))
    }
    return levels
  } finally {
    resolving.mockRestore()
    sim.dispose()
  }
}

describe('Stomp and Silhouettes Spotlight from different libraries', () => {
  it.each([
    ['yarg-wash', 'yarg-stagekit'],
    ['yarg-stagekit', 'yarg-wash'],
    ['yarg-sweeps', 'yarg-symmetry'],
    ['yarg-symmetry', 'yarg-sweeps'],
  ])(
    'a %s Stomp on its dark step keeps a %s Spotlight after it unlit',
    async (stomp, spotlight) => {
      const [darkStomp, afterDark] = await levelsAcrossLibraries([
        { library: stomp, cue: 'Stomp', keyframes: 1 },
        { library: spotlight, cue: 'Silhouettes_Spotlight', keyframes: 0 },
      ])
      const [, afterLit] = await levelsAcrossLibraries([
        { library: stomp, cue: 'Stomp', keyframes: 2 },
        { library: spotlight, cue: 'Silhouettes_Spotlight', keyframes: 0 },
      ])

      expect(afterLit).toBeGreaterThan(100)
      expect(Math.abs(afterDark - darkStomp)).toBeLessThan(Math.abs(afterDark - afterLit))
    },
  )
})

/**
 * The cues played before the Stomp under test. A fresh Stomp follows an Intro, so it starts lit
 * whatever the Stomp before the Intro left. A Stomp that takes over follows another library's
 * Stomp with no other cue between, so it starts from the phase that Stomp left.
 */
const before = {
  litThenIntro: [
    { library: 'yarg-stagekit', cue: 'Stomp', keyframes: 2 },
    { library: 'yarg-stagekit', cue: 'Intro', keyframes: 0 },
  ],
  darkThenIntro: [
    { library: 'yarg-stagekit', cue: 'Stomp', keyframes: 1 },
    { library: 'yarg-stagekit', cue: 'Intro', keyframes: 0 },
  ],
  lit: [{ library: 'yarg-wash', cue: 'Stomp', keyframes: 2 }],
  dark: [{ library: 'yarg-wash', cue: 'Stomp', keyframes: 1 }],
} satisfies Record<string, Step[]>

// The yarg-stagekit Stomp is the reference: the yarg-fade Stomp in its place leaves the same
// stompState, so the Spotlight after it lights or stays dark the same way.
describe('Silhouettes Spotlight after a yarg-fade Stomp', () => {
  const spotlightAfter = async (
    earlier: Step[],
    stomp: Step,
    spotlight: string,
  ): Promise<number> => {
    const levels = await levelsAcrossLibraries([
      ...earlier,
      stomp,
      { library: spotlight, cue: 'Silhouettes_Spotlight', keyframes: 0 },
    ])
    return levels[levels.length - 1]
  }

  describe.each(['yarg-stagekit', 'yarg-wash'])('a %s Spotlight', (spotlight) => {
    it.each([
      ['a fresh Stomp on its dark step', before.litThenIntro, 1, false, 'dark'],
      ['a fresh Stomp back on its lit step', before.darkThenIntro, 2, false, 'lit'],
      ['a fresh Stomp whose first frame carries a keyframe', before.litThenIntro, 0, true, 'dark'],
      [
        'a fresh Stomp with a first-frame keyframe and one more',
        before.darkThenIntro,
        1,
        true,
        'lit',
      ],
      ['a Stomp that takes over a dark Stomp and sees a keyframe', before.dark, 1, false, 'lit'],
      ['a Stomp that takes over a lit Stomp and sees a keyframe', before.lit, 1, false, 'dark'],
      [
        'a Stomp that takes over a lit Stomp on a first-frame keyframe',
        before.lit,
        0,
        true,
        'dark',
      ],
    ] as const)(
      'after %s matches the yarg-stagekit Stomp',
      async (_title, earlier, keyframes, firstFrameKeyframe, expected) => {
        const fade = await spotlightAfter(
          earlier,
          { library: 'yarg-fade', cue: 'Stomp', keyframes, firstFrameKeyframe },
          spotlight,
        )
        const reference = await spotlightAfter(
          earlier,
          { library: 'yarg-stagekit', cue: 'Stomp', keyframes, firstFrameKeyframe },
          spotlight,
        )

        if (expected === 'lit') expect(reference).toBeGreaterThan(100)
        else expect(reference).toBeLessThan(50)
        expect(fade).toBeCloseTo(reference, 0)
      },
    )
  })
})

describe.each(LIBRARIES)('%s Stomp', (library) => {
  it('shares stompState across groups, starting lit, in every cue that declares it', () => {
    const file = path.resolve(
      __dirname,
      `../../../../resources/defaults/node-data/cues/yarg/${library}.json`,
    )
    const cues: { id: string; variables?: { name: string }[] }[] = JSON.parse(
      fs.readFileSync(file, 'utf-8'),
    ).cues
    const declarations = cues.flatMap((cue) =>
      (cue.variables ?? []).filter((variable) => variable.name === 'stompState'),
    )

    expect(declarations).toHaveLength(2)
    for (const declaration of declarations) {
      expect(declaration).toMatchObject({ scope: 'cross-group', initialValue: 1 })
    }
  })

  it.each([
    ['re-pick', 1, 'dark'],
    ['re-pick', 2, 'lit'],
    ['fresh', 1, 'lit'],
    ['fresh', 2, 'lit'],
  ] as const)(
    'a %s Stomp after one that saw %i keyframes starts %s',
    async (second, keyframes, expected) => {
      const { timeline, secondAt } = await secondStomp(library, keyframes, second)
      const lit = meanLevel(timeline, SETTLED_MS)
      const dark = meanLevel(timeline, KEYFRAME_MS + SETTLED_MS)
      const again = meanLevel(timeline, secondAt + SETTLED_MS)

      expect(lit).toBeGreaterThan(dark)
      const nearer = Math.abs(again - dark) < Math.abs(again - lit) ? 'dark' : 'lit'
      expect(nearer).toBe(expected)
    },
  )

  it("starts the next song's first Stomp lit after the last song's ended dark", async () => {
    const window = readCaptureWindow('song-boundary.ndjson', songBoundaryCapture(), {})
    const sim = await CueSimulator.create({
      library,
      frontCount: 4,
      backCount: 4,
      sampleIntervalMs: 25,
    })
    try {
      const timeline = await sim.runCapture(window)
      const lit = meanLevel(timeline, SETTLED_MS)
      const dark = meanLevel(timeline, KEYFRAME_MS + SETTLED_MS)
      const nextSong = meanLevel(timeline, NEXT_SONG_MS + SETTLED_MS)

      expect(lit).toBeGreaterThan(dark)
      expect(meanLevel(timeline, MENU_FROM_MS - 50)).toBeCloseTo(dark, 0)
      expect(Math.abs(nextSong - lit)).toBeLessThan(Math.abs(nextSong - dark))
    } finally {
      sim.dispose()
    }
  })
})
