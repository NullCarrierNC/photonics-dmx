import * as fs from 'fs'
import * as path from 'path'
import { ConfigurationManager } from '../../services/configuration/ConfigurationManager'
import {
  loadDmxFixture,
  parseFixtureList,
  type FixtureFault,
} from '../../photonics-dmx/helpers/fixtureParsing'
import { NodeCueLoader } from '../../photonics-dmx/cues/node/loader/NodeCueLoader'
import { EffectLoader } from '../../photonics-dmx/cues/node/loader/EffectLoader'
import { ShippedNodeFiles } from '../../photonics-dmx/cues/node/loader/shippedNodeFiles'
import { AudioCueRegistry } from '../../photonics-dmx/cues/registries/AudioCueRegistry'
import { getCueRegistry } from '../../photonics-dmx/cues/registries/cueRegistries'
import { noopRuntimeBroadcaster } from '../../photonics-dmx/runtime/broadcaster'
import { VirtualTime } from '../../photonics-dmx/sim/VirtualTime'
import { RealTimeClock, type WireClock } from '../../photonics-dmx/sim/wire/RealTimeClock'
import { WireRun, type WireSend } from '../../photonics-dmx/sim/wire/WireRun'
import { playStep } from '../../photonics-dmx/sim/wire/playStep'
import type { DmxLight, WireSenderId } from '../../photonics-dmx/types'
import { MasterOutputState } from '../../photonics-dmx/controllers/MasterOutputState'
import { rigFiles, scenarioProblems, type WireScenario } from './wireScenario'

const REPO_ROOT = path.resolve(__dirname, '../../..')
const BUNDLED = path.join(REPO_ROOT, 'resources/defaults')

/** Steps that drive cue input, which reaches the first rig's chain only. */
const INPUT_STEPS = new Set(['yarg', 'audio', 'rb3'])

/**
 * How far the virtual clock runs before a scenario starts. The app's monotonic clock is never near
 * 0 while a song plays, and cooldowns measured from a last trigger of 0 would hold back the first.
 */
const VIRTUAL_START_MS = 10_000

/** One send as recorded, stamped with the universe of the sender it went to. */
type RecordedSend = WireSend & { universe: number }

/** What a scenario sent to the wire, on the virtual clock from 0 ms. */
interface WireRecording {
  name: string
  universe: number
  sends: RecordedSend[]
  /** The time each step's mark started, by mark name. */
  marks: Record<string, number>
  endMs: number
  /** The rig lights as the app loaded them, each time the rig started. */
  rigStarts: Array<{ atMs: number; lights: Array<Pick<DmxLight, 'id' | 'channels'>> }>
}

function writeConfigFiles(appDataDir: string, files: Record<string, unknown>): void {
  const configDir = path.join(appDataDir, 'Photonics.rocks')
  fs.mkdirSync(configDir, { recursive: true })
  for (const [name, body] of Object.entries(files)) {
    fs.writeFileSync(path.join(configDir, name), JSON.stringify(body, null, 2))
  }
}

/**
 * A copy of the bundled node data with the scenario's `cueFilePaths` copied and its `cueFiles`
 * written over it, for cues the app does not bundle.
 */
function layeredNodeData(dir: string, scenario: WireScenario): string {
  const baseDir = path.join(dir, 'cue-data')
  fs.cpSync(path.join(BUNDLED, 'node-data'), path.join(baseDir, 'node-data'), { recursive: true })
  const target = (file: string): string => {
    const full = path.join(baseDir, 'node-data', file)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    return full
  }
  for (const [file, source] of Object.entries(scenario.cueFilePaths ?? {})) {
    fs.copyFileSync(path.join(REPO_ROOT, source), target(file))
  }
  for (const [file, body] of Object.entries(scenario.cueFiles ?? {})) {
    fs.writeFileSync(target(file), JSON.stringify(body))
  }
  return baseDir
}

async function loadCueLibraries(baseDir: string): Promise<void> {
  getCueRegistry('yarg').reset()
  getCueRegistry('rb3').reset()
  AudioCueRegistry.getInstance().reset()
  const shipped = ShippedNodeFiles.read(BUNDLED)
  const loader = new NodeCueLoader({
    baseDir,
    shipped,
    registries: {
      yarg: getCueRegistry('yarg'),
      rb3: getCueRegistry('rb3'),
      audio: AudioCueRegistry.getInstance(),
    },
    effectLoader: new EffectLoader({ baseDir, shipped }),
    runtimeBroadcaster: noopRuntimeBroadcaster(),
  })
  await loader.loadAll()
}

interface WireRunMode {
  /** Hands each publisher buffer to a real sender as well, and runs in real time. */
  forward?: (wireId: WireSenderId, buffer: Record<number, number>) => Promise<boolean>
}

/** The scenario's wire senders and the universe each is stamped with. */
function scenarioSenders(scenario: WireScenario): Map<WireSenderId, number> {
  const { sacn, artnet } = scenario.senders ?? { sacn: scenario.universe ?? 1 }
  const senders = new Map<WireSenderId, number>()
  if (sacn !== undefined) senders.set('sacn', sacn)
  if (artnet !== undefined) senders.set('artnet', artnet)
  return senders
}

