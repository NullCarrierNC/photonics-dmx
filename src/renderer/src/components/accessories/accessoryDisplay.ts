import {
  ACCESSORY_CUE_TYPES,
  ACCESSORY_MAX_DURATION_MS_DEFAULT,
  type AccessoryKeyBinding,
  type AccessoryTrigger,
  type DmxAccessory,
  type FixedAccessory,
  type TriggeredAccessory,
} from '../../../../photonics-dmx/types/accessories'
import { DMX_CHANNEL_MAX, type DmxRig } from '../../../../photonics-dmx/types'
import type { CueType } from '../../../../photonics-dmx/cues/types/cueTypes'

/** "BigRockEnding" reads "Big Rock Ending", "Flare_Fast" reads "Flare Fast". */
export function cueTypeLabel(cueType: CueType): string {
  return cueType.replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2')
}

/** The YARG lighting cues an accessory can fire on, in alphabetical order of their labels. */
export const ACCESSORY_CUE_TYPE_OPTIONS: readonly CueType[] = [...ACCESSORY_CUE_TYPES].sort(
  (a, b) => cueTypeLabel(a).localeCompare(cueTypeLabel(b)),
)

/** The name and help line of each trigger type, in the order the trigger picker offers them. */
export const TRIGGER_TYPE_TEXT: Readonly<
  Record<AccessoryTrigger['type'], { label: string; help: string }>
> = {
  'fog': {
    label: 'Fog',
    help: 'YARG and RB3. On while the game runs fog, up to the max duration.',
  },
  'strobe': {
    label: 'Strobe',
    help: 'On while any strobe runs, up to the max duration. It does not flash with the strobe.',
  },
  'bonus-effect': {
    label: 'Bonus effect',
    help: 'YARG only. On for 4 beats when YARG calls its bonus effect, up to the max duration. Off while a chart blackout or the Fallback holds the look.',
  },
  'star-power': {
    label: 'Star power',
    help: "YARG only. On while any player's star power is active, up to the max duration. Off while a chart blackout or the Fallback holds the look.",
  },
  'cue-types': {
    label: 'Lighting cues',
    help: 'YARG only. On while one of the chosen cues plays, up to the max duration.',
  },
  'key': {
    label: 'Key',
    help: 'A key press fires it.',
  },
}

/** "F9", "Ctrl+Shift+S", "Alt+1". */
export function keyBindingLabel(binding: AccessoryKeyBinding): string {
  const key = binding.code.replace(/^Key/, '').replace(/^Digit/, '')
  const mods = [
    binding.ctrl ? 'Ctrl' : null,
    binding.alt ? 'Alt' : null,
    binding.shift ? 'Shift' : null,
    binding.meta ? 'Meta' : null,
  ].filter((mod): mod is string => mod !== null)
  return [...mods, key].join('+')
}

export function triggerLabel(trigger: AccessoryTrigger): string {
  switch (trigger.type) {
    case 'cue-types':
      return trigger.cueTypes.map(cueTypeLabel).join(', ')
    case 'key':
      return keyBindingLabel(trigger.binding)
    default:
      return TRIGGER_TYPE_TEXT[trigger.type].label
  }
}

/** The triggers in one line, or a note that nothing fires it but Test. */
export function triggerSummary(triggers: readonly AccessoryTrigger[]): string {
  return triggers.length === 0 ? 'No triggers, Test only' : triggers.map(triggerLabel).join(', ')
}

/** The first channel after every channel a rig or accessory already uses, or 1 when full. */
function nextFreeChannel(rigs: readonly DmxRig[], accessories: readonly DmxAccessory[]): number {
  let highest = 0
  for (const rig of rigs) {
    const { frontLights, backLights, strobeLights } = rig.config
    for (const light of [...frontLights, ...backLights, ...strobeLights]) {
      for (const channel of Object.values(light.channels)) {
        if (typeof channel === 'number') highest = Math.max(highest, channel)
      }
      for (const extra of light.extraChannels ?? []) highest = Math.max(highest, extra.channel)
    }
  }
  for (const accessory of accessories) {
    for (const { channel } of accessory.channels) highest = Math.max(highest, channel)
  }
  return highest < DMX_CHANNEL_MAX ? highest + 1 : 1
}

/** A new triggered accessory on the first free channel, fired by fog. */
export function newAccessory(
  rigs: readonly DmxRig[],
  accessories: readonly DmxAccessory[],
): TriggeredAccessory {
  return {
    id: crypto.randomUUID(),
    name: 'Smoke machine',
    type: 'triggered',
    enabled: true,
    channels: [{ channel: nextFreeChannel(rigs, accessories), onValue: 255, offValue: 0 }],
    maxDurationMs: ACCESSORY_MAX_DURATION_MS_DEFAULT,
    cooldownMs: 0,
    triggers: [{ type: 'fog' }],
  }
}

/**
 * The same accessory as the other type, keeping its name, routing and channel numbers. `before` is
 * the accessory as it last was that type, whose triggers, durations and values come back with it.
 * A new fixed row starts at the off value, since a fixed accessory holds it with no cap.
 */
export function switchAccessoryType(
  accessory: DmxAccessory,
  before: DmxAccessory | null = null,
): DmxAccessory {
  const { id, name, enabled, outputs } = accessory
  const base = { id, name, enabled, ...(outputs !== undefined ? { outputs } : {}) }
  if (accessory.type === 'triggered') {
    const kept = before?.type === 'fixed' ? before.channels : []
    const fixed: FixedAccessory = {
      ...base,
      type: 'fixed',
      channels: accessory.channels.map(({ channel, offValue }) => ({
        channel,
        value: kept.find((row) => row.channel === channel)?.value ?? offValue,
      })),
    }
    return fixed
  }
  const kept = before?.type === 'triggered' ? before : null
  return {
    ...base,
    type: 'triggered',
    channels: accessory.channels.map(
      ({ channel, value }) =>
        kept?.channels.find((row) => row.channel === channel) ?? {
          channel,
          onValue: value,
          offValue: 0,
        },
    ),
    maxDurationMs: kept?.maxDurationMs ?? ACCESSORY_MAX_DURATION_MS_DEFAULT,
    cooldownMs: kept?.cooldownMs ?? 0,
    triggers: kept?.triggers ?? [{ type: 'fog' }],
  }
}
