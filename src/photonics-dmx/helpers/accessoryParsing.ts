/**
 * Checks an accessory that arrives from outside the app, an IPC save or the accessories file,
 * field by field. A save is refused on the first fault, and a load drops the accessory it is in,
 * apart from the cue types no accessory fires on, which a load drops alone.
 */
import {
  ACCESSORY_COOLDOWN_MS_MAX,
  ACCESSORY_CUE_TYPES,
  ACCESSORY_KEY_MODES,
  ACCESSORY_KEY_SCOPES,
  ACCESSORY_TYPES,
  ACCESSORY_MAX_DURATION_MS_MAX,
  ACCESSORY_MAX_DURATION_MS_MIN,
  RESERVED_ACCESSORY_KEY_CODES,
  accessoryKeyAccelerator,
  blackoutKeyTrigger,
  isFunctionKeyOrChord,
  type AccessoryChannel,
  type AccessoryFixedChannel,
  type AccessoryKeyBinding,
  type AccessoryTrigger,
  type DmxAccessory,
} from '../types/accessories'
import { DMX_CHANNEL_MAX } from '../types/dmxChannels'
import { WIRE_SENDER_IDS, type WireSenderId } from '../types/rigs'
import { isCueType, type CueType } from '../cues/types/cueTypes'
import { isPlainObject } from '../../shared/plainObject'
import type { ValidationResult } from '../../shared/payloadValidation'
import type { BlackoutShortcutBinding } from '../../shared/blackoutShortcut'

type Result<T> = ValidationResult<T>

const fail = (error: string): { ok: false; error: string } => ({ ok: false, error })

function isInteger(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
}

function parseChannel(raw: unknown, path: string): Result<AccessoryChannel> {
  if (!isPlainObject(raw)) return fail(`${path} must be an object`)
  if (!isInteger(raw.channel, 1, DMX_CHANNEL_MAX)) {
    return fail(`${path}.channel must be a whole number from 1 to ${DMX_CHANNEL_MAX}`)
  }
  if (!isInteger(raw.onValue, 0, 255)) return fail(`${path}.onValue must be 0 to 255`)
  if (!isInteger(raw.offValue, 0, 255)) return fail(`${path}.offValue must be 0 to 255`)
  return { ok: true, value: { channel: raw.channel, onValue: raw.onValue, offValue: raw.offValue } }
}

function parseFixedChannel(raw: unknown, path: string): Result<AccessoryFixedChannel> {
  if (!isPlainObject(raw)) return fail(`${path} must be an object`)
  if (!isInteger(raw.channel, 1, DMX_CHANNEL_MAX)) {
    return fail(`${path}.channel must be a whole number from 1 to ${DMX_CHANNEL_MAX}`)
  }
  if (!isInteger(raw.value, 0, 255)) return fail(`${path}.value must be 0 to 255`)
  return { ok: true, value: { channel: raw.channel, value: raw.value } }
}

export function parseKeyBinding(raw: unknown, path: string): Result<AccessoryKeyBinding> {
  if (!isPlainObject(raw)) return fail(`${path} must be an object`)
  if (typeof raw.code !== 'string' || !/^[A-Za-z0-9]+$/.test(raw.code)) {
    return fail(`${path}.code must name a key`)
  }
  if (RESERVED_ACCESSORY_KEY_CODES.has(raw.code)) {
    return fail(`${path}.code ${raw.code} is reserved`)
  }
  const flags = ['ctrl', 'alt', 'shift', 'meta'] as const
  for (const flag of flags) {
    if (typeof raw[flag] !== 'boolean') return fail(`${path}.${flag} must be true or false`)
  }
  return {
    ok: true,
    value: {
      code: raw.code,
      ctrl: raw.ctrl === true,
      alt: raw.alt === true,
      shift: raw.shift === true,
      meta: raw.meta === true,
    },
  }
}

