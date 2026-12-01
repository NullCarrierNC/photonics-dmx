import type { StrobeStateManager } from '../../photonics-dmx/controllers/StrobeStateManager'
import { CueHandler } from '../../photonics-dmx/cueHandlers/CueHandler'
import type { RigClaimState } from '../../photonics-dmx/cueHandlers/RigClaimState'
import { MotionSelectionCoordinator } from '../../photonics-dmx/cueHandlers/MotionSelectionCoordinator'
import { getCueRegistry } from '../../photonics-dmx/cues/registries/cueRegistries'
import type { CueRegistry } from '../../photonics-dmx/cues/registries/CueRegistry'
import type { NetCueMode } from '../../photonics-dmx/cues/types/nodeCueTypes'
import type { MotionCueRef } from '../../photonics-dmx/cues/types/cueTypes'
import type { RuntimeBroadcaster } from '../../photonics-dmx/runtime/broadcaster'
import {
  createDefaultCueDomainPrefs,
  type CueDomain,
} from '../../services/configuration/cueDomainTypes'
import type { ConfigurationManager } from '../../services/configuration/ConfigurationManager'
import { RENDERER_RECEIVE } from '../../shared/ipcChannels'
import type { RigChain } from './RigChain'

/**
 * What separates one game cue domain from the other at the wiring level: which preference domains
 * hold its cue and motion selection, which registry instance resolves its cues, and which renderer
 * channel its motion changes surface on. Everything downstream (handler construction, simulation
 * top-up, motion preference reads) is identical, so it is written once against this row.
 */
export interface CueRuntimeDomain {
  domain: NetCueMode
  /** Preference domain holding this runtime's lighting cue selection. */
  lightingPrefs: CueDomain
  /** Preference domain holding its motion cue selection and motion tunables. */
  motionPrefs: CueDomain
  motionChangeChannel:
    | typeof RENDERER_RECEIVE.YARG_MOTION_CUE_CHANGE
    | typeof RENDERER_RECEIVE.RB3_MOTION_CUE_CHANGE
  /** Resolved at call time so a test can substitute the instance. */
  registry: () => CueRegistry
}

export const CUE_RUNTIME_DOMAINS: Record<NetCueMode, CueRuntimeDomain> = {
  yarg: {
    domain: 'yarg',
    lightingPrefs: 'yarg',
    motionPrefs: 'yargMotion',
    motionChangeChannel: RENDERER_RECEIVE.YARG_MOTION_CUE_CHANGE,
    registry: () => getCueRegistry('yarg'),
  },
  rb3: {
    domain: 'rb3',
    lightingPrefs: 'rb3',
    motionPrefs: 'rb3Motion',
    motionChangeChannel: RENDERER_RECEIVE.RB3_MOTION_CUE_CHANGE,
    registry: () => getCueRegistry('rb3'),
  },
}

export function cueRuntimeDomain(domain: NetCueMode): CueRuntimeDomain {
  return CUE_RUNTIME_DOMAINS[domain]
}

/** A domain's motion tunables with the defaults applied, so no caller repeats them. */
export interface MotionPrefsSnapshot {
  activeCueRef: MotionCueRef | null
  minimumHoldMs: number
  probabilityPercent: number
}

export function readMotionPrefs(
  config: ConfigurationManager,
  domain: NetCueMode,
): MotionPrefsSnapshot {
  return readMotionDomainPrefs(config, cueRuntimeDomain(domain).motionPrefs)
}

/** The motion tunables one preference domain stores, with the defaults applied. */
export function readMotionDomainPrefs(
  config: ConfigurationManager,
  motionDomain: CueDomain,
): MotionPrefsSnapshot {
  const prefs = config.getPreference('cueDomains')[motionDomain]
  // Fall back to what a fresh install would have been seeded with, rather than to literals written
  // out again here: a value the runtime invents is one the preferences UI would report differently.
  const seeded = createDefaultCueDomainPrefs(motionDomain)
  return {
    activeCueRef: prefs.activeCueRef ?? null,
    minimumHoldMs: prefs.minimumHoldMs ?? seeded.minimumHoldMs!,
    probabilityPercent: prefs.probabilityPercent ?? seeded.probabilityPercent!,
  }
}

