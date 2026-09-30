import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { NODE_EXECUTION_FLUSH_MS, NodeExecutionTelemetry } from '../utils/nodeExecutionTelemetry'
import type { NodeExecutionPayload } from '../../shared/ipc/eventTypes'

const visit = (type: 'activated' | 'deactivated', nodeId: string, cueId = 'cue-1') => ({
  type,
  cueId,
  nodeId,
  timestamp: 0,
})

function setup() {
  const sent: NodeExecutionPayload[][] = []
  const telemetry = new NodeExecutionTelemetry((batch) => sent.push(batch))
  return { telemetry, sent }
}

beforeEach(() => {
  jest.useFakeTimers()
})

afterEach(() => {
  jest.useRealTimers()
})

describe('NodeExecutionTelemetry', () => {
  it('sends nothing while no window watches and debug is off', () => {
    const { telemetry, sent } = setup()
    expect(telemetry.isWanted()).toBe(false)
    telemetry.record(visit('activated', 'n1'))
    jest.advanceTimersByTime(NODE_EXECUTION_FLUSH_MS)
    expect(sent).toEqual([])
  })

  it('sends one batch per frame while a window watches', () => {
    const { telemetry, sent } = setup()
    telemetry.watch(7, true)
    expect(telemetry.isWanted()).toBe(true)
    for (let i = 0; i < 16; i++) {
      telemetry.record(visit('activated', 'body'))
      telemetry.record(visit('deactivated', 'body'))
    }
    telemetry.record(visit('activated', 'held'))
    telemetry.record(visit('deactivated', 'done', 'cue-2'))
    expect(sent).toEqual([])

    jest.advanceTimersByTime(NODE_EXECUTION_FLUSH_MS)
    expect(sent).toEqual([
      [
        visit('activated', 'body'),
        visit('deactivated', 'body'),
        visit('activated', 'held'),
        visit('deactivated', 'done', 'cue-2'),
      ],
    ])

    jest.advanceTimersByTime(NODE_EXECUTION_FLUSH_MS)
    expect(sent).toHaveLength(1)
  })

  it('stops once the last watch ends or its window goes away', () => {
    const { telemetry } = setup()
    telemetry.watch(7, true)
    telemetry.watch(7, true)
    telemetry.watch(8, true)
    telemetry.watch(7, false)
    expect(telemetry.isWanted()).toBe(true)
    telemetry.forget(7)
    expect(telemetry.isWanted()).toBe(true)
    telemetry.watch(8, false)
    expect(telemetry.isWanted()).toBe(false)
  })

  it('drops what was recorded when the last watch ends before the frame is sent', () => {
    const { telemetry, sent } = setup()
    telemetry.watch(7, true)
    telemetry.record(visit('activated', 'n1'))
    telemetry.watch(7, false)
    jest.advanceTimersByTime(NODE_EXECUTION_FLUSH_MS)
    expect(sent).toEqual([])
  })

  it('sends while the debug switch is on', () => {
    const { telemetry, sent } = setup()
    telemetry.setDebugEnabled(true)
    telemetry.record(visit('activated', 'n1'))
    jest.advanceTimersByTime(NODE_EXECUTION_FLUSH_MS)
    expect(sent).toEqual([[visit('activated', 'n1')]])
  })
})
