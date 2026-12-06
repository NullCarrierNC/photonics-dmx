/**
 * The frequency an FFT bin stands for. A Web Audio AnalyserNode puts bin k at
 * k * sampleRate / fftSize, and the chroma, the spectral features and the band map read it here.
 */
export function binFrequencyHz(bin: number, binSize: number): number {
  return bin * binSize
}
