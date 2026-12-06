/**
 * The launch check CI runs on a packaged build: the main window shows the renderer from the
 * photonics:// scheme, the page mounts, and an invoke from it answers. It runs only in a packaged
 * build started with PACKAGED_SMOKE_ENV naming the file the result goes to.
 */
import { writeFileSync } from 'fs'
import { CONFIG } from '../shared/ipcChannels'
import { createLogger } from '../shared/logger'
import { rendererPageUrl } from './rendererScheme'

const log = createLogger('PackagedSmoke')

export const PACKAGED_SMOKE_ENV = 'PHOTONICS_PACKAGED_SMOKE'

/** What a smoke run found, as tools/packaged-smoke.mjs reads it from the result file. */
export interface PackagedSmokeResult {
  passed: boolean
  detail: string
}

/** The page under test, as the main window's web contents present it. */
export interface SmokePage {
  getURL(): string
  isLoading(): boolean
  once(event: 'did-finish-load', listener: () => void): unknown
  once(
    event: 'did-fail-load',
    listener: (event: unknown, errorCode: number, errorDescription: string) => void,
  ): unknown
  executeJavaScript(code: string): Promise<unknown>
}

/** The file a smoke run reports to, or null for any launch that is not a packaged smoke run. */
export function packagedSmokeReportPath(
  isPackaged: boolean,
  env: Record<string, string | undefined>,
): string | null {
  const path = env[PACKAGED_SMOKE_ENV]
  return isPackaged && path ? path : null
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Null once the page has loaded, or why it did not. */
function pageLoad(page: SmokePage): Promise<string | null> {
  if (!page.isLoading() && page.getURL() === rendererPageUrl()) return Promise.resolve(null)
  return new Promise((resolve) => {
    page.once('did-finish-load', () => resolve(null))
    page.once('did-fail-load', (_event, errorCode, errorDescription) =>
      resolve(`the page failed to load (${errorCode} ${errorDescription})`),
    )
  })
}

/** Whether the page has rendered into its root element before `deadline`. */
async function pageMounts(page: SmokePage, deadline: number, pollMs: number): Promise<boolean> {
  for (;;) {
    const children = await page.executeJavaScript(
      "document.getElementById('root')?.childElementCount ?? 0",
    )
    if (typeof children === 'number' && children > 0) return true
    if (Date.now() >= deadline) return false
    await delay(pollMs)
  }
}

async function check(
  page: SmokePage,
  version: string,
  deadline: number,
  pollMs: number,
): Promise<PackagedSmokeResult> {
  const loadFailure = await pageLoad(page)
  if (loadFailure) return { passed: false, detail: loadFailure }
  const url = page.getURL()
  if (url !== rendererPageUrl()) {
    return { passed: false, detail: `the main window shows ${url}, not ${rendererPageUrl()}` }
  }
  if (!(await pageMounts(page, deadline, pollMs))) {
    return { passed: false, detail: 'the page rendered nothing into #root' }
  }
  const answer = await page.executeJavaScript(
    `window.api.invoke(${JSON.stringify(CONFIG.GET_APP_VERSION)})`,
  )
  if (answer !== version) {
    return {
      passed: false,
      detail: `${CONFIG.GET_APP_VERSION} answered ${JSON.stringify(answer)}, not ${version}`,
    }
  }
  return {
    passed: true,
    detail: `${url} rendered and ${CONFIG.GET_APP_VERSION} answered ${version}`,
  }
}

/**
 * Runs the check on `page` within `timeoutMs`, expecting the invoke to answer `version`. The page
 * has half that time to mount, so one that never renders says so. A throw from the page, such as
 * a missing preload API, fails the run with its message.
 */
export async function runPackagedSmoke(
  page: SmokePage,
  version: string,
  { timeoutMs = 60_000, pollMs = 100 }: { timeoutMs?: number; pollMs?: number } = {},
): Promise<PackagedSmokeResult> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timedOut = new Promise<PackagedSmokeResult>((resolve) => {
    timer = setTimeout(
      () => resolve({ passed: false, detail: `no answer within ${timeoutMs} ms` }),
      timeoutMs,
    )
  })
  try {
    return await Promise.race([
      check(page, version, Date.now() + timeoutMs / 2, pollMs).catch(
        (error: unknown): PackagedSmokeResult => ({
          passed: false,
          detail: `the page threw: ${error instanceof Error ? error.message : String(error)}`,
        }),
      ),
      timedOut,
    ])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Runs the check, writes its result to `reportPath`, then quits. The result file carries the
 * verdict, and the exit code is the app's own shutdown outcome.
 */
export async function reportPackagedSmoke(
  page: SmokePage | null,
  version: string,
  reportPath: string,
  quit: () => void,
): Promise<void> {
  const result = page
    ? await runPackagedSmoke(page, version)
    : { passed: false, detail: 'there is no main window' }
  try {
    writeFileSync(reportPath, JSON.stringify(result))
  } catch (error) {
    log.error(`Could not write the packaged smoke result to ${reportPath}:`, error)
  }
  quit()
}
