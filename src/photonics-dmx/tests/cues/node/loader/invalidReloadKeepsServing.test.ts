import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { NodeCueLoader } from '../../../../cues/node/loader/NodeCueLoader'
import { EffectLoader, changedEffectFileIds } from '../../../../cues/node/loader/EffectLoader'
import { CueRegistry } from '../../../../cues/registries/CueRegistry'
import { AudioCueRegistry } from '../../../../cues/registries/AudioCueRegistry'
import { noopRuntimeBroadcaster } from '../../../../runtime/broadcaster'
import { buildEffectRegistry } from '../../../../cues/node/loader/effectRegistryBuilder'
import type { EffectReference, YargEffectFile } from '../../../../cues/types/nodeCueTypes'
import { shippedLibraries } from '../../../helpers/shippedLibraries'

const BUNDLED = path.join(__dirname, '../../../../../../resources/defaults/node-data')
const CORE_EFFECTS = 'yarg-core-effects'

const bundledText = (kind: 'cues' | 'effects', name: string): string =>
  fs.readFileSync(path.join(BUNDLED, kind, 'yarg', `${name}.json`), 'utf-8')

/** The core effects with every literal action duration in `effectId` set to -5. */
function negativeDurations(file: YargEffectFile, effectId: string): YargEffectFile {
  const effect = file.effects.find((candidate) => candidate.id === effectId)
  if (!effect) throw new Error(`the core effects have no ${effectId}`)
  for (const action of effect.nodes.actions) {
    if (action.timing?.duration.source === 'literal')
      action.timing.duration = { source: 'literal', value: -5 }
  }
  return file
}

