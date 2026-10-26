/**
 * Handlers for the control-flow logic nodes: branching, gating, tempo derivation, list selection,
 * the engine-blocking delay, stopping a raised effect, and the debugger tap.
 */

import { beatDurationMs } from '../../../../helpers/tempo'
import { RENDERER_RECEIVE } from '../../../../../shared/ipcChannels'
import { monotonicNowMs } from '../../../../../shared/time'
import {
  FRAME_GATE_DEFAULT_OPEN_FRACTION,
  TEMPO_DEFAULTS,
  type FrameGateLogicNode,
  type LogicNode,
  type ValueSource,
  type VariableType,
} from '../../../types/nodeCueTypes'
import { resolveNumber, resolveBoolean, resolveString, parseColor } from '../valueResolver'
import { extractCueDataValue } from '../dataExtractors'
import { log, warnOncePerNode, type HandlerCtx, type LogicHandler } from './handlerContext'

export const selectFromListHandler: LogicHandler<'select-from-list'> = (logicNode, ctx) => {
  const { nodeId, context, variableDefinitions, getVarStore } = ctx
  // Pick a number from an inline list by index, with wraparound (the numeric analogue of
  // color-from-index). An empty list leaves the target variable unwritten.
  const list = logicNode.list
  if (!list || list.length === 0) {
    log.warn(`select-from-list node ${nodeId}: list is empty`)
    return ctx.next()
  }
  const rawIndex = resolveNumber(logicNode.index, context, variableDefinitions)
  const idx = Math.floor(isNaN(rawIndex) ? 0 : rawIndex)
  const wrapped = ((idx % list.length) + list.length) % list.length
  const targetVarStore = getVarStore(logicNode.assignTo)
  targetVarStore.set(logicNode.assignTo, { type: 'number', value: list[wrapped] })
  return ctx.next()
}

export const conditionalHandler: LogicHandler<'conditional'> = (logicNode, ctx) => {
  const { edges, context, variableDefinitions } = ctx
  const resolveType = (source: ValueSource | undefined): VariableType => {
    if (!source) return 'number'
    if (source.source === 'literal') {
      if (Array.isArray(source.value)) return 'light-array'
      if (typeof source.value === 'boolean') return 'boolean'
      if (typeof source.value === 'number') return 'number'
      return 'string'
    }
    const cueVar = context.cueLevelVarStore.get(source.name)
    const groupVar = context.groupLevelVarStore.get(source.name)
    const existing = cueVar ?? groupVar
    if (existing) return existing.type as VariableType
    return 'number'
  }

  let leftType = resolveType(logicNode.left)
  let rightType = resolveType(logicNode.right)

  // When one side is a variable (strongly typed) and the other is a literal,
  // coerce the literal's effective type to match -- prevents JSON serialisation
  // artefacts (e.g. "1" instead of 1) from changing comparison semantics.
  if (logicNode.left?.source === 'variable' && logicNode.right?.source === 'literal') {
    rightType = leftType
  } else if (logicNode.left?.source === 'literal' && logicNode.right?.source === 'variable') {
    leftType = rightType
  }

  const useStringCompare =
    leftType === 'string' ||
    rightType === 'string' ||
    leftType === 'cue-type' ||
    rightType === 'cue-type' ||
    leftType === 'color' ||
    rightType === 'color' ||
    leftType === 'event' ||
    rightType === 'event'
  const useBooleanCompare = leftType === 'boolean' || rightType === 'boolean'

  let outcome = false

  if (logicNode.comparator === '==' || logicNode.comparator === '!=') {
    if (useBooleanCompare) {
      const left = resolveBoolean(logicNode.left, context, variableDefinitions)
      const right = resolveBoolean(logicNode.right, context, variableDefinitions)
      outcome = logicNode.comparator === '==' ? left === right : left !== right
    } else if (useStringCompare) {
      // A side compared as a colour reads as the colour it plays, so a name this build does not
      // know compares as blue.
      const text = (source: ValueSource | undefined, type: VariableType): string => {
        const value = resolveString(source, context, variableDefinitions)
        return type === 'color' ? parseColor(value) : value
      }
      const left = text(logicNode.left, leftType)
      const right = text(logicNode.right, rightType)
      outcome = logicNode.comparator === '==' ? left === right : left !== right
    } else {
      const left = resolveNumber(logicNode.left, context, variableDefinitions)
      const right = resolveNumber(logicNode.right, context, variableDefinitions)
      outcome = logicNode.comparator === '==' ? left === right : left !== right
    }
  } else {
    const left = resolveNumber(logicNode.left, context, variableDefinitions)
    const right = resolveNumber(logicNode.right, context, variableDefinitions)
    switch (logicNode.comparator) {
      case '>':
        outcome = left > right
        break
      case '>=':
        outcome = left >= right
        break
      case '<':
        outcome = left < right
        break
      case '<=':
        outcome = left <= right
        break
    }
  }

  const branch = outcome ? 'true' : 'false'
  const targeted = edges.filter((edge) => edge.fromPort === branch)
  return targeted.map((edge) => edge.to)
}

