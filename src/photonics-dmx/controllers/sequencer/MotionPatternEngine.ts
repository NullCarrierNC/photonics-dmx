import { monotonicNowMs } from '../../../shared/time'
import { normalizeFixtureConfig, RGBIO } from '../../types'
import type { ResolvedMotionPatternSetting } from '../../cues/node/compiler/ActionEffectFactory'
import type { ActiveMotionPattern, FrameContext } from './interfaces'
import { HELD_AIM_LAYER } from '../../constants/nodeConstants'
import { transparentColor } from './lightBlending'
import { LightTransitionController } from './LightTransitionController'
import { createLogger } from '../../../shared/logger'
import {
  type AbsolutePanTilt,
  TWO_PI,
  evaluateWaveform,
  fanPhaseOffsetRad,
  gimbalCompensatedPanTiltOffsetsDeg,
  offsetDegToAbsolutePercent,
} from './motionGeometry'

const log = createLogger('MotionPatternEngine')

/**
 * Per-frame parametric pan/tilt; writes transparent RGB layers with pan/tilt into LTC.
 */
export class MotionPatternEngine {
  private readonly ltc: LightTransitionController
  private readonly patterns = new Map<string, ActiveMotionPattern>()
  private readonly lastPanMotorDegByPatternLight = new Map<string, number>()
  /**
   * Layers a stopped or replaced run drove, by light. Each keeps its last aim until the next frame,
   * which drops it unless a run drives it by then, so the head goes straight to its new pattern.
   */
  private readonly releasedLayers = new Map<string, Set<number>>()
  /** The `lightId:axis` keys of each run whose axis is past its range and has been warned about. */
  private readonly reportedClamps = new WeakMap<ActiveMotionPattern, Set<string>>()

  constructor(lightTransitionController: LightTransitionController) {
    this.ltc = lightTransitionController
  }

  /** Starts a run, taking over in place from a run of the same name. */
  public addPattern(pattern: ActiveMotionPattern): void {
    const previous = this.patterns.get(pattern.name)
    this.patterns.set(pattern.name, pattern)
    if (previous) {
      this.release(previous, pattern)
    }
  }

  public removePattern(name: string): void {
    const run = this.patterns.get(name)
    if (!run) {
      return
    }
    this.patterns.delete(name)
    this.release(run)
  }

  /** Releases the layers `run` drove, keeping the pan continuity of the lights `next` drives. */
  private release(run: ActiveMotionPattern, next?: ActiveMotionPattern): void {
    const kept = new Set(next?.lights.map((light) => light.id))
    for (const light of run.lights) {
      if (!kept.has(light.id)) {
        this.lastPanMotorDegByPatternLight.delete(`${run.name}:${light.id}`)
      }
      const layers = this.releasedLayers.get(light.id) ?? new Set<number>()
      layers.add(run.layer)
      this.releasedLayers.set(light.id, layers)
    }
  }

  /** Drops each released layer that no run drives. */
  private dropReleasedLayers(): void {
    for (const [lightId, layers] of this.releasedLayers) {
      for (const layer of layers) {
        if (!this.drives(lightId, layer)) {
          this.ltc.removeGeneratorLayer(lightId, layer)
        }
      }
    }
    this.releasedLayers.clear()
  }

  private drives(lightId: string, layer: number): boolean {
    for (const run of this.patterns.values()) {
      if (run.layer === layer && run.lights.some((light) => light.id === lightId)) {
        return true
      }
    }
    return false
  }

  public removeAllPatterns(): void {
    const names = Array.from(this.patterns.keys())
    for (const name of names) {
      this.removePattern(name)
    }
  }

  /**
   * Stops every run and moves each light's last pattern aim onto {@link HELD_AIM_LAYER} as a
   * position-only layer, so any later aim on a cue layer takes over from it and a pan/tilt clear
   * drops it. The aim held is the top one among the layers that drove the light this frame.
   */
  public stopAllHoldingAim(): void {
    const patternLayers = new Map<string, Set<number>>()
    for (const run of this.patterns.values()) {
      for (const light of run.lights) {
        this.lastPanMotorDegByPatternLight.delete(`${run.name}:${light.id}`)
        const layers = patternLayers.get(light.id) ?? new Set(this.releasedLayers.get(light.id))
        layers.add(run.layer)
        patternLayers.set(light.id, layers)
      }
    }
    this.patterns.clear()
    for (const [lightId, layers] of patternLayers) {
      this.releasedLayers.delete(lightId)
      const top = [...layers]
        .sort((a, b) => b - a)
        .map((layer) => this.ltc.getLightState(lightId, layer, false))
        .find((state) => state.pan !== undefined || state.tilt !== undefined)
      if (top) {
        this.ltc.setGeneratorLayerState(lightId, HELD_AIM_LAYER, {
          ...transparentColor(),
          pan: top.pan,
          tilt: top.tilt,
        })
      }
      for (const layer of layers) {
        this.ltc.removeGeneratorLayer(lightId, layer)
      }
    }
  }

