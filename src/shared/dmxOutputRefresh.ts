/**
 * Unified DMX output timing constants (Hz).
 * Network refresh caps live alongside OpenDMX USB `dmxSpeed` default used across prefs and senders.
 */

export const DMX_OUTPUT_REFRESH_RATE_HZ_MIN = 10
export const DMX_OUTPUT_REFRESH_RATE_HZ_MAX = 44
/**
 * The network outputs' default refresh rate. It matches the publisher's default rate, the ceiling,
 * so out of the box every frame the publisher makes goes out.
 */
export const DMX_OUTPUT_REFRESH_RATE_HZ_DEFAULT = DMX_OUTPUT_REFRESH_RATE_HZ_MAX

/** Default OpenDMX USB send rate (Hz); used as `dmxSpeed` default for OpenDMX serial output. */
export const OPEN_DMX_DEFAULT_REFRESH_RATE_HZ = DMX_OUTPUT_REFRESH_RATE_HZ_MAX

/** Lowest OpenDMX USB send rate (Hz). The PC times OpenDMX, so it runs below the network floor. */
export const OPEN_DMX_REFRESH_RATE_HZ_MIN = 1

/**
 * How long a network sender (sACN, Art-Net) keeps sending while none of its frames reach the
 * network before it turns itself off (ms). A frame that gets through starts the count again.
 */
export const NETWORK_SENDER_FAILURE_DISABLE_MS = 5000

/**
 * How long a network sender's frames must keep reaching the network, with no send failing, before
 * its run of failed sends ends (ms).
 */
export const NETWORK_SENDER_RECOVERY_MS = 1000

/** Default Enttec Pro USB send rate (Hz). */
export const ENTTEC_PRO_DEFAULT_REFRESH_RATE_HZ = DMX_OUTPUT_REFRESH_RATE_HZ_MAX

export function clampDmxOutputRefreshRateHz(hz: number): number {
  const rounded = Math.round(hz)
  return Math.min(DMX_OUTPUT_REFRESH_RATE_HZ_MAX, Math.max(DMX_OUTPUT_REFRESH_RATE_HZ_MIN, rounded))
}

/** Normalizes Enttec Pro refresh rate from persisted prefs or IPC payloads (10-44 Hz, rounded). */
export function normalizeEnttecProDmxSpeedHz(hz: unknown): number {
  if (typeof hz !== 'number' || !Number.isFinite(hz)) {
    return ENTTEC_PRO_DEFAULT_REFRESH_RATE_HZ
  }
  return clampDmxOutputRefreshRateHz(hz)
}

/** Normalizes OpenDMX refresh rate from persisted prefs or IPC payloads (1-44 Hz, rounded). */
export function normalizeOpenDmxSpeedHz(hz: unknown): number {
  if (typeof hz !== 'number' || !Number.isFinite(hz)) {
    return OPEN_DMX_DEFAULT_REFRESH_RATE_HZ
  }
  return Math.min(
    DMX_OUTPUT_REFRESH_RATE_HZ_MAX,
    Math.max(OPEN_DMX_REFRESH_RATE_HZ_MIN, Math.round(hz)),
  )
}

/**
 * Normalizes refresh rate from persisted payloads or IPC sender-enable shapes.
 * Prefer `refreshRateHz`; fall back to legacy `maxOutputRate` when it was used as Hz.
 */
export function dmxOutputRefreshRateHzFromUnknownPayload(data: {
  refreshRateHz?: unknown
  maxOutputRate?: unknown
}): number {
  if (typeof data.refreshRateHz === 'number' && Number.isFinite(data.refreshRateHz)) {
    return clampDmxOutputRefreshRateHz(data.refreshRateHz)
  }
  if (
    typeof data.maxOutputRate === 'number' &&
    Number.isFinite(data.maxOutputRate) &&
    data.maxOutputRate > 0
  ) {
    return clampDmxOutputRefreshRateHz(data.maxOutputRate)
  }
  return DMX_OUTPUT_REFRESH_RATE_HZ_DEFAULT
}

/** Maps Hz to dmxnet `base_refresh_interval` (ms); rounds per product choice. */
export function artNetBaseRefreshIntervalMs(refreshRateHz: number): number {
  return Math.round(1000 / refreshRateHz)
}

/**
 * Maps a sender's max output rate (Hz) to a minimum send interval (ms) for rate limiting.
 * A rate of 0 or below means "no throttle" and returns 0. A positive rate is floored to a whole
 * millisecond (min 1) so the throttle never carries sub-millisecond jitter.
 */
export function hzToThrottleIntervalMs(rateHz: number): number {
  return rateHz > 0 ? Math.max(1, Math.round(1000 / rateHz)) : 0
}
