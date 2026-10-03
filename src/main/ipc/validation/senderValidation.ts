/**
 * Wire sender payloads: sender ids, rig output routing, hosts and sender enable configuration.
 */

import * as net from 'net'
import type {
  ArtNetSenderConfig,
  IpcSenderConfig,
  SacnSenderConfig,
  SenderConfig,
  SerialSenderConfig,
  WireSenderId,
} from '../../../photonics-dmx/types'
import type { AppPreferences } from '../../../services/configuration/configurationDefaults'
import type { ValidationResult } from './primitives'
import { WIRE_SENDER_IDS } from '../../../photonics-dmx/types'
import {
  artNetBaseRefreshIntervalMs,
  clampDmxOutputRefreshRateHz,
  dmxOutputRefreshRateHzFromUnknownPayload,
  normalizeOpenDmxSpeedHz,
} from '../../../shared/dmxOutputRefresh'
import { SACN_UNIVERSE_MAX, SACN_UNIVERSE_MIN } from '../../../shared/sacnUniverse'
import { ART_NET_BOUNDS, type ArtNetBoundedField } from '../../../shared/artNetAddress'
import { isPlainObject, isNonEmptyString, validateNumberInRange } from './primitives'
import {
  MASTER_DIMMER_MAX_PERCENT,
  MASTER_DIMMER_MIN_PERCENT,
} from '../../../photonics-dmx/controllers/MasterOutputState'

/** Fields a SET_MASTER_OUTPUT payload may carry. All optional, see the channel's request type. */
export interface MasterOutputUpdate {
  dimmerPercent?: number
  blackout?: boolean
  strobeOutputEnabled?: boolean
}

/**
 * Validates a master-output update. Every field is optional so one channel serves the fader and
 * both toggles, but an empty payload is rejected rather than silently doing nothing: it means the
 * caller sent a shape we do not understand.
 */
export function validateMasterOutputPayload(value: unknown): ValidationResult<MasterOutputUpdate> {
  if (!isPlainObject(value)) {
    return { ok: false, error: 'Master output payload must be an object' }
  }
  const out: MasterOutputUpdate = {}

  if (value.dimmerPercent !== undefined) {
    const v = validateNumberInRange(
      value.dimmerPercent,
      MASTER_DIMMER_MIN_PERCENT,
      MASTER_DIMMER_MAX_PERCENT,
      'dimmerPercent',
    )
    if (!v.ok) return v
    out.dimmerPercent = Math.round(v.value)
  }

  if (value.blackout !== undefined) {
    if (typeof value.blackout !== 'boolean') {
      return { ok: false, error: 'blackout must be a boolean' }
    }
    out.blackout = value.blackout
  }

  if (value.strobeOutputEnabled !== undefined) {
    if (typeof value.strobeOutputEnabled !== 'boolean') {
      return { ok: false, error: 'strobeOutputEnabled must be a boolean' }
    }
    out.strobeOutputEnabled = value.strobeOutputEnabled
  }

  if (Object.keys(out).length === 0) {
    return { ok: false, error: 'Master output payload contains no recognised fields' }
  }
  return { ok: true, value: out }
}

const SENDER_IDS = new Set(['sacn', 'ipc', 'enttecpro', 'artnet', 'opendmx'])
const WIRE_SENDER_ID_SET: ReadonlySet<string> = new Set<string>(WIRE_SENDER_IDS)

export function validateSenderId(value: unknown): ValidationResult<string> {
  if (!isNonEmptyString(value)) {
    return { ok: false, error: 'Sender name is required' }
  }
  if (!SENDER_IDS.has(value)) {
    return { ok: false, error: `Invalid sender: ${value}` }
  }
  return { ok: true, value }
}

/**
 * Validates a per-rig mirror flag (`mirrorHoriz` / `mirrorVert`). The field is optional on the
 * wire payload — undefined, missing, or explicit `false` all normalize to `undefined`, which
 * the caller drops from the saved rig so we don't persist the no-op default. Anything other
 * than a boolean is rejected.
 */
export function validateRigMirrorFlag(
  value: unknown,
  field: 'mirrorHoriz' | 'mirrorVert',
): ValidationResult<boolean | undefined> {
  if (value === undefined || value === null) {
    return { ok: true, value: undefined }
  }
  if (typeof value !== 'boolean') {
    return { ok: false, error: `DmxRig.${field} must be a boolean` }
  }
  return { ok: true, value: value === true ? true : undefined }
}

