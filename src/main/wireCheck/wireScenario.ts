import { CURRENT_RIGS_SCHEMA_VERSION } from '../../photonics-dmx/helpers/lightingConfigMigration'
import type { PlayStep } from '../../photonics-dmx/sim/wire/playStep'
import { isStarPowerPlayers } from '../../photonics-dmx/sim/starPowerFrame'
import { isPlainObject } from '../../shared/plainObject'

/** Saves new fixture templates, as Light Templates does, and restarts the rig on the result. */
interface SaveTemplatesStep {
  type: 'saveTemplates'
  templates: unknown[]
  mark?: string
}

/** The Global Output sidebar: the master dimmer level, the blackout latch and the strobe gate. */
interface MasterStep {
  type: 'master'
  dimmerPercent?: number
  blackout?: boolean
  /** Off is the sidebar's Strobes Disabled. */
  strobeOutputEnabled?: boolean
  mark?: string
}

type ScenarioStep = PlayStep | SaveTemplatesStep | MasterStep

/** A fixture template for {@link RigSpec}. Channels are the template's own numbers. */
interface TemplateSpec {
  id: string
  fixture: string
  channels: Record<string, number>
  label?: string
  config?: Record<string, unknown>
  strobeValues?: Record<string, number>
}

/** A light of {@link RigSpec}, placed at a DMX start address. */
interface LightSpec {
  id: string
  template: string
  /** A `strobe` light sits in the strobe row only, as a dedicated strobe. */
  group: 'front' | 'back' | 'strobe'
  address: number
  /** "Use as strobe" in Light Layout. */
  strobe?: boolean
}

/** A rig described by its templates and where each light sits, as Light Layout places them. */
export interface RigSpec {
  templates: TemplateSpec[]
  lights: LightSpec[]
  strobeType?: 'None' | 'Dedicated' | 'AllCapable'
}

/** States one universe should show, held against the recording by dmx-log's checker. */
interface WireExpectation {
  states: unknown[]
  universe?: number
}

/**
 * A rig, an input script and what the wire should show. `files` or `rig` gives the config the
 * app loads, and each `expect` block is held against its universe of the recording.
 */
export interface WireScenario {
  name: string
  description?: string
  /** Config files written to the app-data folder, by name (`lights.json`, `dmxRigs.json`, ...). */
  files?: Record<string, unknown>
  rig?: RigSpec
  yargLibrary?: string
  audioLibrary?: string
  /** Audio frames go through the audio processor's energy trigger, which rolls their strobe. */
  audioTrigger?: boolean
  rb3Library?: string
  /** RB3 cue mode (the default) or direct mode, which maps StageKit LEDs with no cues. */
  rb3Mode?: 'cue' | 'direct'
  /** A manual motion cue from the motion library of the input the steps drive. */
  motion?: { groupId: string; cueId: string }
  /** Cue library files laid over a copy of the bundled node data, by path under `node-data`. */
  cueFiles?: Record<string, unknown>
  /** As `cueFiles`, each copied from a file named by its path from the repository root. */
  cueFilePaths?: Record<string, string>
  outputRateHz?: number
  /** Lag compensation, the milliseconds wire output is held. The default is 0. */
  lagCompensationMs?: number
  /** The universe the recording is stamped with. The default is 1. */
  universe?: number
  /**
   * The wire senders switched on, each with the universe its sends are stamped with. The default
   * is sACN alone on `universe`. Input steps need a single active rig, console steps take any.
   */
  senders?: { sacn?: number; artnet?: number }
  /** A wire sender's own output rate in Hz, which holds back what the publisher sends it. */
  senderRatesHz?: { sacn?: number; artnet?: number }
  /** Seeds Math.random for the run. The default is the scenario name. */
  seed?: string
  steps: ScenarioStep[]
  /** Channels to watch, as dmx-log's `--channels` takes them. The default is all 512. */
  channels?: string
  /** Where 0 ms sits: `first-change`, `first-packet` or `mark:<name>`. */
  t0?: string
  expect?: WireExpectation | WireExpectation[]
  timeTolMs?: number
  valueTol?: number
  /** For `wire:check --transport`: the packet rate dmx-log must hear, and its time tolerance. */
  wire?: { rateHz?: { min?: number; max?: number }; timeTolMs?: number }
}

/** Every key of {@link WireScenario}, so a misspelt one is refused rather than ignored. */
const SCENARIO_KEYS = new Set(
  Object.keys({
    name: true,
    description: true,
    files: true,
    rig: true,
    yargLibrary: true,
    audioLibrary: true,
    audioTrigger: true,
    rb3Library: true,
    rb3Mode: true,
    motion: true,
    cueFiles: true,
    cueFilePaths: true,
    outputRateHz: true,
    lagCompensationMs: true,
    universe: true,
    senders: true,
    senderRatesHz: true,
    seed: true,
    steps: true,
    channels: true,
    t0: true,
    expect: true,
    timeTolMs: true,
    valueTol: true,
    wire: true,
  } satisfies Record<keyof WireScenario, true>),
)

const STEP_TYPES = new Set(['yarg', 'audio', 'rb3', 'idle', 'console', 'saveTemplates', 'master'])
/** Steps that act at once, taking no time of their own. */
const INSTANT_STEPS = new Set(['saveTemplates', 'master'])

/**
 * The problems that stop `raw` from being run as a scenario, or none. A key the scenario does not
 * take is one. The expectation blocks are checked when the recording is held to them.
 */
