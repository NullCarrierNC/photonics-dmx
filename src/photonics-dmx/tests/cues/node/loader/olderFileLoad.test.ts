import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { NodeCueLoader } from '../../../../cues/node/loader/NodeCueLoader'
import { EffectLoader } from '../../../../cues/node/loader/EffectLoader'
import { CueRegistry } from '../../../../cues/registries/CueRegistry'
import { AudioCueRegistry } from '../../../../cues/registries/AudioCueRegistry'
import { noopRuntimeBroadcaster } from '../../../../runtime/broadcaster'
import { CueType } from '../../../../cues/types/cueTypes'
import { compileExpression } from '../../../../cues/node/runtime/expressionEvaluator'
import {
  validateCueFileForMode,
  validateNodeCueFile,
} from '../../../../cues/node/schema/validation'
import { waitForDelayMs } from '../../../../controllers/sequencer/waitUntil'
import { createMockRGBIP } from '../../../helpers/testFixtures'
import { shippedLibraries } from '../../../helpers/shippedLibraries'
import { NODE_FILE_VERSION } from '../../../../cues/types/nodeCueTypes'

const HISTORICAL = path.join(__dirname, '../../../historical')
const BUNDLED_EFFECTS = path.resolve(
  __dirname,
  '../../../../../../resources/defaults/node-data/effects/yarg',
)

interface ValueSourceJson {
  source: string
  value?: unknown
  name?: string
}

interface VariableJson {
  name: string
  [field: string]: unknown
}

interface GraphJson {
  id: string
  name: string
  cueType?: string
  nodes: {
    effectRaisers?: Array<{ id: string; parameterValues: Record<string, ValueSourceJson> }>
    events: Array<{ eventType: string }>
    actions: Array<{
      id: string
      color: { name: ValueSourceJson; blendMode: ValueSourceJson; opacity?: ValueSourceJson }
      timing: {
        duration: ValueSourceJson
        easing?: ValueSourceJson
        waitUntilCondition?: ValueSourceJson
        waitForCondition?: ValueSourceJson
        waitForTime?: ValueSourceJson
        waitForConditionCount?: ValueSourceJson
      }
    }>
    logic?: Array<{ expression?: string; [field: string]: unknown }>
  }
  connections: Array<{ from: string; to: string }>
  variables?: VariableJson[]
}

/** The parts of a stored cue or effect library these cases read and edit. */
interface LibraryJson {
  version: number
  bundled?: boolean
  group: { id: string; name: string; isDefault?: boolean; variables?: VariableJson[] }
  cues: GraphJson[]
  effects: GraphJson[]
}

const readHistorical = (release: string, file: string): LibraryJson =>
  JSON.parse(fs.readFileSync(path.join(HISTORICAL, release, file), 'utf-8'))

const writeJson = (filePath: string, data: unknown): void => {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2))
}

const readJson = (filePath: string): LibraryJson => JSON.parse(fs.readFileSync(filePath, 'utf-8'))

/** `file` with the transparent its cues' effect raisers pass read as black, as a load stores it. */
function withRaisersPassingBlack(file: LibraryJson): LibraryJson {
  for (const cue of file.cues) {
    for (const raiser of cue.nodes.effectRaisers ?? []) {
      for (const value of Object.values(raiser.parameterValues)) {
        if (value.value === 'transparent') value.value = 'black'
      }
    }
  }
  return file
}

/** The v0.5.5-alpha.5 alt1 library, as a user's copy of it. */
function userCopyOfAlt1(groupId: string): LibraryJson {
  const file = withRaisersPassingBlack(readHistorical('v0.5.5-alpha.5', 'yarg-alt1.json'))
  file.bundled = false
  file.group = { ...file.group, id: groupId, name: groupId, isDefault: false }
  return file
}

const cueOf = (file: LibraryJson, cueType: string): GraphJson => {
  const cue = file.cues.find((c) => c.cueType === cueType)
  if (!cue) throw new Error(`the library has no ${cueType} cue`)
  return cue
}

const dischordOf = (file: LibraryJson): GraphJson => cueOf(file, 'Dischord')

const effectOf = (file: LibraryJson, id: string): GraphJson => {
  const effect = file.effects.find((e) => e.id === id)
  if (!effect) throw new Error(`the library has no effect ${id}`)
  return effect
}