export const frameGateHandler: LogicHandler<'frame-gate'> = (logicNode, ctx) => {
  const opens =
    logicNode.timeBase === 'ms' ? msGateOpens(logicNode, ctx) : frameGateOpens(logicNode, ctx)
  const branch = opens ? 'true' : 'false'
  return ctx.edges.filter((edge) => edge.fromPort === branch).map((edge) => edge.to)
}

/**
 * Opens every `divisor`-th time the node is reached. The counter lives in the cue store under
 * `__framegate_<node id>` and is cleared with the cue-level vars on each activation, so the gate
 * phase restarts per activation without an authored counter variable.
 */
function frameGateOpens(logicNode: FrameGateLogicNode, ctx: HandlerCtx): boolean {
  const { nodeId, context, variableDefinitions, cueLevelVarStore } = ctx
  const key = `__framegate_${nodeId}`
  const count = Number(cueLevelVarStore.get(key)?.value ?? 0) + 1
  cueLevelVarStore.set(key, { type: 'number', value: count })
  // A divisor below 1 or an infinite one fires every frame. A value that is not a number reads as 0.
  const rawDivisor = resolveNumber(logicNode.divisor, context, variableDefinitions)
  const divisor = Number.isFinite(rawDivisor) ? Math.max(1, Math.round(rawDivisor)) : 1
  return count % divisor === 0
}

/**
 * Opens once per `divisor` ms of the monotonic clock. The next opening time lives in the cue store
 * under `__framegate_<node id>_nextms`, cleared with the cue-level vars on each activation, so the
 * first opening comes one period after the first reach. Each opening schedules the next one period
 * on, which holds the long-run rate to the period at any frame rate. A gate a whole period behind
 * (frames slower than the period) schedules from now and opens on every reach.
 */
function msGateOpens(logicNode: FrameGateLogicNode, ctx: HandlerCtx): boolean {
  const { nodeId, context, variableDefinitions, cueLevelVarStore, getVarStore } = ctx
  // A period below 1 ms or an infinite one reads as 1 ms. A value that is not a number reads as 0.
  const rawPeriod = resolveNumber(logicNode.divisor, context, variableDefinitions)
  const periodMs = Number.isFinite(rawPeriod) ? Math.max(1, rawPeriod) : 1
  if (logicNode.assignOpenMs) {
    const rawFraction =
      logicNode.openFraction == null
        ? FRAME_GATE_DEFAULT_OPEN_FRACTION
        : resolveNumber(logicNode.openFraction, context, variableDefinitions)
    const fraction = Number.isFinite(rawFraction)
      ? Math.min(Math.max(rawFraction, 0), 1)
      : FRAME_GATE_DEFAULT_OPEN_FRACTION
    getVarStore(logicNode.assignOpenMs).set(logicNode.assignOpenMs, {
      type: 'number',
      value: periodMs * fraction,
    })
  }
  const key = `__framegate_${nodeId}_nextms`
  const now = monotonicNowMs()
  const stored = cueLevelVarStore.get(key)
  if (stored === undefined) {
    cueLevelVarStore.set(key, { type: 'number', value: now + periodMs })
    return false
  }
  const dueMs = Number(stored.value)
  if (now < dueMs) return false
  const nextMs = dueMs + periodMs > now ? dueMs + periodMs : now + periodMs
  cueLevelVarStore.set(key, { type: 'number', value: nextMs })
  return true
}

