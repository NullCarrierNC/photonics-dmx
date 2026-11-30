import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'

let appData = ''
jest.mock('electron', () => ({
  app: {
    getPath: () => appData,
    isPackaged: false,
    getAppPath: () => path.resolve(__dirname, '../../..'),
  },
}))

import { ConfigurationManager } from '../../services/configuration/ConfigurationManager'
import type { ConfigCorruptInfo } from '../../services/configuration/configCorruptTypes'
import { DEFAULT_PREFERENCES } from '../../services/configuration/configurationDefaults'
import { ConfigStrobeType } from '../../photonics-dmx/types'
import type { DmxFixture, LightingConfiguration } from '../../photonics-dmx/types'
import { isPlainObject } from '../../shared/plainObject'
import { copyDefaultData } from '../utils/copyDefaultData'
import { NodeCueLoader } from '../../photonics-dmx/cues/node/loader/NodeCueLoader'
import { EffectLoader } from '../../photonics-dmx/cues/node/loader/EffectLoader'
import { CueRegistry } from '../../photonics-dmx/cues/registries/CueRegistry'
import { AudioCueRegistry } from '../../photonics-dmx/cues/registries/AudioCueRegistry'
import { noopRuntimeBroadcaster } from '../../photonics-dmx/runtime/broadcaster'
import { shippedLibraries } from '../../photonics-dmx/tests/helpers/shippedLibraries'
import type { CueDomain } from '../../services/configuration/cueDomainTypes'
import { reconcileEnabledGroups, type ReconciledCueGroups } from '../controllers/cueGroupReconcile'
import { alpha7PrefsErrors } from './helpers/previousReleasePrefs'

// The cases boot a release's files, some with the whole bundled library, from disk.
jest.setTimeout(20_000)

const HISTORICAL = path.join(__dirname, '../../photonics-dmx/tests/historical')

interface CorpusFile {
  /** Where the file is kept, relative to the historical folder. */
  file: string
  /** Where the build left it, relative to its app data folder. */
  to: string
  /** Seeded by that build's copyDefaultData, which marks the copy as bundled. */
  bundled?: boolean
  source: string
}

interface CorpusSet {
  id: string
  releases: string[]
  files: CorpusFile[]
}

const { sets } = JSON.parse(fs.readFileSync(path.join(HISTORICAL, 'manifest.json'), 'utf-8')) as {
  sets: CorpusSet[]
}

const isNodeData = (file: CorpusFile): boolean => file.to.startsWith('node-data/')

/** What loading a set reports and holds, keyed by set id. A set with no entry reports nothing. */
interface Expected {
  /**
   * Settings the load does not keep as the file stores them, by their path in {@link SETTINGS}.
   * Every other setting is the stored one, or its default where the file has none.
   */
  settings?: Record<string, unknown>
  /** The templates and rigs as loaded, one line per fixture, and each rig's layout. */
  fixtures?: LoadedFixtures
  /** Settings file repairs, as `<file>: <reason>: <message>`. */
  config?: string[]
  /** Migration notes from the cue files, as `<file>: <note>`. */
  cues?: string[]
  /** Migration notes from the effect files, as `<file>: <note>`. */
  effects?: string[]
  /** Notes from files the load read differently and left as they are, as `<file>: <note>`. */
  unsaved?: string[]
  /** Files that do not load at all, as the loader reports them. */
  refused?: string[]
  /** Seeded files this build does not ship, which startup sets aside. */
  retired?: string[]
}

/** The settings a user sets, by their path in prefs.json. */
const SETTINGS = [
  'dmxOutputConfig',
  'sacnConfig',
  'artNetConfig',
  'enttecProConfig',
  'openDmxConfig',
  'brightness',
  'clockRate',
  'globalDmxPublishingRateHz',
  'cueConsistencyWindow',
  'cueDomains.yarg.consistencyWindowMs',
  'stageKitPrefs.yargPriority',
  'rb3Prefs.processingMode',
  'cueDomains.yarg.enabledGroups',
  'cueDomains.yarg.selectionMode',
  'cueDomains.audio.enabledGroups',
  'cueDomains.yargMotion.enabledGroups',
  'cueDomains.yargMotion.probabilityPercent',
  'cueDomains.audioMotion.probabilityPercent',
  'cueDomains.rb3.cueDurationMin',
  'cueDomains.rb3.cueDurationMax',
  'cueDomains.rb3Motion.cueDurationMin',
  'cueDomains.rb3Motion.cueDurationMax',
] as const

const valueAt = (data: unknown, path: string): unknown =>
  path
    .split('.')
    .reduce<unknown>((value, key) => (isPlainObject(value) ? value[key] : undefined), data)

/** Where the prefs of builds before v4 stored a setting. */
const STORED_BEFORE_V4: Record<string, string> = {
  'cueDomains.yarg.enabledGroups': 'enabledCueGroups',
  'cueDomains.yarg.selectionMode': 'cueGroupSelectionMode',
  'cueDomains.audio.enabledGroups': 'enabledAudioCueGroups',
}

/** Where the prefs of builds before v14 stored a setting. */
const STORED_BEFORE_V14: Record<string, string> = {
  'cueDomains.yarg.consistencyWindowMs': 'cueConsistencyWindow',
}

/** The settings a prefs file holds, with a field it lacks at its default. */
function settingsOf(prefs: unknown): Record<string, unknown> {
  return Object.fromEntries(
    SETTINGS.map((path) => {
      const older = STORED_BEFORE_V4[path] ?? STORED_BEFORE_V14[path]
      const value = valueAt(prefs, path) ?? (older ? valueAt(prefs, older) : undefined)
      const fallback = valueAt(DEFAULT_PREFERENCES, path)
      if (isPlainObject(value) && isPlainObject(fallback)) return [path, { ...fallback, ...value }]
      return [path, value ?? fallback]
    }),
  )
}

/** A settings file's content, inside the version envelope when it has one. */
function storedData(file: CorpusFile): unknown {
  const stored: unknown = JSON.parse(fs.readFileSync(path.join(HISTORICAL, file.file), 'utf-8'))
  return isPlainObject(stored) && 'data' in stored ? stored.data : stored
}

