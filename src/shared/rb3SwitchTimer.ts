/**
 * The range each bound of the RB3 lighting and motion switch timers sits in, in seconds, read by
 * main's validator, the prefs load repair and the settings panel alike.
 */

export const RB3_SWITCH_TIMER_SEC_MIN = 1
export const RB3_SWITCH_TIMER_SEC_MAX = 600

/** Whether a stored switch-timer bound is a number within the range. */
export function isRb3SwitchTimerBound(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    value >= RB3_SWITCH_TIMER_SEC_MIN &&
    value <= RB3_SWITCH_TIMER_SEC_MAX
  )
}