export const tempoHandler: LogicHandler<'tempo'> = (logicNode, ctx) => {
  const { cueId, mode, context, variableDefinitions, getVarStore } = ctx
  // Read the song tempo and write the derived timing vars in one node, replacing the per-cue
  // read/guard/clamp/multiply/band chain. A song reporting no tempo (bpm <= 0 on menus/practice) falls
  // back to fallbackBeatMs before clamping, so tempo-locked tweens still breathe at a sensible rate.
  // numOr gives an absent bound its default. A bound that is not a number reads as 0, as every number
  // field does, and an infinite one takes the default.
  const numOr = (vs: ValueSource | undefined, dflt: number): number => {
    if (vs == null) return dflt
    const n = resolveNumber(vs, context, variableDefinitions)
    return Number.isFinite(n) ? n : dflt
  }

  const reportedBpm = extractCueDataValue('bpm', context.cueData, cueId, mode)
  const bpm = typeof reportedBpm === 'number' ? reportedBpm : undefined
  const beatMsRaw = beatDurationMs(
    bpm,
    numOr(logicNode.fallbackBeatMs, TEMPO_DEFAULTS.fallbackBeatMs),
  )
  const beatMs = Math.min(
    Math.max(beatMsRaw, numOr(logicNode.minBeatMs, TEMPO_DEFAULTS.minBeatMs)),
    numOr(logicNode.maxBeatMs, TEMPO_DEFAULTS.maxBeatMs),
  )
  const barMs = beatMs * numOr(logicNode.beatsPerBar, TEMPO_DEFAULTS.beatsPerBar)
  const phraseMs = barMs * numOr(logicNode.barsPerPhrase, TEMPO_DEFAULTS.barsPerPhrase)

  getVarStore(logicNode.assignBeatMs).set(logicNode.assignBeatMs, {
    type: 'number',
    value: beatMs,
  })
  if (logicNode.assignBarMs) {
    getVarStore(logicNode.assignBarMs).set(logicNode.assignBarMs, {
      type: 'number',
      value: barMs,
    })
  }
  if (logicNode.assignPhraseMs) {
    getVarStore(logicNode.assignPhraseMs).set(logicNode.assignPhraseMs, {
      type: 'number',
      value: phraseMs,
    })
  }

  if (logicNode.assignCycles) {
    const bands = logicNode.cycleBands ?? TEMPO_DEFAULTS.cycleBands
    const values = logicNode.cycleValues ?? TEMPO_DEFAULTS.cycleValues
    // Start at the base value and override to the next band's value for each ascending threshold met,
    // mirroring the chain's independent "if bpm >= band" set nodes.
    let cycles = values[0] ?? 0
    for (let i = 0; i < bands.length; i++) {
      if (bpm !== undefined && bpm >= bands[i]) cycles = values[i + 1] ?? cycles
    }
    getVarStore(logicNode.assignCycles).set(logicNode.assignCycles, {
      type: 'number',
      value: cycles,
    })
  }

  return ctx.next()
}

export const delayHandler: LogicHandler<'delay'> = (_logicNode, ctx) => {
  // Delay nodes are handled specially in the execution engine (they block).
  // This handler just returns the next nodes - the actual delay happens in NodeExecutionEngine.
  return ctx.next()
}

export const stopEffectHandler: LogicHandler<'stop-effect'> = (logicNode, ctx) => {
  // Stops the raiser's effect before the next nodes run, so an action after this one takes over
  // from the look the effect leaves.
  if (ctx.stopRaisedEffect) {
    ctx.stopRaisedEffect(logicNode.raiserId)
  } else {
    warnOncePerNode(
      ctx.degenerateKey('no-raisers'),
      `stop-effect node ${ctx.nodeId}: this graph raises no effects, so there is nothing to stop`,
    )
  }
  return ctx.next()
}

export const debuggerHandler: LogicHandler<'debugger'> = (logicNode, ctx) => {
  const { context, variableDefinitions, getVarStore, debugOutput } = ctx
  // Log the message
  const message = resolveString(logicNode.message, context, variableDefinitions)
  log.info(`[DebuggerNode] ${message}`)

  // Log checked variables with their current values
  const variablesForLog = logicNode.variablesToLog.map((varName) => {
    const varStore = getVarStore(varName)
    const variable = varStore.get(varName)
    return {
      name: varName,
      value: variable ? variable.value : undefined,
    }
  })

  for (const varName of logicNode.variablesToLog) {
    const varStore = getVarStore(varName)
    const variable = varStore.get(varName)
    if (variable) {
      log.info(`[DebuggerNode] ${varName}:`, variable.value)
    } else {
      log.info(`[DebuggerNode] ${varName}: <undefined>`)
    }
  }

  debugOutput?.(RENDERER_RECEIVE.DEBUG_LOG, {
    message,
    variables: variablesForLog,
    timestamp: Date.now(),
  })

  return ctx.next()
}

/**
 * `for-each-light` and `led-changed` are intercepted by the execution engine before evaluation
 * (see BaseNodeExecutionEngine), which runs their branches itself. Reaching a handler here means
 * the node was evaluated outside that path, so it carries on down every edge.
 */
export function engineHandledPassThrough<K extends LogicNode['logicType']>(
  _logicNode: Extract<LogicNode, { logicType: K }>,
  ctx: HandlerCtx,
): string[] {
  return ctx.next()
}