/**
 * Validates a per-rig `outputs` field. The field is optional on the wire payload — undefined or
 * missing means "publish to every enabled wire sender" (legacy default). When present it must be
 * an array of {@link WireSenderId} strings; duplicates are collapsed.
 */
export function validateRigOutputs(value: unknown): ValidationResult<WireSenderId[] | undefined> {
  if (value === undefined || value === null) {
    return { ok: true, value: undefined }
  }
  if (!Array.isArray(value)) {
    return { ok: false, error: 'DmxRig.outputs must be an array of wire sender ids' }
  }
  const seen = new Set<WireSenderId>()
  for (const entry of value) {
    if (typeof entry !== 'string' || !WIRE_SENDER_ID_SET.has(entry)) {
      return {
        ok: false,
        error: `DmxRig.outputs contains invalid wire sender id: ${String(entry)}`,
      }
    }
    seen.add(entry as WireSenderId)
  }
  return { ok: true, value: Array.from(seen) }
}

export function validateHost(value: unknown): ValidationResult<string> {
  if (!isNonEmptyString(value)) {
    return { ok: false, error: 'Host must be a non-empty string' }
  }

  const host = value.trim()
  if (net.isIP(host) !== 0) {
    return { ok: true, value: host }
  }

  // Allow DNS-style hostnames only.
  const hostnameRegex = /^(?=.{1,253}$)(?!-)(?:[a-zA-Z0-9-]{1,63}\.)*[a-zA-Z0-9-]{1,63}$/
  if (!hostnameRegex.test(host)) {
    return { ok: false, error: 'Host must be a valid IP address or hostname' }
  }

  return { ok: true, value: host }
}

/** An sACN network interface, held as one of its IPv4 addresses. Empty lets the system choose. */
function validateSacnNetworkInterface(value: unknown, fieldName: string): ValidationResult<string> {
  if (typeof value !== 'string') {
    return { ok: false, error: `${fieldName} must be a string` }
  }
  const address = value.trim()
  if (address !== '' && !net.isIPv4(address)) {
    return { ok: false, error: `${fieldName} must be an IPv4 address` }
  }
  return { ok: true, value: address }
}

/** A host dmxnet can send to, which is four dotted octets. */
function validateArtNetHost(value: unknown): ValidationResult<string> {
  if (!isNonEmptyString(value)) {
    return { ok: false, error: 'Host must be a non-empty string' }
  }
  const host = value.trim()
  if (!net.isIPv4(host)) {
    return { ok: false, error: 'Host must be an IPv4 address' }
  }
  return { ok: true, value: host }
}

type StoredArtNetConfig = NonNullable<AppPreferences['artNetConfig']>
type StoredSacnConfig = NonNullable<AppPreferences['sacnConfig']>

/** Undefined and null both mean a settings field was not given. */
const isGiven = (value: unknown): boolean => value !== undefined && value !== null

function validateRefreshRateHz(value: unknown, fieldName: string): ValidationResult<number> {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return { ok: false, error: `${fieldName} must be a finite number` }
  }
  return { ok: true, value: clampDmxOutputRefreshRateHz(value) }
}

/**
 * Art-Net settings, held to one set of rules whether they come in an enable payload or from
 * prefs.json. Fields not given stay out of the result, and an empty host is kept as none set.
 *
 * @param prefix Leads each field's name in an error.
 */
function validateArtNetSettings(
  data: Record<string, unknown>,
  prefix: string,
): ValidationResult<Partial<StoredArtNetConfig>> {
  const out: Partial<StoredArtNetConfig> = {}
  if (isGiven(data.host)) {
    if (typeof data.host !== 'string') {
      return { ok: false, error: `${prefix}host must be a string` }
    }
    const host =
      data.host.trim() === '' ? { ok: true as const, value: '' } : validateArtNetHost(data.host)
    if (!host.ok) {
      return { ok: false, error: `${prefix}host: ${host.error}` }
    }
    out.host = host.value
  }
  for (const field of Object.keys(ART_NET_BOUNDS) as ArtNetBoundedField[]) {
    if (!isGiven(data[field])) continue
    const { min, max } = ART_NET_BOUNDS[field]
    const bounded = validateNumberInRange(data[field], min, max, `${prefix}${field}`, {
      integer: true,
    })
    if (!bounded.ok) return bounded
    out[field] = bounded.value
  }
  if (isGiven(data.refreshRateHz)) {
    const hz = validateRefreshRateHz(data.refreshRateHz, `${prefix}refreshRateHz`)
    if (!hz.ok) return hz
    out.refreshRateHz = hz.value
  }
  return { ok: true, value: out }
}

