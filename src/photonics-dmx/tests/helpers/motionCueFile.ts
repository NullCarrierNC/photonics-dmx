import type { NodeCueMode } from '../../cues/types/nodeCueTypes'

const motionPattern = (id: string) => ({
  id,
  type: 'action',
  effectType: 'motion-pattern',
  target: {
    groups: { source: 'literal', value: 'front' },
    filter: { source: 'literal', value: 'all' },
  },
  motionPattern: {
    pattern: { source: 'literal', value: 'circle' },
    speed: { source: 'literal', value: 0.5 },
    size: { source: 'literal', value: 30 },
  },
  timing: {
    waitForCondition: { source: 'literal', value: 'none' },
    waitForTime: { source: 'literal', value: 0 },
    duration: { source: 'literal', value: 400 },
    waitUntilCondition: { source: 'literal', value: 'none' },
    waitUntilTime: { source: 'literal', value: 0 },
  },
  layer: { source: 'literal', value: 120 },
})

/** A motion library of one program. A broken one holds an action no event reaches. */
export function motionFile(mode: NodeCueMode, groupId: string, broken = false) {
  const event =
    mode === 'audio'
      ? { id: 'ev', type: 'event', eventType: 'beat', threshold: 0.5, triggerMode: 'edge' }
      : { id: 'ev', type: 'event', eventType: 'cue-called' }
  const actions = broken ? [motionPattern('mp'), motionPattern('orphan')] : [motionPattern('mp')]
  return {
    version: 1,
    mode,
    group: { id: groupId, name: groupId },
    cues: [
      {
        kind: 'motion',
        id: `${groupId}-move`,
        name: 'Move',
        nodes: { events: [event], actions, logic: [] },
        connections: [{ from: 'ev', to: 'mp' }],
      },
    ],
  }
}
