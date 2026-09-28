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
 * answered, so a thread stuck in native code is never left with a pause to land on later. Once
 * sent, the pause is always answered before the main thread runs anything else, and it is resumed
 * at once.
 */
export async function probeMainThread(): Promise<MainThreadProbe> {
  const session = new Session()
  try {
    session.connectToMainThread()
  } catch (err) {
    return { kind: 'unavailable', reason: err instanceof Error ? err.message : String(err) }
  }

  const enabled = post(session, 'Debugger.enable')
  const answered = await Promise.race([
    enabled.then(() => true),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), ANSWER_MS)),
  ])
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
  try {
    await post(session, 'Debugger.pause')
  } catch (err) {
    await release()
    return { kind: 'unavailable', reason: err instanceof Error ? err.message : String(err) }
  }
  // A thread that left its loop for a native call before reaching the pause answers it only once
  // that call returns. Report it as native now, and the listener still resumes it then.
  const frames = await Promise.race([
    paused,
    new Promise<null>((resolve) => setTimeout(() => resolve(null), ANSWER_MS)),
  ])
  return frames ? { kind: 'javascript', frames } : { kind: 'native' }
}