/** The preference domains that store an RB3 switch timer range. */
export type SwitchTimerDomain = Extract<CueDomain, 'rb3' | 'rb3Motion'>

/**
 * One RB3 switch timer range in seconds, with the defaults applied: `rb3` is the lighting group
 * rotation and `rb3Motion` the motion re-roll.
 */
export function readSwitchTimerRange(
  config: ConfigurationManager,
  domain: SwitchTimerDomain,
): { min: number; max: number } {
  const prefs = config.getPreference('cueDomains')[domain]
  const seeded = createDefaultCueDomainPrefs(domain)
  return {
    min: prefs.cueDurationMin ?? seeded.cueDurationMin!,
    max: prefs.cueDurationMax ?? seeded.cueDurationMax!,
  }
}

export interface DomainChainHandlerOptions {
  getMotionEnabled: () => boolean
  getMotionCueMinimumHoldMs: () => number
  getMotionCueProbabilityPercent: () => number
  getActiveMotionCueRef: () => MotionCueRef | null
  runtimeBroadcaster: RuntimeBroadcaster
  /** The strobe slot the publisher reads, shared by every handler on the graph. */
  strobeState: StrobeStateManager
  /** Whether the star power overlay shows, shared by every handler on the graph. */
  starPowerShows: RigClaimState
  /**
   * Whether a chart blackout or the Fallback holds the look, shared by every handler on the graph,
   * the RB3 ones included. A handler lets go as it stops or shuts down.
   */
  lookHeld: RigClaimState
  /**
   * Replace a handler already in the slot. A listener enabling owns the domain and rebuilds; the
   * simulation top-up only fills empty slots so it never discards a running handler.
   */
  replaceExisting: boolean
}

/**
 * Attach one {@link CueHandler} per rig chain in a domain's slot, each bound to that chain's own
 * lights and sequencer so a cue renders against every rig's layout. Every handler shares the
 * domain's {@link MotionSelectionCoordinator}, so all rigs run the same motion cue and the UI sees
 * one motion event per decision. A top-up joins the coordinator the running handlers already use,
 * and a rebuild starts a fresh one. Returns the primary chain's handler.
 */
export function buildDomainChainHandlers(
  domain: NetCueMode,
  chains: RigChain[],
  options: DomainChainHandlerOptions,
): CueHandler | null {
  const row = cueRuntimeDomain(domain)
  const running = options.replaceExisting
    ? undefined
    : chains.find((c) => c.cueHandlers[domain])?.cueHandlers[domain]?.getMotionCoordinator?.()
  const motionCoordinator =
    running ??
    new MotionSelectionCoordinator({
      registry: row.registry(),
      getMotionCueMinimumHoldMs: options.getMotionCueMinimumHoldMs,
      getMotionCueProbabilityPercent: options.getMotionCueProbabilityPercent,
      runtimeBroadcaster: options.runtimeBroadcaster,
      motionChangeChannel: row.motionChangeChannel,
      domainLabel: row.domain.toUpperCase(),
    })
  for (const chain of chains) {
    const existing = chain.cueHandlers[domain]
    if (existing) {
      if (!options.replaceExisting) continue
      existing.shutdown()
    }
    const handler = new CueHandler(chain.dmxLightManager, chain.sequencer, {
      registry: row.registry(),
      motionCoordinator,
      strobeState: options.strobeState,
      starPowerShows: options.starPowerShows,
      lookHeld: options.lookHeld,
    })
    handler.setMotionEnabled(options.getMotionEnabled())
    handler.setManualMotionRef(options.getActiveMotionCueRef())
    chain.cueHandlers[domain] = handler
  }
  const primary = chains.find((c) => c.isPrimary) ?? chains[0]
  return primary?.cueHandlers[domain] ?? null
}
