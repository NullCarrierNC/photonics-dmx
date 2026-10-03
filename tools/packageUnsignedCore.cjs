/**
 * The packaging wrapper's rules. It refuses to start while a signing credential is set, the config
 * could sign or an argument is one no packaging script passes. It runs electron-builder with
 * discovery off and signing overridden off on each platform, then runs the package check on what
 * it built.
 */
// eslint-disable-next-line @typescript-eslint/no-require-imports -- the tests require this core
const { signingConfigProblems, SIGNING_ENV } = require('./codeSigningCore.cjs')

/** Passed on every run, so a config edit alone cannot turn signing on. */
const SIGNING_OFF_ARGS = ['--config.mac.identity=null', '--config.win.signExecutable=false']

/** The arguments the packaging scripts pass, besides `--publish never`. */
const ALLOWED_ARGS = new Set(['--check', '--dir', '--mac', '--win', '--linux'])

/**
 * @param {string[]} args the wrapper's arguments
 * @returns {string[]} each argument that is neither in ALLOWED_ARGS nor part of `--publish never`
 */
function refusedArgs(args) {
  const refused = []
  for (let at = 0; at < args.length; at++) {
    if (args[at] === '--publish' && args[at + 1] === 'never') at++
    else if (!ALLOWED_ARGS.has(args[at])) refused.push(args[at])
  }
  return refused
}

/**
 * @param {NodeJS.ProcessEnv} env
 * @returns {string[]} the signing variables set in `env`, by name
 */
function signingEnvSet(env) {
  return SIGNING_ENV.filter((name) => env[name] !== undefined)
}

/**
 * @typedef {{
 *   args: string[],
 *   env: NodeJS.ProcessEnv,
 *   configText: string,
 *   node: string,
 *   builderCli: string,
 *   packageCheck: string,
 *   run: (command: string, args: string[], env: NodeJS.ProcessEnv) => number,
 *   error: (line: string) => void,
 * }} Options
 */

/**
 * Packages the app unsigned once every refusal passes. `--check` runs the refusals alone.
 * @param {Options} options
 * @returns {number} the exit code
 */
function packageUnsigned({ args, env, configText, node, builderCli, packageCheck, run, error }) {
  const credentials = signingEnvSet(env)
  if (credentials.length > 0) {
    const many = credentials.length > 1
    error(`Refusing to package: ${credentials.join(', ')} ${many ? 'are' : 'is'} set.`)
    error(`Builds are never signed, so unset ${many ? 'them' : 'it'} and run again.`)
    return 1
  }
  const configIssues = signingConfigProblems(configText)
  if (configIssues.length > 0) {
    error('Refusing to package: electron-builder.yml could sign a build')
    for (const issue of configIssues) error(`  ${issue}`)
    return 1
  }
  const checkOnly = args.includes('--check')
  const refused = refusedArgs(args)
  if (refused.length > 0) {
    error(`Refusing to package with ${refused.join(' ')}, which no packaging script passes.`)
    error(`The wrapper takes ${[...ALLOWED_ARGS].join(', ')} and --publish never.`)
    return 1
  }
  if (checkOnly) return 0

  const built = run(node, [builderCli, ...args, ...SIGNING_OFF_ARGS], {
    ...env,
    CSC_IDENTITY_AUTO_DISCOVERY: 'false',
  })
  const checked = run(node, [packageCheck], env)
  return built !== 0 ? built : checked
}

module.exports = { packageUnsigned, signingEnvSet, SIGNING_ENV, SIGNING_OFF_ARGS }
