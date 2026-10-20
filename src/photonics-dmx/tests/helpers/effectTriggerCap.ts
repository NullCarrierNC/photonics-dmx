import { jest } from '@jest/globals'
import { EffectExecutionEngine } from '../../cues/node/runtime/EffectExecutionEngine'

/**
 * Counts effect triggers across every engine and skips each one past `cap`. A loop of triggers
 * that never yields then ends, so the run finishes and the suite reads the count.
 */
export function capEffectTriggers(cap: number): { count: () => number; restore: () => void } {
  const original = EffectExecutionEngine.prototype.triggerEffect
  let count = 0
  const spy = jest
    .spyOn(EffectExecutionEngine.prototype, 'triggerEffect')
    .mockImplementation(function (this: EffectExecutionEngine, cueData) {
      count += 1
      if (count <= cap) original.call(this, cueData)
    })
  return { count: () => count, restore: () => spy.mockRestore() }
}

/** Resolves once the microtask queue has drained and the event loop takes its next turn. */
export function nextMacrotask(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}
