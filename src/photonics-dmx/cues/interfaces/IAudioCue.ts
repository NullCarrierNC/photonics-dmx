import { AudioCueData, AudioCueType } from '../types/audioCueTypes'
import { ILightingController } from '../../controllers/sequencer/interfaces'
import { DmxLightManager } from '../../controllers/DmxLightManager'

/**
 * Interface for audio-reactive lighting cues
 */
export interface IAudioCue {
  /** Unique identifier for the cue */
  id: string

  /** The AudioCueType this cue implements */
  cueType: AudioCueType

  /** Description of the cue effect's appearance */
  description: string

  /** Display name from the cue file (editor Cue Name) */
  name: string

  /** Primary = base look; secondary/strobe = overlay (lighting cues only). Audio motion uses `AudioMotionNodeCue` and omits `style`. */
  style?: 'primary' | 'secondary' | 'strobe'

  /**
   * Execute the cue with the given audio data
   * @param data The audio cue data
   * @param sequencer The lighting controller
   * @param lightManager The DMX light manager
   */
  execute(
    data: AudioCueData,
    sequencer: ILightingController,
    lightManager: DmxLightManager,
  ): void | Promise<void>

  /**
   * Called when the cue is stopped or being replaced on the rig `sequencer` drives. Only the run on
   * that rig stops.
   */
  onStop?(sequencer: ILightingController): void

  /** Stops the cue's run on every rig, for a cue every rig shares, such as the motion cue. */
  onStopEveryRig?(): void

  /**
   * Stop the cue and take its effects off the sequencer, whatever its style says. Used where the
   * audio look has to end rather than hand over to a replacement, so a primary cue (which normally
   * leaves its effects up for the next cue) does not stay lit.
   */
  stopAndClearEffects?(): void

  /**
   * Stop the cue's graph and leave what it shows until `onStop` or `stopAndClearEffects` takes it
   * off. The next execute starts the cue afresh. Only the run on the rig `sequencer` drives
   * retires.
   */
  retire?(sequencer: ILightingController): void

  /**
   * Called when the cue is paused
   */
  onPause?(): void

  /**
   * Called when a rig chain is being disposed. Implementations that cache per-sequencer
   * runtime state should drop the entry keyed by this sequencer so chains can be garbage
   * collected and state doesn't accumulate across `restartControllers` cycles.
   */
  releaseSequencer?(sequencer: ILightingController): void

  /**
   * Called when the cue's group leaves its registry. A cue whose group shares variables across
   * its cues drops that group's store on every sequencer, so a reloaded group starts fresh.
   */
  releaseGroup?(): void
}

/** A strobe-style cue plays only in the strobe slot, so it is never the audio look. */
export function isStrobeStyle(cue: IAudioCue | null): boolean {
  return cue?.style === 'strobe'
}