/** A trigger, or null for a cue-types trigger whose every cue type was dropped. */
function parseTrigger(
  raw: unknown,
  path: string,
  dropped?: (note: string) => void,
): Result<AccessoryTrigger | null> {
  if (!isPlainObject(raw)) return fail(`${path} must be an object`)
  switch (raw.type) {
    case 'fog':
    case 'strobe':
    case 'bonus-effect':
    case 'star-power':
      return { ok: true, value: { type: raw.type } }
    case 'cue-types': {
      if (!Array.isArray(raw.cueTypes) || raw.cueTypes.length === 0) {
        return fail(`${path}.cueTypes must list at least one cue type`)
      }
      const cueTypes: CueType[] = []
      const unfired: CueType[] = []
      for (const cueType of raw.cueTypes) {
        const notLighting = `${path}.cueTypes holds ${String(cueType)}, which is not a lighting cue`
        if (typeof cueType !== 'string' || !isCueType(cueType)) return fail(notLighting)
        const fires = ACCESSORY_CUE_TYPES.has(cueType)
        if (!fires && !dropped) return fail(notLighting)
        const list = fires ? cueTypes : unfired
        if (!list.includes(cueType)) list.push(cueType)
      }
      if (unfired.length > 0) dropped?.(`${path} listed ${unfired.join(', ')}`)
      if (cueTypes.length === 0) return { ok: true, value: null }
      return { ok: true, value: { type: 'cue-types', cueTypes } }
    }
    case 'key': {
      const binding = parseKeyBinding(raw.binding, `${path}.binding`)
      if (!binding.ok) return binding
      if (!oneOf(raw.mode, ACCESSORY_KEY_MODES)) {
        return fail(`${path}.mode must be one of: ${ACCESSORY_KEY_MODES.join(', ')}`)
      }
      if (!oneOf(raw.scope, ACCESSORY_KEY_SCOPES)) {
        return fail(`${path}.scope must be one of: ${ACCESSORY_KEY_SCOPES.join(', ')}`)
      }
      if (raw.scope === 'system-wide') {
        if (raw.mode === 'while-held') {
          return fail(`${path} cannot be held system wide, since the OS reports no key release`)
        }
        if (!isFunctionKeyOrChord(binding.value)) {
          return fail(`${path} needs a function key or a Ctrl, Alt or Meta chord system wide`)
        }
        if (accessoryKeyAccelerator(binding.value) === null) {
          return fail(`${path}: the OS hook cannot take ${binding.value.code} system wide`)
        }
      }
      return {
        ok: true,
        value: { type: 'key', binding: binding.value, mode: raw.mode, scope: raw.scope },
      }
    }
    default:
      return fail(`${path}.type ${String(raw.type)} is not a trigger this build knows`)
  }
}

function parseList<T>(
  raw: unknown,
  path: string,
  parse: (raw: unknown, path: string) => Result<T>,
): Result<T[]> {
  if (!Array.isArray(raw)) return fail(`${path} must be a list`)
  const value: T[] = []
  for (let i = 0; i < raw.length; i++) {
    const entry = parse(raw[i], `${path}[${i}]`)
    if (!entry.ok) return entry
    value.push(entry.value)
  }
  return { ok: true, value }
}

function parseOutputs(raw: unknown, path: string): Result<WireSenderId[] | undefined> {
  if (raw === undefined || raw === null) return { ok: true, value: undefined }
  if (!Array.isArray(raw)) return fail(`${path} must be a list of wire senders`)
  const outputs: WireSenderId[] = []
  for (const entry of raw) {
    if (!oneOf(entry, WIRE_SENDER_IDS)) {
      return fail(`${path} holds ${String(entry)}, which is not a wire sender`)
    }
    if (!outputs.includes(entry)) outputs.push(entry)
  }
  return { ok: true, value: outputs }
}

/** A channel number that appears twice in `channels`, if one does. */
function repeatedChannel(channels: ReadonlyArray<{ channel: number }>): number | undefined {
  const used = channels.map(({ channel }) => channel)
  return used.find((channel, i) => used.indexOf(channel) !== i)
}