/**
 * Runs a scenario the way the app runs a rig: its config files load through the real
 * ConfigurationManager, and each step drives the rig's cue handlers on a virtual clock while the
 * publisher's sends are recorded. A `saveTemplates` step saves through Light Templates' path and
 * restarts the rig, as the app's controllers restart on a template save. A `master` step sets the
 * master output controls as the Global Output sidebar does. With `forward`, the run
 * is on the app's real clock so a real sender keeps the app's pace.
 *
 * `app.getPath('appData')` must return `appDataDir`: the CLI worker and the tests stub electron
 * that way. Each run starts from fresh config files in that folder.
 */
export async function runWireScenario(
  scenario: WireScenario,
  appDataDir: string,
  mode: WireRunMode = {},
): Promise<WireRecording> {
  const problems = scenarioProblems(scenario)
  if (problems.length > 0) {
    throw new Error(`Scenario '${String(scenario.name)}': ${problems.join('; ')}`)
  }
  writeConfigFiles(appDataDir, scenario.files ?? (scenario.rig ? rigFiles(scenario.rig) : {}))
  const baseDir =
    scenario.cueFiles || scenario.cueFilePaths ? layeredNodeData(appDataDir, scenario) : BUNDLED

  let clock: WireClock
  if (mode.forward) {
    clock = new RealTimeClock()
  } else {
    const virtualTime = new VirtualTime({ frameStepMs: 10 })
    virtualTime.install()
    clock = virtualTime
  }
  let openedConfig: ConfigurationManager | null = null
  try {
    if (clock instanceof VirtualTime) {
      await clock.advance(VIRTUAL_START_MS)
    }
    await loadCueLibraries(baseDir)
    const config = new ConfigurationManager()
    openedConfig = config
    // Recorded times count from the scenario's start.
    const origin = clock.getCurrentTimeMs()
    const now = (): number => clock.getCurrentTimeMs() - origin
    const recording: WireRecording = {
      name: scenario.name,
      universe: scenario.universe ?? 1,
      sends: [],
      marks: {},
      endMs: 0,
      rigStarts: [],
    }
    const senders = scenarioSenders(scenario)
    // The last teardown blacks the publisher out, which is the end of the run, not its output.
    let recordingSends = true
    // Outlives each rig restart, as the app's does.
    const masterOutput = new MasterOutputState()
    const startRig = (): WireRun => {
      const rigs = config.getActiveRigs()
      if (rigs.length === 0) {
        throw new Error(`Scenario '${scenario.name}' has no active rig`)
      }
      if (rigs.length > 1 && scenario.steps.some((step) => INPUT_STEPS.has(step.type))) {
        throw new Error(`Scenario '${scenario.name}': input steps need a single active rig`)
      }
      recording.rigStarts.push({
        atMs: now(),
        lights: rigs.flatMap((rig) =>
          [...rig.config.frontLights, ...rig.config.backLights].map(({ id, channels }) => ({
            id,
            channels,
          })),
        ),
      })
      return new WireRun({
        rigs,
        senders: [...senders.keys()],
        clock,
        onSend: (send) => {
          if (recordingSends) {
            const universe = senders.get(send.wireId) ?? recording.universe
            recording.sends.push({ ...send, ms: send.ms - origin, universe })
          }
        },
        forward: (wireId, buffer) =>
          recordingSends && mode.forward ? mode.forward(wireId, buffer) : Promise.resolve(true),
        outputRateHz: scenario.outputRateHz,
        senderRatesHz: scenario.senderRatesHz,
        lagCompensationMs: scenario.lagCompensationMs,
        yargLibrary: scenario.yargLibrary,
        audioLibrary: scenario.audioLibrary,
        audioTrigger: scenario.audioTrigger,
        rb3Library: scenario.rb3Library,
        rb3Mode: scenario.rb3Mode,
        motion: scenario.motion ?? null,
        masterOutput,
        getFixtureTemplate: (fixtureId) =>
          config.getUserLights().find((template) => template.id === fixtureId),
      })
    }

    let run: WireRun | null = startRig()
    try {
      for (const step of scenario.steps) {
        if (step.mark !== undefined) {
          recording.marks[step.mark] = now()
        }
        if (step.type === 'master') {
          run.setMasterOutput(step)
          continue
        }
        if (step.type !== 'saveTemplates') {
          await playStep(run, clock, step)
          continue
        }
        const faults: FixtureFault[] = []
        const templates = parseFixtureList(step.templates, 'templates', loadDmxFixture, faults)
        if (!templates.ok) {
          throw new Error(`Scenario '${scenario.name}': ${templates.error}`)
        }
        run.dispose()
        run = null
        await config.saveUserLights(templates.value)
        run = startRig()
      }
      recording.endMs = now()
    } finally {
      recordingSends = false
      run?.dispose()
    }
    return recording
  } finally {
    if (clock instanceof VirtualTime) {
      clock.dispose()
    } else {
      clock.destroy()
    }
    // A run is over once the config files it loaded or saved are written, so the caller can
    // clear the folder.
    await openedConfig?.settled()
  }
}
