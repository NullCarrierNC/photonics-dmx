/**
 * Reading one rule's reports out of ESLint's JSON output, for the per-rule budgets. A report an
 * `eslint-disable` comment suppresses still counts, and every such comment has to say why after
 * `--`.
 */

/**
 * @typedef {{
 *   ruleId?: string | null, line?: number, column?: number, severity?: number, message?: string,
 *   fix?: unknown, suppressions?: Array<{ justification?: string }>
 * }} Message
 * @typedef {{ filePath: string, messages: Message[], suppressedMessages?: Message[] }} FileReport
 */

/**
 * @param {FileReport[]} fileReports ESLint's JSON output
 * @param {string} ruleId
 * @param {(filePath: string) => boolean} [includes] which files to count, every file by default
 * @returns {{ count: number, unjustified: string[] }} every report of the rule, suppressed or not,
 *   and `file:line` for each suppression that gives no reason
 */
function tallyRuleReports(fileReports, ruleId, includes = () => true) {
  let count = 0
  /** @type {string[]} */
  const unjustified = []
  for (const file of fileReports.filter((report) => includes(report.filePath))) {
    for (const message of file.messages) {
      if (message.ruleId === ruleId) count++
    }
    for (const message of file.suppressedMessages ?? []) {
      if (message.ruleId !== ruleId) continue
      count++
      const reasons = (message.suppressions ?? []).map((s) => (s.justification ?? '').trim())
      if (!reasons.some((reason) => reason !== '')) {
        unjustified.push(`${file.filePath}:${message.line ?? 0}`)
      }
    }
  }
  return { count, unjustified }
}

/**
 * @param {unknown} setting a rule or `reportUnusedDisableDirectives` entry from a computed config
 * @returns {0 | 1 | 2}
 */
function severityOf(setting) {
  const level = Array.isArray(setting) ? setting[0] : setting
  if (level === 2 || level === 'error') return 2
  if (level === 1 || level === 'warn' || level === true) return 1
  return 0
}

/**
 * Turns ESLint's reports of a run that switched one rule on in every file back into the reports
 * the config alone gives. The rule's reports take the severity the config sets for their file and
 * are dropped where it sets the rule off. A suppressed report there stands for the disable
 * comment the config alone finds unused, at the severity its `reportUnusedDisableDirectives` sets.
 *
 * @param {FileReport[]} fileReports ESLint's JSON output
 * @param {string} ruleId
 * @param {(filePath: string) => { rule: unknown, unusedDirectives: unknown }} configured the
 *   rule's setting and the unused-directive setting the config gives the file
 */
function reportsAsConfigured(fileReports, ruleId, configured) {
  return fileReports.map((file) => {
    const touched =
      file.messages.some((m) => m.ruleId === ruleId) ||
      (file.suppressedMessages ?? []).some((m) => m.ruleId === ruleId)
    if (!touched) return file
    const settings = configured(file.filePath)
    const rule = severityOf(settings.rule)
    const unused = severityOf(settings.unusedDirectives)
    const messages = file.messages
      .filter((m) => m.ruleId !== ruleId || rule !== 0)
      .map((m) => (m.ruleId === ruleId ? { ...m, severity: rule } : m))
    if (rule === 0 && unused !== 0) {
      for (const m of file.suppressedMessages ?? []) {
        if (m.ruleId !== ruleId) continue
        messages.push({
          ruleId: null,
          severity: unused,
          line: m.line,
          column: m.column,
          message: `Unused eslint-disable directive (no problems were reported from '${ruleId}').`,
        })
      }
    }
    /** @param {number} severity @param {boolean} fixable */
    const count = (severity, fixable) =>
      messages.filter((m) => m.severity === severity && (!fixable || m.fix !== undefined)).length
    return {
      ...file,
      messages,
      suppressedMessages: (file.suppressedMessages ?? []).filter(
        (m) => m.ruleId !== ruleId || rule !== 0,
      ),
      errorCount: count(2, false),
      warningCount: count(1, false),
      fixableErrorCount: count(2, true),
      fixableWarningCount: count(1, true),
    }
  })
}

module.exports = { tallyRuleReports, reportsAsConfigured }
