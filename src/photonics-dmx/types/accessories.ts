/**
 * DMX accessories: devices on the wire that are not lights, such as smoke machines, cold spark
 * units and flame units. They live in one list beside the light templates, outside any rig.
 */
import { CueType, isKeyframeCueType, isStrobeCueType, lightingCueMap } from '../cues/types/cueTypes'
import type { WireSenderId } from './rigs'
import { isBlackoutKeyPress, type BlackoutShortcutBinding } from '../../shared/blackoutShortcut'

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

/** The triggers that carry no settings of their own. */
export const ACCESSORY_FLAG_TRIGGERS = ['fog', 'strobe', 'bonus-effect', 'star-power'] as const

/**
 * What fires an accessory, each up to the max duration. Fog and strobe hold it on while the game
 * holds them, the bonus effect for four beats from a call, star power while any player has it
 * active, a listed cue type while one of its cues plays, and a while-held key while the key is
 * down. A one-shot key fires it for the max duration.
 */
export type AccessoryTrigger =
  | { type: (typeof ACCESSORY_FLAG_TRIGGERS)[number] }
  | { type: 'cue-types'; cueTypes: CueType[] }
  | {
      type: 'key'
      binding: AccessoryKeyBinding
      mode: AccessoryKeyMode
      scope: AccessoryKeyScope
    }

/**
 * The cue types a cue-types trigger fires on: the YARG lighting cues that start a look. A strobe
 * rides the strobe trigger, a keyframe steps the running cue on, and NoCue lights nothing.
 */
export const ACCESSORY_CUE_TYPES: ReadonlySet<CueType> = new Set(
  Object.values(lightingCueMap).filter(
    (cueType) =>
      !isStrobeCueType(cueType) && !isKeyframeCueType(cueType) && cueType !== CueType.NoCue,
  ),
)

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

/** Electron's accelerator names for the codes it does not spell as the code itself. */
const ACCELERATOR_KEY_NAMES: Readonly<Record<string, string>> = {
  Space: 'Space',
  Enter: 'Enter',
  Tab: 'Tab',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Insert: 'Insert',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backquote: '`',
  NumpadAdd: 'numadd',
  NumpadSubtract: 'numsub',
  NumpadMultiply: 'nummult',
  NumpadDivide: 'numdiv',
  NumpadDecimal: 'numdec',
  NumLock: 'Numlock',
  ScrollLock: 'Scrolllock',
  PrintScreen: 'PrintScreen',
}

function acceleratorKey(code: string): string | null {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3)
  if (/^Digit\d$/.test(code)) return code.slice(5)
  if (FUNCTION_KEY.test(code)) return code
  if (/^Numpad\d$/.test(code)) return `num${code.slice(6)}`
  return ACCELERATOR_KEY_NAMES[code] ?? null
}

/**
 * The Electron accelerator the OS hook registers for a binding, or null for a key Electron has no
 * name for, such as Pause, ContextMenu or the ISO key beside left Shift.
 */
export function accessoryKeyAccelerator(binding: AccessoryKeyBinding): string | null {
  const key = acceleratorKey(binding.code)
  if (key === null) return null
  const mods = [
    binding.ctrl ? 'Control' : null,
    binding.alt ? 'Alt' : null,
    binding.shift ? 'Shift' : null,
    binding.meta ? 'Super' : null,
  ].filter((mod): mod is string => mod !== null)
  return [...mods, key].join('+')
}

/** A function key or a chord with Ctrl, Alt or Meta, AltGr and Option chords included. */
export function isFunctionKeyOrChord(binding: AccessoryKeyBinding): boolean {
  return FUNCTION_KEY.test(binding.code) || binding.ctrl || binding.alt || binding.meta
}

/**
 * Whether a binding may be held system wide. The OS hook takes its key from every other
 * application, so only a function key or a chord with Ctrl, Alt or Meta qualifies, and only on a
 * key Electron can name.
 */
export function isSystemWideKeyBinding(binding: AccessoryKeyBinding): boolean {
  return isFunctionKeyOrChord(binding) && accessoryKeyAccelerator(binding) !== null
}

/** Escape closes dialogs and can be the blackout key, so no accessory takes it. */
export const RESERVED_ACCESSORY_KEY_CODES: ReadonlySet<string> = new Set(['Escape'])

/**
 * Whether the blackout key takes a press of this binding, which then never reaches an accessory.
 * `printed` is the character the press printed, known only while a key is being recorded. A stored
 * binding has none, so `IntlBackslash`, which prints the backtick on a UK or ISO Mac keyboard,
 * counts as the backtick whatever it prints.
 */
function isBlackoutKeyBinding(
  binding: AccessoryKeyBinding,
  blackout: BlackoutShortcutBinding,
  printed = '',
): boolean {
  if (blackout.scope === 'disabled') return false
  const press = {
    code: binding.code === 'IntlBackslash' ? 'Backquote' : binding.code,
    key: printed,
    ctrl: binding.ctrl,
    alt: binding.alt,
    meta: binding.meta,
  }
  return isBlackoutKeyPress(press, blackout.key)
}

/** Why an accessory cannot take a key, or null when it can. */
export function accessoryKeyRefusal(
  binding: AccessoryKeyBinding,
  blackout: BlackoutShortcutBinding,
  printed = '',
): string | null {
  if (RESERVED_ACCESSORY_KEY_CODES.has(binding.code)) {
    return 'Escape is kept for dialogs and blackout.'
  }
  if (isBlackoutKeyBinding(binding, blackout, printed)) {
    return blackout.key === 'backquote'
      ? 'The backtick is the blackout key.'
      : 'Escape is the blackout key.'
  }
  return null
}

/** The first key trigger the blackout key takes, with its index, or null when none is. */
export function blackoutKeyTrigger(
  accessory: DmxAccessory,
  blackout: BlackoutShortcutBinding,
): { index: number; binding: AccessoryKeyBinding } | null {
  if (accessory.type !== 'triggered') return null
  for (const [index, trigger] of accessory.triggers.entries()) {
    if (trigger.type === 'key' && isBlackoutKeyBinding(trigger.binding, blackout)) {
      return { index, binding: trigger.binding }
    }
  }
  return null
}

/** The list with each enabled accessory holding a key the blackout key takes turned off. */
export function withBlackoutKeyAccessoriesOff(
  accessories: readonly DmxAccessory[],
  blackout: BlackoutShortcutBinding,
): { accessories: DmxAccessory[]; turnedOff: DmxAccessory[] } {
  const turnedOff = accessories.filter(
    (accessory) => accessory.enabled && blackoutKeyTrigger(accessory, blackout) !== null,
  )
  return {
    accessories: accessories.map((accessory) =>
      turnedOff.includes(accessory) ? { ...accessory, enabled: false } : accessory,
    ),
    turnedOff,
  }
}
