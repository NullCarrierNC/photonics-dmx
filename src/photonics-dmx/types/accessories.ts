/**
 * DMX accessories: devices on the wire that are not lights, such as smoke machines, cold spark
 * units and flame units. They live in one list beside the light templates, outside any rig.
 */
import type { CueType } from '../cues/types/cueTypes'
import type { WireSenderId } from './rigs'

/** A triggered accessory's channel: its on value while firing, its off value otherwise. */
export interface AccessoryChannel {
  channel: number
  onValue: number
  offValue: number
}

/** A fixed value accessory's channel, held at one value whenever output runs. */
export interface AccessoryFixedChannel {
  channel: number
  value: number
}

/** A key and its modifiers. `code` is a `KeyboardEvent.code`, the physical key. */
export interface AccessoryKeyBinding {
  code: string
  ctrl: boolean
  alt: boolean
  shift: boolean
  meta: boolean
}

export const ACCESSORY_KEY_MODES = ['one-shot', 'while-held'] as const
export type AccessoryKeyMode = (typeof ACCESSORY_KEY_MODES)[number]

export const ACCESSORY_KEY_SCOPES = ['focused', 'system-wide'] as const
export type AccessoryKeyScope = (typeof ACCESSORY_KEY_SCOPES)[number]

/**
 * What fires an accessory. Fog and strobe hold it on while the game holds them, up to the max
 * duration. The bonus effect, a listed cue type and a one-shot key fire it for the max duration.
 */
export type AccessoryTrigger =
  | { type: 'fog' }
  | { type: 'strobe' }
  | { type: 'bonus-effect' }
  | { type: 'cue-types'; cueTypes: CueType[] }
  | {
      type: 'key'
      binding: AccessoryKeyBinding
      mode: AccessoryKeyMode
      scope: AccessoryKeyScope
    }

export const ACCESSORY_TYPES = ['triggered', 'fixed'] as const

interface AccessoryBase {
  id: string
  name: string
  enabled: boolean
  /** Wire senders it publishes to, the same rule as `DmxRig.outputs`. Undefined is all of them. */
  outputs?: WireSenderId[]
}

/** Fires its channels when a trigger does, for at most the max duration, then cools down. */
export interface TriggeredAccessory extends AccessoryBase {
  type: 'triggered'
  /** At least one. */
  channels: AccessoryChannel[]
  maxDurationMs: number
  cooldownMs: number
  triggers: AccessoryTrigger[]
}

/** Holds its channels at fixed values whenever output runs, such as a hazer level or a fan. */
export interface FixedAccessory extends AccessoryBase {
  type: 'fixed'
  /** At least one. */
  channels: AccessoryFixedChannel[]
}

export type DmxAccessory = TriggeredAccessory | FixedAccessory

export interface DmxAccessoriesConfig {
  accessories: DmxAccessory[]
  schemaVersion: number
}

export const ACCESSORIES_SCHEMA_VERSION = 1

export const ACCESSORY_MAX_DURATION_MS_MIN = 100
export const ACCESSORY_MAX_DURATION_MS_MAX = 60_000
export const ACCESSORY_MAX_DURATION_MS_DEFAULT = 3_000
export const ACCESSORY_COOLDOWN_MS_MAX = 300_000

/** Function keys, which no typing or game control needs, so the OS hook can take them. */
const FUNCTION_KEY = /^F(?:[1-9]|1\d|2[0-4])$/

/**
 * Whether a binding may be held system wide. The OS hook takes its key from every other
 * application, so only a function key or a chord with Ctrl, Alt or Meta qualifies.
 */
export function isSystemWideKeyBinding(binding: AccessoryKeyBinding): boolean {
  return FUNCTION_KEY.test(binding.code) || binding.ctrl || binding.alt || binding.meta
}

/** Escape closes dialogs and can be the blackout key, so no accessory takes it. */
export const RESERVED_ACCESSORY_KEY_CODES: ReadonlySet<string> = new Set(['Escape'])
