import { describe, expect, it } from '@jest/globals'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/* eslint-disable @typescript-eslint/no-require-imports */
const { packagingJobs, smokeWorkflowProblems } = require('../../../../tools/packagedSmokeCore.cjs')
/* eslint-enable @typescript-eslint/no-require-imports */

const workflows = join(__dirname, '../../../../.github/workflows')

const packagingJob = (steps: string, extra = ''): string =>
  `jobs:\n  build:\n    runs-on: ubuntu-latest\n${extra}    steps:\n${steps}`
const CHECK = '      - run: npm run package:check\n'
const SMOKE = '      - run: npm run package:smoke\n'

describe.each(['release.yml', 'build.yml'])('%s', (workflow) => {
  const text = readFileSync(join(workflows, workflow), 'utf8')

  it('packages the app', () => {
    expect(packagingJobs(text).length).toBeGreaterThan(0)
  })

  it('starts the packaged app after checking it, with no environment or permission of its own', () => {
    expect(smokeWorkflowProblems(text)).toEqual([])
  })
})

describe('smokeWorkflowProblems', () => {
  it('passes a packaging job that starts the app after checking the package', () => {
    expect(smokeWorkflowProblems(packagingJob(CHECK + SMOKE))).toEqual([])
  })

  it.each([
    ['no smoke run', packagingJob(CHECK)],
    ['a smoke run ahead of the check', packagingJob(SMOKE + CHECK)],
  ])('reports a job with %s', (_case, text) => {
    expect(smokeWorkflowProblems(text)).toEqual([
      'build does not start the app after checking the package',
    ])
  })

  it('reports a smoke run given an environment', () => {
    const smokeWithEnv = `${SMOKE}        env:\n          GH_TOKEN: x\n`
    expect(smokeWorkflowProblems(packagingJob(CHECK + smokeWithEnv))).toEqual([
      'build gives the smoke run an environment',
    ])
  })

  it('reports a packaging job that sets permissions of its own', () => {
    const permissions = '    permissions:\n      contents: write\n'
    expect(smokeWorkflowProblems(packagingJob(CHECK + SMOKE, permissions))).toEqual([
      'build sets permissions of its own',
    ])
  })

  it('leaves a job that packages nothing alone', () => {
    expect(smokeWorkflowProblems(packagingJob('      - run: npm test\n'))).toEqual([])
  })
})
