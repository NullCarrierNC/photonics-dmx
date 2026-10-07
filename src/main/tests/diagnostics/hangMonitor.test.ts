import { describe, expect, it } from '@jest/globals'
import { HangMonitor, type MainThreadProbe } from '../../diagnostics/hangMonitor'

function harness(probe: MainThreadProbe = { kind: 'native' }) {
  const state = {
    beat: 0,
    now: 0,
    call: null as { label: string; startedAt: number } | null,
    probes: 0,
  }
  const lines: { level: string; message: string }[] = []
  const monitor = new HangMonitor({
    readHeartbeat: () => state.beat,
    readBlockingCall: () => state.call,
    now: () => state.now,
    probeMainThread: () => {
      state.probes++
      return Promise.resolve(probe)
    },
    write: (level, message) => lines.push({ level, message }),
    stallMs: 3000,
  })
  return { state, lines, monitor }
}

describe('HangMonitor', () => {
  it('says nothing while the heartbeat keeps moving', async () => {
    const { state, lines, monitor } = harness()
    for (let i = 0; i < 20; i++) {
      state.now += 500
      state.beat++
      await monitor.poll()
    }
    expect(lines).toEqual([])
  })

  it('reports a stall once, with the stack the probe found, and again when the beat moves', async () => {
    const { state, lines, monitor } = harness({
      kind: 'javascript',
      frames: ['spin (index.js:10)', 'onFrame (index.js:40)'],
    })
    state.now = 2500
    await monitor.poll()
    expect(lines).toEqual([])

    state.now = 3000
    await monitor.poll()
    state.now = 6000
    await monitor.poll()
    expect(state.probes).toBe(1)
    expect(lines).toEqual([
      {
        level: 'warn',
        message:
          'Main thread blocked for 3.0 s. JavaScript stack: spin (index.js:10) < onFrame (index.js:40)',
      },
    ])

    state.now = 7500
    state.beat++
    await monitor.poll()
    expect(lines[1]).toEqual({ level: 'info', message: 'Main thread answered again after 7.5 s' })
  })

  it('names the blocking call the main thread is inside', async () => {
    const { state, lines, monitor } = harness({ kind: 'native' })
    state.call = { label: 'read prefs.json', startedAt: 500 }
    state.now = 4000
    await monitor.poll()
    expect(lines[0].message).toBe(
      'Main thread blocked for 4.0 s inside read prefs.json (entered 3.5 s ago). It did not answer the inspector, so it is inside native code.',
    )
  })

  it('reports a second stall after the thread has answered', async () => {
    const { state, lines, monitor } = harness({ kind: 'unavailable', reason: 'no inspector' })
    state.now = 3000
    await monitor.poll()
    state.now = 3500
    state.beat++
    await monitor.poll()
    state.now = 7000
    await monitor.poll()
    expect(lines.map((l) => l.message)).toEqual([
      'Main thread blocked for 3.0 s. No stack: no inspector',
      'Main thread answered again after 3.5 s',
      'Main thread blocked for 3.5 s. No stack: no inspector',
    ])
  })

  it('writes the stall line before the recovery line when the thread answers during the probe', async () => {
    let beat = 0
    let now = 0
    const lines: string[] = []
    let answerProbe!: (probe: MainThreadProbe) => void
    const monitor = new HangMonitor({
      readHeartbeat: () => beat,
      readBlockingCall: () => null,
      now: () => now,
      probeMainThread: () =>
        new Promise<MainThreadProbe>((resolve) => {
          answerProbe = resolve
        }),
      write: (level, message) => lines.push(`${level}: ${message}`),
      stallMs: 3000,
    })
    now = 3500
    const stallPoll = monitor.poll()
    beat = 1
    now = 4000
    const recoveryPoll = monitor.poll()
    answerProbe({ kind: 'native' })
    await Promise.all([stallPoll, recoveryPoll])
    expect(lines).toEqual([
      'warn: Main thread blocked for 3.5 s. It did not answer the inspector, so it is inside native code.',
      'info: Main thread answered again after 4.0 s',
    ])
  })
})