/** Settings whose defaults changed in v5, which the load of an older prefs file puts at them. */
const v5Defaults = {
  'cueConsistencyWindow': 2500,
  'cueDomains.yarg.consistencyWindowMs': 2500,
  'stageKitPrefs.yargPriority': 'random',
  'cueDomains.yargMotion.probabilityPercent': 50,
  'cueDomains.audioMotion.probabilityPercent': 50,
}

/** The shipped brightness levels these builds stored, which the v11 upgrade loads at High 200. */
const v11Brightness = {
  brightness: { low: 40, medium: 100, high: 200, max: 255 },
}

/** The shipped Art-Net block these builds stored, which loads without its Sub Universe of 0. */
const artNetDefaults = {
  artNetConfig: { host: '', universe: 0, net: 0, subnet: 0, port: 6454, refreshRateHz: 40 },
}

const noKind = (file: string): string =>
  `${file}: Cues stored with no kind now read as lighting cues.`

const harmonyEasing = "yarg-alt1.json: Unknown easing 'sin-out' in 'Harmony' now reads sinInOut."

/** The note of an older file whose cues pass transparent through a variable, read as black. */
const transparentThrough = (file: string, cues: string): string =>
  `${file}: Transparent through a variable, a colour list or an effect parameter in ${cues} now reads black, as it did in older versions.`

const alt1Transparent = transparentThrough('yarg-alt1.json', "'Sweep', 'Searchlights'")
const audioStageKitTransparent = transparentThrough('audio-stagekit.json', "'Sweep'")

/** The notes of the effect libraries every build from v0.4.2 to v0.7.0-alpha.7 shipped. */
const effectsTransparent = [
  transparentThrough('yarg-core-effects.json', "'Sweep Colour'"),
  "yarg-stagekit-effects.json: Transparent above opacity 0 in 'Diagonal Sweep' now reads black at that opacity, as it did in older versions.",
  "audio-stagekit-effects.json: Transparent above opacity 0 in 'Diagonal Sweep (Audio)' now reads black at that opacity, as it did in older versions.",
  transparentThrough('audio-stagekit-effects.json', "'Sweep Colour (Audio)'"),
]

/** The notes of the RB3 libraries the v0.7.0-alpha.7 build shipped, which pass transparent on. */
const rb3Transparent = [
  transparentThrough('rb3-bloom.json', "'Bloom'"),
  transparentThrough('rb3-glow.json', "'Glow'"),
  transparentThrough('rb3-mirror-blended.json', "'Mirror Blended'"),
  transparentThrough('rb3-mirror.json', "'Mirror'"),
  transparentThrough('rb3-stagekit-reversed.json', "'Stage Kit Reversed'"),
  transparentThrough('rb3-stagekit-wash.json', "'Stage Kit Wash'"),
  transparentThrough('rb3-stagekit.json', "'StageKit'"),
]

/** The note of a cue file whose raisers the effects they raise read differently. */
const readByEffects = (file: string, ...notes: string[]): string =>
  `${file}: Reads raiser values by the effects as they are now and is left as it is on disk: ${notes.join(' ')}`

/** A Dischord raiser that passes a light array where its effect takes group names. */
const dischordGroups =
  "A light array passed where an effect takes group names reads as the names of its groups: 'Dischord' raiser 'y1-dischord-blue' lights reads 'front,back'."

/** Strobes that pass the blackout's layer. */
const strobeLayers =
  "Layer 255 passed to an effect in 'Strobe Slow', 'Strobe Medium', 'Strobe Fast', 'Strobe Fastest' reads 254, the top layer a cue draws on."

const stageKitReads = readByEffects('yarg-stagekit.json', strobeLayers)
const alt1Reads = readByEffects('yarg-alt1.json', dischordGroups, strobeLayers)
const rb3StageKitReads = readByEffects('rb3-stagekit.json', strobeLayers)

/**
 * A dedicated strobe row the layout editor gave the channels of an RGB template, which the rig
 * reads as its template's RGB light.
 */
const strobeRowRepair =
  "dmxRigs.json: repaired: rigs[0].config.strobeLights[0].fixture 'strobe' is now its template's 'rgb'"

const PAR = 'PAR: rgb masterDimmer=1 red=2 green=3 blue=4'
const STROBE = 'Strobe: strobe masterDimmer=1 strobeChannel=2'
const templatesToV055 = [
  PAR,
  'Spot: rgb/mh masterDimmer=1 red=2 green=3 blue=4 pan=6 tilt=7 +white=5',
  STROBE,
]
const templatesFromV062 = [
  PAR,
  'Spot: rgb/mh masterDimmer=1 red=2 green=3 blue=4 pan=5 tilt=6',
  STROBE,
  'PAR S: rgb masterDimmer=1 red=2 green=3 blue=4 strobeChannel=5',
]

/**
 * The layout editor of builds up to v0.4.2 gave each light its template's channels, whatever its
 * master. The rig places them from the master.
 */
const rigToV042 = [
  'front[0] rgb masterDimmer=1 red=2 green=3 blue=4',
  'front[1] rgb/mh masterDimmer=11 red=12 green=13 blue=14 pan=16 tilt=17 +white=15',
  'back[0] rgb masterDimmer=21 red=22 green=23 blue=24',
]
const lightsFromV062 = [
  'front[0] rgb masterDimmer=1 red=2 green=3 blue=4',
  'front[1] rgb/mh masterDimmer=11 red=12 green=13 blue=14 pan=15 tilt=16',
  'back[0] strobe masterDimmer=21 strobeChannel=22',
]

/** The strobe row of {@link strobeRowRepair}, with its RGB on the channels its master places. */
const strobeRowRig = 'strobe[0] rgb masterDimmer=31 red=32 green=33 blue=34'

/**
 * The PAR template with its master set to 0, and its rig light, which the template leaves unplaced
 * with every template channel at 0.
 */
const parWithNoMaster = {
  template: 'PAR: rgb masterDimmer=0 red=2 green=3 blue=4',
  rig: 'front[0] rgb masterDimmer=1 red=0 green=0 blue=0',
}

const NO_FIXTURES: LoadedFixtures = { templates: [], rigs: {}, rigLayouts: {} }

