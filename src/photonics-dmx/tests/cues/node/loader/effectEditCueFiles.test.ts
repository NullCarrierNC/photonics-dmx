import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { NodeCueLoader } from '../../../../cues/node/loader/NodeCueLoader'
import { EffectLoader } from '../../../../cues/node/loader/EffectLoader'
import { CueRegistry } from '../../../../cues/registries/CueRegistry'
import { AudioCueRegistry } from '../../../../cues/registries/AudioCueRegistry'
import { noopRuntimeBroadcaster } from '../../../../runtime/broadcaster'
import { NODE_FILE_VERSION, type EffectFile } from '../../../../cues/types/nodeCueTypes'
import { shippedLibraries } from '../../../helpers/shippedLibraries'

const BUNDLED = path.join(__dirname, '../../../../../../resources/defaults/node-data')
const CORE_EFFECTS = 'yarg-core-effects'

// Each case loads the bundled Stage Kit library from disk several times.
jest.setTimeout(20_000)

interface CueJson {
  name: string
  nodes: {
    effectRaisers?: Array<{ effectId: string; parameterValues?: Record<string, unknown> }>
  }
}

const bundledText = (kind: 'cues' | 'effects', name: string): string =>
  fs.readFileSync(path.join(BUNDLED, kind, 'yarg', `${name}.json`), 'utf-8')

/** The core effects with flash-color's lights parameter taking group names. */
function retypedEffects(): EffectFile {
  const file: EffectFile = JSON.parse(bundledText('effects', CORE_EFFECTS))
  const flash = file.effects.find((effect) => effect.id === 'effect-flash-color')
  const lights = flash?.variables?.find((variable) => variable.name === 'lights')
  if (!lights) throw new Error('flash-color has no lights parameter')
  lights.type = 'string'
  lights.initialValue = ''
  return file
}

const literal = (value: unknown): { source: 'literal'; value: unknown } => ({
  source: 'literal',
  value,
})

/** A strobe that flashes white on the strobe lights each time it is called. */
const strobe = {
  id: 'user-strobe-slow',
  name: 'Strobe Slow',
  description: 'White strobe.',
  cueType: 'Strobe_Slow',
  style: 'secondary',
  kind: 'lighting',
  nodes: {
    events: [
      { id: 'user-strobe-start', type: 'event', eventType: 'cue-started' },
      { id: 'user-strobe-called', type: 'event', eventType: 'cue-called' },
    ],
    actions: [],
    logic: [
      {
        id: 'user-strobe-lights',
        type: 'logic',
        logicType: 'config-data',
        dataProperty: 'strobe-lights-array',
        assignTo: 'strobeLights',
      },
    ],
    eventRaisers: [],
    eventListeners: [],
    effectRaisers: [
      {
        id: 'user-strobe-flash',
        type: 'effect-raiser',
        effectId: 'effect-flash-color',
        parameterValues: {
          lights: { source: 'variable', name: 'strobeLights' },
          layer: literal(254),
          color: literal('white'),
          brightness: literal('max'),
          blendMode: literal('replace'),
          startCondition: literal('none'),
          startDelay: literal(0),
          holdTime: literal(40),
          durationIn: literal(0),
          durationOut: literal(0),
          endWaitCondition: literal('delay'),
          endWait: literal(85),
        },
      },
    ],
    notes: [],
  },
  connections: [
    { from: 'user-strobe-start', to: 'user-strobe-lights' },
    { from: 'user-strobe-called', to: 'user-strobe-flash' },
  ],
  variables: [
    {
      name: 'strobeLights',
      type: 'light-array',
      scope: 'cue',
      initialValue: [],
      isParameter: false,
    },
  ],
  effects: [{ effectId: 'effect-flash-color', effectFileId: CORE_EFFECTS, name: 'Flash Colour' }],
}

/** What each flash-color raiser in a cue file passes for lights, by cue name. */
function flashLights(text: string): Array<[string, unknown]> {
  const { cues }: { cues: CueJson[] } = JSON.parse(text)
  return cues.flatMap((cue) =>
    (cue.nodes.effectRaisers ?? [])
      .filter((raiser) => raiser.effectId === 'effect-flash-color')
      .map((raiser): [string, unknown] => [cue.name, raiser.parameterValues?.lights]),
  )
}

