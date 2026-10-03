import { describe, expect, it } from '@jest/globals'
import { keepsSelection } from '../../../cues/registries/cueHoldRule'

describe('keepsSelection', () => {
  it('keeps a held selection past the window', () => {
    expect(keepsSelection(true, 5000, 1000)).toBe(true)
  })

  it('keeps a held selection with a window of 0', () => {
    expect(keepsSelection(true, 0, 0)).toBe(true)
  })

  it('keeps a selection called again inside the window', () => {
    expect(keepsSelection(false, 999, 1000)).toBe(true)
  })

  it.each([
    [1000, 1000],
    [1500, 1000],
    [0, 0],
  ])('makes a new selection %i ms after the last with a window of %i ms', (since, windowMs) => {
    expect(keepsSelection(false, since, windowMs)).toBe(false)
  })
})
