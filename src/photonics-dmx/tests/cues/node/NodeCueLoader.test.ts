/**
 * NodeCueLoader: routes cue definitions by platform folder and `kind` into the correct registry maps.
 */
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { NodeCueLoader } from '../../../cues/node/loader/NodeCueLoader'
import { ShippedNodeFiles } from '../../../cues/node/loader/shippedNodeFiles'
import { CueRegistry } from '../../../cues/registries/CueRegistry'
import { AudioCueRegistry } from '../../../cues/registries/AudioCueRegistry'
import { getCueRegistry } from '../../../cues/registries/cueRegistries'
import {
  validateAudioNodeCueFile,
  validateRb3NodeCueFile,
  validateYargNodeCueFile,
} from '../../../cues/node/schema/validation'
import type {
  ActionNode,
  AudioEventNodeUnion,
  AudioMotionNodeCueDefinition,
  AudioNodeCueFile,
  NetNodeCueFile,
  NetEventNode,
  NetLightingNodeCueDefinition,
  NetMotionNodeCueDefinition,
} from '../../../cues/types/nodeCueTypes'
import { CueType } from '../../../cues/types/cueTypes'
import { noopRuntimeBroadcaster } from '../../../runtime/broadcaster'

/** Set by a test to hand the loader its directory listing back to front. */
let mockReverseReaddir = false

jest.mock('fs/promises', () => {
  const actual = jest.requireActual<typeof import('fs/promises')>('fs/promises')
  const readdir = actual.readdir as unknown as (...args: unknown[]) => Promise<unknown[]>
  return {
    ...actual,
    readdir: async (...args: unknown[]) => {
      const entries = await readdir(...args)
      return mockReverseReaddir ? [...entries].reverse() : entries
    },
  }
})

// Links need a privilege Windows does not give by default.
const itWithLinks = process.platform === 'win32' ? it.skip : it

/** A minimal RB3 lighting cue file (YARG-shaped, mode 'rb3') keyed to a real CueType. */
function rb3LightingFile(
  cueType: CueType = CueType.Strobe_Fast,
  groupId = 'loader-test-rb3',
): NetNodeCueFile {
  const ev: NetEventNode = { id: 'ev-called', type: 'event', eventType: 'cue-called' }
  const action: ActionNode = {
    id: 'a1',
    type: 'action',
    effectType: 'set-color',
    target: {
      groups: { source: 'literal', value: 'front' },
      filter: { source: 'literal', value: 'all' },
    },
    color: {
      name: { source: 'literal', value: 'white' },
      brightness: { source: 'literal', value: 'max' },
    },
    timing: {
      waitForCondition: { source: 'literal', value: 'none' },
      waitForTime: { source: 'literal', value: 0 },
      duration: { source: 'literal', value: 200 },
      waitUntilCondition: { source: 'literal', value: 'none' },
      waitUntilTime: { source: 'literal', value: 0 },
    },
    layer: { source: 'literal', value: 100 },
  }
  const cue: NetLightingNodeCueDefinition = {
    kind: 'lighting',
    id: 'c1',
    name: 'RB3 light',
    cueType,
    style: 'secondary',
    nodes: { events: [ev], actions: [action], logic: [] },
    connections: [{ from: 'ev-called', to: 'a1' }],
  }
  return {
    version: 1,
    mode: 'rb3',
    group: { id: groupId, name: 'Loader test RB3', isStageKit: true },
    cues: [cue],
  }
}

function yargMotionOnlyFile(): NetNodeCueFile {
  const ev: NetEventNode = { id: 'ev-called', type: 'event', eventType: 'cue-called' }
  const action: ActionNode = {
    id: 'mp1',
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
  }
  const cue: NetMotionNodeCueDefinition = {
    kind: 'motion',
    id: 'm1',
    name: 'Motion',
    nodes: { events: [ev], actions: [action], logic: [] },
    connections: [{ from: 'ev-called', to: 'mp1' }],
  }
  return {
    version: 1,
    mode: 'yarg',
    group: { id: 'loader-test-yarg-motion', name: 'Loader test YARG motion' },
    cues: [cue],
  }
}

function audioMotionOnlyFile(): AudioNodeCueFile {
  const ev: AudioEventNodeUnion = {
    id: 'ev-b',
    type: 'event',
    eventType: 'beat',
    threshold: 0.5,
    triggerMode: 'edge',
  }
  const action: ActionNode = {
    id: 'mp1',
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
  }
  const cue: AudioMotionNodeCueDefinition = {
    kind: 'motion',
    id: 'am1',
    name: 'Audio motion',
    nodes: { events: [ev], actions: [action], logic: [] },
    connections: [{ from: 'ev-b', to: 'mp1' }],
    layout: { nodePositions: {} },
  }
  return {
    version: 1,
    mode: 'audio',
    group: { id: 'loader-test-audio-motion', name: 'Loader test audio motion' },
    cues: [cue],
  }
}