  /** Active run for idempotent motion-pattern updates (same config + layer + ramp + lights). */
  public getPattern(name: string): ActiveMotionPattern | undefined {
    return this.patterns.get(name)
  }

  /** Swap resolved config without resetting phase or ramp progress (e.g. live `bearingDeg` updates). */
  public updatePatternConfig(name: string, config: ResolvedMotionPatternSetting): void {
    const run = this.patterns.get(name)
    if (!run) {
      return
    }
    run.config = config
  }

  public advanceFrame(frame: FrameContext): void {
    const now = frame.frameStartTime ?? monotonicNowMs()

    for (const run of this.patterns.values()) {
      const elapsedMs = now - run.startTime
      const ramp = run.rampUpDurationMs <= 0 ? 1 : Math.min(1, elapsedMs / run.rampUpDurationMs)

      const cfg: ResolvedMotionPatternSetting = run.config
      const tSec = elapsedMs / 1000
      const basePhase = TWO_PI * cfg.speedHz * tSec
      const dirSign = cfg.reverse ? -1 : 1

      const lightCount = run.lights.length

      for (let i = 0; i < lightCount; i++) {
        const light = run.lights[i]!
        const fanRad = fanPhaseOffsetRad(i, lightCount, cfg.fanSpreadDeg)

        const phasePan =
          cfg.panFreqMultiplier * dirSign * (basePhase + fanRad) +
          (cfg.panPhaseOffsetDeg * Math.PI) / 180
        const phaseTilt = cfg.tiltFreqMultiplier * dirSign * (basePhase + fanRad)

        let panOffsetDeg: number
        let tiltOffsetDeg: number
        const continuityKey = `${run.name}:${light.id}`
        const lightCfg = normalizeFixtureConfig(light.config)
        const panHomeDeg = (lightCfg.panHome / 100) * lightCfg.panRangeDeg
        const preferredPanMotorDeg =
          this.lastPanMotorDegByPatternLight.get(continuityKey) ?? panHomeDeg

        let gimbalMode = false
        if (cfg.gimbalCompensation) {
          const comp = gimbalCompensatedPanTiltOffsetsDeg({
            sizeDeg: cfg.sizeDeg,
            phase: phasePan,
            ramp,
            fixtureConfig: light.config,
            bearingDeg: cfg.bearingDeg,
            preferredPanMotorDeg,
            bearingIsFlipped: light.bearingIsFlipped,
          })
          panOffsetDeg = comp.panOffsetDeg
          tiltOffsetDeg = comp.tiltOffsetDeg
          gimbalMode = true
        } else {
          const panOsc = evaluateWaveform(cfg.panWaveform, phasePan)
          const tiltOsc = evaluateWaveform(cfg.tiltWaveform, phaseTilt)
          panOffsetDeg = ramp * cfg.panAmplitudeDeg * panOsc
          tiltOffsetDeg = ramp * cfg.tiltAmplitudeDeg * tiltOsc
        }

        const aim = offsetDegToAbsolutePercent(
          panOffsetDeg,
          tiltOffsetDeg,
          light.config,
          preferredPanMotorDeg,
          gimbalMode,
        )
        const { pan, tilt, chosenPanMotorDeg } = aim
        this.reportClamps(run, light.id, aim)
        this.lastPanMotorDegByPatternLight.set(continuityKey, chosenPanMotorDeg)

        const state: RGBIO = {
          red: 0,
          green: 0,
          blue: 0,
          intensity: 0,
          opacity: 0,
          blendMode: 'replace',
          pan,
          tilt,
        }

        this.ltc.setGeneratorLayerState(light.id, run.layer, state)
      }
    }
    this.dropReleasedLayers()
  }

  /**
   * Warns once per run, light and axis each time the pattern pushes an axis past its range. The
   * pattern runs every frame and the file log has a daily byte cap, so an episode gets one line.
   */
  private reportClamps(run: ActiveMotionPattern, lightId: string, aim: AbsolutePanTilt): void {
    let reported = this.reportedClamps.get(run)
    for (const axis of ['pan', 'tilt'] as const) {
      const key = `${lightId}:${axis}`
      const raw = aim.clampedFrom[axis]
      if (raw === undefined) {
        reported?.delete(key)
        continue
      }
      if (!reported) {
        reported = new Set()
        this.reportedClamps.set(run, reported)
      }
      if (reported.has(key)) continue
      reported.add(key)
      log.warn(
        `[motion-pattern] '${run.name}' light ${lightId} ${axis} clamped from ${raw.toFixed(2)}% to ${aim[axis].toFixed(2)}%.`,
      )
    }
  }
}
