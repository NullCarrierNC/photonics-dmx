import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { NodeCueLoader } from '../../../../cues/node/loader/NodeCueLoader'
import { CueRegistry } from '../../../../cues/registries/CueRegistry'
import { AudioCueRegistry } from '../../../../cues/registries/AudioCueRegistry'
import { noopRuntimeBroadcaster } from '../../../../runtime/broadcaster'
import { motionFile } from '../../../helpers/motionCueFile'
import { shippedLibraries } from '../../../helpers/shippedLibraries'

describe.each(['yarg', 'rb3', 'audio'] as const)(
  '%s: motion library selection across a reload',
  (mode) => {
    let baseDir: string
    let loader: NodeCueLoader
    let registry: CueRegistry | AudioCueRegistry

    const write = (name: string, body: unknown) =>
      fs.writeFileSync(
        path.join(baseDir, 'node-data', 'cues', mode, name),
        JSON.stringify(body, null, 2),
      )

    beforeEach(async () => {
      jest.spyOn(console, 'warn').mockImplementation(() => {})
      jest.spyOn(console, 'error').mockImplementation(() => {})
      baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'motion-group-rebuild-'))
      fs.mkdirSync(path.join(baseDir, 'node-data', 'cues', mode), { recursive: true })
      AudioCueRegistry.getInstance().reset()
      const yarg = CueRegistry.create()
      const rb3 = CueRegistry.create()
      const audio = AudioCueRegistry.getInstance()
      registry = { yarg, rb3, audio }[mode]
      loader = new NodeCueLoader({
        shipped: shippedLibraries(),
        baseDir,
        registries: { yarg, rb3, audio },
        runtimeBroadcaster: noopRuntimeBroadcaster(),
      })
      write('a-motion.json', motionFile(mode, 'motion-a'))
      write('u-motion.json', motionFile(mode, 'motion-u'))
      await loader.loadAll()
      registry.setEnabledMotionGroups(['motion-a', 'motion-u'])
    })

    afterEach(async () => {
      await loader.dispose()
      AudioCueRegistry.getInstance().reset()
      fs.rmSync(baseDir, { recursive: true, force: true })
      jest.restoreAllMocks()
    })

    it('keeps a library that stops building in selection, serving until it is fixed', async () => {
      const pick = { groupId: 'motion-u', cueId: 'motion-u-move' }
      write('u-motion.json', motionFile(mode, 'motion-u', true))
      await loader.reload()
      expect(registry.getEnabledMotionGroups()).toEqual(['motion-a', 'motion-u'])
      expect(registry.getMotionCueImplementation(pick)).not.toBeNull()

      write('u-motion.json', motionFile(mode, 'motion-u'))
      await loader.reload()

      expect(registry.getEnabledMotionGroups()).toEqual(['motion-a', 'motion-u'])
      expect(registry.getMotionCueImplementation(pick)).not.toBeNull()
    })

    it('keeps every motion library off through a rebuild', async () => {
      registry.setEnabledMotionGroups([])

      await loader.reload()

      expect(registry.getEnabledMotionGroups()).toEqual([])
    })

    it('keeps a library that is off out of selection when it rebuilds', async () => {
      registry.setEnabledMotionGroups(['motion-a'])

      await loader.reload()

      expect(registry.getEnabledMotionGroups()).toEqual(['motion-a'])
    })

    it('keeps a library that is off out of selection when its group id changes', async () => {
      registry.setEnabledGroups(['motion-a'])
      registry.setEnabledMotionGroups(['motion-a'])

      write('u-motion.json', motionFile(mode, 'motion-v'))
      await loader.reload()

      expect(registry.getAllGroups()).toContain('motion-v')
      expect(registry.getEnabledGroups()).toEqual(['motion-a'])
      expect(registry.getEnabledMotionGroups()).toEqual(['motion-a'])
    })

    it('keeps a library that is on in selection when its group id changes', async () => {
      write('u-motion.json', motionFile(mode, 'motion-v'))
      await loader.reload()

      expect(registry.getEnabledGroups()).toEqual(['motion-a', 'motion-v'])
      expect(registry.getEnabledMotionGroups()).toEqual(['motion-a', 'motion-v'])
    })

    it('keeps every motion library off when a group id changes', async () => {
      registry.setEnabledMotionGroups([])

      write('u-motion.json', motionFile(mode, 'motion-v'))
      await loader.reload()

      expect(registry.getAllGroups()).toContain('motion-v')
      expect(registry.getEnabledMotionGroups()).toEqual([])
    })
  },
)