/** A minimal audio lighting cue file whose one cue answers to `cueTypeId`. */
function audioLightingFile(groupId: string, cueTypeId: string): AudioNodeCueFile {
  const base = audioMotionOnlyFile()
  const motion = base.cues[0] as AudioMotionNodeCueDefinition
  const setColor: ActionNode = {
    ...motion.nodes.actions[0],
    effectType: 'set-color',
    color: {
      name: { source: 'literal', value: 'white' },
      brightness: { source: 'literal', value: 'max' },
    },
    layer: { source: 'literal', value: 0 },
  }
  return {
    ...base,
    group: { id: groupId, name: groupId },
    cues: [
      {
        kind: 'lighting',
        id: `${groupId}-cue`,
        name: 'Audio light',
        cueTypeId,
        style: 'primary',
        nodes: { events: motion.nodes.events, actions: [setColor], logic: [] },
        connections: [{ from: 'ev-b', to: 'mp1' }],
        layout: { nodePositions: {} },
      },
    ],
  } as AudioNodeCueFile
}

/** The files the designation cases ship under their own names. */
const SHIPPED = ShippedNodeFiles.of([
  { folder: 'cues/audio', name: 'b-flagged.json' },
  { folder: 'cues/yarg', name: 'motion-only.json' },
])

class WatchedNodeCueLoader extends NodeCueLoader {
  /** Reports a file change the way the directory watcher does. */
  public reportChange(filePath: string): Promise<void> {
    return this.handleFileChange(filePath)
  }

  /** Reports a file removal the way the directory watcher does. */
  public reportRemoval(filePath: string): Promise<void> {
    return this.handleFileRemoved(filePath)
  }
}

