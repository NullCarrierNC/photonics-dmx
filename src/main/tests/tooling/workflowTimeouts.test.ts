import { describe, expect, it } from '@jest/globals'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

// eslint-disable-next-line @typescript-eslint/no-require-imports -- js-yaml ships no types
const yaml = require('js-yaml') as {
  load: (text: string) => { jobs?: Record<string, Record<string, unknown>> }
}

const workflows = join(__dirname, '../../../../.github/workflows')
const files = readdirSync(workflows).filter((name) => /\.ya?ml$/.test(name))

describe('workflow jobs', () => {
  it('finds the workflows', () => {
    expect(files.length).toBeGreaterThan(0)
  })

  it.each(files)('%s gives every job that runs steps a timeout', (file) => {
    const { jobs = {} } = yaml.load(readFileSync(join(workflows, file), 'utf8'))
    // A job that calls a reusable workflow takes no timeout of its own, and the called
    // workflow's jobs carry theirs.
    const untimed = Object.entries(jobs)
      .filter(([, job]) => job.uses === undefined)
      .filter(
        ([, job]) => !(typeof job['timeout-minutes'] === 'number' && job['timeout-minutes'] > 0),
      )
      .map(([name]) => name)

    expect(untimed).toEqual([])
  })

  it('gives the Windows source checks 45 minutes', () => {
    const { jobs = {} } = yaml.load(readFileSync(join(workflows, 'verify.yml'), 'utf8'))

    expect(jobs['source-checks']['timeout-minutes']).toBe(45)
  })
})
