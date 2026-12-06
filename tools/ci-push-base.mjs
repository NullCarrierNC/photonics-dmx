/**
 * Writes the commit CI's push checks compare with to the step's `sha` output, by pushBase in
 * ciPushBaseCore.cjs. verify.yml runs it with the event's details in its environment.
 */
import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { pushBase } = require('./ciPushBaseCore.cjs')

const output = process.env.GITHUB_OUTPUT
if (!output) throw new Error('GITHUB_OUTPUT names no file for the step output')

const sha = pushBase({
  prBase: process.env.PR_BASE,
  refType: process.env.REF_TYPE,
  branch: process.env.BRANCH,
  repository: process.env.REPOSITORY,
  gh: (args) => execFileSync('gh', args, { encoding: 'utf8' }),
})
console.log(`The push checks compare with ${sha}`)
appendFileSync(output, `sha=${sha}\n`)
