import { describe, expect, it } from '@jest/globals'

/* eslint-disable @typescript-eslint/no-require-imports */
const { auditProblems } = require('../../../../tools/auditCheckCore.cjs')
/* eslint-enable @typescript-eslint/no-require-imports */

const BRACES_ID = 'GHSA-vfj7-8cjw-p6xm'

const advisory = (name: string, id: string, severity = 'high') => ({
  source: 1,
  name,
  title: `${name} advisory`,
  url: `https://github.com/advisories/${id}`,
  severity,
  range: '<4.0.0',
})

const bracesReport = (fixAvailable: unknown = false) => ({
  vulnerabilities: {
    braces: {
      name: 'braces',
      severity: 'high',
      range: '<4.0.0',
      via: [advisory('braces', BRACES_ID)],
      nodes: ['node_modules/braces'],
      fixAvailable,
    },
    micromatch: {
      name: 'micromatch',
      severity: 'high',
      via: ['braces'],
      nodes: ['node_modules/micromatch'],
      fixAvailable,
    },
  },
})

const devLock = { packages: { 'node_modules/braces': { version: '3.0.3', dev: true } } }
const accepted = { [BRACES_ID]: { reason: 'no fixed release' } }

describe('auditProblems', () => {
  it('lets through an accepted advisory that reaches only dev packages and has no fix', () => {
    const result = auditProblems(bracesReport(), devLock, accepted)

    expect(result.problems).toEqual([])
    expect(result.accepted).toEqual([`braces: ${BRACES_ID} accepted, no fixed release`])
  })

  it('lets through an accepted advisory whose only fix is a major version of another package', () => {
    const majorElsewhere = { name: 'tailwindcss', version: '4.3.3', isSemVerMajor: true }

    expect(auditProblems(bracesReport(majorElsewhere), devLock, accepted).problems).toEqual([])
  })

  it('fails a high advisory that is not on the accepted list', () => {
    const { problems } = auditProblems(bracesReport(), devLock, {})

    expect(problems).toEqual([`braces: high advisory ${BRACES_ID}, braces advisory`])
  })

  it('fails a critical advisory that is not on the accepted list', () => {
    const report = {
      vulnerabilities: {
        left: { via: [advisory('left', 'GHSA-aaaa-bbbb-cccc', 'critical')], nodes: [] },
      },
    }

    expect(auditProblems(report, devLock, {}).problems).toHaveLength(1)
  })

  it('passes moderate and low advisories without a list entry', () => {
    const report = {
      vulnerabilities: {
        mid: { via: [advisory('mid', 'GHSA-1111-2222-3333', 'moderate')], nodes: [] },
        low: { via: [advisory('low', 'GHSA-4444-5555-6666', 'low')], nodes: [] },
      },
    }

    expect(auditProblems(report, devLock, {}).problems).toEqual([])
  })

  it.each([
    ['a fix', true],
    ['a minor fix', { name: 'braces', version: '3.0.4', isSemVerMajor: false }],
  ])('fails an accepted advisory once npm offers %s', (_label, fixAvailable) => {
    const { problems, accepted: passed } = auditProblems(
      bracesReport(fixAvailable),
      devLock,
      accepted,
    )

    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain(`npm reports a fix for accepted advisory ${BRACES_ID}`)
    expect(passed).toEqual([])
  })

  it('lets through an accepted advisory whose reported fix no dependent allows', () => {
    const pinnedLock = {
      packages: {
        ...devLock.packages,
        'node_modules/micromatch': { dev: true, dependencies: { braces: '^3.0.2' } },
      },
    }

    expect(auditProblems(bracesReport(true), pinnedLock, accepted).problems).toEqual([])
  })

  it('fails an accepted advisory once any dependent allows the fixed version', () => {
    const openLock = {
      packages: {
        ...devLock.packages,
        'node_modules/micromatch': { dev: true, dependencies: { braces: '^3.0.2' } },
        'node_modules/fill-range': { dev: true, dependencies: { braces: '^3.0.2 || ^4.0.0' } },
      },
    }

    const { problems } = auditProblems(bracesReport(true), openLock, accepted)

    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain(`npm reports a fix for accepted advisory ${BRACES_ID}`)
  })

  it('fails an accepted advisory whose package ships with the app', () => {
    const shippedLock = { packages: { 'node_modules/braces': { version: '3.0.3' } } }

    const { problems } = auditProblems(bracesReport(), shippedLock, accepted)

    expect(problems).toEqual([
      `braces: accepted advisory ${BRACES_ID} reaches the app through node_modules/braces`,
    ])
  })

  it('fails an accepted entry npm has stopped reporting', () => {
    const { problems } = auditProblems({ vulnerabilities: {} }, devLock, accepted)

    expect(problems).toEqual([
      `tools/audit-accepted.json lists ${BRACES_ID}, which npm does not report. Remove the entry.`,
    ])
  })

  it('names each advisory once when several packages lead to it', () => {
    const report = {
      vulnerabilities: {
        braces: { via: [advisory('braces', BRACES_ID)], nodes: ['node_modules/braces'] },
        micromatch: { via: [advisory('braces', BRACES_ID)], nodes: ['node_modules/micromatch'] },
      },
    }

    expect(auditProblems(report, devLock, {}).problems).toHaveLength(1)
  })
})
