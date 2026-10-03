import { Session } from 'inspector'
import type { Debugger } from 'inspector'
import type { MainThreadProbe } from './hangMonitor'

const MAX_FRAMES = 15

/**
 * How long the main thread gets to answer the enable, then the pause, before it counts as inside
 * native code.
 */
const ANSWER_MS = 1500

function post(session: Session, method: string, params?: object): Promise<unknown> {
  return new Promise((resolve, reject) => {
    session.post(method, params ?? {}, (err, result) => (err ? reject(err) : resolve(result)))
  })
}

/** The promise's value, or `late` when {@link ANSWER_MS} passes first. */
async function answerWithin<T, L>(promise: Promise<T>, late: L): Promise<T | L> {
  let timer: NodeJS.Timeout | undefined
  const deadline = new Promise<L>((resolve) => {
    timer = setTimeout(() => resolve(late), ANSWER_MS)
  })
  try {
    return await Promise.race([promise, deadline])
  } finally {
    clearTimeout(timer)
  }
}

function unavailable(err: unknown): MainThreadProbe {
  return { kind: 'unavailable', reason: err instanceof Error ? err.message : String(err) }
}

/**
 * A frame as `name (file:line:column)`. The packaged main bundle is minified onto one line, so the
 * column is what places a frame in it.
 */
function frameLabel(frame: Debugger.CallFrame): string {
  const name = frame.functionName || '(anonymous)'
  const file = frame.url.split(/[\\/]/).pop() || '(script)'
  const { lineNumber, columnNumber = 0 } = frame.location
  return `${name} (${file}:${lineNumber + 1}:${columnNumber + 1})`
}

/**
 * Asks the main thread, from a worker, for the JavaScript stack it is running.
 *
 * The inspector reaches the main thread through V8 interrupts, which a JavaScript or microtask loop
 * still takes and a native call does not. The pause is only sent once `Debugger.enable` has been
 * answered, so a thread stuck in native code is never left with a pause to land on later. A thread
 * that enters a native call between the two answers the pause only when the call returns, so an
 * unanswered pause counts as native too, and the thread is resumed whenever the pause lands.
 */
export async function probeMainThread(): Promise<MainThreadProbe> {
  const session = new Session()
  try {
    session.connectToMainThread()
  } catch (err) {
    return unavailable(err)
  }

  const enabled = post(session, 'Debugger.enable')
  const answered = await answerWithin(
    enabled.then(() => true),
    false,
  )
  if (!answered) {
    // Disconnect once the thread comes back, so the enable it answers late is undone with it.
    void enabled.finally(() => session.disconnect()).catch(() => {})
    return { kind: 'native' }
  }

  const release = async (): Promise<void> => {
    await post(session, 'Debugger.disable').catch(() => {})
    session.disconnect()
  }
  const paused = new Promise<string[]>((resolve) => {
    session.once('Debugger.paused', (message) => {
      const frames = message.params.callFrames.slice(0, MAX_FRAMES).map(frameLabel)
      void post(session, 'Debugger.resume')
        .catch(() => {})
        .then(release)
      resolve(frames)
    })
  })
  const pause = post(session, 'Debugger.pause').then(
    () => paused.then((frames) => ({ frames })),
    (error: unknown) => {
      void release()
      return { error }
    },
  )
  const outcome = await answerWithin(pause, null)
  if (!outcome) return { kind: 'native' }
  return 'frames' in outcome
    ? { kind: 'javascript', frames: outcome.frames }
    : unavailable(outcome.error)
}
