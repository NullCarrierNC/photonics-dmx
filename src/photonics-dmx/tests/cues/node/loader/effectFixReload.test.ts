import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { NodeCueLoader } from '../../../../cues/node/loader/NodeCueLoader'
import { EffectLoader } from '../../../../cues/node/loader/EffectLoader'
import { CueRegistry } from '../../../../cues/registries/CueRegistry'
import { AudioCueRegistry } from '../../../../cues/registries/AudioCueRegistry'
import { noopRuntimeBroadcaster } from '../../../../runtime/broadcaster'
import type { EffectFile } from '../../../../cues/types/nodeCueTypes'
import { shippedLibraries } from '../../../helpers/shippedLibraries'

const BUNDLED = path.join(__dirname, '../../../../../../resources/defaults/node-data')
const CORE_EFFECTS = 'yarg-core-effects'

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

describe('a cue file whose every cue an effect edit fails', () => {
  let baseDir: string
  let yarg: CueRegistry
  let effectLoader: EffectLoader
  let loader: NodeCueLoader

  const summary = () =>
    loader.getSummary().yarg.find((s) => path.basename(s.path) === 'user-dischord.json')

  async function saveEffects(content: EffectFile): Promise<void> {
    await effectLoader.saveFile('yarg', `${CORE_EFFECTS}.json`, content)
    await loader.reloadFilesUsingEffects(new Set([CORE_EFFECTS]))
  }

  beforeEach(async () => {
    jest.spyOn(console, 'info').mockImplementation(() => {})
    jest.spyOn(console, 'warn').mockImplementation(() => {})
    jest.spyOn(console, 'error').mockImplementation(() => {})
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'effect-fix-reload-'))
    const cuesDir = path.join(baseDir, 'node-data', 'cues', 'yarg')
    const effectsDir = path.join(baseDir, 'node-data', 'effects', 'yarg')
    fs.mkdirSync(cuesDir, { recursive: true })
    fs.mkdirSync(effectsDir, { recursive: true })
    fs.writeFileSync(
      path.join(effectsDir, `${CORE_EFFECTS}.json`),
      bundledText('effects', CORE_EFFECTS),
    )
    const library: { cues: Array<{ name: string }> } = JSON.parse(
      bundledText('cues', 'yarg-stagekit'),
    )
    const dischord = library.cues.find((cue) => cue.name === 'Dischord')
    const file = {
      version: 1,
      mode: 'yarg',
      group: { id: 'user-dischord', name: 'User Dischord' },
      cues: [dischord],
    }
    fs.writeFileSync(path.join(cuesDir, 'user-dischord.json'), JSON.stringify(file, null, 2))

    AudioCueRegistry.getInstance().reset()
    yarg = CueRegistry.create()
    effectLoader = new EffectLoader({ baseDir, shipped: shippedLibraries() })
    loader = new NodeCueLoader({
      shipped: shippedLibraries(),
      baseDir,
      registries: { yarg, rb3: CueRegistry.create(), audio: AudioCueRegistry.getInstance() },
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

  it('keeps its last good group serving and loads again when the effect is put back', async () => {
    await saveEffects(retypedEffects())
    expect(yarg.getAllGroups()).toContain('user-dischord')
    expect(summary()?.errors).toEqual([expect.stringMatching(/'ring' is a light-array variable/)])

    const original: EffectFile = JSON.parse(bundledText('effects', CORE_EFFECTS))
    await saveEffects(original)

    expect(yarg.getAllGroups()).toContain('user-dischord')
    expect(summary()?.errors).toBeUndefined()
  })

  it('reloads only for a change to an effect file it raises', async () => {
    await saveEffects(retypedEffects())
    const read = jest.spyOn(effectLoader, 'readEffectFilesByGroupId')

    await loader.reloadFilesUsingEffects(new Set(['other-effects']))

    expect(read).not.toHaveBeenCalled()
    expect(summary()?.errors).toEqual([expect.stringMatching(/'ring' is a light-array variable/)])
  })
})