/**
 * sACN settings, held to one set of rules whether they come in an enable payload or from
 * prefs.json. Fields not given stay out of the result, and an empty destination or interface is
 * kept as none set.
 *
 * @param prefix Leads each field's name in an error.
 */
function validateSacnSettings(
  data: Record<string, unknown>,
  prefix: string,
): ValidationResult<Partial<StoredSacnConfig>> {
  const out: Partial<StoredSacnConfig> = {}
  if (isGiven(data.universe)) {
    const universe = validateNumberInRange(
      data.universe,
      SACN_UNIVERSE_MIN,
      SACN_UNIVERSE_MAX,
      `${prefix}universe`,
      { integer: true },
    )
    if (!universe.ok) return universe
    out.universe = universe.value
  }
  if (isGiven(data.useUnicast)) {
    if (typeof data.useUnicast !== 'boolean') {
      return { ok: false, error: `${prefix}useUnicast must be a boolean` }
    }
    out.useUnicast = data.useUnicast
  }
  if (isGiven(data.networkInterface)) {
    const iface = validateSacnNetworkInterface(data.networkInterface, `${prefix}networkInterface`)
    if (!iface.ok) return iface
    out.networkInterface = iface.value
  }
  if (isGiven(data.unicastDestination)) {
    if (typeof data.unicastDestination !== 'string') {
      return { ok: false, error: `${prefix}unicastDestination must be a string` }
    }
    const destination =
      data.unicastDestination === ''
        ? { ok: true as const, value: '' }
        : validateHost(data.unicastDestination)
    if (!destination.ok) {
      return { ok: false, error: `${prefix}unicastDestination: ${destination.error}` }
    }
    out.unicastDestination = destination.value
  }
  if (isGiven(data.refreshRateHz)) {
    const hz = validateRefreshRateHz(data.refreshRateHz, `${prefix}refreshRateHz`)
    if (!hz.ok) return hz
    out.refreshRateHz = hz.value
  }
  return { ok: true, value: out }
}

/**
 * The fields of a stored block that a settings check read, replaced by what it returned. A field
 * given as null leaves the block, since the check reads it as not given.
 */
function withSettings(
  stored: Record<string, unknown>,
  fields: readonly string[],
  settings: object,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...stored }
  for (const field of fields) {
    if (next[field] === null) delete next[field]
  }
  return { ...next, ...settings }
}

const ART_NET_FIELDS = ['host', ...Object.keys(ART_NET_BOUNDS), 'refreshRateHz'] as const
const SACN_FIELDS = [
  'universe',
  'useUnicast',
  'networkInterface',
  'unicastDestination',
  'refreshRateHz',
] as const

/**
 * Checks a stored Art-Net block, on the way in and again on the way back out, by the rules the
 * enable payload follows. An empty host is how "not configured" is stored, and restore skips on it.
 */
export function validateStoredArtNetConfig(value: unknown): ValidationResult<StoredArtNetConfig> {
  if (!isPlainObject(value)) {
    return { ok: false, error: 'artNetConfig must be an object' }
  }
  const settings = validateArtNetSettings(value, 'artNetConfig.')
  if (!settings.ok) return settings
  const next = withSettings(value, ART_NET_FIELDS, settings.value)
  return { ok: true, value: next as StoredArtNetConfig }
}

/**
 * Checks a stored sACN block, on the way in and again on the way back out, by the rules the enable
 * payload follows.
 */
export function validateStoredSacnConfig(value: unknown): ValidationResult<StoredSacnConfig> {
  if (!isPlainObject(value)) {
    return { ok: false, error: 'sacnConfig must be an object' }
  }
  const settings = validateSacnSettings(value, 'sacnConfig.')
  if (!settings.ok) return settings
  const next = withSettings(value, SACN_FIELDS, settings.value)
  return { ok: true, value: next as StoredSacnConfig }
}

const WINDOWS_COM_PORT = /^(?:\\\\\.\\)?COM\d{1,3}$/i
const SERIAL_DEVICE = /^\/dev\/(?:(?:tty|cu)[\w.:+@-]+|serial\/by-(?:id|path)\/[\w.:+@-]+)$/

/**
 * A serial device path as the serial port list reports one: a Windows COM port, plain or in its
 * `\\.\` form, or a serial device under /dev (tty and cu devices, and the /dev/serial links).
 * Anything else, another device, a file elsewhere or a path that climbs back out of /dev, is
 * refused before it reaches the serial driver.
 */
