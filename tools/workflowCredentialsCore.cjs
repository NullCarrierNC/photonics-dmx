/** The rule that a workflow's checkout leaves no job token in .git/config for later steps. */
// eslint-disable-next-line @typescript-eslint/no-require-imports -- this file is CommonJS
const { createRequire } = require('node:module')

/** js-yaml as electron-builder resolves it, the loader the other tooling cores read YAML with. */
const yaml = createRequire(require.resolve('app-builder-lib'))('js-yaml')

/** A step's `uses` that runs actions/checkout at any version. */
const CHECKOUT = /^actions\/checkout@/

/**
 * @param {unknown} steps a job's or a composite action's `steps`
 * @param {string} label how a problem names one of them, before its name
 * @returns {string[]} one line per checkout step that does not set persist-credentials to false
 */
function checkoutProblems(steps, label) {
  return (Array.isArray(steps) ? steps : [])
    .filter((step) => CHECKOUT.test(String(step?.uses ?? '')))
    .filter((step) => step?.with?.['persist-credentials'] !== false)
    .map((step) => `${label} "${step?.name ?? step.uses}" keeps the job token in .git/config`)
}

/**
 * @param {string} yamlText a GitHub workflow
 * @returns {string[]} checkoutProblems for every job's steps
 */
function workflowCheckoutProblems(yamlText) {
  const jobs = yaml.load(yamlText)?.jobs ?? {}
  return Object.entries(jobs).flatMap(([job, spec]) => checkoutProblems(spec?.steps, `${job} step`))
}

/**
 * @param {string} yamlText a local action's action.yml
 * @returns {string[]} checkoutProblems for its steps when it is a composite action
 */
function actionCheckoutProblems(yamlText) {
  return checkoutProblems(yaml.load(yamlText)?.runs?.steps, 'action step')
}

module.exports = { workflowCheckoutProblems, actionCheckoutProblems }
