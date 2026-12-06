import { describe, expect, it, jest } from '@jest/globals'
import { AudioFrameDriver, audioAnalysisFrame } from '../../sim/AudioFrameDriver'
import { getBandEnergy } from '../../listeners/Audio/bandEnergy'
import type { AudioCueHandler } from '../../cueHandlers/AudioCueHandler'

function driver() {
  const handleAudioData = jest.fn(async (..._args: unknown[]) => {})
  const onBeat = jest.fn()
  const frames = new AudioFrameDriver(
    { handleAudioData } as unknown as AudioCueHandler,
    () => ({ cue: 'c', secondary: null, strobe: null, bpm: 120, level: 0.5 }),
    onBeat,
  )
  return { frames, handleAudioData, onBeat }
}

describe('AudioFrameDriver', () => {
  it('raises a beat on the sequencer for a beat frame, as the audio processor does', async () => {
    const { frames, handleAudioData, onBeat } = driver()

    await frames.dispatch({ beat: 'Strong' })

    expect(onBeat).toHaveBeenCalledTimes(1)
    expect(handleAudioData).toHaveBeenCalledWith(
      expect.objectContaining({ beatDetected: true }),
      expect.anything(),
      { primary: 'c', secondary: null, strobe: null },
      expect.any(Number),
    )
  })

  it('raises no beat for a plain frame', async () => {
    const { frames, onBeat } = driver()

    await frames.dispatch({})

    expect(onBeat).not.toHaveBeenCalled()
  })

  it('holds sound only in the range of a shaped spectrum', () => {
    const energy = (spectrum: 'flat' | 'bass' | 'mid' | 'treble', minHz: number, maxHz: number) => {
      const frame = audioAnalysisFrame({ level: 0.8, bpm: 120, spectrum }, false)
      return getBandEnergy(frame.rawFrequencyData ?? [], 48000, 4096, minHz, maxHz)
    }
    const near = (value: number) => Math.round(value * 100) / 100

    expect(near(energy('flat', 20, 200))).toBe(0.8)
    expect(near(energy('flat', 6000, 16000))).toBe(0.8)
    expect(near(energy('bass', 20, 200))).toBe(0.8)
    expect(near(energy('bass', 6000, 16000))).toBe(0)
    expect(near(energy('treble', 6000, 16000))).toBe(0.8)
    expect(near(energy('treble', 20, 200))).toBe(0)
    expect(near(energy('mid', 1000, 2500))).toBe(0.8)
    expect(near(energy('mid', 20, 200))).toBe(0)
  })
})
