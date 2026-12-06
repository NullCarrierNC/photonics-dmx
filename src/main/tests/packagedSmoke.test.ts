import { describe, expect, it, jest } from '@jest/globals'
import { EventEmitter } from 'events'
import { mkdtempSync, readFileSync, rmdirSync, unlinkSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  PACKAGED_SMOKE_ENV,
  packagedSmokeReportPath,
  reportPackagedSmoke,
  runPackagedSmoke,
  type SmokePage,
} from '../packagedSmoke'

jest.mock('electron', () => ({
  app: { isPackaged: true, getPath: () => '' },
  protocol: { registerSchemesAsPrivileged: () => {}, handle: () => {} },
}))

const RENDERER_PAGE = 'photonics://renderer/index.html'
const VERSION = '0.8.0-alpha.8'

/** A main window's page that loads when told to and answers the scripts main runs in it. */
class FakePage extends EventEmitter implements SmokePage {
  private url = ''
  private loading = true
  rootChildren = 1
  readonly scripts: string[] = []
  invokeAnswer: () => Promise<unknown> = async () => VERSION

  getURL(): string {
    return this.url
  }

  isLoading(): boolean {
    return this.loading
  }

  finishLoad(url: string): void {
    this.url = url
    this.loading = false
    this.emit('did-finish-load')
  }

  failLoad(errorCode: number, errorDescription: string): void {
    this.loading = false
    this.emit('did-fail-load', {}, errorCode, errorDescription)
  }

  async executeJavaScript(code: string): Promise<unknown> {
    this.scripts.push(code)
    return code.includes("getElementById('root')") ? this.rootChildren : this.invokeAnswer()
  }
}

/** Starts a run on `page`, lets it attach to the load, then loads `url`. */
async function smokeOnLoad(page: FakePage, url: string, timeoutMs = 2000) {
  const run = runPackagedSmoke(page, VERSION, { timeoutMs, pollMs: 5 })
  page.finishLoad(url)
  return run
}

describe('packagedSmokeReportPath', () => {
  it('names the result file in a packaged build started with the variable', () => {
    expect(packagedSmokeReportPath(true, { [PACKAGED_SMOKE_ENV]: '/results/smoke.json' })).toBe(
      '/results/smoke.json',
    )
  })

  it.each([
    ['a development run with the variable', false, { [PACKAGED_SMOKE_ENV]: '/r.json' }],
    ['a packaged build without it', true, {}],
    ['a packaged build with it empty', true, { [PACKAGED_SMOKE_ENV]: '' }],
  ])('names nothing for %s', (_case, isPackaged, env) => {
    expect(packagedSmokeReportPath(isPackaged, env)).toBeNull()
  })
})

describe('runPackagedSmoke', () => {
  it('passes once the renderer page mounts and its invoke answers the version', async () => {
    const page = new FakePage()

    const result = await smokeOnLoad(page, RENDERER_PAGE)

    expect(result).toEqual({
      passed: true,
      detail: `${RENDERER_PAGE} rendered and get-app-version answered ${VERSION}`,
    })
    expect(page.scripts.at(-1)).toBe('window.api.invoke("get-app-version")')
  })

  it('waits for the page to mount', async () => {
    const page = new FakePage()
    page.rootChildren = 0
    setTimeout(() => (page.rootChildren = 1), 30)

    expect((await smokeOnLoad(page, RENDERER_PAGE)).passed).toBe(true)
  })

  it('fails when the page fails to load', async () => {
    const page = new FakePage()
    const run = runPackagedSmoke(page, VERSION, { timeoutMs: 2000, pollMs: 5 })
    page.failLoad(-6, 'ERR_FILE_NOT_FOUND')

    expect(await run).toEqual({
      passed: false,
      detail: 'the page failed to load (-6 ERR_FILE_NOT_FOUND)',
    })
  })

  it('fails when the main window shows another page', async () => {
    const result = await smokeOnLoad(new FakePage(), 'chrome-error://chromewebdata/')

    expect(result).toEqual({
      passed: false,
      detail: `the main window shows chrome-error://chromewebdata/, not ${RENDERER_PAGE}`,
    })
  })

  it('fails when the page renders nothing', async () => {
    const page = new FakePage()
    page.rootChildren = 0

    expect(await smokeOnLoad(page, RENDERER_PAGE, 100)).toEqual({
      passed: false,
      detail: 'the page rendered nothing into #root',
    })
  })

  it('fails when the invoke answers something other than the version', async () => {
    const page = new FakePage()
    page.invokeAnswer = async () => ({ success: false, error: 'refused' })

    expect(await smokeOnLoad(page, RENDERER_PAGE)).toEqual({
      passed: false,
      detail: `get-app-version answered {"success":false,"error":"refused"}, not ${VERSION}`,
    })
  })

  it('fails with the message when the page throws', async () => {
    const page = new FakePage()
    page.invokeAnswer = async () => {
      throw new Error("Cannot read properties of undefined (reading 'invoke')")
    }

    expect(await smokeOnLoad(page, RENDERER_PAGE)).toEqual({
      passed: false,
      detail: "the page threw: Cannot read properties of undefined (reading 'invoke')",
    })
  })

  it('fails when the invoke never answers', async () => {
    const page = new FakePage()
    page.invokeAnswer = () => new Promise(() => {})

    expect(await smokeOnLoad(page, RENDERER_PAGE, 100)).toEqual({
      passed: false,
      detail: 'no answer within 100 ms',
    })
  })
})

describe('reportPackagedSmoke', () => {
  function withResultFile(test: (path: string) => Promise<void>): () => Promise<void> {
    return async () => {
      const dir = mkdtempSync(join(tmpdir(), 'photonics-smoke-'))
      const path = join(dir, 'result.json')
      try {
        await test(path)
      } finally {
        unlinkSync(path)
        rmdirSync(dir)
      }
    }
  }

  it(
    'writes a passing result, then quits',
    withResultFile(async (path) => {
      const page = new FakePage()
      page.finishLoad(RENDERER_PAGE)
      const quit = jest.fn()

      await reportPackagedSmoke(page, VERSION, path, quit)

      expect(JSON.parse(readFileSync(path, 'utf8')).passed).toBe(true)
      expect(quit).toHaveBeenCalledTimes(1)
    }),
  )

  it(
    'writes a failing result, then quits, when there is no main window',
    withResultFile(async (path) => {
      const quit = jest.fn()

      await reportPackagedSmoke(null, VERSION, path, quit)

      expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({
        passed: false,
        detail: 'there is no main window',
      })
      expect(quit).toHaveBeenCalledTimes(1)
    }),
  )

  it('quits when the result cannot be written', async () => {
    const page = new FakePage()
    page.finishLoad(RENDERER_PAGE)
    const quit = jest.fn()

    await reportPackagedSmoke(
      page,
      VERSION,
      join(tmpdir(), 'no-such-dir-photonics', 'r.json'),
      quit,
    )

    expect(quit).toHaveBeenCalledTimes(1)
  })
})
