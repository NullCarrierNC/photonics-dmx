/**
 * The range each bound of the audio game mode's cue duration window sits in, in seconds, read by
 * main's validator, the prefs load repair and the settings panel alike.
 */

export const AUDIO_GAME_MODE_DURATION_SEC_MIN = 1
export const AUDIO_GAME_MODE_DURATION_SEC_MAX = 600

/** Whether a stored cue duration bound is a number within the range. */
export function isAudioGameModeDuration(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    value >= AUDIO_GAME_MODE_DURATION_SEC_MIN &&
    value <= AUDIO_GAME_MODE_DURATION_SEC_MAX
  )
}
