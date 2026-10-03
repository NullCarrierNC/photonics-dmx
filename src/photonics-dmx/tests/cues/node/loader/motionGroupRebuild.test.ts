import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { NodeCueLoader } from '../../../../cues/node/loader/NodeCueLoader'
import { CueRegistry } from '../../../../cues/registries/CueRegistry'
import { AudioCueRegistry } from '../../../../cues/registries/AudioCueRegistry'
import { noopRuntimeBroadcaster } from '../../../../runtime/broadcaster'
import type { NodeCueMode } from '../../../../cues/types/nodeCueTypes'

const motionPattern = (id: string) => ({
  id,
  type: 'action',
  effectType: 'motion-pattern',
  target: {
    groups: { source: 'literal', value: 'front' },
    filter: { source: 'literal', value: 'all' },
  },
  motionPattern: {
    pattern: { source: 'literal', value: 'circle' },
    speed: { source: 'literal', value: 0.5 },
    size: { source: 'literal', value: 30 },
  },
  timing: {
    waitForCondition: { source: 'literal', value: 'none' },
    waitForTime: { source: 'literal', value: 0 },
    duration: { source: 'literal', value: 400 },
    waitUntilCondition: { source: 'literal', value: 'none' },
    waitUntilTime: { source: 'literal', value: 0 },
  },
  layer: { source: 'literal', value: 120 },
})

/** A motion library of one program. A broken one holds an action no event reaches. */
function motionFile(mode: NodeCueMode, groupId: string, broken = false) {
  const event =
    mode === 'audio'
      ? { id: 'ev', type: 'event', eventType: 'beat', threshold: 0.5, triggerMode: 'edge' }
      : { id: 'ev', type: 'event', eventType: 'cue-called' }
  const actions = broken ? [motionPattern('mp'), motionPattern('orphan')] : [motionPattern('mp')]
  return {
    version: 1,
    mode,
    group: { id: groupId, name: groupId },
    cues: [
      {
        kind: 'motion',
        id: `${groupId}-move`,
        name: 'Move',
        nodes: { events: [event], actions, logic: [] },
        connections: [{ from: 'ev', to: 'mp' }],
      },
    ],
  }
}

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

    it('is back in motion selection once a library that stopped building is fixed', async () => {
      write('u-motion.json', motionFile(mode, 'motion-u', true))
      await loader.reload()
      expect(registry.getEnabledMotionGroups()).toEqual(['motion-a'])

      write('u-motion.json', motionFile(mode, 'motion-u'))
      await loader.reload()

      expect(registry.getEnabledMotionGroups()).toEqual(['motion-a', 'motion-u'])
      const pick = { groupId: 'motion-u', cueId: 'motion-u-move' }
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