/** A list of channel rows, at least one and none twice. */
function parseChannelRows<T extends { channel: number }>(
  raw: unknown,
  path: string,
  parse: (raw: unknown, path: string) => Result<T>,
): Result<T[]> {
  const rows = parseList(raw, `${path}.channels`, parse)
  if (!rows.ok) return rows
  if (rows.value.length === 0) return fail(`${path}.channels must hold at least one channel`)
  const repeated = repeatedChannel(rows.value)
  if (repeated !== undefined) return fail(`${path} uses channel ${repeated} twice`)
  return rows
}

/**
 * One accessory, built from the fields this build knows. Given the blackout key, an enabled
 * accessory may not hold a key trigger that key takes. Given `dropped`, a load drops and notes the
 * cue types no accessory fires on.
 */
export function parseDmxAccessory(
  raw: unknown,
  path: string,
  blackout?: BlackoutShortcutBinding,
  dropped?: (note: string) => void,
): Result<DmxAccessory> {
  if (!isPlainObject(raw)) return fail(`${path} must be an object`)
  if (typeof raw.id !== 'string' || raw.id.trim() === '') return fail(`${path}.id must be set`)
  if (typeof raw.name !== 'string' || raw.name.trim() === '') {
    return fail(`${path}.name must be set`)
  }
  if (typeof raw.enabled !== 'boolean') return fail(`${path}.enabled must be true or false`)
  const outputs = parseOutputs(raw.outputs, `${path}.outputs`)
  if (!outputs.ok) return outputs
  const base = {
    id: raw.id,
    name: raw.name.trim(),
    enabled: raw.enabled,
    ...(outputs.value !== undefined ? { outputs: outputs.value } : {}),
  }

  if (raw.type === 'fixed') {
    const channels = parseChannelRows(raw.channels, path, parseFixedChannel)
    if (!channels.ok) return channels
    return { ok: true, value: { ...base, type: 'fixed', channels: channels.value } }
  }
  if (raw.type !== 'triggered') {
    return fail(`${path}.type must be one of: ${ACCESSORY_TYPES.join(', ')}`)
  }

  const channels = parseChannelRows(raw.channels, path, parseChannel)
  if (!channels.ok) return channels
  if (!isInteger(raw.maxDurationMs, ACCESSORY_MAX_DURATION_MS_MIN, ACCESSORY_MAX_DURATION_MS_MAX)) {
    return fail(
      `${path}.maxDurationMs must be ${ACCESSORY_MAX_DURATION_MS_MIN} to ` +
        `${ACCESSORY_MAX_DURATION_MS_MAX}`,
    )
  }
  if (!isInteger(raw.cooldownMs, 0, ACCESSORY_COOLDOWN_MS_MAX)) {
    return fail(`${path}.cooldownMs must be 0 to ${ACCESSORY_COOLDOWN_MS_MAX}`)
  }
  const triggers = parseList(raw.triggers, `${path}.triggers`, (entry, at) =>
    parseTrigger(entry, at, dropped),
  )
  if (!triggers.ok) return triggers

  const accessory: DmxAccessory = {
    ...base,
    type: 'triggered',
    channels: channels.value,
    maxDurationMs: raw.maxDurationMs,
    cooldownMs: raw.cooldownMs,
    triggers: triggers.value.filter((trigger) => trigger !== null),
  }
  const taken = blackout && accessory.enabled ? blackoutKeyTrigger(accessory, blackout) : null
  if (taken) {
    return fail(
      `${path}.triggers[${taken.index}].binding ${taken.binding.code} is the blackout key`,
    )
  }
  return { ok: true, value: accessory }
}

/** The whole list, which also needs its ids unique. */
export function parseDmxAccessoryList(
  raw: unknown,
  path: string,
  blackout?: BlackoutShortcutBinding,
): Result<DmxAccessory[]> {
  const list = parseList(raw, path, (entry, at) => parseDmxAccessory(entry, at, blackout))
  if (!list.ok) return list
  const ids = new Set<string>()
  for (const accessory of list.value) {
    if (ids.has(accessory.id)) return fail(`${path} holds the id ${accessory.id} twice`)
    ids.add(accessory.id)
  }
  return list
}
