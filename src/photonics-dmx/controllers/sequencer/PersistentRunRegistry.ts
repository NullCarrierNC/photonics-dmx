import { monotonicNowMs } from '../../../shared/time'
import { Effect, EffectTransition } from '../../types'

/**
 * Tracks the lifecycle of a persistent effect that should restart only after
 * all participating lights complete their transitions.
 */
export type PersistentEffectRun = {
  id: string
  name: string
  effect: Effect
  transitionsByLayerAndLight: Map<number, Map<string, EffectTransition[]>>
  totalLights: number
  remainingLights: number
}

/**
 * Active effect-level persistence runs, keyed by run id.
 *
 * A run holds the transitions needed to re-apply the effect once every light it targets has
 * finished, and counts those lights down. Cancelling a run is how a restart is suppressed: the
 * caller drops the id and the countdown that reaches zero finds nothing to restart.
 *
 * `register` mints a fresh id on every call and retires nothing, so holding one live run per name
 * is `EffectManager`'s job, done by cancelling the name's runs on each accepted submission.
 */
export class PersistentRunRegistry {
  private runs: Map<string, PersistentEffectRun> = new Map()

  /**
   * Stores the transitions required to re-run a persistent effect once every
   * light completes. Returns the run identifier assigned to this effect.
   */
  public register(
    name: string,
    effect: Effect,
    transitionsByLayerAndLight: Map<number, Map<string, EffectTransition[]>>,
  ): string | undefined {
    let totalLights = 0
    const storedMap = new Map<number, Map<string, EffectTransition[]>>()

    transitionsByLayerAndLight.forEach((layerMap, layer) => {
      const clonedLayerMap = new Map<string, EffectTransition[]>()
      layerMap.forEach((transitionList, lightId) => {
        clonedLayerMap.set(lightId, transitionList)
        totalLights += 1
      })
      storedMap.set(layer, clonedLayerMap)
    })

    if (totalLights === 0) {
      return undefined
    }

    const runId = `${name}-${monotonicNowMs()}-${Math.floor(Math.random() * 1000000)}`
    this.runs.set(runId, {
      id: runId,
      name,
      effect,
      transitionsByLayerAndLight: storedMap,
      totalLights,
      remainingLights: totalLights,
    })
    return runId
  }

  public get(runId: string): PersistentEffectRun | undefined {
    return this.runs.get(runId)
  }

  public has(runId: string): boolean {
    return this.runs.has(runId)
  }

  /** Cancels the run so it no longer schedules restarts. */
  public cancel(runId?: string): void {
    if (!runId) return
    this.runs.delete(runId)
  }

  /**
   * Takes one light out of the run's current pass, for a light another effect has taken, and adds
   * the run to `emptied` once no light is left running the pass, for the caller to restart.
   */
  public takeLight(runId: string | undefined, emptied: Set<PersistentEffectRun>): void {
    const run = runId ? this.runs.get(runId) : undefined
    if (!run) return
    run.remainingLights = Math.max(0, run.remainingLights - 1)
    if (run.remainingLights === 0) emptied.add(run)
  }

  /**
   * Cancels every run registered under this name. Lights still running one finish their current
   * pass and find no run to restart.
   */
  public cancelByName(name: string): void {
    for (const [runId, run] of this.runs) {
      if (run.name === name) {
        this.runs.delete(runId)
      }
    }
  }

  /** Cancels every run, except those of `kept` names. */
  public clear(kept: ReadonlySet<string> = new Set()): void {
    for (const [runId, run] of this.runs) {
      if (!kept.has(run.name)) this.runs.delete(runId)
    }
  }
}