describe('loading cue and effect files older builds wrote', () => {
  let baseDir: string
  let yarg: CueRegistry
  let effectLoader: EffectLoader
  let loader: NodeCueLoader
  let cuesDir: string
  let effectsDir: string

  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {})
    jest.spyOn(console, 'info').mockImplementation(() => {})
    jest.spyOn(console, 'warn').mockImplementation(() => {})
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'older-file-load-'))
    cuesDir = path.join(baseDir, 'node-data', 'cues', 'yarg')
    effectsDir = path.join(baseDir, 'node-data', 'effects', 'yarg')
    yarg = CueRegistry.create()
    AudioCueRegistry.getInstance().reset()
    effectLoader = new EffectLoader({ baseDir, shipped: shippedLibraries() })
    loader = new NodeCueLoader({
      baseDir,
      shipped: shippedLibraries(),
      registries: { yarg, rb3: CueRegistry.create(), audio: AudioCueRegistry.getInstance() },
      effectLoader,
      runtimeBroadcaster: noopRuntimeBroadcaster(),
    })
  })

  afterEach(async () => {
    await loader.dispose()
    await effectLoader.dispose()
    AudioCueRegistry.getInstance().reset()
    fs.rmSync(baseDir, { recursive: true, force: true })
    jest.restoreAllMocks()
  })

  /**
   * Loads twice and expects the cue file at `filePath` at this build's format version and
   * otherwise as `written` holds it, with the original kept beside it and nothing written again on
   * the second load.
   */
  async function expectOnlyVersionRaised(filePath: string, written: string): Promise<void> {
    const keptCopies = (): string[] =>
      fs
        .readdirSync(cuesDir)
        .filter((name) => name.startsWith(`${path.basename(filePath)}.v-older-`))

    expect((await loader.loadAll()).migrations).toEqual([])
    const raised = fs.readFileSync(filePath, 'utf-8')
    expect(JSON.parse(raised)).toEqual({ ...JSON.parse(written), version: NODE_FILE_VERSION })
    const kept = keptCopies().map((name) => fs.readFileSync(path.join(cuesDir, name), 'utf-8'))
    expect(kept).toEqual([written])

    expect((await loader.loadAll()).migrations).toEqual([])
    expect(fs.readFileSync(filePath, 'utf-8')).toBe(raised)
    expect(keptCopies()).toHaveLength(1)
  }

  describe('with the blend modes v0.5.5 offered and later builds retired', () => {
    beforeEach(() => {
      const multiply = userCopyOfAlt1('user-legacy')
      dischordOf(multiply).nodes.actions[0].color.blendMode = {
        source: 'literal',
        value: 'multiply',
      }
      writeJson(path.join(cuesDir, 'user-legacy.json'), multiply)

      const overlayOnly = userCopyOfAlt1('user-legacy-one')
      overlayOnly.cues = [dischordOf(overlayOnly)]
      overlayOnly.cues[0].nodes.actions[0].color.blendMode = { source: 'literal', value: 'overlay' }
      writeJson(path.join(cuesDir, 'user-legacy-one.json'), overlayOnly)

      const effects = readHistorical('v0.5.5-alpha.5', 'yarg-core-effects.json')
      effects.bundled = false
      effectOf(effects, 'effect-rotation-cw').nodes.actions[0].color.blendMode = {
        source: 'literal',
        value: 'overlay',
      }
      writeJson(path.join(effectsDir, 'user-core-effects.json'), effects)
    })

    it('registers every cue and effect with the retired modes read as replace', async () => {
      const effectResult = await effectLoader.loadAll()
      const cueResult = await loader.loadAll()

      expect(effectResult).toEqual(expect.objectContaining({ loaded: 1, failed: 0 }))
      expect(cueResult).toEqual(expect.objectContaining({ loaded: 2, failed: 0 }))
      expect(yarg.getGroup('user-legacy')?.cues.size).toBe(24)
      expect(yarg.getGroup('user-legacy-one')?.cues.has(CueType.Dischord)).toBe(true)
      for (const summary of loader.getSummary().yarg) expect(summary.errors).toBeUndefined()
      const [effectSummary] = effectLoader.getSummary().yarg
      expect(effectSummary).toEqual(expect.objectContaining({ effectCount: 8, errors: undefined }))

      const onDisk = readJson(path.join(cuesDir, 'user-legacy.json'))
      expect(dischordOf(onDisk).nodes.actions[0].color.blendMode.value).toBe('replace')
      const effectsOnDisk = readJson(path.join(effectsDir, 'user-core-effects.json'))
      const rotation = effectOf(effectsOnDisk, 'effect-rotation-cw')
      expect(rotation.nodes.actions[0].color.blendMode.value).toBe('replace')
    })

    it('reports the rewrite on the first load only', async () => {
      const firstEffects = await effectLoader.loadAll()
      const firstCues = await loader.loadAll()

      expect(firstEffects.migrations).toEqual([
        expect.stringMatching(/^user-core-effects\.json: .*Rotation Clockwise.*replace/),
        expect.stringMatching(/^user-core-effects\.json: Transparent .* in 'Sweep Colour'/),
      ])
      expect(firstCues.migrations).toEqual([
        expect.stringMatching(/^user-legacy-one\.json: .*Dischord.*replace/),
        expect.stringMatching(/^user-legacy\.json: .*Dischord.*replace/),
        expect.stringMatching(/^user-legacy\.json: .*'sin-out'.*Harmony/),
      ])
      expect(firstCues.unsaved).toEqual([
        expect.stringMatching(/^user-legacy\.json: .*Layer 255 passed .*'Strobe Fast'.* reads 254/),
      ])

      expect((await effectLoader.loadAll()).migrations).toEqual([])
      const secondCues = await loader.loadAll()
      expect(secondCues.migrations).toEqual([])
      expect(secondCues.unsaved).toEqual(firstCues.unsaved)
    })
  })

  describe('with the half-beat event and wait the Alpha 7 editor offered', () => {
    const userAlt1 = (): LibraryJson =>
      withRaisersPassingBlack(readHistorical('v0.7.0-alpha.7-user', 'my-alt1.json'))
    const keptCopies = (): string[] =>
      fs.readdirSync(cuesDir).filter((name) => name.startsWith('my-alt1.json.v-older-'))

    it('reads half-beat as beat, keeps the original and tells the user what beat does', async () => {
      const file = userAlt1()
      const intro = cueOf(file, 'Intro')
      intro.nodes.events[0].eventType = 'half-beat'
      intro.nodes.actions[0].timing.waitUntilCondition = { source: 'literal', value: 'half-beat' }
      writeJson(path.join(cuesDir, 'my-alt1.json'), file)

      const result = await loader.loadAll()

      expect(result).toEqual(expect.objectContaining({ loaded: 1, failed: 0 }))
      expect(result.migrations).toEqual(
        expect.arrayContaining([
          "my-alt1.json: 'half-beat' in 'Intro' now reads beat, which also fires on the first beat of each bar and ends a wait on the next beat.",
        ]),
      )
      const stored = cueOf(readJson(path.join(cuesDir, 'my-alt1.json')), 'Intro')
      expect(stored.nodes.events[0].eventType).toBe('beat')
      expect(stored.nodes.actions[0].timing.waitUntilCondition?.value).toBe('beat')
      const [kept] = keptCopies()
      const original = cueOf(readJson(path.join(cuesDir, kept)), 'Intro')
      expect(original.nodes.events[0].eventType).toBe('half-beat')
    })

    it('leaves a file this version wrote with beat as it is on disk', async () => {
      const file = { ...userAlt1(), version: NODE_FILE_VERSION }
      for (const action of cueOf(file, 'Harmony').nodes.actions) {
        action.timing.easing = { source: 'literal', value: 'sinInOut' }
      }
      const intro = cueOf(file, 'Intro')
      intro.nodes.events[0].eventType = 'beat'
      intro.nodes.actions[0].timing.waitUntilCondition = { source: 'literal', value: 'beat' }
      const filePath = path.join(cuesDir, 'my-alt1.json')
      writeJson(filePath, file)
      const written = fs.readFileSync(filePath, 'utf-8')

      const result = await loader.loadAll()

      expect(result).toEqual(expect.objectContaining({ loaded: 1, failed: 0, migrations: [] }))
      expect(fs.readFileSync(filePath, 'utf-8')).toBe(written)
      expect(keptCopies()).toEqual([])
    })
  })

  describe('with the transparent the Alpha 7 editor saved at opacity 1', () => {
    /** The Alpha 7 user library with Intro's first action faded to transparent at `opacity`. */
    function withTransparent(opacity?: number): LibraryJson {
      const file = withRaisersPassingBlack(readHistorical('v0.7.0-alpha.7-user', 'my-alt1.json'))
      for (const action of cueOf(file, 'Harmony').nodes.actions) {
        action.timing.easing = { source: 'literal', value: 'sinInOut' }
      }
      const { color } = cueOf(file, 'Intro').nodes.actions[0]
      color.name = { source: 'literal', value: 'transparent' }
      if (opacity === undefined) delete color.opacity
      else color.opacity = { source: 'literal', value: opacity }
      return file
    }
    const filePath = (): string => path.join(cuesDir, 'my-alt1.json')
    const keptCopies = (): string[] =>
      fs.readdirSync(cuesDir).filter((name) => name.startsWith('my-alt1.json.v-older-'))
    const introColor = (file: LibraryJson) => cueOf(file, 'Intro').nodes.actions[0].color

    it.each([1, 0.4, undefined])(
      'reads it as black at an opacity of %s, saving version 2 beside the original',
      async (opacity) => {
        writeJson(filePath(), withTransparent(opacity))

        const result = await loader.loadAll()

        expect(result.migrations).toEqual([
          "my-alt1.json: Transparent above opacity 0 in 'Intro' now reads black at that opacity, as it did in older versions.",
        ])
        const stored = readJson(filePath())
        expect(stored.version).toBe(2)
        expect(introColor(stored).name.value).toBe('black')
        expect(introColor(stored).opacity).toEqual(introColor(withTransparent(opacity)).opacity)
        const original = readJson(path.join(cuesDir, keptCopies()[0]))
        expect([original.version, introColor(original).name.value]).toEqual([1, 'transparent'])
      },
    )

    it('reads it as black in an effect file, in an action and through a variable', async () => {
      const file = readHistorical('f3f851db', 'my-effects.json')
      const [flashIn] = effectOf(file, 'effect-flash-color').nodes.actions
      flashIn.color.name = { source: 'literal', value: 'transparent' }
      writeJson(path.join(effectsDir, 'my-effects.json'), file)

      const result = await effectLoader.loadAll()

      expect(result.migrations).toEqual(
        expect.arrayContaining([
          "my-effects.json: Transparent above opacity 0 in 'Flash Colour' now reads black at that opacity, as it did in older versions.",
          "my-effects.json: Transparent through a variable, a colour list or an effect parameter in 'Sweep Colour' now reads black, as it did in older versions.",
        ]),
      )
      const stored = readJson(path.join(effectsDir, 'my-effects.json'))
      expect(stored.version).toBe(2)
      const [storedIn] = effectOf(stored, 'effect-flash-color').nodes.actions
      expect(storedIn.color.name.value).toBe('black')
      const sweep = effectOf(stored, 'effect-sweep-color')
      expect(sweep.variables?.find((v) => v.name === 'lowColor')?.initialValue).toBe('black')
    })

    it('reads the transparent the Alpha 7 user library passes its effects as black', async () => {
      writeJson(filePath(), readHistorical('v0.7.0-alpha.7-user', 'my-alt1.json'))

      const result = await loader.loadAll()

      expect(result.migrations).toEqual(
        expect.arrayContaining([
          "my-alt1.json: Transparent through a variable, a colour list or an effect parameter in 'Sweep', 'Searchlights' now reads black, as it did in older versions.",
        ]),
      )
      const stored = readJson(filePath())
      expect(stored.version).toBe(2)
      for (const cueType of ['Sweep', 'Searchlights']) {
        const [raiser] = cueOf(stored, cueType).nodes.effectRaisers ?? []
        expect(raiser?.parameterValues.lowColor?.value).toBe('black')
      }
    })

    it('keeps a transparent at opacity 0 and writes the file at version 2 beside the original', async () => {
      writeJson(filePath(), withTransparent(0))

      await expectOnlyVersionRaised(filePath(), fs.readFileSync(filePath(), 'utf-8'))
    })

    it('leaves a version 2 file as it is on disk', async () => {
      writeJson(filePath(), { ...withTransparent(1), version: 2 })
      const written = fs.readFileSync(filePath(), 'utf-8')

      expect((await loader.loadAll()).migrations).toEqual([])
      expect(fs.readFileSync(filePath(), 'utf-8')).toBe(written)
      expect(keptCopies()).toEqual([])
    })

    it('keeps the transparent in a marked file under its own group id and writes it at version 2', async () => {
      writeJson(filePath(), { ...withTransparent(1), bundled: true })

      await expectOnlyVersionRaised(filePath(), fs.readFileSync(filePath(), 'utf-8'))
    })
  })

  describe('with a Wait For delay counted other than once', () => {
    /** The Alpha 7 user library with Intro's first action waiting a delay counted `count` times. */
    function withDelayCount(count: number): LibraryJson {
      const file = withRaisersPassingBlack(readHistorical('v0.7.0-alpha.7-user', 'my-alt1.json'))
      for (const action of cueOf(file, 'Harmony').nodes.actions) {
        action.timing.easing = { source: 'literal', value: 'sinInOut' }
      }
      const { timing } = cueOf(file, 'Intro').nodes.actions[0]
      timing.waitForCondition = { source: 'literal', value: 'delay' }
      timing.waitForTime = { source: 'literal', value: 100 }
      timing.waitForConditionCount = { source: 'literal', value: count }
      return file
    }
    const filePath = (): string => path.join(cuesDir, 'my-alt1.json')
    const keptCopies = (): string[] =>
      fs.readdirSync(cuesDir).filter((name) => name.startsWith('my-alt1.json.v-older-'))
    const introCount = (file: LibraryJson) =>
      cueOf(file, 'Intro').nodes.actions[0].timing.waitForConditionCount?.value

    it('counts it once in an older user file, saving version 2 beside the original', async () => {
      writeJson(filePath(), withDelayCount(3))

      const result = await loader.loadAll()

      expect(result.migrations).toEqual([
        "my-alt1.json: A Wait For delay counted other than once in 'Intro' now waits once, as it did in older versions.",
      ])
      const stored = readJson(filePath())
      expect([stored.version, introCount(stored)]).toEqual([2, 1])
      const original = readJson(path.join(cuesDir, keptCopies()[0]))
      expect([original.version, introCount(original)]).toEqual([1, 3])
    })

    it.each([0, 0.5])(
      'keeps Intro waiting the full delay in an older user file counting it %s',
      async (count) => {
        writeJson(filePath(), withDelayCount(count))

        const result = await loader.loadAll()

        expect(result.errors).toEqual([])
        expect(yarg.getGroup('my-alt1')?.cues.has(CueType.Intro)).toBe(true)
        const { timing } = cueOf(readJson(filePath()), 'Intro').nodes.actions[0]
        const waited = waitForDelayMs({
          lights: [],
          layer: 0,
          waitForCondition: 'delay',
          waitForTime: Number(timing.waitForTime?.value),
          waitForConditionCount: Number(timing.waitForConditionCount?.value),
          transform: { color: createMockRGBIP(), easing: 'linear', duration: 0 },
          waitUntilCondition: 'none',
          waitUntilTime: 0,
        })
        expect(waited).toBe(100)
      },
    )

    it.each([
      ['a version 1 file counting it once', withDelayCount(1)],
      ['a marked file under a group id of its own', { ...withDelayCount(3), bundled: true }],
    ])(
      'keeps the count in %s and writes it at version 2 beside the original',
      async (_name, file) => {
        writeJson(filePath(), file)

        await expectOnlyVersionRaised(filePath(), fs.readFileSync(filePath(), 'utf-8'))
      },
    )

    it('leaves a version 2 file with it and a transparent at opacity 1 as it is on disk', async () => {
      const file = { ...withDelayCount(3), version: 2 }
      const { color } = cueOf(file, 'Intro').nodes.actions[0]
      color.name = { source: 'literal', value: 'transparent' }
      color.opacity = { source: 'literal', value: 1 }
      writeJson(filePath(), file)
      const written = fs.readFileSync(filePath(), 'utf-8')

      expect((await loader.loadAll()).migrations).toEqual([])
      expect(fs.readFileSync(filePath(), 'utf-8')).toBe(written)
      expect(keptCopies()).toEqual([])
    })
  })

  describe('with an easing name no build offered', () => {
    it('loads Harmony from v0.5.5 with its sin-out easing read as sinInOut', async () => {
      writeJson(path.join(cuesDir, 'user-alt1.json'), userCopyOfAlt1('user-alt1'))

      const result = await loader.loadAll()

      expect(result).toEqual(expect.objectContaining({ loaded: 1, failed: 0 }))
      expect(yarg.getGroup('user-alt1')?.cues.has(CueType.Harmony)).toBe(true)
      expect(result.migrations).toEqual([
        expect.stringMatching(/^user-alt1\.json: .*'sin-out'.*Harmony.*sinInOut/),
      ])
      const harmony = cueOf(readJson(path.join(cuesDir, 'user-alt1.json')), 'Harmony')
      const easings = harmony.nodes.actions.map((action) => action.timing.easing?.value)
      expect(easings).toEqual(['sinInOut', 'sinInOut'])
    })
  })

  describe('with initial values that do not fit their variable type', () => {
    it('loads every cue and stores each value as the runtime reads it', async () => {
      const file = userCopyOfAlt1('user-initials')
      dischordOf(file).variables = [
        ...(dischordOf(file).variables ?? []),
        { name: 'armed', type: 'boolean', scope: 'cue', initialValue: 'true' },
        { name: 'steps', type: 'number', scope: 'cue', initialValue: '4' },
      ]
      writeJson(path.join(cuesDir, 'user-initials.json'), file)

      const result = await loader.loadAll()

      expect(result).toEqual(expect.objectContaining({ loaded: 1, failed: 0 }))
      expect(yarg.getGroup('user-initials')?.cues.size).toBe(24)
      expect(result.migrations).toEqual(
        expect.arrayContaining([expect.stringMatching(/^user-initials\.json: .*'armed'.*'steps'/)]),
      )
      const stored = dischordOf(readJson(path.join(cuesDir, 'user-initials.json'))).variables
      expect(Object.fromEntries((stored ?? []).map((v) => [v.name, v.initialValue]))).toEqual(
        expect.objectContaining({ armed: true, steps: 4 }),
      )
    })

    it('keeps colours this version does not know in the file and warns about each', async () => {
      const file = userCopyOfAlt1('user-colours')
      dischordOf(file).variables = [
        ...(dischordOf(file).variables ?? []),
        { name: 'palette', type: 'color-array', scope: 'cue', initialValue: ['red', 'Bleu'] },
        { name: 'accent', type: 'color', scope: 'cue', initialValue: 'mauve' },
      ]
      const filePath = path.join(cuesDir, 'user-colours.json')
      writeJson(filePath, file)

      const first = await loader.loadAll()
      const stored = fs.readFileSync(filePath, 'utf-8')
      const second = await loader.loadAll()

      expect(first).toEqual(expect.objectContaining({ loaded: 1, failed: 0 }))
      expect(second.migrations).toEqual([])
      expect(fs.readFileSync(filePath, 'utf-8')).toBe(stored)
      const variables = dischordOf(JSON.parse(stored)).variables ?? []
      expect(Object.fromEntries(variables.map((v) => [v.name, v.initialValue]))).toEqual(
        expect.objectContaining({ palette: ['red', 'Bleu'], accent: 'mauve' }),
      )
      expect(yarg.getGroup('user-colours')?.cues.size).toBe(24)
      const [summary] = loader.getSummary().yarg
      expect(summary.warnings).toEqual(
        expect.arrayContaining([
          "cue 'Dischord': variable 'palette' initial value 'Bleu' is not a known Color and the list plays without it.",
          "cue 'Dischord': variable 'accent' initial value 'mauve' is not a known Color and plays as blue.",
        ]),
      )
    })
  })

  describe('with a raiser passing a light array to an effect parameter naming groups', () => {
    it('reads the groups a v0.5.5 Dischord light array holds, leaving the file as it is', async () => {
      writeJson(path.join(cuesDir, 'user-alt1.json'), userCopyOfAlt1('user-alt1'))
      fs.mkdirSync(effectsDir, { recursive: true })
      fs.copyFileSync(
        path.join(BUNDLED_EFFECTS, 'yarg-core-effects.json'),
        path.join(effectsDir, 'yarg-core-effects.json'),
      )

      await effectLoader.loadAll()
      const result = await loader.loadAll()

      expect(result).toEqual(expect.objectContaining({ loaded: 1, failed: 0 }))
      expect(yarg.getGroup('user-alt1')?.cues.has(CueType.Dischord)).toBe(true)
      expect(result.unsaved).toEqual([
        expect.stringMatching(
          /^user-alt1\.json: .*'Dischord' raiser 'y1-dischord-blue' lights reads 'front,back'/,
        ),
      ])
      const [summary] = loader.getSummary().yarg
      expect(summary.warnings).toBeUndefined()
      const stored = dischordOf(readJson(path.join(cuesDir, 'user-alt1.json')))
      const blue = stored.nodes.effectRaisers?.find((r) => r.id === 'y1-dischord-blue')
      expect(blue?.parameterValues.lights).toEqual({ source: 'variable', name: 'allLights' })
    })

    it('refuses the cue when the light array holds lights no group list names', async () => {
      const file = userCopyOfAlt1('user-alt1')
      const dischord = dischordOf(file)
      dischord.nodes.logic = [
        ...(dischord.nodes.logic ?? []),
        {
          id: 'pick',
          type: 'logic',
          logicType: 'lights-from-index',
          sourceVariable: 'allLights',
          index: { source: 'literal', value: 0 },
          assignTo: 'allLights',
        },
      ]
      writeJson(path.join(cuesDir, 'user-alt1.json'), file)
      fs.mkdirSync(effectsDir, { recursive: true })
      fs.copyFileSync(
        path.join(BUNDLED_EFFECTS, 'yarg-core-effects.json'),
        path.join(effectsDir, 'yarg-core-effects.json'),
      )

      await effectLoader.loadAll()
      await loader.loadAll()

      expect(yarg.getGroup('user-alt1')?.cues.has(CueType.Dischord)).toBe(false)
      const [summary] = loader.getSummary().yarg
      expect(summary.errors).toEqual([
        "cue 'Dischord': effect raiser 'y1-dischord-blue' parameter 'lights': 'allLights' is a light-array variable, and this parameter takes group names, so it lights nothing.",
      ])
    })
  })

  describe('with a variable name the editor accepted and the schema refuses', () => {
    it('loads an effect file the editor saved with beat-count, keeping every effect', async () => {
      fs.mkdirSync(effectsDir, { recursive: true })
      fs.copyFileSync(
        path.join(HISTORICAL, 'f3f851db', 'my-effects.json'),
        path.join(effectsDir, 'my-effects.json'),
      )

      const result = await effectLoader.loadAll()

      expect(result).toEqual(expect.objectContaining({ loaded: 1, failed: 0 }))
      expect(result.migrations).toEqual([
        expect.stringMatching(/^my-effects\.json: .*'beat-count'.*'beat_count'/),
        expect.stringMatching(/^my-effects\.json: Transparent .* in 'Sweep Colour'/),
      ])
      const [summary] = effectLoader.getSummary().yarg
      expect(summary).toEqual(expect.objectContaining({ effectCount: 11, errors: undefined }))
      expect((await effectLoader.readEffectFilesByGroupId('yarg')).has('my-effects')).toBe(true)
      const opened = await effectLoader.readFile(path.join(effectsDir, 'my-effects.json'))
      expect(opened.effects).toHaveLength(11)
      const stored = readJson(path.join(effectsDir, 'my-effects.json'))
      const names = (stored.effects[0].variables ?? []).map((v) => v.name)
      expect(names).toContain('beat_count')
      expect(names).not.toContain('beat-count')
    })

    it('loads a cue file whose group variable name has a dash, and renames its uses', async () => {
      const file = userCopyOfAlt1('user-vars')
      file.group.variables = [
        { name: 'fade-ms', type: 'number', scope: 'cue-group', initialValue: 0 },
      ]
      const dischord = dischordOf(file)
      dischord.nodes.actions[0].timing.duration = { source: 'variable', name: 'fade-ms' }
      writeJson(path.join(cuesDir, 'user-vars.json'), file)

      const result = await loader.loadAll()

      expect(result).toEqual(expect.objectContaining({ loaded: 1, failed: 0 }))
      expect(yarg.getGroup('user-vars')?.cues.size).toBe(24)
      const onDisk = readJson(path.join(cuesDir, 'user-vars.json'))
      expect(onDisk.group.variables?.[0].name).toBe('fade_ms')
      expect(dischordOf(onDisk).nodes.actions[0].timing.duration).toEqual({
        source: 'variable',
        name: 'fade_ms',
      })
    })
  })

  describe('with an effect holding a node the Alpha 7 editor left unfinished', () => {
    /** The concat node the Alpha 7 editor adds, before any source or target is picked. */
    const unfinishedConcat = {
      id: 'logic-concat-lights',
      type: 'logic',
      logicType: 'concat-lights',
      label: 'concat-lights',
      outputs: [],
      sourceVariables: [],
      assignTo: '',
    }

    it('loads every other effect and names the one it refuses', async () => {
      const file = readHistorical('f3f851db', 'my-effects.json')
      const flash = effectOf(file, 'effect-flash-color')
      flash.nodes.logic = [...(flash.nodes.logic ?? []), unfinishedConcat]
      writeJson(path.join(effectsDir, 'my-effects.json'), file)

      const result = await effectLoader.loadAll()

      expect(result).toEqual(expect.objectContaining({ loaded: 1, failed: 0 }))
      const [summary] = effectLoader.getSummary().yarg
      expect(summary.effectCount).toBe(10)
      expect(summary.errors).toEqual([
        expect.stringMatching(/^effect 'Flash Colour': \/nodes\/logic\/0: /),
      ])
      const served = (await effectLoader.readEffectFilesByGroupId('yarg')).get('my-effects')
      expect(served?.effects.map((effect) => effect.id)).not.toContain('effect-flash-color')
      expect(served?.effects).toHaveLength(10)
      const stored = readJson(path.join(effectsDir, 'my-effects.json'))
      expect(effectOf(stored, 'effect-flash-color').nodes.logic).toEqual([unfinishedConcat])
    })
  })

  describe('with a logic loop the Alpha 7 load let through', () => {
    const setN = (id: string, value: number) => ({
      id,
      type: 'logic',
      logicType: 'variable',
      mode: 'set',
      varName: 'n',
      valueType: 'number',
      value: { source: 'literal', value },
    })

    /** The Alpha 7 user library with two logic nodes in Intro setting each other in turn. */
    function withLoopInIntro(): LibraryJson {
      const file = readHistorical('v0.7.0-alpha.7-user', 'my-alt1.json')
      const intro = cueOf(file, 'Intro')
      const [event] = intro.connections.map((connection) => connection.from)
      intro.variables = [
        ...(intro.variables ?? []),
        { name: 'n', type: 'number', scope: 'cue', initialValue: 0 },
      ]
      intro.nodes.logic = [setN('L1', 1), setN('L2', 2)]
      intro.connections = [
        ...intro.connections,
        { from: event, to: 'L1' },
        { from: 'L1', to: 'L2' },
        { from: 'L2', to: 'L1' },
      ]
      return file
    }

    it('loads every other cue and names the one it refuses', async () => {
      writeJson(path.join(cuesDir, 'my-alt1.json'), withLoopInIntro())

      const result = await loader.loadAll()

      expect(result).toEqual(expect.objectContaining({ loaded: 1, failed: 0 }))
      const group = yarg.getGroup('my-alt1')
      expect(group?.cues.has(CueType.Intro)).toBe(false)
      expect(group?.cues.size).toBe(23)
      const [summary] = loader.getSummary().yarg
      expect(summary.errors).toEqual(["cue 'Intro': Circular dependency detected: L1 → L2 → L1"])
    })

    it('refuses the file in the editor, naming the loop on Validate and on Save', async () => {
      const file = { ...withLoopInIntro(), version: 2 }
      const loop = "cue 'Intro': Circular dependency detected: L1 → L2 → L1"

      expect(validateNodeCueFile(file)).toEqual(
        expect.objectContaining({ valid: false, errors: [loop] }),
      )
      const content = validateCueFileForMode('yarg', file)
      if (!content.valid) throw new Error(content.errors.join(', '))
      await expect(
        loader.saveFile('yarg', 'loop.json', content.data, { createOnly: true }),
      ).rejects.toThrow(loop)
      expect(fs.existsSync(path.join(cuesDir, 'loop.json'))).toBe(false)
    })
  })

  describe('with variables named like expression built-ins', () => {
    const numberVar = (name: string, isParameter = false) => ({
      name,
      type: 'number',
      scope: 'cue',
      initialValue: 3,
      isParameter,
    })
    const expressionNode = (assignTo: string, reads = 'min') => ({
      id: 'x1',
      type: 'logic',
      logicType: 'expression',
      expression: `min(a, b) + ${reads} + pi`,
      assignTo,
    })

    /** An effect declaring `min` and `pi` beside a `min_2` of its own. */
    const effectFile = {
      version: 1,
      mode: 'yarg',
      group: { id: 'fx', name: 'FX' },
      effects: [
        {
          id: 'e1',
          name: 'Spread',
          mode: 'yarg',
          nodes: { events: [], actions: [], logic: [expressionNode('pi')] },
          connections: [],
          variables: [
            numberVar('min', true),
            numberVar('min_2', true),
            numberVar('pi'),
            numberVar('a'),
            numberVar('b'),
          ],
        },
      ],
    }

    /** A cue declaring `min` and `pi` and passing its `min` to the effect's. */
    const cueFile = {
      version: 1,
      mode: 'yarg',
      group: { id: 'raises-fx', name: 'Raises FX' },
      cues: [
        {
          kind: 'lighting',
          id: 'c1',
          name: 'Raiser',
          cueType: 'Default',
          style: 'primary',
          effects: [{ effectFileId: 'fx', effectId: 'e1', name: 'Spread' }],
          variables: ['min', 'pi', 'a', 'b'].map((name) => numberVar(name)),
          nodes: {
            events: [{ id: 'ev', type: 'event', eventType: 'cue-called' }],
            actions: [],
            logic: [expressionNode('min')],
            effectRaisers: [
              {
                id: 'r1',
                type: 'effect-raiser',
                effectId: 'e1',
                parameterValues: { min: { source: 'variable', name: 'min' } },
              },
            ],
          },
          connections: [
            { from: 'ev', to: 'x1' },
            { from: 'x1', to: 'r1' },
          ],
        },
      ],
    }

    const namesOf = (graph: { variables?: VariableJson[] }): string[] =>
      (graph.variables ?? []).map((v) => v.name)

    it('renames each with its uses, binds the raiser and keeps the built-ins in expressions', async () => {
      writeJson(path.join(effectsDir, 'fx.json'), effectFile)
      writeJson(path.join(cuesDir, 'raises-fx.json'), cueFile)

      const effects = await effectLoader.loadAll()
      const cues = await loader.loadAll()

      expect(effects).toEqual(expect.objectContaining({ loaded: 1, failed: 0 }))
      expect(cues).toEqual(expect.objectContaining({ loaded: 1, failed: 0 }))
      expect(effects.migrations).toEqual([
        "fx.json: Variable names cannot be built-in expression names: 'min' is now 'min_3', 'pi' is now 'pi_2'.",
      ])
      expect(cues.migrations).toEqual([
        "raises-fx.json: Variable names cannot be built-in expression names: 'min' is now 'min_2', 'pi' is now 'pi_2', 'min' is now 'min_3'.",
      ])
      expect(yarg.getGroup('raises-fx')?.cues.has(CueType.Default)).toBe(true)
      const [effect] = readJson(path.join(effectsDir, 'fx.json')).effects
      const [cue] = readJson(path.join(cuesDir, 'raises-fx.json')).cues
      expect(namesOf(effect)).toEqual(['min_3', 'min_2', 'pi_2', 'a', 'b'])
      expect(namesOf(cue)).toEqual(['min_2', 'pi_2', 'a', 'b'])
      expect(cue.nodes).toEqual(
        expect.objectContaining({
          logic: [expressionNode('min_2', 'min_2')],
          effectRaisers: [
            expect.objectContaining({
              parameterValues: { min_3: { source: 'variable', name: 'min_2' } },
            }),
          ],
        }),
      )
      expect(effect.nodes).toEqual(
        expect.objectContaining({ logic: [expressionNode('pi_2', 'min_3')] }),
      )
      const compiled = compileExpression(cue.nodes.logic?.[0].expression ?? '')
      expect(compiled.variables).toEqual(['a', 'b', 'min_2'])
      const values: Record<string, number> = { a: 4, b: 9, min_2: 20 }
      expect(compiled.evaluate((name) => values[name])).toBe(4 + 20 + Math.PI)
    })
  })
})