export function validateSerialDevicePath(value: unknown): ValidationResult<string> {
  if (!isNonEmptyString(value)) {
    return { ok: false, error: 'Device path is required' }
  }
  const devicePath = value.trim()
  if (WINDOWS_COM_PORT.test(devicePath)) {
    return { ok: true, value: devicePath }
  }
  if (SERIAL_DEVICE.test(devicePath) && !devicePath.split('/').includes('..')) {
    return { ok: true, value: devicePath }
  }
  return { ok: false, error: 'Device path must be a COM port or a serial device under /dev' }
}

export function validateSenderEnablePayload(data: unknown): ValidationResult<SenderConfig> {
  if (!isPlainObject(data)) {
    return { ok: false, error: 'Invalid sender payload' }
  }

  const senderValidation = validateSenderId(data.sender)
  if (!senderValidation.ok) {
    return senderValidation
  }

  const sender = senderValidation.value

  switch (sender) {
    case 'ipc': {
      const config: IpcSenderConfig = { sender: 'ipc' }
      return { ok: true, value: config }
    }

    case 'sacn': {
      const settings = validateSacnSettings(data, 'SACN ')
      if (!settings.ok) {
        return settings
      }
      const sacn = settings.value
      const hz = dmxOutputRefreshRateHzFromUnknownPayload(data as Record<string, unknown>)
      const config: SacnSenderConfig = {
        sender: 'sacn',
        universe: sacn.universe ?? SACN_UNIVERSE_MIN,
        networkInterface: sacn.networkInterface || undefined,
        useUnicast: sacn.useUnicast ?? false,
        unicastDestination: sacn.unicastDestination || undefined,
        maxOutputRate: hz,
        minRefreshRate: hz,
      }
      return { ok: true, value: config }
    }

    case 'enttecpro': {
      if (!isNonEmptyString(data.devicePath)) {
        return { ok: false, error: 'Port (device path) is required for EnttecPro sender' }
      }
      const devicePath = validateSerialDevicePath(data.devicePath)
      if (!devicePath.ok) {
        return devicePath
      }
      const port = devicePath.value
      // Absence selects the default rate (applied where the config is consumed). A supplied value
      // must be a finite number, or the payload is rejected.
      let dmxSpeed: number | undefined
      if (data.dmxSpeed !== undefined) {
        if (typeof data.dmxSpeed !== 'number' || !Number.isFinite(data.dmxSpeed)) {
          return { ok: false, error: 'EnttecPro dmxSpeed must be a finite number' }
        }
        dmxSpeed = clampDmxOutputRefreshRateHz(data.dmxSpeed)
      }
      // We're treating USB adapters as single-universe; always use universe 0
      const config: SerialSenderConfig = {
        sender: 'enttecpro',
        devicePath: port,
        universe: 0,
        dmxSpeed,
      }
      return { ok: true, value: config }
    }

    case 'opendmx': {
      if (!isNonEmptyString(data.devicePath)) {
        return { ok: false, error: 'Port (device path) is required for OpenDMX sender' }
      }
      const devicePath = validateSerialDevicePath(data.devicePath)
      if (!devicePath.ok) {
        return devicePath
      }
      const port = devicePath.value
      // Absence selects the default rate (applied where the config is consumed). A supplied value
      // must be a finite number, or the payload is rejected.
      let dmxSpeed: number | undefined
      if (data.dmxSpeed !== undefined) {
        if (typeof data.dmxSpeed !== 'number' || !Number.isFinite(data.dmxSpeed)) {
          return { ok: false, error: 'OpenDMX dmxSpeed must be a finite number' }
        }
        dmxSpeed = normalizeOpenDmxSpeedHz(data.dmxSpeed)
      }
      // We're treating USB adapters as single-universe; always use universe 0
      const config: SerialSenderConfig = {
        sender: 'opendmx',
        devicePath: port,
        universe: 0,
        dmxSpeed,
      }
      return { ok: true, value: config }
    }

    case 'artnet': {
      const settings = validateArtNetSettings(data, 'ArtNet ')
      if (!settings.ok) {
        return settings
      }
      const artNet = settings.value
      const hz = dmxOutputRefreshRateHzFromUnknownPayload(data as Record<string, unknown>)
      const config: ArtNetSenderConfig = {
        sender: 'artnet',
        host: artNet.host || '127.0.0.1',
        universe: artNet.universe ?? 0,
        net: artNet.net ?? 0,
        subnet: artNet.subnet ?? 0,
        port: artNet.port ?? 6454,
        base_refresh_interval: artNetBaseRefreshIntervalMs(hz),
        maxOutputRate: hz,
      }
      return { ok: true, value: config }
    }

    default:
      return { ok: false, error: `Invalid sender: ${sender}` }
  }
}
