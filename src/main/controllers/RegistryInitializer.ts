import * as path from 'path'
import { app } from 'electron'
import { ConfigurationManager } from '../../services/configuration/ConfigurationManager'
import { AudioCueRegistry } from '../../photonics-dmx/cues/registries/AudioCueRegistry'
import { getCueRegistry } from '../../photonics-dmx/cues/registries/cueRegistries'
import {
  NodeCueLoader,
  NodeCueListSummary,
  type HeldGroupRename,
} from '../../photonics-dmx/cues/node/loader/NodeCueLoader'
import type { RuntimeBroadcaster } from '../../photonics-dmx/runtime/broadcaster'
import {
  EffectLoader,
  EffectListSummary,
  changedEffectFileIds,
} from '../../photonics-dmx/cues/node/loader/EffectLoader'
import { ShippedNodeFiles } from '../../photonics-dmx/cues/node/loader/shippedNodeFiles'
import { defaultDataDir } from '../utils/copyDefaultData'
import { cueDomainBinding, persistHeldGroupRename } from './cueDomainBindings'
import type { CueActiveRef, CueDomain } from '../../services/configuration/cueDomainTypes'
import type { NodeCueMode } from '../../photonics-dmx/cues/types/nodeCueTypes'
import { RENDERER_RECEIVE } from '../../shared/ipcChannels'
import type { CueFileLoadReport } from '../../shared/ipcTypes'
import { createLogger } from '../../shared/logger'
import type { BaseLoadResult } from '../../photonics-dmx/cues/node/loader/BaseNodeFileLoader'
const log = createLogger('RegistryInitializer')

/** What {@link RegistryInitializer} needs from a loader to load its files and watch them. */
interface StartableLoader {
  loadAll(): Promise<BaseLoadResult>
  startWatching(): Promise<void>
  dispose(): Promise<void>
}

export interface RegistryInitializerContext {
  getConfig: () => ConfigurationManager
  runtimeBroadcaster: RuntimeBroadcaster
  sendToAllWindows: (channel: string, ...args: unknown[]) => void
  /** Points the running handlers of a mode at a manual motion pick that moved to a new group id. */
  applyManualMotionRef?: (mode: NodeCueMode, ref: CueActiveRef) => void
  pushValidationError: (report: CueFileLoadReport) => void
  refreshAudioCueSelection: () => void
  getNodeCueLoader: () => NodeCueLoader | null
  setNodeCueLoader: (loader: NodeCueLoader | null) => void
  getEffectLoader: () => EffectLoader | null
  setEffectLoader: (loader: EffectLoader | null) => void
}

/**
 * One-shot registry and loader setup for YARG, audio, node cues, and effects.
 */
export class RegistryInitializer {
  /** The libraries this build ships, read once from its defaults. */
  private shipped: ShippedNodeFiles | null = null

  constructor(private readonly ctx: RegistryInitializerContext) {}

  private shippedNodeFiles(): ShippedNodeFiles {
    this.shipped ??= ShippedNodeFiles.read(defaultDataDir(process.resourcesPath))
    return this.shipped
  }

  /**
   * Apply one cue domain's registry-wide settings from preferences. This runs before the node-cue
   * loader registers any groups, so enabled and disabled state would land on an empty registry;
   * ControllerManager reconciles those once the groups exist. Group weights are applied here too.
   */
  public async initializeCueRegistry(domain: CueDomain): Promise<void> {
    const binding = cueDomainBinding(domain)
    const config = this.ctx.getConfig()
    await binding.applyStartupSettings?.(config)
    binding.setGroupWeights?.(config.getPreference('cueDomains')[domain].groupWeights ?? {})
  }

  public async initializeEffectLoader(): Promise<void> {
    if (this.ctx.getEffectLoader()) {
      return
    }

    const baseDir = path.join(app.getPath('appData'), 'Photonics.rocks')
    const effectLoader = new EffectLoader({ baseDir, shipped: this.shippedNodeFiles() })
    await this.loadAndWatch(effectLoader, 'EffectLoader', 'effect')
    this.ctx.setEffectLoader(effectLoader)

    // Only the cue files that reference a changed effect file are loaded again.
    let knownEffects = effectLoader.getSummary()
    const onEffectsChanged = async (payload: EffectListSummary): Promise<void> => {
      this.ctx.sendToAllWindows(RENDERER_RECEIVE.EFFECTS_CHANGED, payload)
      const changed = changedEffectFileIds(knownEffects, payload)
      knownEffects = payload
      const nodeCueLoader = this.ctx.getNodeCueLoader()
      if (nodeCueLoader && changed.size > 0) {
        try {
          await nodeCueLoader.reloadFilesUsingEffects(changed)
        } catch (error) {
          log.error('Failed to reload node cues after effect change:', error)
        }
      }
    }
    effectLoader.on('changed', (payload: EffectListSummary) => {
      void onEffectsChanged(payload)
    })
  }

  public async initializeNodeCueLoader(): Promise<void> {
    if (this.ctx.getNodeCueLoader()) {
      return
    }

    await this.initializeEffectLoader()

    const baseDir = path.join(app.getPath('appData'), 'Photonics.rocks')
    const nodeCueLoader = new NodeCueLoader({
      baseDir,
      shipped: this.shippedNodeFiles(),
      registries: {
        yarg: getCueRegistry('yarg'),
        rb3: getCueRegistry('rb3'),
        audio: AudioCueRegistry.getInstance(),
      },
      effectLoader: this.ctx.getEffectLoader() ?? undefined,
      runtimeBroadcaster: this.ctx.runtimeBroadcaster,
    })
    nodeCueLoader.on('groupRenamed', (rename: HeldGroupRename) => {
      persistHeldGroupRename(
        this.ctx.getConfig(),
        rename,
        (changedEvent) => this.ctx.sendToAllWindows(changedEvent, undefined),
        this.ctx.applyManualMotionRef,
      ).catch((error: unknown) => {
        log.error(`Failed to save the rename of group '${rename.fromId}':`, error)
      })
    })
    await this.loadAndWatch(nodeCueLoader, 'NodeCueLoader', 'node-cue')
    this.ctx.setNodeCueLoader(nodeCueLoader)

    nodeCueLoader.on('changed', (payload: NodeCueListSummary) => {
      this.ctx.sendToAllWindows(RENDERER_RECEIVE.NODE_CUES_CHANGED, payload)
      this.ctx.refreshAudioCueSelection()
    })
  }

  /**
   * Loads every file, reports what the load found, and starts watching. A loader whose load or
   * watch fails is disposed and the error thrown, so the next build starts a fresh one.
   */
  private async loadAndWatch(
    loader: StartableLoader,
    label: string,
    source: CueFileLoadReport['source'],
  ): Promise<void> {
    try {
      const summary = await loader.loadAll()
      log.info(`[${label}] Loaded ${summary.loaded} files with ${summary.failed} failures.`)
      summary.errors.forEach((err) => log.error(`[${label}]`, err))
      summary.migrations.forEach((note) => log.info(`[${label}]`, note))
      summary.unsaved.forEach((note) => log.warn(`[${label}]`, note))
      summary.renames.forEach((note) => log.warn(`[${label}]`, note))
      const { errors, migrations, unsaved, renames } = summary
      if ([errors, migrations, unsaved, renames].some((notes) => notes.length > 0)) {
        this.ctx.pushValidationError({ source, errors, migrations, unsaved, renames })
      }
      await loader.startWatching()
    } catch (error) {
      await loader.dispose().catch((disposeError: unknown) => {
        log.error(`[${label}] Could not stop the loader that failed to start:`, disposeError)
      })
      throw error
    }
  }
}
