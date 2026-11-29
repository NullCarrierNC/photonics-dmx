/**
 * The ratchet behind the per-rule budgets: count how many times one ESLint rule reports under
 * `src/`, compare that to a budget file, and fail when the count has grown or fallen below it.
 * `--write` records the current count, which is how a budget comes down after a deliberate pass,
 * and refuses to record a higher one or any count over a missing or unreadable file. `--init`
 * creates a budget file that neither the working tree nor the last commit holds.
 * runCountBudget holds any other count to a budget file by the same rules.
 *
 * Rules that cannot go clean in one sitting are set to warn in the ESLint config and held here
 * instead, so the backlog is visible and cannot grow.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, existsSync, writeFileSync, mkdirSync } from 'node:fs'
import { join, dirname, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { tallyRuleReports, reportsAsConfigured } = require('./ruleReportsCore.cjs')
const { budgetVerdict } = require('./countBudgetCore.cjs')

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

/**
 * The files a commit would hold, as repo-relative paths: tracked, or untracked and not ignored,
 * and on disk. ESLint does not read .gitignore, so `eslint .` also lints ignored folders that
 * never get committed.
 */
function committableFiles() {
  const listed = execFileSync(
    'git',
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
    { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  )
  return listed.split('\0').filter((path) => path !== '' && existsSync(join(root, path)))
}

/**
 * Reports the lint of the committable files as the config alone gives it, as
 * `eslint . --max-warnings 0` does, and exits the process when anything reports. Returns when the
 * lint is clean.
 *
 * @param {import('eslint').ESLint} eslint the run's ESLint, for the formatter's rule metadata
 * @param {import('eslint').ESLint.LintResult[]} reports
 * @param {string} ruleId
 * @param {boolean} wasForced whether `reports` came from a run that switched `ruleId` on
 */
async function holdToConfig(eslint, reports, ruleId, wasForced) {
  const { ESLint } = require('eslint')
  const plain = new ESLint({ cwd: root })
  /** @type {Map<string, import('eslint').Linter.Config>} */
  const configs = new Map()
  if (wasForced) {
    for (const report of reports) {
      const touched = [...report.messages, ...(report.suppressedMessages ?? [])].some(
        (message) => message.ruleId === ruleId,
      )
      if (touched) configs.set(report.filePath, await plain.calculateConfigForFile(report.filePath))
    }
  }
  const view = wasForced
    ? reportsAsConfigured(reports, ruleId, (path) => ({
        rule: configs.get(path)?.rules?.[ruleId],
        unusedDirectives: configs.get(path)?.linterOptions?.reportUnusedDisableDirectives,
      }))
    : reports
  const formatter = await plain.loadFormatter('stylish')
  const text = await formatter.format(view, {
    cwd: root,
    rulesMeta: eslint.getRulesMetaForResults(view),
  })
  if (text.trim() !== '') console.log(text)
  const errors = view.reduce((sum, report) => sum + report.errorCount, 0)
  const warnings = view.reduce((sum, report) => sum + report.warningCount, 0)
  if (errors > 0) process.exit(1)
  if (warnings > 0) {
    console.error('ESLint found too many warnings (maximum: 0).')
    process.exit(1)
  }
  console.log(`Lint: ${view.length} files clean`)
}

/**
 * Run one rule's budget check, exiting the process with the result. With `--lint` it first lints
 * every committable file from the same ESLint run, failing as `eslint . --max-warnings 0` would.
 *
 * @param {object} options
 * @param {string} options.ruleId ESLint rule to count.
 * @param {string} options.budgetFile Path under metrics/, relative to the repository root.
 * @param {string} options.label What the count is called on screen, e.g. "Explicit any".
 * @param {string} options.note One line written into the budget file saying how to lower it.
 * @param {RegExp} [options.tests] The test files, by their path from the repository root. When
 *   given, the rule is on in every file and the tests are held to a count of their own.
 */
export async function runRuleBudget({ ruleId, budgetFile, label, note, tests }) {
  const lint = process.argv.includes('--lint')
  const { ESLint } = require('eslint')
  // The flat config decides which of the named files it lints.
  const eslint = new ESLint({
    cwd: root,
    errorOnUnmatchedPattern: false,
    warnIgnored: false,
    ...(tests === undefined ? {} : { overrideConfig: { rules: { [ruleId]: 'warn' } } }),
  })
  const reports = await eslint.lintFiles(lint ? committableFiles() : ['src'])
  if (lint) await holdToConfig(eslint, reports, ruleId, tests !== undefined)

  const posix = (/** @type {string} */ path) => relative(root, path).split(sep).join('/')
  const inSrc = (/** @type {string} */ path) => posix(path).startsWith('src/')
  const inTests = (/** @type {string} */ path) => tests !== undefined && tests.test(posix(path))
  const source = tallyRuleReports(reports, ruleId, (path) => inSrc(path) && !inTests(path))
  const tested = tallyRuleReports(reports, ruleId, (path) => inSrc(path) && inTests(path))
  const unjustified = [...source.unjustified, ...tested.unjustified]

  if (unjustified.length > 0) {
    for (const where of unjustified) {
      console.error(`${where}: eslint-disable of ${ruleId} gives no reason`)
    }
    console.error('Say why after `--` on the disable comment, or fix the report it hides.')
    process.exit(1)
  }

  const counted = `\`npx eslint src\` messages for ${ruleId}, suppressed ones included.`
  if (tests === undefined) {
    runCountBudget({ count: source.count, budgetFile, label, counted, note })
    return
  }
  runCountBudget({
    counts: new Map([
      ['source', source.count],
      ['tests', tested.count],
    ]),
    budgetFile,
    label,
    counted: `${counted} The rule is on in tests too. source counts the files outside tests, tests the test files and the helpers beside them.`,
    note,
  })
}

/** Whether the last commit holds `path`, relative to the repository root. */
function isCommitted(path) {
  try {
    execFileSync('git', ['cat-file', '-e', `HEAD:${path}`], { cwd: root, stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

/**
 * Hold a count, or several named counts, to the budget a file records, exiting the process with
 * the result. countBudgetCore.cjs decides.
 *
 * @param {object} options
 * @param {number} [options.count] The count now, for a budget of one count.
 * @param {Map<string, number>} [options.counts] The counts now by name, for a budget of several.
 * @param {string} options.budgetFile Path under metrics/, relative to the repository root.
 * @param {string} options.label What the count is called on screen, e.g. "Explicit any".
 * @param {string} options.counted What is counted, written into the budget file.
 * @param {string} options.note One line written into the budget file saying how to lower it.
 */
export function runCountBudget({ count, counts, budgetFile, label, counted, note }) {
  const file = join(root, budgetFile)
  const verdict = budgetVerdict({
    tracked: isCommitted(budgetFile),
    counts: counts ?? new Map([[label, count]]),
    recordedText: existsSync(file) ? readFileSync(file, 'utf8') : null,
    write: process.argv.includes('--write'),
    init: process.argv.includes('--init'),
    label,
    file,
    counted,
    note,
  })
  if (verdict.write !== undefined) {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, verdict.write, 'utf8')
  }
  for (const line of verdict.lines) {
    if (verdict.ok) console.log(line)
    else console.error(line)
  }
  process.exit(verdict.ok ? 0 : 1)
}
