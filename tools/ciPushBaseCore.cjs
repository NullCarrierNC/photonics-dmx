/**
 * The commit CI's push checks compare with: the target of a pull request, or the last commit CI
 * passed on for a pushed branch. A tag, or a branch CI has not passed on, gives the all-zero id.
 * ci-push-base.mjs runs it with the GitHub CLI.
 */

const ZERO = '0'.repeat(40)

/**
 * @typedef {{
 *   prBase?: string,
 *   refType?: string,
 *   branch?: string,
 *   repository?: string,
 *   gh: (args: string[]) => string,
 * }} PushBaseInput
 *   `gh` runs the GitHub CLI with these arguments and returns what it prints
 */

/**
 * @param {PushBaseInput} input
 * @returns {string} the commit the push checks compare with
 */
function pushBase({ prBase, refType, branch, repository, gh }) {
  if (prBase) return prBase
  if (refType !== 'branch') return ZERO
  const printed = gh([
    'api',
    '-X',
    'GET',
    `repos/${repository}/actions/workflows/ci.yml/runs`,
    '-f',
    `branch=${branch}`,
    '-f',
    'event=push',
    '-f',
    'status=success',
    '-f',
    'per_page=1',
    '--jq',
    '.workflow_runs[0].head_sha // empty',
  ]).trim()
  if (printed === '') return ZERO
  if (!/^[0-9a-f]{40}$/.test(printed)) {
    throw new Error(`gh printed "${printed}" for the last passing run, which is not a commit id`)
  }
  return printed
}

module.exports = { pushBase }
