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

class WatchedNodeCueLoader extends NodeCueLoader {
  /** Reports a file change the way the directory watcher does. */
  public reportChange(filePath: string): Promise<void> {
    return this.handleFileChange(filePath)
  }
}

describe.each(['yarg', 'rb3', 'audio'] as const)(
  '%s: a library whose file fails at launch and is fixed while the app runs',
  (mode) => {
    let baseDir: string
    let loader: WatchedNodeCueLoader
    let registry: CueRegistry | AudioCueRegistry

    const fileOf = (name: string) => path.join(baseDir, 'node-data', 'cues', mode, name)
    const write = (name: string, body: unknown) =>
      fs.writeFileSync(fileOf(name), JSON.stringify(body, null, 2))

    /** Applies the stored selection, as the startup reconcile does, for two known libraries. */
    const applyStored = (enabled: string[]) => {
      const known = ['motion-a', 'motion-x']
      registry.setEnabledGroups(enabled)
      registry.holdStoredGroups(enabled, known)
      registry.setEnabledMotionGroups(enabled)
      registry.holdStoredMotionGroups(enabled, known)
    }

    const fixLate = async () => {
      write('x-motion.json', motionFile(mode, 'motion-x'))
      await loader.reportChange(fileOf('x-motion.json'))
      expect(registry.getAllGroups()).toContain('motion-x')
    }

    beforeEach(async () => {
      jest.spyOn(console, 'warn').mockImplementation(() => {})
      jest.spyOn(console, 'error').mockImplementation(() => {})
      baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'late-group-selection-'))
      fs.mkdirSync(path.join(baseDir, 'node-data', 'cues', mode), { recursive: true })
      AudioCueRegistry.getInstance().reset()
      const yarg = CueRegistry.create()
      const rb3 = CueRegistry.create()
      const audio = AudioCueRegistry.getInstance()
      registry = { yarg, rb3, audio }[mode]
      loader = new WatchedNodeCueLoader({
        shipped: shippedLibraries(),
        baseDir,
        registries: { yarg, rb3, audio },
        runtimeBroadcaster: noopRuntimeBroadcaster(),
      })
      write('a-motion.json', motionFile(mode, 'motion-a'))
      write('x-motion.json', motionFile(mode, 'motion-x', true))
      await loader.loadAll()
    })

    afterEach(async () => {
      await loader.dispose()
      AudioCueRegistry.getInstance().reset()
      fs.rmSync(baseDir, { recursive: true, force: true })
      jest.restoreAllMocks()
    })

    it('stays out of selection when the user turned it off', async () => {
      applyStored(['motion-a'])

      await fixLate()

      expect(registry.getEnabledGroups()).toEqual(['motion-a'])
      expect(registry.getEnabledMotionGroups()).toEqual(['motion-a'])
    })

    it('joins selection when the user left it on', async () => {
      applyStored(['motion-a', 'motion-x'])

      await fixLate()

      expect(registry.getEnabledGroups()).toEqual(['motion-a', 'motion-x'])
      expect(registry.getEnabledMotionGroups()).toEqual(['motion-a', 'motion-x'])
    })
  },
)