describe('a loaded file that turns invalid on reload', () => {
  let baseDir: string
  let cuesDir: string
  let effectsDir: string
  let yarg: CueRegistry
  let effectLoader: EffectLoader
  let loader: NodeCueLoader
  let dischordEffects: EffectReference[]

  /** The effects the Dischord cue's build finds for its effect references. */
  const raisedEffectIds = async (): Promise<string[]> =>
    (await buildEffectRegistry(effectLoader, dischordEffects, 'yarg', new Map())).getEffectIds()

  const coreEffects = (): YargEffectFile =>
    JSON.parse(fs.readFileSync(path.join(effectsDir, `${CORE_EFFECTS}.json`), 'utf-8'))

  beforeEach(async () => {
    jest.spyOn(console, 'info').mockImplementation(() => {})
    jest.spyOn(console, 'warn').mockImplementation(() => {})
    jest.spyOn(console, 'error').mockImplementation(() => {})
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'invalid-reload-'))
    cuesDir = path.join(baseDir, 'node-data', 'cues', 'yarg')
    effectsDir = path.join(baseDir, 'node-data', 'effects', 'yarg')
    fs.mkdirSync(cuesDir, { recursive: true })
    fs.mkdirSync(effectsDir, { recursive: true })
    fs.writeFileSync(
      path.join(effectsDir, `${CORE_EFFECTS}.json`),
      bundledText('effects', CORE_EFFECTS),
    )
    const library: { cues: Array<{ name: string; effects: EffectReference[] }> } = JSON.parse(
      bundledText('cues', 'yarg-stagekit'),
    )
    const dischord = library.cues.find((cue) => cue.name === 'Dischord')
    if (!dischord) throw new Error('the library has no Dischord cue')
    dischordEffects = dischord.effects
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

  it('keeps the last good cue file serving and reports the error', async () => {
    const filePath = path.join(cuesDir, 'user-dischord.json')
    const valid: Record<string, unknown> = JSON.parse(fs.readFileSync(filePath, 'utf-8'))
    fs.writeFileSync(filePath, JSON.stringify({ ...valid, cues: 'not-a-list' }))

    const result = await loader.reload()

    expect(result.failed).toBe(1)
    expect(yarg.getAllGroups()).toContain('user-dischord')
    const summary = loader.getSummary().yarg.find((s) => s.path === filePath)
    expect(summary?.errors).toEqual([expect.stringMatching(/cues/)])
  })

  it('keeps the last good effect file serving the cues that raise it and reports the error', async () => {
    const filePath = path.join(effectsDir, `${CORE_EFFECTS}.json`)
    const valid: Record<string, unknown> = JSON.parse(fs.readFileSync(filePath, 'utf-8'))
    fs.writeFileSync(filePath, JSON.stringify({ ...valid, effects: 'not-a-list' }))
    const before = effectLoader.getSummary()

    const result = await effectLoader.reload()
    await loader.reloadFilesUsingEffects(changedEffectFileIds(before, effectLoader.getSummary()))

    expect(result.failed).toBe(1)
    const summary = effectLoader.getSummary().yarg.find((s) => s.path === filePath)
    expect(summary?.errors).toEqual([expect.stringMatching(/effects/)])
    expect((await effectLoader.readEffectFilesByGroupId('yarg')).has(CORE_EFFECTS)).toBe(true)
    expect(yarg.getAllGroups()).toContain('user-dischord')
    expect(loader.getSummary().yarg.find((s) => s.groupId === 'user-dischord')?.errors).toBe(
      undefined,
    )
  })

  it('keeps the last good effect file serving when an effect a cue raises stops compiling', async () => {
    const filePath = path.join(effectsDir, `${CORE_EFFECTS}.json`)
    const raised = await raisedEffectIds()
    fs.writeFileSync(filePath, JSON.stringify(negativeDurations(coreEffects(), raised[0])))
    const before = effectLoader.getSummary()

    const result = await effectLoader.reload()
    await loader.reloadFilesUsingEffects(changedEffectFileIds(before, effectLoader.getSummary()))

    expect(result.failed).toBe(1)
    const summary = effectLoader.getSummary().yarg.find((s) => s.path === filePath)
    expect(summary?.errors).toEqual([expect.stringMatching(/duration must be a non-negative/)])
    expect(await raisedEffectIds()).toEqual(raised)
    expect(yarg.getAllGroups()).toContain('user-dischord')
  })

  it('keeps the last good cue file serving when its group stops building', async () => {
    const filePath = path.join(cuesDir, 'user-dischord.json')
    const file: { cues: Array<{ connections: Array<{ from: string; to: string }> }> } = JSON.parse(
      fs.readFileSync(filePath, 'utf-8'),
    )
    file.cues[0].connections.push({ from: file.cues[0].connections[0].from, to: 'missing-node' })
    fs.writeFileSync(filePath, JSON.stringify(file))

    const result = await loader.reload()

    expect(result.failed).toBe(1)
    expect(result.errors).toEqual([expect.stringMatching(/^user-dischord\.json: .*missing-node/)])
    expect(yarg.getAllGroups()).toContain('user-dischord')
    const summary = loader.getSummary().yarg.find((s) => s.path === filePath)
    expect(summary?.errors).toEqual([expect.stringMatching(/missing-node/)])
  })

  it('refuses a save that stops a loaded effect compiling and leaves the file as it was', async () => {
    const filePath = path.join(effectsDir, `${CORE_EFFECTS}.json`)
    const onDisk = fs.readFileSync(filePath, 'utf-8')
    const raised = await raisedEffectIds()

    await expect(
      effectLoader.saveFile(
        'yarg',
        `${CORE_EFFECTS}.json`,
        negativeDurations(coreEffects(), raised[0]),
      ),
    ).rejects.toThrow(/duration must be a non-negative/)

    expect(fs.readFileSync(filePath, 'utf-8')).toBe(onDisk)
    expect(await raisedEffectIds()).toEqual(raised)
  })

  it('saves a loaded effect file with a new effect that does not compile yet', async () => {
    const file = coreEffects()
    file.effects.push({
      id: 'effect-draft',
      name: 'Draft',
      mode: 'yarg',
      nodes: { events: [], actions: [] },
      connections: [],
    })
    const raised = await raisedEffectIds()

    await effectLoader.saveFile('yarg', `${CORE_EFFECTS}.json`, file)

    const summary = effectLoader.getSummary().yarg.find((s) => s.groupId === CORE_EFFECTS)
    expect(summary?.effectCount).toBe(file.effects.length)
    expect(summary?.errors).toEqual([expect.stringMatching(/^Effect 'Draft': /)])
    expect(await raisedEffectIds()).toEqual(raised)
  })
})