/** What the v0.7.0-alpha.7 build's own files load as. */
const fromV070: Expected = {
  // The v7 prefs upgrade moves every install onto RB3 cue mode, the v9 upgrade moves a window at
  // the old 10000 ms default onto the new one, and the v11 upgrade does the same for High.
  settings: {
    'rb3Prefs.processingMode': 'cue',
    'cueConsistencyWindow': 2500,
    'cueDomains.yarg.consistencyWindowMs': 2500,
    ...v11Brightness,
    ...artNetDefaults,
  },
  fixtures: {
    templates: templatesFromV062,
    rigs: { Stage: lightsFromV062 },
    rigLayouts: { Stage: 'front-back' },
  },
  cues: [harmonyEasing, alt1Transparent, audioStageKitTransparent, ...rb3Transparent],
  effects: effectsTransparent,
  unsaved: [alt1Reads, stageKitReads, rb3StageKitReads],
  retired: ['yarg-alt1.json'],
}

const EXPECTED: Record<string, Expected> = {
  'v0.0.22-alpha.1-fix': {
    fixtures: {
      templates: templatesToV055,
      rigs: { 'Default Rig': rigToV042 },
      rigLayouts: { 'Default Rig': 'two-rows' },
    },
  },
  'v0.0.33-Alpha2': {
    settings: { ...v5Defaults, ...v11Brightness },
    fixtures: {
      templates: templatesToV055,
      rigs: { 'Default Rig': [...rigToV042, strobeRowRig] },
      rigLayouts: { 'Default Rig': 'two-rows' },
    },
  },
  'v0.0.35-Alpha3': {
    settings: { ...v5Defaults, ...v11Brightness },
    fixtures: {
      templates: templatesToV055,
      rigs: { 'Default Rig': rigToV042 },
      rigLayouts: { 'Default Rig': 'two-rows' },
    },
  },
  'v0.4.2': {
    settings: { ...v5Defaults, ...v11Brightness },
    fixtures: {
      templates: templatesToV055,
      rigs: { Stage: [...rigToV042, strobeRowRig] },
      rigLayouts: { Stage: 'two-rows' },
    },
    config: [strobeRowRepair],
    cues: [
      noKind('yarg-alt1.json'),
      harmonyEasing,
      alt1Transparent,
      noKind('yarg-stagekit.json'),
      "yarg-stagekit.json: A wait count below one on a wait with no condition in 'Default', 'Stomp' is dropped.",
      transparentThrough('yarg-stagekit.json', "'Sweep'"),
      noKind('audio-70s-light-organs.json'),
      noKind('audio-disco.json'),
      noKind('audio-rock.json'),
      noKind('audio-stagekit.json'),
      audioStageKitTransparent,
    ],
    effects: effectsTransparent,
    unsaved: [readByEffects('yarg-alt1.json', strobeLayers), stageKitReads],
    retired: ['yarg-alt1.json'],
  },
  'v0.5.5-alpha.5': {
    settings: { ...v5Defaults, ...v11Brightness, ...artNetDefaults },
    fixtures: {
      templates: templatesToV055,
      rigs: {
        Stage: [
          'front[0] rgb masterDimmer=1 red=2 green=3 blue=4',
          'front[1] rgb/mh masterDimmer=11 red=12 green=13 blue=14 pan=16 tilt=17 +white=15',
          'back[0] strobe masterDimmer=21 strobeChannel=22',
        ],
      },
      rigLayouts: { Stage: 'front-back' },
    },
    cues: [
      harmonyEasing,
      alt1Transparent,
      transparentThrough('yarg-stagekit.json', "'Sweep'"),
      audioStageKitTransparent,
    ],
    effects: effectsTransparent,
    unsaved: [readByEffects('yarg-alt1.json', strobeLayers), stageKitReads],
    retired: ['audio-motion-fast.json', 'yarg-alt1.json', 'yarg-motion-fast.json'],
  },
  'v0.6.1-alpha.6': {
    cues: [harmonyEasing, alt1Transparent, audioStageKitTransparent],
    effects: effectsTransparent,
    unsaved: [alt1Reads, stageKitReads],
    // Seeded by these builds and shipped by none since, so startup retires it. Its action waits on
    // 'audio-trigger', which this build does not read as a wait condition.
    refused: [
      "tests.json: No audio cue in the group compiled. audio cue 'custom-audio-cue': Action 'action-fe655c4d-85a9-4321-ae5c-53a7f125c434' timing.waitForCondition 'audio-trigger' is not a known wait condition.",
    ],
    retired: ['audio-motion-fast.json', 'tests.json', 'yarg-alt1.json'],
  },
  'v0.6.2-alpha.6': {
    // The v9 prefs upgrade moves a window at the old 10000 ms default onto the new one, and the
    // v11 upgrade does the same for High.
    settings: {
      'cueConsistencyWindow': 2500,
      'cueDomains.yarg.consistencyWindowMs': 2500,
      ...v11Brightness,
      ...artNetDefaults,
    },
    fixtures: {
      templates: templatesFromV062,
      rigs: { Stage: [...lightsFromV062, `${strobeRowRig} strobeChannel=35`] },
      rigLayouts: { Stage: 'front-back' },
    },
    retired: ['audio-motion-fast.json', 'yarg-alt1.json'],
    config: [strobeRowRepair],
    cues: [harmonyEasing, alt1Transparent, audioStageKitTransparent],
    effects: effectsTransparent,
    unsaved: [alt1Reads, stageKitReads],
  },
  'v0.6.2-alpha.6-user': {
    cues: [harmonyEasing, alt1Transparent, audioStageKitTransparent],
    effects: effectsTransparent,
    unsaved: [alt1Reads, stageKitReads],
    retired: ['audio-motion-fast.json', 'yarg-alt1.json'],
  },
  'v0.7.0-alpha.7': fromV070,
  'v0.7.0-alpha.7-user': {
    settings: {
      'rb3Prefs.processingMode': 'cue',
      // The YARG lighting domain starts on the consistency window v0.7.0-alpha.7 applied.
      'cueDomains.yarg.consistencyWindowMs': 30000,
      // The RB3 lighting switch timer starts on the motion range v0.7.0-alpha.7 rotated groups on.
      'cueDomains.rb3.cueDurationMin': 30,
      'cueDomains.rb3.cueDurationMax': 90,
      // Sub Universe 3 is the address this file sends on, so it loads as Subnet 0, Universe 3.
      'artNetConfig': {
        host: expect.any(String),
        universe: 3,
        net: 0,
        subnet: 0,
        port: 6454,
        refreshRateHz: 25,
      },
    },
    fixtures: {
      templates: [parWithNoMaster.template, ...templatesFromV062.slice(1)],
      rigs: { Stage: [parWithNoMaster.rig, ...lightsFromV062.slice(1)] },
      rigLayouts: { Stage: 'front-back' },
    },
    cues: [
      "my-alt1.json: Unknown easing 'sin-out' in 'Harmony' now reads sinInOut.",
      transparentThrough('my-alt1.json', "'Sweep', 'Searchlights'"),
      harmonyEasing,
      alt1Transparent,
      audioStageKitTransparent,
      ...rb3Transparent,
    ],
    effects: effectsTransparent,
    unsaved: [
      readByEffects('my-alt1.json', dischordGroups, strobeLayers),
      alt1Reads,
      stageKitReads,
      rb3StageKitReads,
    ],
    retired: ['yarg-alt1.json'],
  },
  'v0.7.0-alpha.7-launched': fromV070,
  'v0.7.0-alpha.7-rigs-effects': {
    ...fromV070,
    fixtures: {
      templates: templatesFromV062,
      rigs: {
        'Stage': [...lightsFromV062, 'strobe[0] rgb masterDimmer=1 red=2 green=3 blue=4'],
        'Rig 2': [
          'front[0] rgb masterDimmer=1 red=2 green=3 blue=4',
          'front[1] rgb masterDimmer=11 red=12 green=13 blue=14',
          'strobe[0] strobe masterDimmer=21 strobeChannel=22',
        ],
      },
      rigLayouts: { 'Stage': 'front-back', 'Rig 2': 'front' },
    },
    effects: [
      "my-effects.json: Transparent through a variable, a colour list or an effect parameter in 'Sweep Colour' now reads black, as it did in older versions.",
      ...effectsTransparent,
    ],
  },
  'v0.7.0-alpha.7-authored': {
    ...fromV070,
    cues: [
      harmonyEasing,
      alt1Transparent,
      audioStageKitTransparent,
      transparentThrough('my-glow.json', "'Glow'"),
      ...rb3Transparent,
    ],
  },
  'f3f851db': {
    fixtures: {
      ...NO_FIXTURES,
      rigs: {
        Main: [1, 11, 21, 31, 41, 51].map(
          (master, i) =>
            `front[${i}] rgb masterDimmer=${master} red=${master + 1} green=${master + 2} blue=${master + 3}`,
        ),
      },
      rigLayouts: { Main: 'front' },
    },
    effects: [
      "my-effects.json: Variable names must use letters, digits and underscores: 'beat-count' is now 'beat_count'.",
      "my-effects.json: Transparent through a variable, a colour list or an effect parameter in 'Sweep Colour' now reads black, as it did in older versions.",
    ],
  },
}

