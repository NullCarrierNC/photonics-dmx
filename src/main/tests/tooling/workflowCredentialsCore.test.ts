import { describe, expect, it } from '@jest/globals'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/* eslint-disable @typescript-eslint/no-require-imports */
const {
  workflowCheckoutProblems,
  actionCheckoutProblems,
} = require('../../../../tools/workflowCredentialsCore.cjs')
/* eslint-enable @typescript-eslint/no-require-imports */

const ROOT = join(__dirname, '..', '..', '..', '..')

const checkout = (withLines: string[] = []): string =>
  [
    'jobs:',
    '  build:',
    '    steps:',
    '      - name: Checkout repository',
    '        uses: actions/checkout@0000000000000000000000000000000000000000 # v4',
    ...(withLines.length > 0
      ? ['        with:', ...withLines.map((line) => `          ${line}`)]
      : []),
    '      - run: npm ci',
    '',
  ].join('\n')

describe('workflowCheckoutProblems', () => {
  it('passes a checkout that sets persist-credentials to false', () => {
    expect(workflowCheckoutProblems(checkout(['persist-credentials: false']))).toEqual([])
  })

  it.each([
    ['no with block', []],
    ['other inputs only', ['fetch-depth: 0']],
    ['persist-credentials set true', ['persist-credentials: true']],
    ['persist-credentials as a string', ['persist-credentials: "false"']],
  ])('names a checkout with %s', (_label, withLines) => {
    expect(workflowCheckoutProblems(checkout(withLines))).toEqual([
      'build step "Checkout repository" keeps the job token in .git/config',
    ])
  })

  it('names a checkout inside a composite action', () => {
    const action = [
      'runs:',
      '  using: composite',
      '  steps:',
      '    - uses: actions/checkout@0000000000000000000000000000000000000000',
      '',
    ].join('\n')
    expect(actionCheckoutProblems(action)).toEqual([
      'action step "actions/checkout@0000000000000000000000000000000000000000" keeps the job token in .git/config',
    ])
  })

  const workflowsDir = join(ROOT, '.github', 'workflows')
  const workflows = readdirSync(workflowsDir).filter((file) => /\.ya?ml$/.test(file))

  it.each(workflows)('holds the repository %s to checkouts that keep no token', (file) => {
    expect(workflowCheckoutProblems(readFileSync(join(workflowsDir, file), 'utf8'))).toEqual([])
  })

  it('holds every local action to checkouts that keep no token', () => {
    const actionsDir = join(ROOT, '.github', 'actions')
    const actions = existsSync(actionsDir) ? readdirSync(actionsDir) : []
    const problems = actions.flatMap((name) =>
      ['action.yml', 'action.yaml']
        .map((file) => join(actionsDir, name, file))
        .filter((file) => existsSync(file))
        .flatMap((file) => actionCheckoutProblems(readFileSync(file, 'utf8'))),
    )
    expect(problems).toEqual([])
  })
})