export function scenarioProblems(raw: unknown): string[] {
  if (!isPlainObject(raw)) {
    return ['a scenario must be an object']
  }
  const problems = Object.keys(raw)
    .filter((key) => !SCENARIO_KEYS.has(key))
    .map((key) => `unknown key '${key}'`)
  if (typeof raw.name !== 'string' || raw.name === '') {
    problems.push('name must be a non-empty string')
  }
  if ((raw.files === undefined) === (raw.rig === undefined)) {
    problems.push('give exactly one of files and rig')
  }
  if (raw.cueFilePaths !== undefined && !validCueFilePaths(raw.cueFilePaths)) {
    problems.push('cueFilePaths must map each node-data path to a non-empty file path')
  }
  if (raw.senders !== undefined && !validSenders(raw.senders)) {
    problems.push('senders must give sacn or artnet a universe from 0 to 63999')
  }
  if (raw.senderRatesHz !== undefined && !validSenderRates(raw.senderRatesHz)) {
    problems.push('senderRatesHz must give sacn or artnet a rate above 0')
  }
  if (!Array.isArray(raw.steps) || raw.steps.length === 0) {
    problems.push('steps must be a non-empty list')
  } else {
    raw.steps.forEach((step: unknown, index) => {
      if (!isPlainObject(step) || typeof step.type !== 'string' || !STEP_TYPES.has(step.type)) {
        problems.push(`steps[${index}].type must be one of ${[...STEP_TYPES].join(', ')}`)
      } else if (!INSTANT_STEPS.has(step.type) && !(Number(step.durationMs) > 0)) {
        problems.push(`steps[${index}].durationMs must be above 0`)
      } else if (raw.audioTrigger === true && step.type === 'audio' && step.strobe !== undefined) {
        problems.push(`steps[${index}] carries a strobe, which the energy trigger rolls`)
      } else if (
        step.type === 'console' &&
        (typeof step.rig !== 'string' || !isPlainObject(step.buffer))
      ) {
        problems.push(`steps[${index}] must name a rig and give a buffer`)
      } else if (
        step.type === 'yarg' &&
        step.starPower !== undefined &&
        !isStarPowerPlayers(step.starPower)
      ) {
        problems.push(`steps[${index}].starPower must be one to four booleans, one per player`)
      }
    })
  }
  return problems
}

function validCueFilePaths(paths: unknown): boolean {
  return (
    isPlainObject(paths) &&
    Object.values(paths).every((source) => typeof source === 'string' && source !== '')
  )
}

function validSenders(senders: unknown): boolean {
  if (!isPlainObject(senders) || Object.keys(senders).length === 0) {
    return false
  }
  return Object.entries(senders).every(
    ([id, universe]) =>
      (id === 'sacn' || id === 'artnet') &&
      Number.isInteger(universe) &&
      Number(universe) >= 0 &&
      Number(universe) <= 63999,
  )
}

function validSenderRates(rates: unknown): boolean {
  return (
    isPlainObject(rates) &&
    Object.entries(rates).every(
      ([id, hz]) => (id === 'sacn' || id === 'artnet') && Number.isFinite(hz) && Number(hz) > 0,
    )
  )
}

const LAYOUTS = {
  'front': { id: 'front', label: 'Front only' },
  'front-back': { id: 'front-back', label: 'Front and back' },
}

/**
 * The `lights.json` and `dmxRigs.json` bodies for a {@link RigSpec}. Each light's channels sit at
 * its address plus the template channel's offset from the template's master, and a template
 * channel at 0 stays 0. The app re-derives these on load from the master address.
 */
export function rigFiles(spec: RigSpec): Record<string, unknown> {
  const templates = new Map(spec.templates.map((t) => [t.id, t]))
  const placed = spec.lights.map((light, index) => {
    const template = templates.get(light.template)
    if (!template) {
      throw new Error(`Light ${light.id} names template '${light.template}', which is not listed`)
    }
    const master = template.channels.masterDimmer ?? 0
    const channels: Record<string, number> = {}
    for (const [name, channel] of Object.entries(template.channels)) {
      channels[name] = channel === 0 ? 0 : light.address + channel - master
    }
    channels.masterDimmer = light.address
    return {
      id: light.id,
      fixtureId: template.id,
      position: index + 1,
      fixture: template.fixture,
      label: template.label ?? template.id,
      name: template.label ?? template.id,
      isStrobeEnabled: light.strobe === true || light.group === 'strobe',
      group: light.group,
      universe: 1,
      mount: 'floor',
      channels,
      ...(template.config ? { config: template.config } : {}),
    }
  })
  const front = placed.filter((light) => light.group === 'front')
  const back = placed.filter((light) => light.group === 'back')
  return {
    'prefs.json': {},
    'lights.json': {
      lights: spec.templates.map((template, index) => ({
        id: template.id,
        position: index,
        fixture: template.fixture,
        label: template.label ?? template.id,
        name: template.label ?? template.id,
        isStrobeEnabled: false,
        channels: template.channels,
        ...(template.config ? { config: template.config } : {}),
        ...(template.strobeValues ? { strobeValues: template.strobeValues } : {}),
      })),
    },
    'dmxRigs.json': {
      schemaVersion: CURRENT_RIGS_SCHEMA_VERSION,
      rigs: [
        {
          id: 'rig-1',
          name: 'Rig 1',
          active: true,
          config: {
            numLights: placed.length,
            lightLayout: back.length > 0 ? LAYOUTS['front-back'] : LAYOUTS.front,
            strobeType: spec.strobeType ?? 'None',
            frontLights: front,
            backLights: back,
            strobeLights: placed.filter((light) => light.isStrobeEnabled),
          },
        },
      ],
    },
  }
}