interface LoadedFixtures {
  templates: string[]
  /** Keyed by rig name. */
  rigs: Record<string, string[]>
  /** Each rig's layout id, keyed by rig name. */
  rigLayouts: Record<string, string>
}

const CHANNEL_ORDER = ['masterDimmer', 'red', 'green', 'blue', 'pan', 'tilt', 'strobeChannel']

/** A fixture as `<type> <channel>=<n> ...`, then its added channels as `+<type>=<n>`. */
function describeFixture(fixture: DmxFixture): string {
  const channels = Object.entries(fixture.channels)
    .sort(([a], [b]) => CHANNEL_ORDER.indexOf(a) - CHANNEL_ORDER.indexOf(b))
    .map(([name, channel]) => `${name}=${channel}`)
  const extras = (fixture.extraChannels ?? []).map((extra) => `+${extra.type}=${extra.channel}`)
  return [fixture.fixture, ...channels, ...extras].join(' ')
}

const describeRows = (config: LightingConfiguration): string[] =>
  (['front', 'back', 'strobe'] as const).flatMap((row) =>
    config[`${row}Lights`].map((light, i) => `${row}[${i}] ${describeFixture(light)}`),
  )

function loadedFixtures(manager: ConfigurationManager): LoadedFixtures {
  return {
    templates: manager.getUserLights().map((t) => `${t.name}: ${describeFixture(t)}`),
    rigs: Object.fromEntries(
      manager.getDmxRigs().map((rig) => [rig.name, describeRows(rig.config)]),
    ),
    rigLayouts: Object.fromEntries(
      manager.getDmxRigs().map((rig) => [rig.name, rig.config.lightLayout.id]),
    ),
  }
}

/** Writes a set's files where the build that wrote them left them. */
function seed(dir: string, set: CorpusSet, include: (file: CorpusFile) => boolean): void {
  for (const file of set.files.filter(include)) {
    const dest = path.join(dir, file.to)
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    const text = fs.readFileSync(path.join(HISTORICAL, file.file), 'utf-8')
    if (file.bundled) {
      const data = JSON.parse(text) as Record<string, unknown>
      if (data.bundled !== true) data.bundled = true
      fs.writeFileSync(dest, JSON.stringify(data, null, 2))
    } else {
      fs.writeFileSync(dest, text)
    }
  }
}

/** Every file under `dir` that a load set aside as one it could not use. */
function setAside(dir: string): string[] {
  return fs
    .readdirSync(dir, { recursive: true, encoding: 'utf-8' })
    .filter((name) => name.includes('.corrupt-'))
}

/** The copies a launch kept in `dir` of the settings files it wrote back, by each file's name. */
function olderCopies(dir: string): { file: string; text: string }[] {
  return fs
    .readdirSync(dir)
    .filter((name) => /\.v\d+-.+\.json$/.test(name))
    .map((name) => ({
      file: name.replace(/\.v\d+-.+\.json$/, '.json'),
      text: fs.readFileSync(path.join(dir, name), 'utf-8'),
    }))
    .sort((a, b) => a.file.localeCompare(b.file))
}

