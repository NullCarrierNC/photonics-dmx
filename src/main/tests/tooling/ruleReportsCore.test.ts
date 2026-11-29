import { describe, expect, it, jest } from '@jest/globals'

/* eslint-disable @typescript-eslint/no-require-imports */
const { tallyRuleReports, reportsAsConfigured } = require('../../../../tools/ruleReportsCore.cjs')
/* eslint-enable @typescript-eslint/no-require-imports */

const RULE = '@typescript-eslint/no-explicit-any'

const suppressed = (line: number, justification: string) => ({
  ruleId: RULE,
  line,
  suppressions: [{ kind: 'directive', justification }],
})

describe('tallyRuleReports', () => {
  it('counts reports and suppressed reports of the rule alike', () => {
    const tally = tallyRuleReports(
      [
        {
          filePath: '/repo/src/a.ts',
          messages: [
            { ruleId: RULE, line: 1 },
            { ruleId: 'other', line: 2 },
          ],
          suppressedMessages: [suppressed(3, 'shape from the parser')],
        },
      ],
      RULE,
    )

    expect(tally.count).toBe(2)
    expect(tally.unjustified).toEqual([])
  })

  it('names each suppression that gives no reason', () => {
    const tally = tallyRuleReports(
      [
        {
          filePath: '/repo/src/b.ts',
          messages: [],
          suppressedMessages: [suppressed(7, ''), suppressed(9, 'a reason')],
        },
      ],
      RULE,
    )

    expect(tally.count).toBe(2)
    expect(tally.unjustified).toEqual(['/repo/src/b.ts:7'])
  })

  it('counts only the files a filter includes', () => {
    const reports = [
      { filePath: '/repo/src/a.ts', messages: [{ ruleId: RULE, line: 1 }] },
      {
        filePath: '/repo/src/tests/a.test.ts',
        messages: [{ ruleId: RULE, line: 1 }],
        suppressedMessages: [suppressed(2, '')],
      },
    ]

    expect(tallyRuleReports(reports, RULE, (path: string) => path.includes('/tests/'))).toEqual({
      count: 2,
      unjustified: ['/repo/src/tests/a.test.ts:2'],
    })
    expect(tallyRuleReports(reports, RULE, (path: string) => !path.includes('/tests/'))).toEqual({
      count: 1,
      unjustified: [],
    })
  })

  it('reads a report with no suppressed list as having none', () => {
    const tally = tallyRuleReports([{ filePath: '/repo/src/c.ts', messages: [] }], RULE)

    expect(tally).toEqual({ count: 0, unjustified: [] })
  })
})

describe('reportsAsConfigured', () => {
  const report = (messages: object[], suppressedMessages: object[] = []) => ({
    filePath: '/repo/src/a.ts',
    messages,
    suppressedMessages,
    errorCount: 0,
    warningCount: messages.length,
    fixableErrorCount: 0,
    fixableWarningCount: 0,
  })

  it('drops the rule where the config sets it off and keeps the other reports', () => {
    const [file] = reportsAsConfigured(
      [
        report([
          { ruleId: RULE, line: 1, severity: 1 },
          { ruleId: 'other', line: 2, severity: 2 },
        ]),
      ],
      RULE,
      () => ({ rule: [0], unusedDirectives: 1 }),
    )

    expect(file.messages).toEqual([{ ruleId: 'other', line: 2, severity: 2 }])
    expect(file.errorCount).toBe(1)
    expect(file.warningCount).toBe(0)
  })

  it('gives the rule the severity the config sets where it is on', () => {
    const [file] = reportsAsConfigured(
      [report([{ ruleId: RULE, line: 1, severity: 1 }])],
      RULE,
      () => ({ rule: ['error'], unusedDirectives: 1 }),
    )

    expect(file.messages).toEqual([{ ruleId: RULE, line: 1, severity: 2 }])
    expect(file.errorCount).toBe(1)
  })

  it('reports a disable of the rule where it is off as an unused directive', () => {
    const [file] = reportsAsConfigured([report([], [suppressed(4, 'a reason')])], RULE, () => ({
      rule: 'off',
      unusedDirectives: 2,
    }))

    expect(file.messages).toHaveLength(1)
    expect(file.messages[0]).toMatchObject({ ruleId: null, line: 4, severity: 2 })
    expect(file.suppressedMessages).toEqual([])
    expect(file.errorCount).toBe(1)
  })

  it('leaves a file the rule never reported in as it was', () => {
    const untouched = report([{ ruleId: 'other', line: 1, severity: 1 }])
    const configured = jest.fn(() => ({ rule: 0, unusedDirectives: 0 }))

    expect(reportsAsConfigured([untouched], RULE, configured)).toEqual([untouched])
    expect(configured).not.toHaveBeenCalled()
  })
})
