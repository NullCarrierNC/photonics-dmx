import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { EffectLoader } from '../../../../cues/node/loader/EffectLoader'
import { NodeCueLoader } from '../../../../cues/node/loader/NodeCueLoader'
import { CueRegistry } from '../../../../cues/registries/CueRegistry'
import { AudioCueRegistry } from '../../../../cues/registries/AudioCueRegistry'
import { noopRuntimeBroadcaster } from '../../../../runtime/broadcaster'
import type { ShippedNodeFiles } from '../../../../cues/node/loader/shippedNodeFiles'
import { shippedLibraries } from '../../../helpers/shippedLibraries'
import type { NodeCueFile } from '../../../../cues/types/nodeCueTypes'

const BUNDLED = path.resolve(__dirname, '../../../../../../resources/defaults/node-data')

describe('the Stage Kit and default designations of a copied Stage Kit library', () => {
  let baseDir: string
  let yargDir: string
  let yarg: CueRegistry
  let effectLoader: EffectLoader
  let loader: NodeCueLoader
  let shipped: ShippedNodeFiles

  beforeEach(async () => {
    jest.spyOn(console, 'log').mockImplementation(() => {})
    jest.spyOn(console, 'info').mockImplementation(() => {})
    jest.spyOn(console, 'warn').mockImplementation(() => {})
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-kit-designation-'))
    fs.cpSync(path.join(BUNDLED, 'effects'), path.join(baseDir, 'node-data', 'effects'), {
      recursive: true,
    })
    yargDir = path.join(baseDir, 'node-data', 'cues', 'yarg')
    fs.mkdirSync(yargDir, { recursive: true })
    for (const name of ['yarg-stagekit.json', 'yarg-fade.json']) {
      fs.copyFileSync(path.join(BUNDLED, 'cues', 'yarg', name), path.join(yargDir, name))
    }
    yarg = CueRegistry.create()
    AudioCueRegistry.getInstance().reset()
    shipped = shippedLibraries()
    effectLoader = new EffectLoader({ baseDir, shipped })
    await effectLoader.loadAll()
    loader = new NodeCueLoader({
      baseDir,
      shipped,
      registries: { yarg, rb3: CueRegistry.create(), audio: AudioCueRegistry.getInstance() },
      effectLoader,
      runtimeBroadcaster: noopRuntimeBroadcaster(),
    })
    await loader.loadAll()
  })

  afterEach(async () => {
    await loader.dispose()
    await effectLoader.dispose()
    AudioCueRegistry.getInstance().reset()
    fs.rmSync(baseDir, { recursive: true, force: true })
    jest.restoreAllMocks()
  })

  /** A copy of the shipped Stage Kit library that still claims both designations. */
  async function claimingCopy(): Promise<NodeCueFile> {
    const shipped = await loader.readFile(path.join(yargDir, 'yarg-stagekit.json'))
    return { ...shipped, bundled: false, group: { ...shipped.group, id: 'my-stagekit' } }
  }

  async function reload(): Promise<void> {
    await loader.dispose()
    yarg.reset()
    loader = new NodeCueLoader({
      baseDir,
      shipped,
      registries: { yarg, rb3: CueRegistry.create(), audio: AudioCueRegistry.getInstance() },
      effectLoader,
      runtimeBroadcaster: noopRuntimeBroadcaster(),
    })
    await loader.loadAll()
  }

  const designations = (): Array<string | null> => [
    yarg.getStageKitGroupId(),
    yarg.getDefaultGroupId(),
  ]

  it('go to the shipped library', () => {
    expect(designations()).toEqual(['yarg-stagekit', 'yarg-stagekit'])
  })

  it('stay with the shipped library while a copy is saved and deleted', async () => {
    await loader.saveFile('yarg', 'my-stagekit.json', await claimingCopy(), { createOnly: true })
    const withCopy = designations()

    await loader.deleteFile(path.join(yargDir, 'my-stagekit.json'))

    expect(withCopy).toEqual(['yarg-stagekit', 'yarg-stagekit'])
    expect(designations()).toEqual(['yarg-stagekit', 'yarg-stagekit'])
  })

  it.each(['aaa-stagekit.json', 'zzz-stagekit.json'])(
    'stay with the shipped library when a copy named %s loads with it',
    async (name) => {
      fs.writeFileSync(path.join(yargDir, name), JSON.stringify(await claimingCopy()))

      await reload()

      expect(designations()).toEqual(['yarg-stagekit', 'yarg-stagekit'])
    },
  )

  it('leave the Stage Kit slot empty when only a copy claims it', async () => {
    fs.writeFileSync(path.join(yargDir, 'zzz-stagekit.json'), JSON.stringify(await claimingCopy()))
    fs.rmSync(path.join(yargDir, 'yarg-stagekit.json'))

    await reload()

    expect(designations()).toEqual([null, 'yarg-fade'])
  })
})
