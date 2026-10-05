import * as path from 'path'

export interface Hold {
  /** Settles once the held call has started and is waiting. */
  reached: Promise<void>
  release: () => void
}

/** Wraps `step` so its next call waits at its start until released. Later calls run through. */
export function holdNextCall<A extends unknown[], R>(
  step: (...args: A) => Promise<R>,
): { hold: Hold; step: (...args: A) => Promise<R> } {
  let release = (): void => {}
  let reach = (): void => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const reached = new Promise<void>((resolve) => {
    reach = resolve
  })
  let pending = true
  return {
    hold: { reached, release },
    step: async (...args) => {
      if (pending) {
        pending = false
        reach()
        await gate
      }
      return step(...args)
    },
  }
}

/** The files a loader is running a queued turn for, which a loader's `queueForFile` hands here. */
export class FileTurns {
  private readonly running = new Set<string>()

  public async run<T>(filePath: string, op: () => Promise<T>): Promise<T> {
    const key = path.resolve(filePath)
    this.running.add(key)
    try {
      return await op()
    } finally {
      this.running.delete(key)
    }
  }

  /** Settles with `call`, or at once when `call` waits behind a turn running on the file. */
  public landedOrQueued(filePath: string, call: Promise<unknown>): Promise<unknown> {
    return this.running.has(path.resolve(filePath)) ? Promise.resolve() : call
  }
}
