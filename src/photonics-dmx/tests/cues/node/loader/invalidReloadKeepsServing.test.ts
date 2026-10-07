import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { NodeCueLoader } from '../../../../cues/node/loader/NodeCueLoader'
import { EffectLoader, changedEffectFileIds } from '../../../../cues/node/loader/EffectLoader'
import { CueRegistry } from '../../../../cues/registries/CueRegistry'
import { AudioCueRegistry } from '../../../../cues/registries/AudioCueRegistry'
import { noopRuntimeBroadcaster } from '../../../../runtime/broadcaster'

const BUNDLED = path.join(__dirname, '../../../../../../resources/defaults/node-data')
const CORE_EFFECTS = 'yarg-core-effects'

const bundledText = (kind: 'cues' | 'effects', name: string): string =>
  fs.readFileSync(path.join(BUNDLED, kind, 'yarg', `${name}.json`), 'utf-8')

describe('a loaded file that turns invalid on reload', () => {
  let baseDir: string
  let cuesDir: string
  let effectsDir: string
  let yarg: CueRegistry
  let effectLoader: EffectLoader
  let loader: NodeCueLoader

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
    const library: { cues: Array<{ name: string }> } = JSON.parse(
      bundledText('cues', 'yarg-stagekit'),
    )
    const file = {
      version: 1,
      mode: 'yarg',
      group: { id: 'user-dischord', name: 'User Dischord' },
      cues: [library.cues.find((cue) => cue.name === 'Dischord')],
    }
    fs.writeFileSync(path.join(cuesDir, 'user-dischord.json'), JSON.stringify(file, null, 2))

    AudioCueRegistry.getInstance().reset()
    yarg = CueRegistry.create()
    effectLoader = new EffectLoader({ baseDir })
    loader = new NodeCueLoader({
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
})
