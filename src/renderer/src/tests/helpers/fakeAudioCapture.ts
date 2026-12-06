/**
 * Stand-ins for the browser objects audio capture opens, so a suite can run AudioCaptureManager
 * and dispatch what the browser dispatches without touching a real media API.
 */
import { jest } from '@jest/globals'

export class FakeAnalyser {
  fftSize = 2048
  smoothingTimeConstant = 1
  minDecibels = -100
  maxDecibels = -30
  byteLevel = 0
  /** The byte each bin reads in place of `byteLevel`. */
  binByte: ((bin: number) => number) | null = null
  get frequencyBinCount(): number {
    return this.fftSize / 2
  }
  getByteFrequencyData(target: Uint8Array): void {
    if (this.binByte) for (let i = 0; i < target.length; i++) target[i] = this.binByte(i)
    else target.fill(this.byteLevel)
  }
  getFloatTimeDomainData(target: Float32Array): void {
    target.fill(this.byteLevel / 255)
  }
}

/** An audio track. Dispatch `ended` on it to unplug the device. */
export class FakeTrack extends EventTarget {
  readonly kind = 'audio'
  readonly stop = jest.fn()
  constructor(readonly label = 'USB Audio CODEC') {
    super()
  }
}

export interface FakeStream {
  getTracks: () => FakeTrack[]
  getAudioTracks: () => FakeTrack[]
}

export function fakeStream(track: FakeTrack): FakeStream {
  return { getTracks: () => [track], getAudioTracks: () => [track] }
}

export interface FakeSource {
  connect: jest.Mock
  disconnect: jest.Mock
}

/** The context states the browser reports, with Chromium's `interrupted` that lib.dom omits. */
export type FakeContextState = AudioContextState | 'interrupted'

export interface FakeAudioContextParts {
  analyser: FakeAnalyser
  source: FakeSource
  close: jest.Mock<() => Promise<void>>
  state?: FakeContextState
}

export class FakeAudioContext extends EventTarget {
  readonly sampleRate = 48000
  state: FakeContextState
  /** Resolves without changing state. Call `enter('running')` to resume it. */
  readonly resume = jest.fn((): Promise<void> => Promise.resolve())
  private readonly parts: FakeAudioContextParts

  constructor(parts: FakeAudioContextParts) {
    super()
    this.parts = parts
    this.state = parts.state ?? 'running'
  }

  createAnalyser(): FakeAnalyser {
    return this.parts.analyser
  }

  createMediaStreamSource(): FakeSource {
    return this.parts.source
  }

  /** Closes the way the browser does, announcing the change of state. */
  close(): Promise<void> {
    this.enter('closed')
    return this.parts.close()
  }

  /** Moves to `state` and dispatches `statechange`, as the browser does. */
  enter(state: FakeContextState): void {
    this.state = state
    this.dispatchEvent(new Event('statechange'))
  }
}
