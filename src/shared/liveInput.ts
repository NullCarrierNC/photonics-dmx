/** The input that drives the rig while it runs. */
export type LiveInput = 'RB3E' | 'YARG' | 'Audio'

/** Which inputs main is running. */
export interface RunningInputs {
  yarg: boolean
  rb3: boolean
  audio: boolean
}

/** The input that owns the rig, RB3E over YARG over audio, or null when none runs. */
export function liveInput(running: RunningInputs): LiveInput | null {
  if (running.rb3) return 'RB3E'
  if (running.yarg) return 'YARG'
  return running.audio ? 'Audio' : null
}