/** The settings files `set` left whose bytes a launch changed, each with what it left. */
function rewritten(dir: string, set: CorpusSet): { file: string; text: string }[] {
  return set.files
    .filter((file) => !isNodeData(file))
    .map((file) => ({ file: file.to, text: corpusText(set, file.to) }))
    .filter(({ file, text }) => fs.readFileSync(path.join(dir, file), 'utf-8') !== text)
    .sort((a, b) => a.file.localeCompare(b.file))
}

/** The files under `dir` that startup retired, by the name they had. */
function retired(dir: string): string[] {
  return fs
    .readdirSync(dir, { recursive: true, encoding: 'utf-8' })
    .filter((name) => name.includes('.retired-'))
    .map((name) => path.basename(name).replace(/\.retired-.*$/, ''))
    .sort()
}

/** Every config manager the running test opened. */
let opened: ConfigurationManager[] = []

/** Opens the settings files in the app data, as a launch does. */
function launch(): ConfigurationManager {
  const manager = new ConfigurationManager()
  opened.push(manager)
  return manager
}

/** Waits for the saves every config manager the test opened has queued. */
async function settledWrites(): Promise<void> {
  await Promise.all(opened.map((manager) => manager.settled()))
}

const describeReport = (r: ConfigCorruptInfo): string => `${r.fileName}: ${r.reason}: ${r.message}`

interface LoadOutcome {
  /** Files that did not load, one entry each. */
  errors: string[]
  migrations: { cues: string[]; effects: string[] }
  unsaved: string[]
  /** Compile errors in files that loaded, keyed by file name. */
  fileErrors: Record<string, string[]>
  /** Each cue file that loaded, as `<file>: <group id>, <n> cues`. */
  cueFiles: string[]
  /** The group ids registered in each cue domain, in the order they registered. */
  groupIds: Record<CueDomain, string[]>
}

async function loadNodeFiles(baseDir: string): Promise<LoadOutcome> {
  AudioCueRegistry.getInstance().reset()
  const shipped = shippedLibraries()
  const effectLoader = new EffectLoader({ baseDir, shipped })
  const registries = {
    yarg: CueRegistry.create(),
    rb3: CueRegistry.create(),
    audio: AudioCueRegistry.getInstance(),
  }
  const loader = new NodeCueLoader({
    baseDir,
    shipped,
    registries,
    effectLoader,
    runtimeBroadcaster: noopRuntimeBroadcaster(),
  })
  try {
    const effects = await effectLoader.loadAll()
    const cues = await loader.loadAll()
    const errors = [...effects.errors, ...cues.errors]
    const refused = new Set(errors.map((error) => error.slice(0, error.indexOf(': '))))
    const fileErrors: Record<string, string[]> = {}
    const summaries = [
      ...Object.values(effectLoader.getSummary()).flat(),
      ...Object.values(loader.getSummary()).flat(),
    ]
    for (const summary of summaries) {
      const name = path.basename(summary.path)
      if (summary.errors && !refused.has(name)) fileErrors[name] = summary.errors
    }
    const cueFiles = Object.values(loader.getSummary())
      .flat()
      .map((s) => `${path.basename(s.path)}: ${s.groupId}, ${s.cueCount} cues`)
    return {
      errors,
      migrations: { cues: cues.migrations, effects: effects.migrations },
      unsaved: [...effects.unsaved, ...cues.unsaved],
      fileErrors,
      cueFiles: cueFiles.sort(),
      groupIds: {
        yarg: registries.yarg.getAllGroups(),
        yargMotion: registries.yarg.getRegisteredMotionGroupIds(),
        rb3: registries.rb3.getAllGroups(),
        rb3Motion: registries.rb3.getRegisteredMotionGroupIds(),
        audio: registries.audio.getAllGroups(),
        audioMotion: registries.audio.getRegisteredMotionGroupIds(),
      },
    }
  } finally {
    await loader.dispose()
    await effectLoader.dispose()
    AudioCueRegistry.getInstance().reset()
  }
}

/** The set's cue files as the build that wrote them stored them, with no cue from a refused one. */
const storedCueFiles = (set: CorpusSet, refused: string[]): string[] =>
  set.files
    .filter((file) => file.to.startsWith('node-data/cues/'))
    .map((file) => {
      const name = path.basename(file.to)
      const data = JSON.parse(fs.readFileSync(path.join(HISTORICAL, file.file), 'utf-8')) as {
        group: { id: string }
        cues: unknown[]
      }
      const loads = !refused.some((error) => error.startsWith(`${name}: `))
      return `${name}: ${data.group.id}, ${loads ? data.cues.length : 0} cues`
    })
    .sort()

/** Makes an empty app data folder for the mocked electron app, returning its Photonics folder. */
function freshAppData(): string {
  for (const level of ['log', 'info', 'warn', 'error'] as const) {
    jest.spyOn(console, level).mockImplementation(() => {})
  }
  appData = fs.mkdtempSync(path.join(os.tmpdir(), 'older-release-files-'))
  const baseDir = path.join(appData, 'Photonics.rocks')
  fs.mkdirSync(baseDir, { recursive: true })
  return baseDir
}

async function removeAppData(): Promise<void> {
  await settledWrites()
  opened = []
  fs.rmSync(appData, { recursive: true, force: true })
  jest.restoreAllMocks()
}