describe('NodeCueLoader', () => {
  let tmpDir: string
  let yargRegistry: CueRegistry
  let audioRegistry: AudioCueRegistry
  let loader: WatchedNodeCueLoader

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'node-cue-loader-'))
    yargRegistry = CueRegistry.getInstance()
    audioRegistry = AudioCueRegistry.getInstance()
    yargRegistry.reset()
    audioRegistry.reset()
    // The RB3 registry is a module singleton; reset it so rb3 groups don't leak across tests.
    getCueRegistry('rb3').reset()

    loader = new WatchedNodeCueLoader({
      runtimeBroadcaster: noopRuntimeBroadcaster(),
      baseDir: tmpDir,
      shipped: SHIPPED,
      registries: { yarg: yargRegistry, rb3: getCueRegistry('rb3'), audio: audioRegistry },
    })
  })

  afterEach(() => {
    mockReverseReaddir = false
    yargRegistry.reset()
    audioRegistry.reset()
    getCueRegistry('rb3').reset()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('registers YARG kind motion into the group motion map, not lighting cue types', async () => {
    const file = yargMotionOnlyFile()
    const v = validateYargNodeCueFile(file)
    expect(v.valid).toBe(true)

    const yargDir = path.join(tmpDir, 'node-data', 'cues', 'yarg')
    fs.mkdirSync(yargDir, { recursive: true })
    fs.writeFileSync(path.join(yargDir, 'motion-only.json'), JSON.stringify(file), 'utf-8')

    await loader.loadAll()

    const group = yargRegistry.getGroup('loader-test-yarg-motion')
    expect(group).toBeDefined()
    expect(group!.cues.size).toBe(0)
    expect(group!.motionCues?.get('m1')).toBeDefined()

    expect(loader.getAvailableCueTypes('yarg', 'motion')).toEqual([])
  })

  it('registers groups in name order, whatever order the directory lists them in', async () => {
    const audioDir = path.join(tmpDir, 'node-data', 'cues', 'audio')
    fs.mkdirSync(audioDir, { recursive: true })
    const first = audioMotionOnlyFile()
    first.group = { ...first.group, id: 'group-a', name: 'Group A' }
    const second = audioMotionOnlyFile()
    second.group = { ...second.group, id: 'group-b', name: 'Group B' }
    fs.writeFileSync(path.join(audioDir, 'a-first.json'), JSON.stringify(first), 'utf-8')
    fs.writeFileSync(path.join(audioDir, 'b-second.json'), JSON.stringify(second), 'utf-8')
    mockReverseReaddir = true

    await loader.loadAll()

    expect(audioRegistry.getAllGroups()).toEqual(['group-a', 'group-b'])
  })

  it("honours an audio file's default flag over the first group", async () => {
    const audioDir = path.join(tmpDir, 'node-data', 'cues', 'audio')
    fs.mkdirSync(audioDir, { recursive: true })
    const plain = audioMotionOnlyFile()
    plain.group = { ...plain.group, id: 'group-a', name: 'Group A' }
    const flagged = audioMotionOnlyFile()
    flagged.group = { ...flagged.group, id: 'group-b', name: 'Group B', isDefault: true }
    flagged.bundled = true
    fs.writeFileSync(path.join(audioDir, 'a-plain.json'), JSON.stringify(plain), 'utf-8')
    fs.writeFileSync(path.join(audioDir, 'b-flagged.json'), JSON.stringify(flagged), 'utf-8')

    await loader.loadAll()

    expect(audioRegistry.getDefaultMotionGroupId()).toBe('group-b')
  })

  it('routes a motion-only default claim to the motion default group', async () => {
    const file = yargMotionOnlyFile()
    file.group = { ...file.group, isDefault: true }
    file.bundled = true

    const yargDir = path.join(tmpDir, 'node-data', 'cues', 'yarg')
    fs.mkdirSync(yargDir, { recursive: true })
    fs.writeFileSync(path.join(yargDir, 'motion-only.json'), JSON.stringify(file), 'utf-8')

    await loader.loadAll()

    expect(yargRegistry.getDefaultMotionGroupId()).toBe('loader-test-yarg-motion')
    expect(yargRegistry.getDefaultGroupId()).toBeNull()
  })

  it('unregisters a cue file that vanished from disk on reload', async () => {
    const file = yargMotionOnlyFile()
    const yargDir = path.join(tmpDir, 'node-data', 'cues', 'yarg')
    fs.mkdirSync(yargDir, { recursive: true })
    const filePath = path.join(yargDir, 'motion-only.json')
    fs.writeFileSync(filePath, JSON.stringify(file), 'utf-8')

    await loader.loadAll()
    expect(yargRegistry.getGroup('loader-test-yarg-motion')).toBeDefined()

    // Delete the file and reload with no watcher unlink event: the stale group must be dropped.
    fs.rmSync(filePath)
    await loader.reload()

    expect(yargRegistry.getGroup('loader-test-yarg-motion')).toBeUndefined()
  })

  it('surfaces a per-cue compile failure on the file summary', async () => {
    const file = yargMotionOnlyFile()
    // Second motion cue whose action has no incoming connection: schema-valid but fails
    // compilation (unreachable action). Reachability is a compile-time, not schema, check.
    const goodAction = (file.cues[0] as NetMotionNodeCueDefinition).nodes.actions[0]
    const brokenCue: NetMotionNodeCueDefinition = {
      kind: 'motion',
      id: 'm-broken',
      name: 'Broken',
      nodes: {
        events: [{ id: 'ev-broken', type: 'event', eventType: 'cue-called' }],
        actions: [{ ...goodAction, id: 'mp-broken' }],
        logic: [],
      },
      connections: [],
    }
    file.cues.push(brokenCue)
    expect(validateYargNodeCueFile(file).valid).toBe(true)

    const yargDir = path.join(tmpDir, 'node-data', 'cues', 'yarg')
    fs.mkdirSync(yargDir, { recursive: true })
    fs.writeFileSync(path.join(yargDir, 'partial.json'), JSON.stringify(file), 'utf-8')

    await loader.loadAll()

    // The good cue still registers.
    const group = yargRegistry.getGroup('loader-test-yarg-motion')
    expect(group!.motionCues?.get('m1')).toBeDefined()
    // The failed cue is reported on the summary rather than silently dropped.
    const summary = loader.getSummary().yarg.find((s) => s.path.endsWith('partial.json'))
    expect(summary?.errors?.some((e) => e.includes('m-broken'))).toBe(true)
  })

  it('warns when two enabled audio groups answer to the same cue id', async () => {
    const warnings: string[] = []
    const logger = await import('../../../../shared/logger')
    logger.setMinLogLevel('debug')
    logger.setLogSink((entry) => {
      if (entry.level === 'warn') warnings.push(entry.message)
    })
    try {
      const audioDir = path.join(tmpDir, 'node-data', 'cues', 'audio')
      fs.mkdirSync(audioDir, { recursive: true })
      for (const [file, group] of [
        ['a.json', 'group-a'],
        ['b.json', 'group-b'],
      ]) {
        const content = audioLightingFile(group, 'custom-audio-cue')
        expect(validateAudioNodeCueFile(content).valid).toBe(true)
        fs.writeFileSync(path.join(audioDir, file), JSON.stringify(content), 'utf-8')
      }

      await loader.loadAll()
    } finally {
      logger.resetLogConfiguration()
    }

    expect(warnings.some((w) => w.includes('custom-audio-cue') && w.includes('group-a'))).toBe(true)
  })

  it('keeps the audio group that plays a shared cue id when that group is saved again', async () => {
    const audioDir = path.join(tmpDir, 'node-data', 'cues', 'audio')
    fs.mkdirSync(audioDir, { recursive: true })
    for (const [file, group] of [
      ['a.json', 'group-a'],
      ['b.json', 'group-b'],
    ]) {
      const content = audioLightingFile(group, 'custom-audio-cue')
      fs.writeFileSync(path.join(audioDir, file), JSON.stringify(content), 'utf-8')
    }
    await loader.loadAll()
    const playing = audioRegistry.getCueImplementation('custom-audio-cue')

    await loader.saveFile('audio', 'a.json', audioLightingFile('group-a', 'custom-audio-cue'))

    expect(audioRegistry.getEnabledGroupsProviding('custom-audio-cue')).toEqual([
      'group-a',
      'group-b',
    ])
    expect(audioRegistry.getCueImplementation('custom-audio-cue')).not.toBe(playing)
    expect(audioRegistry.getCueImplementation('custom-audio-cue')).toBe(
      audioRegistry.getGroup('group-a')?.cues.get('custom-audio-cue'),
    )
  })

  it('registers Audio kind motion into the group motion map', async () => {
    const file = audioMotionOnlyFile()
    const v = validateAudioNodeCueFile(file)
    expect(v.valid).toBe(true)

    const audioDir = path.join(tmpDir, 'node-data', 'cues', 'audio')
    fs.mkdirSync(audioDir, { recursive: true })
    fs.writeFileSync(path.join(audioDir, 'audio-motion-only.json'), JSON.stringify(file), 'utf-8')

    await loader.loadAll()

    const group = audioRegistry.getGroup('loader-test-audio-motion')
    expect(group).toBeDefined()
    expect(group!.cues.size).toBe(0)
    expect(group!.motionCues?.get('am1')).toBeDefined()

    expect(loader.getAvailableCueTypes('audio', 'motion')).toEqual([])
  })

  it('migrates legacy compass bearing literals when loading from disk', async () => {
    const file = yargMotionOnlyFile()
    const cue = file.cues[0] as NetMotionNodeCueDefinition
    const motionAction = cue.nodes.actions[0]
    motionAction.motionPattern = {
      pattern: { source: 'literal', value: 'circle' },
      speed: { source: 'literal', value: 0.5 },
      size: { source: 'literal', value: 30 },
      bearing: { source: 'literal', value: 'se' },
    }

    const yargDir = path.join(tmpDir, 'node-data', 'cues', 'yarg')
    fs.mkdirSync(yargDir, { recursive: true })
    fs.writeFileSync(path.join(yargDir, 'legacy-bearing.json'), JSON.stringify(file), 'utf-8')

    await loader.loadAll()

    const rel = path.join('node-data', 'cues', 'yarg', 'legacy-bearing.json')
    const read = await loader.readFile(rel)
    expect(read.mode).toBe('yarg')
    const motionCue = read.cues[0] as NetMotionNodeCueDefinition
    const bearingLit = motionCue.nodes.actions[0].motionPattern?.bearing
    expect(bearingLit?.source).toBe('literal')
    if (bearingLit?.source === 'literal') {
      expect(bearingLit.value).toBe('downstage-right')
    }
  })

  it('loads an Audio motion cue using cue-called as the entry event', async () => {
    const evCalled: AudioEventNodeUnion = {
      id: 'ev-called',
      type: 'event',
      eventType: 'cue-called',
      threshold: 0,
      triggerMode: 'edge',
    }
    const action: ActionNode = {
      id: 'mp1',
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
        waitUntilCondition: { source: 'literal', value: 'beat' },
        waitUntilTime: { source: 'literal', value: 0 },
      },
      layer: { source: 'literal', value: 120 },
    }
    const cue: AudioMotionNodeCueDefinition = {
      kind: 'motion',
      id: 'am-cue-called',
      name: 'Audio cue-called motion',
      nodes: { events: [evCalled], actions: [action], logic: [] },
      connections: [{ from: 'ev-called', to: 'mp1' }],
      layout: { nodePositions: {} },
    }
    const file: AudioNodeCueFile = {
      version: 1,
      mode: 'audio',
      group: { id: 'loader-test-audio-cue-called', name: 'Loader test audio cue-called' },
      cues: [cue],
    }

    const v = validateAudioNodeCueFile(file)
    expect(v.valid).toBe(true)

    const audioDir = path.join(tmpDir, 'node-data', 'cues', 'audio')
    fs.mkdirSync(audioDir, { recursive: true })
    fs.writeFileSync(path.join(audioDir, 'audio-cue-called.json'), JSON.stringify(file), 'utf-8')

    await loader.loadAll()

    const group = audioRegistry.getGroup('loader-test-audio-cue-called')
    expect(group).toBeDefined()
    expect(group!.motionCues?.get('am-cue-called')).toBeDefined()
  })

  it('leaves an audio group turned off when its file is loaded again', async () => {
    const file = audioMotionOnlyFile()
    const audioDir = path.join(tmpDir, 'node-data', 'cues', 'audio')
    fs.mkdirSync(audioDir, { recursive: true })
    const filePath = path.join(audioDir, 'audio-motion-only.json')
    fs.writeFileSync(filePath, JSON.stringify(file), 'utf-8')

    await loader.loadAll()
    expect(audioRegistry.getEnabledGroups()).toContain('loader-test-audio-motion')

    audioRegistry.disableGroup('loader-test-audio-motion')
    await loader.loadAll()

    expect(audioRegistry.getEnabledGroups()).not.toContain('loader-test-audio-motion')
  })

  describe('a cue file whose link leads outside the cue folder', () => {
    let outside: string
    let yargDir: string

    beforeEach(() => {
      outside = fs.mkdtempSync(path.join(os.tmpdir(), 'node-cue-outside-'))
      yargDir = path.join(tmpDir, 'node-data', 'cues', 'yarg')
      fs.mkdirSync(yargDir, { recursive: true })
    })

    afterEach(() => {
      fs.rmSync(outside, { recursive: true, force: true })
    })

    /** The motion-only file with one motion cue of the given id, raising an effect from `fx`. */
    function motionFileText(cueId: string): string {
      const file = yargMotionOnlyFile()
      file.cues = file.cues.map((cue) => ({
        ...cue,
        id: cueId,
        effects: [{ effectFileId: 'fx', effectId: 'e1', name: 'E' }],
      }))
      return JSON.stringify(file)
    }

    /** Loads a.json from the cue folder, then puts a link to a file outside in its place. */
    async function loadThenLinkOutside(): Promise<string> {
      const filePath = path.join(yargDir, 'a.json')
      fs.writeFileSync(filePath, motionFileText('from-a'), 'utf-8')
      await loader.loadAll()
      const target = path.join(outside, 'elsewhere.json')
      fs.writeFileSync(target, motionFileText('from-outside'), 'utf-8')
      fs.rmSync(filePath)
      fs.symlinkSync(target, filePath)
      return filePath
    }

    const served = (): string[] => [
      ...(yargRegistry.getGroup('loader-test-yarg-motion')?.motionCues?.keys() ?? []),
    ]

    const refused = (filePath: string) => [
      expect.objectContaining({
        path: filePath,
        errors: [
          'This file links outside the yarg cue folder, so it is not loaded. Move the file it links to into the folder.',
        ],
      }),
    ]

    itWithLinks('drops the file and says why when the watcher reports it', async () => {
      const filePath = await loadThenLinkOutside()

      await loader.reportChange(filePath)

      expect(served()).toEqual([])
      expect(loader.getSummary().yarg).toEqual(refused(filePath))
    })

    itWithLinks('drops the file and says why when an effect it raises changes', async () => {
      const filePath = await loadThenLinkOutside()

      await loader.reloadFilesUsingEffects(new Set(['fx']))

      expect(served()).toEqual([])
      expect(loader.getSummary().yarg).toEqual(refused(filePath))
    })
  })

  describe('a cue file kept as a link to a file in its folder', () => {
    /** Keeps `show.json` as a link to `kept/show.json` in the YARG cue folder, holding `text`. */
    function linkedShow(text: string): { link: string; target: string } {
      const yargDir = path.join(tmpDir, 'node-data', 'cues', 'yarg')
      const target = path.join(yargDir, 'kept', 'show.json')
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, text, 'utf-8')
      const link = path.join(yargDir, 'show.json')
      fs.symlinkSync(target, link)
      return { link, target }
    }

    itWithLinks('saves through the link to the file it leads to', async () => {
      const { link, target } = linkedShow(JSON.stringify(yargMotionOnlyFile()))
      await loader.loadAll()
      const renamed = yargMotionOnlyFile()
      renamed.group = { ...renamed.group, name: 'Renamed' }

      await loader.saveFile('yarg', 'show.json', renamed)

      expect(fs.lstatSync(link).isSymbolicLink()).toBe(true)
      expect(JSON.parse(fs.readFileSync(target, 'utf-8')).group.name).toBe('Renamed')
    })

    itWithLinks('writes a file an older build left back through the link', async () => {
      const file = yargMotionOnlyFile()
      const timing = (file.cues[0] as NetMotionNodeCueDefinition).nodes.actions[0].timing
      Object.assign(timing, { easing: { source: 'literal', value: 'sin-out' } })
      const { link, target } = linkedShow(JSON.stringify(file))

      const result = await loader.loadAll()

      expect(result.migrations).not.toEqual([])
      expect(fs.lstatSync(link).isSymbolicLink()).toBe(true)
      expect(fs.readFileSync(target, 'utf-8')).not.toContain('sin-out')
    })
  })

  describe('a cue file that is a link which cannot be followed', () => {
    itWithLinks(
      'names a link to a missing file and a link that loops in the load errors',
      async () => {
        const yargDir = path.join(tmpDir, 'node-data', 'cues', 'yarg')
        fs.mkdirSync(yargDir, { recursive: true })
        fs.writeFileSync(
          path.join(yargDir, 'a.json'),
          JSON.stringify(yargMotionOnlyFile()),
          'utf-8',
        )
        fs.symlinkSync(path.join(yargDir, 'gone.json'), path.join(yargDir, 'dangling.json'))
        fs.symlinkSync(path.join(yargDir, 'loop.json'), path.join(yargDir, 'loop.json'))

        const result = await loader.loadAll()

        expect(result).toEqual(
          expect.objectContaining({
            loaded: 1,
            failed: 2,
            errors: [
              'dangling.json: This file links to a missing file, so it is not loaded.',
              'loop.json: This file is a link that loops, so it is not loaded.',
            ],
          }),
        )
        expect(loader.getSummary().yarg.map((summary) => path.basename(summary.path))).toEqual([
          'a.json',
          'dangling.json',
          'loop.json',
        ])
      },
    )
  })

  describe('cue file path resolution', () => {
    it('rejects readFile for paths outside YARG/audio cue directories', async () => {
      await expect(loader.readFile('/etc/passwd')).rejects.toThrow(
        /Node cue file path must be under one of the cue directories/,
      )
    })

    it('allows readFile with a path relative to baseDir', async () => {
      const file = yargMotionOnlyFile()
      const v = validateYargNodeCueFile(file)
      expect(v.valid).toBe(true)

      const yargDir = path.join(tmpDir, 'node-data', 'cues', 'yarg')
      fs.mkdirSync(yargDir, { recursive: true })
      const filename = 'rel-path-test.json'
      fs.writeFileSync(path.join(yargDir, filename), JSON.stringify(file), 'utf-8')

      const rel = path.join('node-data', 'cues', 'yarg', filename)
      const read = await loader.readFile(rel)
      expect(read.group.id).toBe('loader-test-yarg-motion')
    })
  })

  describe('resolveCueFilePathForIpc (used by EXPORT)', () => {
    it('returns the rooted absolute path for a relative in-root path', () => {
      const yargDir = path.join(tmpDir, 'node-data', 'cues', 'yarg')
      fs.mkdirSync(yargDir, { recursive: true })
      const filename = 'export-target.json'
      fs.writeFileSync(path.join(yargDir, filename), '{}', 'utf-8')
      const rel = path.join('node-data', 'cues', 'yarg', filename)

      const resolved = loader.resolveCueFilePathForIpc(rel)
      expect(resolved).toBe(path.resolve(yargDir, filename))
    })

    it('rejects path traversal escaping the cue roots', () => {
      expect(() => loader.resolveCueFilePathForIpc('../../etc/passwd')).toThrow(
        /must be under one of the cue directories/,
      )
    })

    it('rejects an absolute path outside the cue roots', () => {
      expect(() => loader.resolveCueFilePathForIpc('/etc/passwd')).toThrow(
        /must be under one of the cue directories/,
      )
    })

    it('rejects empty input', () => {
      expect(() => loader.resolveCueFilePathForIpc('')).toThrow(/required/)
    })

    it('rejects null-byte injection', () => {
      const yargDir = path.join(tmpDir, 'node-data', 'cues', 'yarg')
      const malicious = path.join(yargDir, 'a.json\0/etc/passwd')
      expect(() => loader.resolveCueFilePathForIpc(malicious)).toThrow(/null bytes/)
    })
  })

  describe('a group id two files on disk share', () => {
    const shared = 'loader-test-yarg-motion'
    const refusal = (file: string, holder: string): string =>
      `${file}: The yarg cue file ${holder} already uses group id '${shared}'. Import this file to give it a group ID of its own.`

    /** A motion-only file whose one motion cue has the given id. */
    function writeMotionFile(name: string, cueId: string): string {
      const file = yargMotionOnlyFile()
      file.cues = file.cues.map((cue) => ({ ...cue, id: cueId }))
      const yargDir = path.join(tmpDir, 'node-data', 'cues', 'yarg')
      fs.mkdirSync(yargDir, { recursive: true })
      const filePath = path.join(yargDir, name)
      fs.writeFileSync(filePath, JSON.stringify(file), 'utf-8')
      return filePath
    }

    it('loads the first in name order and refuses the other, naming the file that holds it', async () => {
      writeMotionFile('a.json', 'from-a')
      writeMotionFile('b.json', 'from-b')

      const result = await loader.loadAll()

      expect(result.errors).toEqual([refusal('b.json', 'a.json')])
      const group = yargRegistry.getGroup(shared)
      expect([...(group?.motionCues?.keys() ?? [])]).toEqual(['from-a'])
      expect(loader.getSummary().yarg.find((s) => s.path.endsWith('b.json'))?.errors).toEqual([
        refusal('b.json', 'a.json').slice('b.json: '.length),
      ])
    })

    it('keeps the group when the refused file is deleted', async () => {
      writeMotionFile('a.json', 'from-a')
      const refused = writeMotionFile('b.json', 'from-b')
      await loader.loadAll()

      fs.rmSync(refused)
      await loader.reload()

      expect([...(yargRegistry.getGroup(shared)?.motionCues?.keys() ?? [])]).toEqual(['from-a'])
    })

    const served = (): string[] => [...(yargRegistry.getGroup(shared)?.motionCues?.keys() ?? [])]
    const errorsOf = (name: string): string[] | undefined =>
      loader.getSummary().yarg.find((s) => path.basename(s.path) === name)?.errors

    it('gives the id to an earlier-named file that arrives on reload', async () => {
      writeMotionFile('b.json', 'from-b')
      await loader.loadAll()

      writeMotionFile('a.json', 'from-a')
      const result = await loader.reload()

      expect(result.errors).toEqual([refusal('b.json', 'a.json')])
      expect(served()).toEqual(['from-a'])
    })

    it('gives the id to an earlier-named file the watcher reports', async () => {
      writeMotionFile('b.json', 'from-b')
      await loader.loadAll()

      await loader.reportChange(writeMotionFile('a.json', 'from-a'))

      expect(served()).toEqual(['from-a'])
      expect(errorsOf('a.json')).toBeUndefined()
      expect(errorsOf('b.json')).toEqual([refusal('b.json', 'a.json').slice('b.json: '.length)])
    })

    it('serves group ids that differ only in case from their own files', async () => {
      const upper = yargMotionOnlyFile()
      upper.group = { ...upper.group, id: 'Foo' }
      const lower = yargMotionOnlyFile()
      lower.group = { ...lower.group, id: 'foo' }
      const yargDir = path.join(tmpDir, 'node-data', 'cues', 'yarg')
      fs.mkdirSync(yargDir, { recursive: true })
      fs.writeFileSync(path.join(yargDir, 'a.json'), JSON.stringify(upper), 'utf-8')
      fs.writeFileSync(path.join(yargDir, 'b.json'), JSON.stringify(lower), 'utf-8')

      const result = await loader.loadAll()

      expect(result.errors).toEqual([])
      expect(yargRegistry.getGroup('Foo')).toBeDefined()
      expect(yargRegistry.getGroup('foo')).toBeDefined()
    })

    it('hands the group to the refused file when the file holding it is deleted', async () => {
      const holder = writeMotionFile('a.json', 'from-a')
      writeMotionFile('b.json', 'from-b')
      await loader.loadAll()

      await loader.deleteFile(holder)

      expect(served()).toEqual(['from-b'])
      expect(errorsOf('b.json')).toBeUndefined()
    })

    it('hands the group to the refused file when the watcher reports the holder removed', async () => {
      const holder = writeMotionFile('a.json', 'from-a')
      writeMotionFile('b.json', 'from-b')
      await loader.loadAll()

      fs.rmSync(holder)
      await loader.reportRemoval(holder)

      expect(served()).toEqual(['from-b'])
      expect(loader.getSummary().yarg.map((s) => path.basename(s.path))).toEqual(['b.json'])
    })

    it('hands the group to the refused file when the holder is saved under a new id', async () => {
      writeMotionFile('a.json', 'from-a')
      writeMotionFile('b.json', 'from-b')
      await loader.loadAll()

      const renamed = yargMotionOnlyFile()
      renamed.group = { ...renamed.group, id: 'renamed' }
      await loader.saveFile('yarg', 'a.json', renamed)

      expect(served()).toEqual(['from-b'])
      expect(errorsOf('b.json')).toBeUndefined()
    })

    it('keeps serving the last good group of a file edited onto an id another file holds', async () => {
      writeMotionFile('a.json', 'from-a')
      const edited = writeMotionFile('b.json', 'from-b')
      const own = JSON.parse(fs.readFileSync(edited, 'utf-8'))
      fs.writeFileSync(edited, JSON.stringify({ ...own, group: { ...own.group, id: 'own-id' } }))
      await loader.loadAll()

      await loader.reportChange(writeMotionFile('b.json', 'from-b-edited'))

      expect(served()).toEqual(['from-a'])
      expect([...(yargRegistry.getGroup('own-id')?.motionCues?.keys() ?? [])]).toEqual(['from-b'])
      expect(errorsOf('b.json')).toEqual([refusal('b.json', 'a.json').slice('b.json: '.length)])
    })

    it('moves a file serving its last good group onto the id once the holder is deleted', async () => {
      const holder = writeMotionFile('a.json', 'from-a')
      const edited = writeMotionFile('b.json', 'from-b')
      const own = JSON.parse(fs.readFileSync(edited, 'utf-8'))
      fs.writeFileSync(edited, JSON.stringify({ ...own, group: { ...own.group, id: 'own-id' } }))
      await loader.loadAll()
      await loader.reportChange(writeMotionFile('b.json', 'from-b-edited'))

      await loader.deleteFile(holder)

      expect(served()).toEqual(['from-b-edited'])
      expect(yargRegistry.getGroup('own-id')).toBeUndefined()
      expect(errorsOf('b.json')).toBeUndefined()
    })

    it('keeps an audio group turned off when an earlier-named file takes its id', async () => {
      const audioDir = path.join(tmpDir, 'node-data', 'cues', 'audio')
      fs.mkdirSync(audioDir, { recursive: true })
      const write = (name: string, cueTypeId: string): string => {
        const filePath = path.join(audioDir, name)
        fs.writeFileSync(filePath, JSON.stringify(audioLightingFile('audio-shared', cueTypeId)))
        return filePath
      }
      write('b.json', 'from-b')
      await loader.loadAll()
      audioRegistry.disableGroup('audio-shared')

      await loader.reportChange(write('a.json', 'from-a'))

      expect([...(audioRegistry.getGroup('audio-shared')?.cues.keys() ?? [])]).toEqual(['from-a'])
      expect(audioRegistry.getEnabledGroups()).not.toContain('audio-shared')
    })
  })

  describe('saveFile group id uniqueness', () => {
    it('rejects saving a second cue file with the same group.id on a different path', async () => {
      const file = yargMotionOnlyFile()
      await loader.saveFile('yarg', 'first.json', file)
      await expect(loader.saveFile('yarg', 'second.json', file)).rejects.toThrow(
        `The yarg cue file first.json already uses group id '${file.group.id}'.`,
      )
    })

    it('allows overwriting the same path with the same group.id', async () => {
      const file = yargMotionOnlyFile()
      await loader.saveFile('yarg', 'only.json', file)
      await expect(loader.saveFile('yarg', 'only.json', file)).resolves.toMatchObject({
        success: true,
      })
    })

    it('refuses a create-only save over an existing file and leaves it as it was', async () => {
      await loader.saveFile('yarg', 'show.json', yargMotionOnlyFile())
      const target = path.join(tmpDir, 'node-data', 'cues', 'yarg', 'show.json')
      const before = fs.readFileSync(target, 'utf-8')
      const other = { ...yargMotionOnlyFile(), group: { id: 'show', name: 'Scratch' } }

      await expect(
        loader.saveFile('yarg', 'show.json', other, { createOnly: true }),
      ).rejects.toThrow(/already exists/)
      expect(fs.readFileSync(target, 'utf-8')).toBe(before)
    })
  })

  describe('RB3 cue mode', () => {
    const writeRb3 = (filename: string, file: NetNodeCueFile): void => {
      const rb3Dir = path.join(tmpDir, 'node-data', 'cues', 'rb3')
      fs.mkdirSync(rb3Dir, { recursive: true })
      fs.writeFileSync(path.join(rb3Dir, filename), JSON.stringify(file), 'utf-8')
    }

    it('loads RB3 cues into the RB3 registry, not the YARG registry', async () => {
      const file = rb3LightingFile(CueType.Strobe_Fast)
      expect(validateRb3NodeCueFile(file).valid).toBe(true)
      writeRb3('rb3.json', file)

      await loader.loadAll()

      const group = getCueRegistry('rb3').getGroup('loader-test-rb3')
      expect(group).toBeDefined()
      expect(group!.cues.get(CueType.Strobe_Fast)).toBeDefined()
      // The RB3 domain is isolated from the YARG listener's registry.
      expect(yargRegistry.getGroup('loader-test-rb3')).toBeUndefined()
    })

    it('exposes only CueType.RB3 for rb3 and hides it from the YARG picker', () => {
      expect(loader.getAvailableCueTypes('rb3')).toEqual([CueType.RB3])
      expect(loader.getAvailableCueTypes('yarg')).not.toContain(CueType.RB3)
    })

    it('renders strobes but no-ops the unauthored base cue (strobe resolves, RB3 is null)', async () => {
      writeRb3('rb3.json', rb3LightingFile(CueType.Strobe_Fast))
      await loader.loadAll()

      const rb3 = getCueRegistry('rb3')
      // The registered strobe resolves to a cue implementation...
      expect(rb3.getCueImplementation(CueType.Strobe_Fast, 'simulated')).not.toBeNull()
      // ...while the always-active base RB3 cue is unauthored and resolves to a clean no-op.
      expect(rb3.getCueImplementation(CueType.RB3, 'simulated')).toBeNull()
    })

    it('round-trips a saved RB3 file and scopes group-id conflicts to the rb3 domain', async () => {
      const file = rb3LightingFile(CueType.Strobe_Fast, 'rb3-shared')
      await expect(loader.saveFile('rb3', 'first.json', file)).resolves.toMatchObject({
        success: true,
      })

      const read = await loader.readFile(path.join('node-data', 'cues', 'rb3', 'first.json'))
      expect(read.mode).toBe('rb3')
      expect(read.group.id).toBe('rb3-shared')

      // Same group id in the rb3 domain on a different path conflicts...
      await expect(loader.saveFile('rb3', 'second.json', file)).rejects.toThrow(
        /already uses group id/,
      )
      // ...but a YARG file reusing the id is fine, since the domains are independent.
      const yargFile = yargMotionOnlyFile()
      yargFile.group.id = 'rb3-shared'
      await expect(loader.saveFile('yarg', 'yarg-shared.json', yargFile)).resolves.toMatchObject({
        success: true,
      })
    })
  })
})
