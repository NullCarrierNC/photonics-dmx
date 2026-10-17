/**
 * Starts each unpacked build this platform's packaging wrote to dist/, and fails unless the app
 * loads its renderer from the photonics:// scheme, answers an invoke from it and exits 0. Run it
 * after one of the per-platform builds, as the release and build workflows do.
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const {
  PACKAGED_SMOKE_ENV,
  buildDirsFor,
  executableIn,
  launchCommand,
  smokeProblems,
} = require('./packagedSmokeCore.cjs')

const DIST = 'dist'
/** Longer than the app's 60 second check and its shutdown, so the app reports and quits first. */
const RUN_LIMIT_MS = 120_000

/**
 * @param {string} executable
 * @param {string} resultPath
 * @returns {Promise<{ exitCode: number | null, timedOut: boolean }>}
 */
function runApp(executable, resultPath) {
  const { command, args } = launchCommand(process.platform, executable, process.env)
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env: { ...process.env, [PACKAGED_SMOKE_ENV]: resultPath },
      stdio: 'inherit',
    })
    let timedOut = false
    const limit = setTimeout(() => {
      timedOut = true
      child.kill()
    }, RUN_LIMIT_MS)
    child.on('error', (error) => {
      clearTimeout(limit)
      reject(error)
    })
    child.on('exit', (exitCode) => {
      clearTimeout(limit)
      resolve({ exitCode, timedOut })
    })
  })
}

const packageName = JSON.parse(readFileSync('package.json', 'utf8')).name
const builds = existsSync(DIST) ? buildDirsFor(process.platform, readdirSync(DIST)) : []
if (builds.length === 0) {
  console.error(`No unpacked ${process.platform} build in ${DIST}/. Build the app first.`)
  process.exit(1)
}

let failed = false
for (const build of builds) {
  const buildDir = join(DIST, build)
  const executable = executableIn(process.platform, buildDir, readdirSync(buildDir), packageName)
  if (executable === null) {
    console.error(`${buildDir}: no single app executable to start`)
    failed = true
    continue
  }
  const resultDir = mkdtempSync(join(tmpdir(), 'photonics-smoke-'))
  const resultPath = join(resultDir, 'result.json')
  try {
    const run = await runApp(executable, resultPath)
    const resultText = existsSync(resultPath) ? readFileSync(resultPath, 'utf8') : null
    const problems = smokeProblems({ ...run, resultText })
    if (problems.length === 0) {
      console.log(`${executable}: ${JSON.parse(resultText).detail}`)
    } else {
      failed = true
      for (const problem of problems) console.error(`${executable}: ${problem}`)
    }
  } finally {
    rmSync(resultDir, { recursive: true, force: true })
  }
}
process.exit(failed ? 1 : 0)
