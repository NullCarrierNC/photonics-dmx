import { EventEmitter } from 'events'
import { spawnSync } from 'child_process'
import * as path from 'path'
import { Worker } from 'worker_threads'
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import type { MainThreadProbe } from '../../diagnostics/hangMonitor'
import { probeMainThread } from '../../diagnostics/mainThreadProbe'

type Callback = (err: Error | null, result?: unknown) => void
type Answer = 'answer' | 'hold' | Error

const PAUSED_FRAMES = [
  {
    functionName: 'spin',
    url: 'file:///app/out/main/index.js',
    location: { lineNumber: 0, columnNumber: 4119 },
  },
]

/** A main-thread inspector session whose answers each test chooses. */
class FakeSession extends EventEmitter {
  readonly posted: string[] = []
  readonly answers: Record<string, Answer> = {}
  private readonly held = new Map<string, Callback>()
  disconnected = false

  connectToMainThread(): void {}

  post(method: string, _params: object, callback: Callback): void {
    this.posted.push(method)
    const answer = this.answers[method] ?? 'answer'
    if (answer === 'hold') {
      this.held.set(method, callback)
      return
    }
    void Promise.resolve().then(() => this.settle(method, callback, answer))
  }

  /** The main thread comes back and answers a message it was holding. */
  land(method: string, answer: Exclude<Answer, 'hold'> = 'answer'): void {
    const callback = this.held.get(method)
    if (!callback) throw new Error(`${method} was not held`)
    this.held.delete(method)
    this.settle(method, callback, answer)
  }

  disconnect(): void {
    this.disconnected = true
  }

  private settle(method: string, callback: Callback, answer: Exclude<Answer, 'hold'>): void {
    if (answer instanceof Error) {
      callback(answer)
      return
    }
    callback(null, {})
    if (method === 'Debugger.pause') {
      this.emit('Debugger.paused', { params: { callFrames: PAUSED_FRAMES } })
    }
  }
}

let mockSession = new FakeSession()

jest.mock('inspector', () => ({ Session: jest.fn(() => mockSession) }))

/** Starts probeMainThread and records its answer once it settles. */
function startProbe(): { result: () => MainThreadProbe | undefined } {
  let settled: MainThreadProbe | undefined
  void probeMainThread().then((probe) => {
    settled = probe
  })
  return { result: () => settled }
}

