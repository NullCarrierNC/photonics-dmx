import { describe, expect, it } from '@jest/globals'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

type Step = {
  id?: string
  name?: string
  uses?: string
  run?: string
  env?: Record<string, string>
  with?: Record<string, unknown>
}
type Job = {
  uses?: string
  needs?: string[]
  permissions?: Record<string, string>
  steps?: Step[]
}

// eslint-disable-next-line @typescript-eslint/no-require-imports -- js-yaml ships no types
const yaml = require('js-yaml') as {
  load: (text: string) => { jobs: Record<string, Job> }
}

const workflows = join(__dirname, '../../../../.github/workflows')
const jobsOf = (name: string): Record<string, Job> =>
  yaml.load(readFileSync(join(workflows, name), 'utf8')).jobs

describe('the base CI holds its push checks to', () => {
  const checks = jobsOf('verify.yml')['source-checks']
  const steps = checks.steps ?? []
  const base = steps.find((step) => step.id === 'base')
  const envOf = (script: string): Record<string, string> =>
    steps.find((step) => step.run === `npm run ${script}`)?.env ?? {}

  it('is the one tools/ci-push-base.mjs finds', () => {
    expect(base?.run).toBe('node tools/ci-push-base.mjs')
  })

  it('is what the cueVersion and coverage guards compare with', () => {
    expect(envOf('cue-sim:check').CUE_VERSION_BASE_REF).toBe('${{ steps.base.outputs.sha }}')
    expect(envOf('coverage:check').COVERAGE_BASE_REF).toBe('${{ steps.base.outputs.sha }}')
  })

  it('is found with a token each caller lets read the run history', () => {
    expect(checks.permissions).toMatchObject({ actions: 'read' })
    for (const caller of ['ci.yml', 'release.yml']) {
      const verify = Object.values(jobsOf(caller)).find(
        (job) => job.uses === './.github/workflows/verify.yml',
      )
      expect(verify?.permissions).toEqual({ contents: 'read', actions: 'read' })
    }
  })
})

describe('the release run', () => {
  const jobs = jobsOf('release.yml')
  const steps = Object.values(jobs).flatMap((job) => job.steps ?? [])
  const TAG_CHECK = 'node tools/release-tag-check.mjs'
  const tagJob = Object.keys(jobs).find((name) =>
    (jobs[name].steps ?? []).some((step) => step.run === TAG_CHECK),
  )

  it('checks the pushed tag against the package version', () => {
    const step = steps.find((each) => each.run === TAG_CHECK)

    expect(step?.env).toEqual({ RELEASE_TAG: '${{ github.ref_name }}' })
  })

  it('checks the tag in a clone that holds the mainline branches', () => {
    const checkout = (jobs[tagJob ?? ''].steps ?? []).find((step) =>
      step.uses?.startsWith('actions/checkout@'),
    )

    expect(checkout?.with).toMatchObject({ 'fetch-depth': 0 })
  })

  it('verifies, builds and publishes only after the tag check', () => {
    const verify = Object.values(jobs).find((job) => job.uses === './.github/workflows/verify.yml')

    expect(tagJob).toBeDefined()
    expect(verify?.needs).toContain(tagJob)
  })

  it('publishes a tag with a pre-release suffix as a pre-release', () => {
    const release = steps.find((step) => step.name === 'Create release')

    expect(release?.with?.prerelease).toBe("${{ contains(github.ref_name, '-') }}")
  })
})
