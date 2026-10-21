import { describe, it, expect } from '@jest/globals'
import { cueGroupWeightOf, isCueGroupWeights, keptCueGroupWeights } from '../cueGroupWeights'

describe('cueGroupWeights', () => {
  it('accepts whole weights from 0 to 100 keyed by group', () => {
    expect(isCueGroupWeights({})).toBe(true)
    expect(isCueGroupWeights({ a: 0, b: 100, c: 37 })).toBe(true)
  })

  it('refuses a bad weight, an empty id or a value that is not an object', () => {
    expect(isCueGroupWeights({ a: 101 })).toBe(false)
    expect(isCueGroupWeights({ a: -1 })).toBe(false)
    expect(isCueGroupWeights({ a: 2.5 })).toBe(false)
    expect(isCueGroupWeights({ a: '50' })).toBe(false)
    expect(isCueGroupWeights({ '': 50 })).toBe(false)
    expect(isCueGroupWeights([50])).toBe(false)
    expect(isCueGroupWeights(null)).toBe(false)
  })

  it('keeps the weights it can', () => {
    expect(keptCueGroupWeights({ a: 20, b: 200, c: 'x', d: 0 })).toEqual({ a: 20, d: 0 })
    expect(keptCueGroupWeights('a')).toBeNull()
  })

  it('keeps a weight stored under an object member name', () => {
    const kept = keptCueGroupWeights(JSON.parse('{"__proto__": 10, "a": 5}'))!
    expect(cueGroupWeightOf(kept, '__proto__')).toBe(10)
    expect(Object.keys(kept)).toEqual(['__proto__', 'a'])
  })

  it('reads a group with no weight stored as the default', () => {
    expect(cueGroupWeightOf({ a: 10 }, 'a')).toBe(10)
    expect(cueGroupWeightOf({ a: 10 }, 'b')).toBe(50)
  })

  it('reads a group named after an object member as the default', () => {
    expect(cueGroupWeightOf({}, 'constructor')).toBe(50)
    expect(cueGroupWeightOf({}, 'toString')).toBe(50)
    expect(cueGroupWeightOf(JSON.parse('{"__proto__": 10}'), '__proto__')).toBe(10)
  })
})
