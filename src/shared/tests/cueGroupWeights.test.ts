import { describe, it, expect } from '@jest/globals'
import {
  cueGroupWeightOf,
  defaultCueGroupWeight,
  isCueGroupWeights,
  keptCueGroupWeights,
} from '../cueGroupWeights'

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

  it('defaults the two YARG Stage Kit groups to 60 and every other group to 50', () => {
    expect(defaultCueGroupWeight('yarg-stagekit')).toBe(60)
    expect(defaultCueGroupWeight('stage-kit-alt-1')).toBe(60)
    expect(defaultCueGroupWeight('rb3-stagekit')).toBe(50)
    expect(defaultCueGroupWeight('audio-stagekit')).toBe(50)
    expect(defaultCueGroupWeight('yarg-fade')).toBe(50)
    expect(defaultCueGroupWeight('constructor')).toBe(50)
  })

  it('reads a Stage Kit group with no weight stored as 60 and lets a stored weight win', () => {
    for (const id of ['yarg-stagekit', 'stage-kit-alt-1']) {
      expect(cueGroupWeightOf({}, id)).toBe(60)
      expect(cueGroupWeightOf({ [id]: 50 }, id)).toBe(50)
      expect(cueGroupWeightOf({ [id]: 0 }, id)).toBe(0)
      expect(cueGroupWeightOf({ [id]: 100 }, id)).toBe(100)
    }
  })

  it('reads a group named after an object member as the default', () => {
    expect(cueGroupWeightOf({}, 'constructor')).toBe(50)
    expect(cueGroupWeightOf({}, 'toString')).toBe(50)
    expect(cueGroupWeightOf(JSON.parse('{"__proto__": 10}'), '__proto__')).toBe(10)
  })
})
