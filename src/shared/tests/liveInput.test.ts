import { describe, expect, it } from '@jest/globals'
import { liveInput, type LiveInput, type RunningInputs } from '../liveInput'

describe('liveInput', () => {
  it.each<[string, Partial<RunningInputs>, LiveInput | null]>([
    ['RB3E over YARG and audio', { rb3: true, yarg: true, audio: true }, 'RB3E'],
    ['YARG over audio', { yarg: true, audio: true }, 'YARG'],
    ['audio when no listener runs', { audio: true }, 'Audio'],
    ['nothing when every input is off', {}, null],
  ])('picks %s', (_case, running, expected) => {
    expect(liveInput({ yarg: false, rb3: false, audio: false, ...running })).toBe(expected)
  })
})