describe.each(sets.map((set) => [set.id, set] as const))('files the %s build wrote', (_id, set) => {
  const expected = EXPECTED[set.id] ?? {}
  let baseDir: string

  beforeEach(() => {
    baseDir = freshAppData()
  })

  afterEach(async () => {
    await removeAppData()
  })

  it('boots on its settings files, reporting the listed migrations and copying rewrites once', async () => {
    seed(baseDir, set, (file) => !isNodeData(file))

    const first = launch().drainConfigCorruptRecovery()
    await settledWrites()
    const afterFirst = fs.readdirSync(baseDir).sort()
    const copies = olderCopies(baseDir)
    const changed = rewritten(baseDir, set)
    const second = launch().drainConfigCorruptRecovery()
    await settledWrites()

    expect(first.map(describeReport)).toEqual(expected.config ?? [])
    expect(second.map(describeReport)).toEqual([])
    expect(setAside(baseDir)).toEqual([])
    expect(copies).toEqual(changed)
    expect(fs.readdirSync(baseDir).sort()).toEqual(afterFirst)
  })

  it('leaves the YARG lighting domain its own consistency window in prefs.json, and RB3 none', async () => {
    seed(baseDir, set, (file) => !isNodeData(file))

    const manager = launch()
    await settledWrites()

    const stored: unknown = JSON.parse(fs.readFileSync(path.join(baseDir, 'prefs.json'), 'utf-8'))
    const data = isPlainObject(stored) ? stored.data : undefined
    const loaded = manager.getAllPreferences().cueDomains.yarg.consistencyWindowMs
    expect(typeof loaded).toBe('number')
    expect(valueAt(data, 'cueDomains.yarg.consistencyWindowMs')).toBe(loaded)
    expect(manager.getAllPreferences().cueDomains.rb3.consistencyWindowMs).toBeUndefined()
    expect(valueAt(data, 'cueDomains.rb3.consistencyWindowMs')).toBeUndefined()
  })

  it('leaves a prefs.json the v0.7.0-alpha.7 build loads', async () => {
    seed(baseDir, set, (file) => !isNodeData(file))

    launch()
    await settledWrites()

    const stored: unknown = JSON.parse(fs.readFileSync(path.join(baseDir, 'prefs.json'), 'utf-8'))
    expect(isPlainObject(stored) && alpha7PrefsErrors(stored.data)).toEqual([])
  })

  it('leaves the lightsLayout.json it left as it was, and writes none where it left none', async () => {
    seed(baseDir, set, (file) => !isNodeData(file))
    const layout = set.files.find((file) => file.to === 'lightsLayout.json')

    launch()
    await settledWrites()
    launch()
    await settledWrites()

    const layoutPath = path.join(baseDir, 'lightsLayout.json')
    if (layout) {
      expect(fs.readFileSync(layoutPath, 'utf-8')).toBe(corpusText(set, 'lightsLayout.json'))
    } else {
      expect(fs.existsSync(layoutPath)).toBe(false)
    }
  })

  it('loads the settings and fixtures its files hold, and the same again once saved', async () => {
    seed(baseDir, set, (file) => !isNodeData(file))
    const prefsFile = set.files.find((file) => file.to === 'prefs.json')

    const manager = launch()
    await settledWrites()
    const reloaded = launch()

    const settings = {
      ...settingsOf(prefsFile ? storedData(prefsFile) : {}),
      ...expected.settings,
    }
    expect(settingsOf(manager.getAllPreferences())).toEqual(settings)
    expect(loadedFixtures(manager)).toEqual(expected.fixtures ?? NO_FIXTURES)
    expect(settingsOf(reloaded.getAllPreferences())).toEqual(settings)
    expect(loadedFixtures(reloaded)).toEqual(expected.fixtures ?? NO_FIXTURES)
  })

  it('loads every cue and effect file it left, with every cue compiling', async () => {
    seed(baseDir, set, isNodeData)

    const outcome = await loadNodeFiles(baseDir)

    expect(outcome.errors).toEqual(expected.refused ?? [])
    expect(outcome.fileErrors).toEqual({})
    expect(outcome.cueFiles).toEqual(storedCueFiles(set, expected.refused ?? []))
    expect(outcome.migrations.cues).toEqual(expected.cues ?? [])
    expect(outcome.migrations.effects).toEqual(expected.effects ?? [])
    expect(outcome.unsaved).toEqual(expected.unsaved ?? [])
    expect(setAside(baseDir)).toEqual([])
  })

  it('starts up on its app data with this build seeding its defaults over it', async () => {
    seed(baseDir, set, () => true)

    launch().drainConfigCorruptRecovery()
    await copyDefaultData('', baseDir)
    const outcome = await loadNodeFiles(baseDir)

    expect(outcome.errors).toEqual([])
    expect(outcome.fileErrors).toEqual({})
    expect(setAside(baseDir)).toEqual([])
    expect(retired(baseDir)).toEqual(expected.retired ?? [])
  })
})

function corpusSet(id: string): CorpusSet {
  const set = sets.find((candidate) => candidate.id === id)
  if (!set) throw new Error(`No corpus set ${id}`)
  return set
}

/** The bytes the corpus holds for the file `set` left at `to`. */
function corpusText(set: CorpusSet, to: string): string {
  const file = set.files.find((candidate) => candidate.to === to)
  if (!file) throw new Error(`${set.id} leaves nothing at ${to}`)
  return fs.readFileSync(path.join(HISTORICAL, file.file), 'utf-8')
}

/** The copies startup kept beside `file`, named without the time they were kept. */
function keptBeside(file: string): { name: string; text: string }[] {
  const dir = path.dirname(file)
  return fs
    .readdirSync(dir)
    .filter((name) => name.startsWith(`${path.basename(file)}.`))
    .map((name) => ({
      name: name.replace(/-\d{4}-\d\d-\d\dT[\d-]+Z$/, ''),
      text: fs.readFileSync(path.join(dir, name), 'utf-8'),
    }))
}

describe('the files a user saved through the v0.7.0-alpha.7 build', () => {
  const set = corpusSet('v0.7.0-alpha.7-user')
  let baseDir: string

  beforeEach(() => {
    baseDir = freshAppData()
  })

  afterEach(async () => {
    await removeAppData()
  })

  it('retires an edited shipped library this build does not ship, keeping the edit', async () => {
    seed(baseDir, set, () => true)
    const alt1 = 'node-data/cues/yarg/yarg-alt1.json'

    launch().drainConfigCorruptRecovery()
    await copyDefaultData('', baseDir)
    const outcome = await loadNodeFiles(baseDir)

    expect(fs.existsSync(path.join(baseDir, alt1))).toBe(false)
    expect(keptBeside(path.join(baseDir, alt1))).toEqual([
      { name: 'yarg-alt1.json.retired', text: corpusText(set, alt1) },
    ])
    expect(outcome.cueFiles.filter((line) => line.startsWith('yarg-alt1.json'))).toEqual([])
  })

  it("keeps the imported library as the user's, under its own group id", async () => {
    seed(baseDir, set, () => true)
    const myAlt1 = 'node-data/cues/yarg/my-alt1.json'

    launch().drainConfigCorruptRecovery()
    await copyDefaultData('', baseDir)
    const outcome = await loadNodeFiles(baseDir)

    const onDisk: unknown = JSON.parse(fs.readFileSync(path.join(baseDir, myAlt1), 'utf-8'))
    expect(onDisk).not.toHaveProperty('bundled')
    expect(outcome.cueFiles).toContain('my-alt1.json: my-alt1, 24 cues')
  })

  it('leaves the rig light of a template whose master is 0 unplaced, with each template channel at 0', () => {
    seed(baseDir, set, (file) => !isNodeData(file))

    const par = launch().getDmxRigs()[0].config.frontLights[0]

    expect(par.channels).toEqual({ masterDimmer: 1, red: 0, green: 0, blue: 0 })
    expect(par.unplaced).toBe(true)
  })
})