describe('cue files raising an effect whose parameter is retyped', () => {
  let baseDir: string
  let cuesDir: string
  let effectLoader: EffectLoader
  let loader: NodeCueLoader
  let stageKit: string
  let userStrobes: string

  const onDisk = (name: string): string => fs.readFileSync(path.join(cuesDir, name), 'utf-8')
  const summaryOf = (name: string) =>
    loader.getSummary().yarg.find((summary) => path.basename(summary.path) === name)

  async function saveEffects(content: EffectFile): Promise<void> {
    await effectLoader.saveFile('yarg', `${CORE_EFFECTS}.json`, content)
    await loader.reloadFilesUsingEffects(new Set([CORE_EFFECTS]))
  }

  beforeEach(async () => {
    jest.spyOn(console, 'info').mockImplementation(() => {})
    jest.spyOn(console, 'warn').mockImplementation(() => {})
    jest.spyOn(console, 'error').mockImplementation(() => {})
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'effect-edit-cue-files-'))
    cuesDir = path.join(baseDir, 'node-data', 'cues', 'yarg')
    const effectsDir = path.join(baseDir, 'node-data', 'effects', 'yarg')
    fs.mkdirSync(cuesDir, { recursive: true })
    fs.mkdirSync(effectsDir, { recursive: true })
    fs.writeFileSync(
      path.join(effectsDir, `${CORE_EFFECTS}.json`),
      bundledText('effects', CORE_EFFECTS),
    )

    stageKit = bundledText('cues', 'yarg-stagekit')
    userStrobes = JSON.stringify(
      {
        version: NODE_FILE_VERSION,
        mode: 'yarg',
        group: { id: 'user-strobes', name: 'User strobes' },
        cues: [strobe],
      },
      null,
      2,
    )
    fs.writeFileSync(path.join(cuesDir, 'yarg-stagekit.json'), stageKit)
    fs.writeFileSync(path.join(cuesDir, 'user-strobes.json'), userStrobes)

    AudioCueRegistry.getInstance().reset()
    effectLoader = new EffectLoader({ baseDir, shipped: shippedLibraries() })
    loader = new NodeCueLoader({
      shipped: shippedLibraries(),
      baseDir,
      registries: {
        yarg: CueRegistry.create(),
        rb3: CueRegistry.create(),
        audio: AudioCueRegistry.getInstance(),
      },
      effectLoader,
      runtimeBroadcaster: noopRuntimeBroadcaster(),
    })
    await effectLoader.loadAll()
    await loader.loadAll()
  })

  afterEach(async () => {
    await loader.dispose()
    await effectLoader.dispose()
    AudioCueRegistry.getInstance().reset()
    fs.rmSync(baseDir, { recursive: true, force: true })
    jest.restoreAllMocks()
  })

  it('leaves every dependent cue file on disk as it was through the retype and back', async () => {
    const loaded = {
      stageKit: summaryOf('yarg-stagekit.json'),
      userStrobes: summaryOf('user-strobes.json'),
    }

    await saveEffects(retypedEffects())
    expect(onDisk('yarg-stagekit.json')).toBe(stageKit)
    expect(onDisk('user-strobes.json')).toBe(userStrobes)

    const original: EffectFile = JSON.parse(bundledText('effects', CORE_EFFECTS))
    await saveEffects(original)
    expect(onDisk('yarg-stagekit.json')).toBe(stageKit)
    expect(onDisk('user-strobes.json')).toBe(userStrobes)
    for (const name of ['yarg-stagekit.json', 'user-strobes.json']) {
      expect(summaryOf(name)?.errors).toBeUndefined()
      expect(summaryOf(name)?.unsaved).toBeUndefined()
    }
    expect(summaryOf('yarg-stagekit.json')?.warnings).toEqual(loaded.stageKit?.warnings)
    expect(summaryOf('user-strobes.json')?.warnings).toEqual(loaded.userStrobes?.warnings)
  })

  it('reads the light arrays as group names while the parameter takes them', async () => {
    await saveEffects(retypedEffects())

    expect(summaryOf('user-strobes.json')?.errors).toBeUndefined()
    expect(summaryOf('user-strobes.json')?.unsaved).toEqual([
      "Reads raiser values by the effects as they are now and is left as it is on disk: A light array passed where an effect takes group names reads as the names of its groups: 'Strobe Slow' raiser 'user-strobe-flash' lights reads 'strobe'.",
    ])
  })

  it('leaves the files on disk through a full reload during the retype', async () => {
    await saveEffects(retypedEffects())
    await loader.reload()

    expect(onDisk('yarg-stagekit.json')).toBe(stageKit)
    expect(onDisk('user-strobes.json')).toBe(userStrobes)
  })

  it('opens and saves a dependent file during the retype with its own light arrays', async () => {
    await saveEffects(retypedEffects())

    const opened = await loader.readFile(path.join(cuesDir, 'user-strobes.json'))
    await loader.saveFile('yarg', 'user-strobes.json', opened)

    expect(flashLights(onDisk('user-strobes.json'))).toEqual(flashLights(userStrobes))
    expect(flashLights(userStrobes)).toEqual([
      ['Strobe Slow', { source: 'variable', name: 'strobeLights' }],
    ])
  })
})
