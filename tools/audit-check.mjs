/**
 * Runs `npm audit`, so a high or critical advisory in the installed tree fails CI, where this
 * check runs. An advisory listed in audit-accepted.json passes while it reaches only dev packages
 * and npm offers no fix for it that the packages depending on it allow, and a listed advisory npm
 * stops reporting fails until it is removed.
 *
 * npm needs the registry for this. When it cannot reach it the check says so in one line, and
 * `SKIP_AUDIT_CHECK=1` skips it for a manual run made offline.
 */
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { networkFailure, skipRequested, AUDIT_SKIP_ENV } = require('./lockfileCheckCore.cjs')
const { auditProblems } = require('./auditCheckCore.cjs')

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

if (skipRequested(process.env, AUDIT_SKIP_ENV)) {
  console.log(`npm audit not run, ${AUDIT_SKIP_ENV}=1 is set`)
  process.exit(0)
}

const npm = spawnSync('npm', ['audit', '--json'], {
  cwd: root,
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'pipe'],
  shell: process.platform === 'win32',
})
const output = `${npm.stdout ?? ''}${npm.stderr ?? ''}`
const outage = networkFailure(output, 'audit:check', AUDIT_SKIP_ENV)
if (outage) {
  console.error(outage)
  process.exit(1)
}
let report
try {
  report = JSON.parse(npm.stdout ?? '')
} catch {
  process.stderr.write(output)
  process.exit(npm.status || 1)
}
if (report.error) {
  console.error(`npm audit failed: ${report.error.summary ?? report.error.code}`)
  process.exit(1)
}

const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'))
const acceptedList = JSON.parse(readFileSync(join(root, 'tools/audit-accepted.json'), 'utf8'))
const { problems, accepted } = auditProblems(report, lock, acceptedList)
for (const line of accepted) {
  console.log(line)
}
for (const line of problems) {
  console.error(line)
}
if (problems.length === 0) {
  console.log('npm audit: no high or critical advisory outside the accepted list')
}
process.exit(problems.length > 0 ? 1 : 0)
