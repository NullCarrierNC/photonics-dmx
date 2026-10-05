/**
 * The audit check's core: which high or critical advisories in an `npm audit --json` report fail
 * the check, read against the accepted list in audit-accepted.json. The CLI in audit-check.mjs
 * owns npm and the exit code.
 */

const FAILING_SEVERITIES = ['high', 'critical']

/**
 * @param {string} url an advisory url
 * @returns {string} the GHSA id the url ends in, or the url when it carries none
 */
function advisoryId(url) {
  return /GHSA-[\w-]+$/.exec(url ?? '')?.[0] ?? url
}

/**
 * @param {{ vulnerabilities?: Record<string, { via?: unknown[] }> }} report
 * @returns {Map<string, { name: string, severity: string, title: string }>} each advisory once,
 *   by id. A package npm lists only because it depends on a flagged one carries no advisory.
 */
function reportedAdvisories(report) {
  const advisories = new Map()
  for (const vulnerability of Object.values(report.vulnerabilities ?? {})) {
    for (const via of vulnerability.via ?? []) {
      if (typeof via !== 'object' || via === null) continue
      advisories.set(advisoryId(via.url), {
        name: via.name,
        severity: via.severity,
        title: via.title,
      })
    }
  }
  return advisories
}

/**
 * @param {{ fixAvailable?: boolean | { isSemVerMajor?: boolean } } | undefined} vulnerability
 * @returns {boolean} whether `npm audit fix` resolves it without a major version change
 */
function fixOffered(vulnerability) {
  const fix = vulnerability?.fixAvailable
  return fix === true || (typeof fix === 'object' && fix !== null && !fix.isSemVerMajor)
}

/**
 * @param {{ vulnerabilities?: Record<string, { via?: unknown[], nodes?: string[] }> }} report
 * @param {{ packages?: Record<string, { dev?: boolean }> }} lock the parsed package-lock.json
 * @param {Record<string, { reason: string }>} acceptedList audit-accepted.json, by advisory id
 * @returns {{ problems: string[], accepted: string[] }} one line per failure, and one per
 *   advisory let through
 */
function auditProblems(report, lock, acceptedList) {
  const problems = []
  const accepted = []
  const advisories = reportedAdvisories(report)
  for (const [id, advisory] of advisories) {
    if (!FAILING_SEVERITIES.includes(advisory.severity)) continue
    const entry = acceptedList[id]
    if (!entry) {
      problems.push(`${advisory.name}: ${advisory.severity} advisory ${id}, ${advisory.title}`)
      continue
    }
    const vulnerability = report.vulnerabilities?.[advisory.name]
    const shipped = (vulnerability?.nodes ?? []).filter(
      (node) => lock.packages?.[node]?.dev !== true,
    )
    if (fixOffered(vulnerability)) {
      problems.push(
        `${advisory.name}: npm reports a fix for accepted advisory ${id}. Take it and remove the entry from tools/audit-accepted.json.`,
      )
    } else if (shipped.length > 0) {
      problems.push(
        `${advisory.name}: accepted advisory ${id} reaches the app through ${shipped.join(', ')}`,
      )
    } else {
      accepted.push(`${advisory.name}: ${id} accepted, ${entry.reason}`)
    }
  }
  for (const id of Object.keys(acceptedList)) {
    if (!advisories.has(id)) {
      problems.push(
        `tools/audit-accepted.json lists ${id}, which npm does not report. Remove the entry.`,
      )
    }
  }
  return { problems, accepted }
}

module.exports = { auditProblems }