describe('the rigs and effects a user saved through the v0.7.0-alpha.7 build', () => {
  const set = corpusSet('v0.7.0-alpha.7-rigs-effects')
  let baseDir: string

  beforeEach(() => {
    baseDir = freshAppData()
  })

  afterEach(async () => {
    await removeAppData()
  })

  const rigNamed = (name: string) => {
    const rig = launch()
      .getDmxRigs()
      .find((candidate) => candidate.name === name)
    if (!rig) throw new Error(`No rig ${name}`)
    return rig
  }

  it("keeps the PAR marked Use as strobe on its rig and on that rig's strobe row", () => {
    seed(baseDir, set, (file) => !isNodeData(file))

    const { active, config } = rigNamed('Stage')

    expect(active).toBe(false)
    expect(config.strobeType).toBe(ConfigStrobeType.AllCapable)
    expect(config.frontLights[0]).toMatchObject({ name: 'PAR', isStrobeEnabled: true })
    expect(config.strobeLights).toEqual([config.frontLights[0]])
  })

  it('keeps the new rig active with its Dedicated strobe light', () => {
    seed(baseDir, set, (file) => !isNodeData(file))

    const { active, config } = rigNamed('Rig 2')

    expect(active).toBe(true)
    expect(config.strobeType).toBe(ConfigStrobeType.Dedicated)
    expect(config.strobeLights).toEqual([
      expect.objectContaining({ name: 'Strobe', group: 'strobe', isStrobeEnabled: true }),
    ])
  })

  it("replaces the edited shipped effect library with this build's, keeping the edit beside it", async () => {
    seed(baseDir, set, () => true)
    const core = 'node-data/effects/yarg/yarg-core-effects.json'

    launch().drainConfigCorruptRecovery()
    await copyDefaultData('', baseDir)

    const shipped = JSON.parse(
      fs.readFileSync(path.join(__dirname, '../../../resources/defaults', core), 'utf-8'),
    )
    const onDisk: unknown = JSON.parse(fs.readFileSync(path.join(baseDir, core), 'utf-8'))
    expect(onDisk).toEqual({ ...shipped, bundled: true })
    expect(keptBeside(path.join(baseDir, core))).toEqual([
      { name: 'yarg-core-effects.json.v7', text: corpusText(set, core) },
    ])
  })

  it("keeps the imported effect library as the user's, under its own group id", async () => {
    seed(baseDir, set, () => true)
    const mine = 'node-data/effects/yarg/my-effects.json'

    launch().drainConfigCorruptRecovery()
    await copyDefaultData('', baseDir)
    const effectLoader = new EffectLoader({ baseDir, shipped: shippedLibraries() })
    try {
      await effectLoader.loadAll()
      const summary = effectLoader.getSummary().yarg.find((s) => s.path.endsWith('my-effects.json'))

      expect(summary).toMatchObject({ groupId: 'my-effects', errors: undefined })
      expect(JSON.parse(fs.readFileSync(path.join(baseDir, mine), 'utf-8'))).not.toHaveProperty(
        'bundled',
      )
    } finally {
      await effectLoader.dispose()
    }
  })
})

/**
 * Each domain's groups as this build's startup reconciles them over the files `set` left, with
 * the ids the launch loaded.
 */
async function reconciledOnUpgrade(
  baseDir: string,
  set: CorpusSet,
): Promise<{
  groups: Record<CueDomain, ReconciledCueGroups>
  loaded: Record<CueDomain, string[]>
}> {
  seed(baseDir, set, () => true)
  const domains = launch().getPreference('cueDomains')
  await copyDefaultData('', baseDir)
  const { groupIds } = await loadNodeFiles(baseDir)
  const reconcile = (domain: CueDomain) =>
    reconcileEnabledGroups(
      domains[domain].enabledGroups,
      domains[domain].knownGroups,
      groupIds[domain],
    )
  return {
    groups: {
      yarg: reconcile('yarg'),
      yargMotion: reconcile('yargMotion'),
      rb3: reconcile('rb3'),
      rb3Motion: reconcile('rb3Motion'),
      audio: reconcile('audio'),
      audioMotion: reconcile('audioMotion'),
    },
    loaded: groupIds,
  }
}

describe('the libraries a user made through the v0.7.0-alpha.7 build', () => {
  const set = corpusSet('v0.7.0-alpha.7-authored')
  let baseDir: string

  beforeEach(() => {
    baseDir = freshAppData()
  })

  afterEach(async () => {
    await removeAppData()
  })

  it('plays each library the user made or imported', async () => {
    const { groups } = await reconciledOnUpgrade(baseDir, set)

    expect(groups.yarg.active).toContain('my-yarg')
    expect(groups.rb3.active).toEqual(expect.arrayContaining(['my-rb3', 'my-glow']))
    expect(groups.audio.active).toEqual(expect.arrayContaining(['my-audio', 'my-disco']))
  })

  it("keeps each library the user made as the user's, with this build's seeding over it", async () => {
    seed(baseDir, set, () => true)

    launch().drainConfigCorruptRecovery()
    await copyDefaultData('', baseDir)

    for (const to of [
      'node-data/cues/yarg/my-yarg.json',
      'node-data/cues/rb3/my-rb3.json',
      'node-data/cues/audio/my-audio.json',
      'node-data/cues/rb3/my-glow.json',
      'node-data/cues/audio/my-disco.json',
    ]) {
      expect(fs.readFileSync(path.join(baseDir, to), 'utf-8')).toBe(corpusText(set, to))
    }
  })

  it("replaces the edited shipped motion library with this build's, keeping the edit beside it", async () => {
    seed(baseDir, set, () => true)
    const motion = 'node-data/cues/audio/audio-motion-default.json'

    launch().drainConfigCorruptRecovery()
    await copyDefaultData('', baseDir)

    const shipped = JSON.parse(
      fs.readFileSync(path.join(__dirname, '../../../resources/defaults', motion), 'utf-8'),
    )
    const onDisk: unknown = JSON.parse(fs.readFileSync(path.join(baseDir, motion), 'utf-8'))
    expect(onDisk).toEqual({ ...shipped, bundled: true })
    expect(keptBeside(path.join(baseDir, motion))).toEqual([
      { name: 'audio-motion-default.json.v2', text: corpusText(set, motion) },
    ])
  })
})

