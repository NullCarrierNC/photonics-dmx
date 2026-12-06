/**
 * Effects and the transitions they are made of.
 */
import type { TrackedLight } from './fixtures'
import type { RGBIO } from './lighting'
import type { WaitCondition } from './songEvents'

/**
 * Interface representing a lighting effect with transitions
 */
export interface Effect {
  id: string
  description: string
  transitions: EffectTransition[]
  /**
   * Drawn over the look by an overlay cue, such as a strobe. A set that replaces the look leaves it
   * running.
   */
  overlay?: boolean
  /** The id of the cue that submitted it, the cue's own steps and the effects it raised alike. */
  source?: string
}

/**
 * Interface defining a transition within an effect
 */
export interface EffectTransition {
  lights: TrackedLight[]
  layer: number

  waitForCondition: WaitCondition
  waitForTime: number // in milliseconds
  waitForConditionCount?: number
  transform: {
    color: RGBIO
    easing: string
    duration: number // in milliseconds
  }
  waitUntilCondition: WaitCondition
  waitUntilTime: number // in milliseconds
  waitUntilConditionCount?: number
}
