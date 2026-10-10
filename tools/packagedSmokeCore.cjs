/**
 * The packaged smoke run's rules: which dist/ builds a platform starts, the executable in each,
 * how it is launched, what counts as a pass, and where a workflow runs it. packaged-smoke.mjs
 * owns the processes and files.
 */
// eslint-disable-next-line @typescript-eslint/no-require-imports -- this file is CommonJS
const { join } = require('node:path')
// eslint-disable-next-line @typescript-eslint/no-require-imports -- this file is CommonJS
const yaml = require('js-yaml')

/** The variable that starts a packaged build's smoke run and names its result file. */
const PACKAGED_SMOKE_ENV = 'PHOTONICS_PACKAGED_SMOKE'

/** The dist/ directories electron-builder writes each platform's unpacked build into. */
const BUILD_DIRS = {
  darwin: /^mac(-[a-z0-9]+)?$/,
  win32: /^win(-[a-z0-9]+)?-unpacked$/,
  linux: /^linux(-[a-z0-9]+)?-unpacked$/,
}

/**
 * @param {string} platform a `process.platform` value
 * @param {string[]} entries the names in dist/
 * @returns {string[]} the unpacked build directories among them that this platform can start
 */
function buildDirsFor(platform, entries) {
  const pattern = BUILD_DIRS[platform]
  return pattern ? entries.filter((entry) => pattern.test(entry)).sort() : []
}

/**
 * @param {string} platform a `process.platform` value
 * @param {string} buildDir an unpacked build directory
 * @param {string[]} entries the names in `buildDir`
 * @param {string} packageName package.json's name, which names the Linux executable
 * @returns {string | null} the app's executable, or null when the build holds no single one
 */
function executableIn(platform, buildDir, entries, packageName) {
  if (platform === 'darwin') {
    const apps = entries.filter((entry) => entry.endsWith('.app'))
    return apps.length === 1
      ? join(buildDir, apps[0], 'Contents', 'MacOS', apps[0].slice(0, -'.app'.length))
      : null
  }
  if (platform === 'win32') {
    const exes = entries.filter((entry) => entry.toLowerCase().endsWith('.exe'))
    return exes.length === 1 ? join(buildDir, exes[0]) : null
  }
  const name = packageName.toLowerCase()
  return entries.includes(name) ? join(buildDir, name) : null
}

/**
 * How to start `executable`. A Linux runner has no display, so the app runs under xvfb-run, and
 * no setuid sandbox helper, so Chromium's sandbox is off for the run.
 *
 * @param {string} platform a `process.platform` value
 * @param {string} executable
 * @param {Record<string, string | undefined>} env the environment the run starts from
 * @returns {{ command: string, args: string[] }}
 */
function launchCommand(platform, executable, env) {
  if (platform !== 'linux') return { command: executable, args: [] }
  return env.DISPLAY
    ? { command: executable, args: ['--no-sandbox'] }
    : { command: 'xvfb-run', args: ['-a', executable, '--no-sandbox'] }
}

/**
 * @param {object} run
 * @param {number | null} run.exitCode the app's exit code, null when a signal ended it
 * @param {boolean} run.timedOut whether the run was stopped for taking too long
 * @param {string | null} run.resultText the result file the app wrote, or null when there is none
 * @returns {string[]} why the run failed, empty when it passed
 */
function smokeProblems({ exitCode, timedOut, resultText }) {
  if (timedOut) return ['the app was still running when the smoke run ran out of time']
  /** @type {{ passed?: unknown, detail?: unknown } | null} */
  let result = null
  try {
    result = resultText === null ? null : JSON.parse(resultText)
  } catch {
    return [`the app wrote a result that is not JSON: ${resultText}`]
  }
  const problems = []
  if (result === null) problems.push('the app wrote no result')
  else if (result.passed !== true) problems.push(`the check failed: ${String(result.detail)}`)
  if (exitCode !== 0) problems.push(`the app exited with ${exitCode ?? 'a signal'}`)
  return problems
}

const CHECK_STEP = 'npm run package:check'
const SMOKE_STEP = 'npm run package:smoke'

/**
 * @param {string} yamlText a GitHub workflow
 * @returns {Array<[string, Array<Record<string, unknown>>]>} each job that checks a package, with
 *   its steps
 */
function packagingJobs(yamlText) {
  const jobs = yaml.load(yamlText)?.jobs ?? {}
  return Object.entries(jobs)
    .map(([job, spec]) => [job, Array.isArray(spec?.steps) ? spec.steps : []])
    .filter(([, steps]) => steps.some((step) => step?.run === CHECK_STEP))
}

/**
 * @param {string} yamlText a GitHub workflow
 * @returns {string[]} one line per packaging job that does not start the app after checking the
 *   package, gives that run an environment, or sets permissions of its own
 */
function smokeWorkflowProblems(yamlText) {
  const jobs = yaml.load(yamlText)?.jobs ?? {}
  return packagingJobs(yamlText).flatMap(([job, steps]) => {
    const checked = steps.findIndex((step) => step?.run === CHECK_STEP)
    const smoked = steps.findIndex((step) => step?.run === SMOKE_STEP)
    const problems = []
    if (smoked < checked) problems.push(`${job} does not start the app after checking the package`)
    if (smoked !== -1 && steps[smoked].env !== undefined) {
      problems.push(`${job} gives the smoke run an environment`)
    }
    if (jobs[job].permissions !== undefined) problems.push(`${job} sets permissions of its own`)
    return problems
  })
}

module.exports = {
  PACKAGED_SMOKE_ENV,
  packagingJobs,
  smokeWorkflowProblems,
  buildDirsFor,
  executableIn,
  launchCommand,
  smokeProblems,
}
