/**
 * Fails when the built main or preload bundle requires, as it loads, a package package-lock.json
 * marks dev-only. Run it after `npx electron-vite build`.
 */
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const { builtBundleProblems } = require('./bundleDevDepsCore.cjs')

const { missing, problems, packages } = builtBundleProblems(
  join(dirname(fileURLToPath(import.meta.url)), '..'),
)
if (missing.length > 0) {
  console.error(`No ${missing.join(' or ')}. Bundle first: npx electron-vite build`)
  process.exit(1)
}
if (problems.length > 0) {
  console.error('The bundle requires a package a packaged build leaves out')
  for (const problem of problems) console.error(`  ${problem}`)
  process.exit(1)
}
console.log(`Bundle requires: ${packages.length} packages as it loads, none dev-only`)
