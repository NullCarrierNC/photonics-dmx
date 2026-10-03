import { describe, expect, it } from '@jest/globals'
import * as fs from 'fs'
import * as path from 'path'

import { evaluateBandTrigger } from '../../cues/audio/bandReactivity'
import { validateAudioNodeCueFile } from '../../cues/node/schema/validation'
import type { AudioTriggerNode } from '../../cues/types/nodeCueTypes'
import { DEFAULT_AUDIO_CONFIG } from '../../listeners/Audio/AudioConfig'
import type { AudioLightingData } from '../../listeners/Audio/AudioTypes'
import { extractAll, extractBandFeatures } from '../../listeners/Audio/SpectralFeatureExtractor'
import { getInstrumentTriggerPreset } from '../../../renderer/src/components/cue-editor/lib/audioTriggerPresets'
import { byteSpectrum, tones, TEST_BIN_SIZE, whiteNoise } from '../helpers/audioSignal'

const AUDIO_CUES = path.join(__dirname, '../../../../resources/defaults/node-data/cues/audio')

function bundledTrigger(file: string, id: string): AudioTriggerNode {
  const validation = validateAudioNodeCueFile(
    JSON.parse(fs.readFileSync(path.join(AUDIO_CUES, file), 'utf8')),
  )
  if (!validation.valid) throw new Error(validation.errors.join('; '))
  for (const cue of validation.data.cues) {
    for (const event of cue.nodes.events) {
      if ('frequencyRange' in event && event.id === id) return event
    }
  }
  throw new Error(`${file} has no audio trigger ${id}`)
}

/** `samples` mixed over a quiet noise bed, as the analyser's ungated bytes. */
function overNoiseBed(samples: Float32Array): Uint8Array {
  const bed = whiteNoise(0.05)
  return byteSpectrum(
    samples.map((value, i) => value + bed[i]!),
    0,
  )
}

/** The frame the capture publishes for the ungated bytes `raw`, with its default config. */
function frame(raw: Uint8Array): AudioLightingData {
  const fftSize = raw.length * 2
  const sampleRate = TEST_BIN_SIZE * fftSize
  const gated = raw.map((value) => (value >= DEFAULT_AUDIO_CONFIG.noiseFloor ? value : 0))
  const bandSpectralFeatures: AudioLightingData['bandSpectralFeatures'] = {}
  for (const band of DEFAULT_AUDIO_CONFIG.bands) {
    const startBin = Math.floor(band.minHz / TEST_BIN_SIZE)
    const endBin = Math.min(Math.ceil(band.maxHz / TEST_BIN_SIZE), raw.length)
    bandSpectralFeatures[band.id] = extractBandFeatures(
      gated,
      TEST_BIN_SIZE,
      startBin,
      endBin,
      band.minHz,
      band.maxHz,
      raw,
    )
  }
  return {
    ...extractAll(gated, null, TEST_BIN_SIZE, sampleRate, raw),
    timestamp: 0,
    overallLevel: 0.5,
    bpm: null,
    beatDetected: false,
    energy: 0.5,
    rawFrequencyData: Array.from(gated),
    sampleRate,
    fftSize,
    bandSpectralFeatures,
  }
}

function fires(trigger: AudioTriggerNode, raw: Uint8Array): boolean {
  const state = {
    smoothedBandEnergy: new Map(),
    bandSmoothTime: new Map(),
    triggerPhase: new Map(),
    triggerEnterTime: new Map(),
  }
  const result = evaluateBandTrigger(trigger, frame(raw), DEFAULT_AUDIO_CONFIG.bands, state, 0)
  return result?.fire.includes('enter') ?? false
}

const kick = overNoiseBed(tones([55], 0.05))
const bass = overNoiseBed(tones([82.4, 164.8], 0.03))

describe('shipped spectral flatness gates', () => {
  it.each([
    ['audio-rock.json', 'ev-rock-ks-kick', 'kick', kick],
    ['audio-70s-light-organs.json', 'ev-70s-inst-kick', 'kick', kick],
    ['audio-70s-light-organs.json', 'ev-70s-bc-bass', 'bass', bass],
  ])('%s %s fires on a %s frame', (file, id, _shape, raw) => {
    const trigger = bundledTrigger(file, id)
    expect(trigger.spectralGates?.flatness?.max).toBe(0.35)
    expect(fires(trigger, raw)).toBe(true)
  })

  it('the Hi-Hat / Cymbals preset fires on a noise frame', () => {
    const preset = getInstrumentTriggerPreset('hi-hat-cymbals')!
    const trigger: AudioTriggerNode = {
      id: 'hat',
      type: 'event',
      eventType: 'audio-trigger',
      frequencyRange: preset.frequencyRange,
      threshold: preset.threshold,
      hysteresis: preset.hysteresis,
      holdMs: preset.holdMs,
      spectralGates: preset.spectralGates,
      color: '#ffffff',
      nodeLabel: preset.nodeLabel,
      outputs: ['enter', 'during', 'exit'],
    }
    expect(trigger.spectralGates?.flatness?.min).toBe(0.4)
    expect(fires(trigger, byteSpectrum(whiteNoise(0.3), 0))).toBe(true)
  })
})
