import { describe, it, expect, jest } from '@jest/globals'
import { GroupWeights } from '../../../cues/registries/groupWeightRoll'

const weighted = (weights: Record<string, number>): GroupWeights => {
  const roll = new GroupWeights()
  roll.set(weights)
  return roll
}

describe('GroupWeights', () => {
  it('gives every candidate an equal range with no weights stored', () => {
    const roll = new GroupWeights()
    expect(roll.pick(['a', 'b'], () => 0.49)?.groupId).toBe('a')
    expect(roll.pick(['a', 'b'], () => 0.5)?.groupId).toBe('b')
  })

  it('splits the roll by weight among the candidates', () => {
    const roll = weighted({ a: 75, b: 25 })
    expect(roll.pick(['a', 'b'], () => 0.749)?.groupId).toBe('a')
    expect(roll.pick(['a', 'b'], () => 0.75)?.groupId).toBe('b')
    expect(roll.pick(['a', 'b'], () => 0.999)?.groupId).toBe('b')
  })

  it('gives a group with no weight stored the default', () => {
    const roll = weighted({ a: 100 })
    expect(roll.pick(['a', 'b'], () => 0.66)?.groupId).toBe('a')
    expect(roll.pick(['a', 'b'], () => 0.67)?.groupId).toBe('b')
  })

  it('shares the range out over the candidates of the pick alone', () => {
    const roll = weighted({ a: 10, b: 30, c: 60 })
    expect(roll.pick(['a', 'b'], () => 0.24)?.groupId).toBe('a')
    expect(roll.pick(['a', 'b'], () => 0.25)?.groupId).toBe('b')
  })

  it('passes over a group weighted 0 while another candidate has weight', () => {
    const roll = weighted({ a: 0, b: 50 })
    expect(roll.pick(['a', 'b'], () => 0)?.groupId).toBe('b')
    expect(roll.pick(['b', 'a'], () => 0.999)?.groupId).toBe('b')
  })

  it('picks evenly between candidates that are all weighted 0', () => {
    const roll = weighted({ a: 0, b: 0 })
    expect(roll.pick(['a', 'b'], () => 0.49)?.groupId).toBe('a')
    expect(roll.pick(['a', 'b'], () => 0.5)?.groupId).toBe('b')
    expect(roll.pick(['a'], () => 0.9)?.groupId).toBe('a')
  })

  it('splits evenly between groups named after object members', () => {
    const roll = weighted({})
    expect(roll.pick(['a', 'constructor', 'b'], () => 0.5)?.groupId).toBe('constructor')
    expect(roll.pick(['toString', 'a', 'b'], () => 0.1)?.groupId).toBe('toString')
  })

  it('marks an all-0 roll a last resort while another group in the pool has weight', () => {
    const roll = weighted({ a: 0, b: 0, c: 50 })
    expect(roll.pick(['a', 'b'], () => 0.5, ['a', 'b', 'c'])).toEqual({
      groupId: 'b',
      lastResort: true,
    })
  })

  it('treats an all-0 roll as a normal pick when every group in the pool is weighted 0', () => {
    const roll = weighted({ a: 0, b: 0, c: 0 })
    expect(roll.pick(['a', 'b'], () => 0.5, ['a', 'b', 'c'])?.lastResort).toBe(false)
    expect(roll.pick(['a', 'b'], () => 0.5)?.lastResort).toBe(false)
  })

  it('never marks a pick won by weight a last resort', () => {
    const roll = weighted({ a: 0, b: 10, c: 50 })
    expect(roll.pick(['a', 'b'], () => 0.5, ['a', 'b', 'c'])).toEqual({
      groupId: 'b',
      lastResort: false,
    })
  })

  it('weighs a Stage Kit group with no weight stored at 60 and lets a stored weight win', () => {
    for (const id of ['yarg-stagekit', 'stage-kit-alt-1']) {
      expect(new GroupWeights().weightOf(id)).toBe(60)
      expect(weighted({ [id]: 50 }).weightOf(id)).toBe(50)
      expect(weighted({ [id]: 0 }).weightOf(id)).toBe(0)
      expect(weighted({ [id]: 100 }).weightOf(id)).toBe(100)
    }
    expect(new GroupWeights().weightOf('rb3-stagekit')).toBe(50)
  })

  it('bands the roll at 60, 120, 170, 220 and 270 of 270 with the Stage Kit defaults', () => {
    const candidates = ['yarg-stagekit', 'stage-kit-alt-1', 'yarg-fade', 'yarg-sweeps', 'yarg-wash']
    const roll = new GroupWeights()
    const at = (point: number) => roll.pick(candidates, () => point / 270)?.groupId
    const bands: [number, string][] = [
      [60, 'yarg-stagekit'],
      [120, 'stage-kit-alt-1'],
      [170, 'yarg-fade'],
      [220, 'yarg-sweeps'],
      [270, 'yarg-wash'],
    ]
    let lower = 0
    for (const [upper, id] of bands) {
      expect(at(lower + 0.001)).toBe(id)
      expect(at(upper - 0.001)).toBe(id)
      lower = upper
    }
  })

  it('never marks a pick won by an unset Stage Kit group a last resort', () => {
    const roll = weighted({ a: 0, b: 0 })
    for (const random of [0, 0.5, 0.999]) {
      expect(roll.pick(['a', 'b', 'yarg-stagekit'], () => random)).toEqual({
        groupId: 'yarg-stagekit',
        lastResort: false,
      })
    }
  })

  it('skips the roll when there are no candidates', () => {
    const random = jest.fn(() => 0)
    expect(weighted({ a: 50 }).pick([], random)).toBeUndefined()
    expect(random).not.toHaveBeenCalled()
  })
})