describe('probeMainThread', () => {
  beforeEach(() => {
    jest.useFakeTimers()
    mockSession = new FakeSession()
  })
  afterEach(() => {
    jest.clearAllTimers()
    jest.useRealTimers()
  })

  it('reports the JavaScript stack, then resumes and releases the thread', async () => {
    const probe = startProbe()
    await jest.advanceTimersByTimeAsync(0)

    expect(probe.result()).toEqual({ kind: 'javascript', frames: ['spin (index.js:1:4120)'] })
    expect(mockSession.posted).toEqual([
      'Debugger.enable',
      'Debugger.pause',
      'Debugger.resume',
      'Debugger.disable',
    ])
    expect(mockSession.disconnected).toBe(true)
    expect(jest.getTimerCount()).toBe(0)
  })

  it('reports native when the enable goes unanswered, and disconnects once it lands', async () => {
    mockSession.answers['Debugger.enable'] = 'hold'
    const probe = startProbe()
    await jest.advanceTimersByTimeAsync(1500)

    expect(probe.result()).toEqual({ kind: 'native' })
    expect(mockSession.posted).toEqual(['Debugger.enable'])

    mockSession.land('Debugger.enable')
    await jest.advanceTimersByTimeAsync(0)
    expect(mockSession.disconnected).toBe(true)
  })

  it('reports native when the pause goes unanswered after the enable', async () => {
    mockSession.answers['Debugger.pause'] = 'hold'
    const probe = startProbe()
    await jest.advanceTimersByTimeAsync(1499)
    expect(probe.result()).toBeUndefined()

    await jest.advanceTimersByTimeAsync(1)
    expect(probe.result()).toEqual({ kind: 'native' })
    expect(mockSession.disconnected).toBe(false)
  })

  it('resumes and releases a thread whose pause lands after it counted as native', async () => {
    mockSession.answers['Debugger.pause'] = 'hold'
    const probe = startProbe()
    await jest.advanceTimersByTimeAsync(1500)
    expect(probe.result()).toEqual({ kind: 'native' })

    mockSession.land('Debugger.pause')
    await jest.advanceTimersByTimeAsync(0)
    expect(mockSession.posted.slice(-2)).toEqual(['Debugger.resume', 'Debugger.disable'])
    expect(mockSession.disconnected).toBe(true)
  })

  it('reports a refused pause as unavailable and releases the session', async () => {
    mockSession.answers['Debugger.pause'] = new Error('pause refused')
    const probe = startProbe()
    await jest.advanceTimersByTimeAsync(0)

    expect(probe.result()).toEqual({ kind: 'unavailable', reason: 'pause refused' })
    expect(mockSession.posted).toEqual(['Debugger.enable', 'Debugger.pause', 'Debugger.disable'])
    expect(mockSession.disconnected).toBe(true)
    expect(jest.getTimerCount()).toBe(0)
  })

  it('releases the session when a pause it counted as native is refused later', async () => {
    mockSession.answers['Debugger.pause'] = 'hold'
    const probe = startProbe()
    await jest.advanceTimersByTimeAsync(1500)
    expect(probe.result()).toEqual({ kind: 'native' })

    mockSession.land('Debugger.pause', new Error('pause refused'))
    await jest.advanceTimersByTimeAsync(0)
    expect(mockSession.posted.at(-1)).toBe('Debugger.disable')
    expect(mockSession.disconnected).toBe(true)
  })
})

const root = path.resolve(__dirname, '../../../..')

/**
 * Runs the real probeMainThread against this thread. The enable's answer reaches it only after
 * this thread has been told to enter a native call, so the pause arrives while it is inside one.
 */
const WORKER_SOURCE = `
const { parentPort, workerData } = require('worker_threads')
require(require.resolve('ts-node', { paths: [workerData.root] })).register({
  project: workerData.tsconfig,
  transpileOnly: true,
})
const { Session } = require('inspector')
const post = Session.prototype.post
Session.prototype.post = function (method, params, callback) {
  if (method !== 'Debugger.enable') return post.call(this, method, params, callback)
  return post.call(this, method, params, (err, result) => {
    parentPort.postMessage('go native')
    setTimeout(() => callback(err, result), 100)
  })
}
const disconnect = Session.prototype.disconnect
Session.prototype.disconnect = function () {
  disconnect.call(this)
  parentPort.postMessage('released')
}
// The watchdog's poll keeps its worker alive, and this interval stands in for it.
setInterval(() => {}, 500)
require(workerData.probePath)
  .probeMainThread()
  .then((probe) => parentPort.postMessage(probe))
`

describe('probeMainThread from a worker', () => {
  it('reports native for a main thread that enters a native call between the enable and the pause', async () => {
    const worker = new Worker(WORKER_SOURCE, {
      eval: true,
      workerData: {
        root,
        tsconfig: path.join(root, 'tsconfig.sim.json'),
        probePath: path.join(root, 'src/main/diagnostics/mainThreadProbe.ts'),
      },
    })
    try {
      const released = new Promise<void>((resolve) => {
        worker.on('message', (message) => message === 'released' && resolve())
      })
      const probe = new Promise<MainThreadProbe>((resolve, reject) => {
        worker.on('error', reject)
        worker.on('exit', () => reject(new Error('the worker exited')))
        worker.on('message', (message: 'go native' | 'released' | MainThreadProbe) => {
          if (message === 'go native') {
            spawnSync(process.execPath, ['-e', 'setTimeout(() => {}, 3000)'])
          } else if (message !== 'released') {
            resolve(message)
          }
        })
      })

      expect(await probe).toEqual({ kind: 'native' })
      await released
    } finally {
      await worker.terminate()
    }
  }, 20000)
})
