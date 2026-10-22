import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterAll, afterEach, beforeAll, describe, expect, it, jest } from '@jest/globals'
import { NodeCueLoader } from '../../cues/node/loader/NodeCueLoader'
import { EffectLoader } from '../../cues/node/loader/EffectLoader'
import { CueRegistry } from '../../cues/registries/CueRegistry'
import { AudioCueRegistry } from '../../cues/registries/AudioCueRegistry'
import type { INetCue } from '../../cues/interfaces/INetCue'
import { CueHandler } from '../../cueHandlers/CueHandler'
import { BaseNodeCue } from '../../cues/node/runtime/BaseNodeCue'
import { CueType, defaultCueData, type CueData } from '../../cues/types/cueTypes'
import { noopRuntimeBroadcaster } from '../../runtime/broadcaster'
import { createSequencerHarness } from '../helpers/sequencerHarness'
import { shippedLibraries } from '../helpers/shippedLibraries'

jest.setTimeout(60_000)

const BUNDLED_NODE_DATA = path.resolve(__dirname, '../../../../resources/defaults/node-data')
const FRAME_MS = 30
const FRAMES = Math.ceil(2000 / FRAME_MS)

describe('Consistency Window 0 with a strobe beside a secondary look', () => {
  let baseDir: string
  let effectLoader: EffectLoader
  let loader: NodeCueLoader
  let registry: CueRegistry

  beforeAll(async () => {
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'strobe-beside-secondary-'))
    fs.cpSync(BUNDLED_NODE_DATA, path.join(baseDir, 'node-data'), { recursive: true })
    registry = CueRegistry.create()
    effectLoader = new EffectLoader({ baseDir, shipped: shippedLibraries() })
    await effectLoader.loadAll()
    loader = new NodeCueLoader({
      shipped: shippedLibraries(),
      baseDir,
      registries: {
        yarg: registry,
        rb3: CueRegistry.create(),
        audio: AudioCueRegistry.getInstance(),
      },
      effectLoader,
      runtimeBroadcaster: noopRuntimeBroadcaster(),
    })
    await loader.loadAll()
  })

  afterAll(async () => {
    await loader.dispose()
    await effectLoader.dispose()
    fs.rmSync(baseDir, { recursive: true, force: true })
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  it.each<{
    setup: string
    groups: string[]
    priority: 'prefer-for-tracked' | 'random'
    disabled: Record<string, string[]>
  }>([
    {
      setup: 'yarg-alt1 and yarg-fade, stage kit preferred',
      groups: ['yarg-alt1', 'yarg-fade'],
      priority: 'prefer-for-tracked',
      disabled: {},
    },
    {
      setup: 'every YARG library, random priority, Sweep unticked in yarg-stagekit',
      groups: ['yarg-stagekit', 'yarg-alt1', 'yarg-fade'],
      priority: 'random',
      disabled: { 'yarg-stagekit': [CueType.Sweep] },
    },
  ])('keeps one group per cue type for two seconds ($setup)', async (setup) => {
    registry.setDisabledCues(setup.disabled)
    registry.setEnabledGroups(setup.groups)
    registry.setActiveGroups(setup.groups)
    registry.setStageKitGroup('yarg-stagekit')
    registry.setStageKitPriority(setup.priority)
    registry.setCueConsistencyWindow(0)
    jest.spyOn(registry, 'getRandomMotionCue').mockReturnValue(null)

    const stop = jest.spyOn(BaseNodeCue.prototype, 'onStop')
    const picks = new Map<CueType, Set<INetCue | null>>()
    const select = registry.getCueImplementation.bind(registry)
    jest.spyOn(registry, 'getCueImplementation').mockImplementation((cueType, trackMode) => {
      const cue = select(cueType, trackMode)
      picks.set(cueType, (picks.get(cueType) ?? new Set()).add(cue))
      return cue
    })

    const harness = createSequencerHarness({ frontCount: 4, backCount: 4 })
    const handler = new CueHandler(harness.lightManager, harness.sequencer, { registry })
    handler.setMotionEnabled(false)
    const data: CueData = {
      ...defaultCueData,
      currentScene: 'Gameplay',
      trackMode: 'tracked',
      lightingCue: CueType.Sweep,
      strobeState: 'Strobe_Fast',
      beatsPerMinute: 120,
    }
    try {
      for (let frame = 0; frame < FRAMES; frame++) {
        harness.advanceBy(FRAME_MS)
        await handler.handleCue(CueType.Sweep, data)
        await handler.handleCue(CueType.Strobe_Fast, data)
      }

      expect(picks.get(CueType.Sweep)?.size).toBe(1)
      expect(picks.get(CueType.Strobe_Fast)?.size).toBe(1)
      expect(stop).not.toHaveBeenCalled()
    } finally {
      handler.shutdown()
      harness.sequencer.shutdown()
    }
  })
})
