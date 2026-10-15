import type { FixedAccessory, TriggeredAccessory } from '../../types/accessories'

/** A one-channel smoke machine fired by fog, with any field overridden. */
export function smokeMachine(overrides: Partial<TriggeredAccessory> = {}): TriggeredAccessory {
  return {
    id: 'smoke-1',
    name: 'Fogger',
    type: 'triggered',
    enabled: true,
    channels: [{ channel: 100, onValue: 255, offValue: 0 }],
    maxDurationMs: 3000,
    cooldownMs: 0,
    triggers: [{ type: 'fog' }],
    ...overrides,
  }
}

/** A one-channel fixed value accessory, such as a fogger's fan, with any field overridden. */
export function fixedAccessory(overrides: Partial<FixedAccessory> = {}): FixedAccessory {
  return {
    id: 'fan-1',
    name: 'Fogger fan',
    type: 'fixed',
    enabled: true,
    channels: [{ channel: 101, value: 40 }],
    ...overrides,
  }
}