describe('the cue groups a v0.7.0-alpha.7 install held after a launch', () => {
  const set = corpusSet('v0.7.0-alpha.7-launched')
  let baseDir: string

  beforeEach(() => {
    baseDir = freshAppData()
  })

  afterEach(async () => {
    await removeAppData()
  })

  it('keeps each group the user turned off out of the groups it plays', async () => {
    const { groups, loaded } = await reconciledOnUpgrade(baseDir, set)

    expect([...groups.yarg.active].sort()).toEqual(
      loaded.yarg.filter((id) => id !== 'yarg-fade').sort(),
    )
    expect(groups.yarg.enabled).not.toContain('yarg-fade')
    expect(groups.rb3.active).not.toContain('rb3-trail')
    expect(groups.rb3.enabled).not.toContain('rb3-trail')
  })

  it('plays every other group the install knew that this build ships', async () => {
    const { groups } = await reconciledOnUpgrade(baseDir, set)

    expect(groups.rb3.active).toEqual([
      'rb3-bloom',
      'rb3-glow',
      'rb3-mirror-blended',
      'rb3-mirror',
      'rb3-motion-default',
      'rb3-stagekit-reversed',
      'rb3-stagekit-wash',
      'rb3-stagekit',
    ])
    expect(groups.audio.active).toEqual([
      'audio-70s-light-organs',
      'audio-disco',
      'audio-motion-default',
      'audio-rock',
      'audio-stagekit',
    ])
    expect(groups.yargMotion.active).toEqual(['yarg-motion-default'])
    expect(groups.rb3Motion.active).toEqual(['rb3-motion-default'])
    expect(groups.audioMotion.active).toEqual(['audio-motion-default'])
  })
})

describe('the files a user saved through the v0.6.2-alpha.6 build', () => {
  const set = corpusSet('v0.6.2-alpha.6-user')
  let baseDir: string

  beforeEach(() => {
    baseDir = freshAppData()
  })

  afterEach(async () => {
    await removeAppData()
  })

  it('retires the edited Fast motion library this build does not ship, keeping the edit', async () => {
    seed(baseDir, set, () => true)
    const fast = 'node-data/cues/audio/audio-motion-fast.json'

    await copyDefaultData('', baseDir)

    expect(fs.existsSync(path.join(baseDir, fast))).toBe(false)
    expect(keptBeside(path.join(baseDir, fast))).toEqual([
      { name: 'audio-motion-fast.json.retired', text: corpusText(set, fast) },
    ])
  })
})

describe('the values a user saved, as this build reads them', () => {
  let baseDir: string

  beforeEach(() => {
    baseDir = freshAppData()
  })

  afterEach(async () => {
    await removeAppData()
  })

  /** Each cue's first action, by cue name, in the file `set` left at `to`, as the loader reads it. */
  async function firstActions(setId: string, to: string): Promise<Record<string, unknown>> {
    seed(baseDir, corpusSet(setId), isNodeData)
    const shipped = shippedLibraries()
    const effectLoader = new EffectLoader({ baseDir, shipped })
    const loader = new NodeCueLoader({
      baseDir,
      shipped,
      registries: {
        yarg: CueRegistry.create(),
        rb3: CueRegistry.create(),
        audio: AudioCueRegistry.getInstance(),
      },
      effectLoader,
      runtimeBroadcaster: noopRuntimeBroadcaster(),
    })
    try {
      const file = await loader.readFile(path.join(baseDir, to))
      return Object.fromEntries(file.cues.map((cue) => [cue.name, cue.nodes.actions[0]]))
    } finally {
      await loader.dispose()
      await effectLoader.dispose()
      AudioCueRegistry.getInstance().reset()
    }
  }

  const literal = (value: unknown) => ({ source: 'literal', value })

  it('reads the motion sizes saved in the v0.6.2-alpha.6 editor', async () => {
    const actions = await firstActions(
      'v0.6.2-alpha.6-user',
      'node-data/cues/audio/audio-motion-fast.json',
    )

    expect(actions.Pendulum).toMatchObject({ motionPattern: { size: literal(40) } })
    expect(actions['Figure-8']).toMatchObject({ motionPattern: { size: literal(35) } })
  })

  it('reads the colours and fade saved in the v0.7.0-alpha.7 editor', async () => {
    const actions = await firstActions('v0.7.0-alpha.7-user', 'node-data/cues/yarg/yarg-alt1.json')

    expect(actions.Score).toMatchObject({
      color: { name: literal('orange'), brightness: literal('high') },
    })
    expect(actions.Menu).toMatchObject({
      color: { name: literal('purple') },
      timing: { duration: literal(500) },
    })
  })

  it('reads the motion angle saved in the v0.7.0-alpha.7 editor', async () => {
    const actions = await firstActions(
      'v0.7.0-alpha.7-authored',
      'node-data/cues/audio/audio-motion-default.json',
    )

    expect(actions['Vogue (Slow)']).toMatchObject({ position: { angle: literal(25) } })
  })

  it('reads the imported library with the values the release shipped', async () => {
    const actions = await firstActions('v0.7.0-alpha.7-user', 'node-data/cues/yarg/my-alt1.json')

    expect(actions.Score).toMatchObject({
      color: { name: literal('blue'), brightness: literal('medium') },
    })
    expect(actions.Menu).toMatchObject({
      color: { name: literal('blue') },
      timing: { duration: literal(200) },
    })
  })
})
