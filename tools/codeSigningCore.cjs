/**
 * The code signing rules of the package check and the packaging wrapper, which keep every build
 * unsigned by a certificate.
 */
// eslint-disable-next-line @typescript-eslint/no-require-imports -- this file is CommonJS
const { createHash } = require('node:crypto')
// eslint-disable-next-line @typescript-eslint/no-require-imports -- this file is CommonJS
const { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync } = require('node:fs')
// eslint-disable-next-line @typescript-eslint/no-require-imports -- this file is CommonJS
const { join, relative } = require('node:path')

/** js-yaml at the version electron-builder reads its config with, so a file reads the same here. */
// eslint-disable-next-line @typescript-eslint/no-require-imports -- this file is CommonJS
const yaml = require('js-yaml')

/** Config keys that only configure code signing, refused wherever they appear. */
const SIGNING_DENIED_KEYS = [
  'entitlements',
  'entitlementsInherit',
  'entitlementsLoginHelper',
  'hardenedRuntime',
  'provisioningProfile',
  'sign',
  'signtoolOptions',
  'azureSignOptions',
  'certificateFile',
  'certificatePassword',
  'certificateSubjectName',
  'certificateSha1',
  'certificateProfileName',
  'additionalCertificateFile',
  'codeSigningAccountName',
  'cscLink',
  'cscKeyPassword',
  'cscInstallerLink',
  'cscInstallerKeyPassword',
  'forceCodeSigning',
  'afterSign',
  'signExts',
  'signIgnore',
  'signingHashAlgorithms',
  'timeStampServer',
  'rfc3161TimeStampServer',
  'timestamp',
  'timestampDigest',
  'timestampRfc3161',
  'requirements',
  'preAutoEntitlements',
  'gatekeeperAssess',
  'strictVerify',
  'binaries',
  'additionalArguments',
]

/** Signing keys the config must set to one value, checked by signingConfigProblems. */
const SIGNING_RULED_KEYS = ['identity', 'notarize', 'signExecutable']

/** Signing-named keys the deny-list leaves alone, each with the reason it signs nothing. */
const SIGNING_ALLOWED_KEYS = {
  signAndEditExecutable: 'false turns resource editing off with signing',
  verifyUpdateCodeSignature: 'the updater checking a download, not the build signing',
  resetAdHocDarwinSignature: 'a fuse step that re-signs ad-hoc',
  winCodeSign: 'the version of the signing toolset, which nothing runs',
  publisherName: 'outside the denied signing blocks, the updater checking a download',
  publisher: 'an AppX manifest field',
  publisherDisplayName: 'an AppX manifest field',
  identityName: 'an AppX manifest field',
}

/** Key names the schema test treats as signing, so a new one fails until it is reviewed. */
const SIGNING_NAME = new RegExp(
  [
    'sign',
    'cert',
    'csc',
    'notar',
    'entitle',
    'identity',
    'provision',
    'harden',
    'keychain',
    'timestamp',
    'publisher',
    'gatekeeper',
    'requirement',
  ].join('|'),
  'i',
)

/** Top-level blocks that build a package electron-builder signs. */
const SIGNED_PACKAGE_BLOCKS = ['mas', 'masDev', 'pkg']

const DENIED = new Set(SIGNING_DENIED_KEYS)

/** Every denied key under `node`, as dotted paths, without descending into one. */
function deniedPaths(node, path, found) {
  if (node === null || typeof node !== 'object') return found
  for (const [key, value] of Object.entries(node)) {
    const at = Array.isArray(node) ? `${path}[${key}]` : path ? `${path}.${key}` : key
    if (DENIED.has(key) && !Array.isArray(node)) {
      found.push(`${at} configures code signing`)
    } else if (key === 'notarize' && value !== false && !Array.isArray(node)) {
      found.push(`${at} must be false`)
    } else {
      deniedPaths(value, at, found)
    }
  }
  return found
}

/** Dependencies that give electron-builder a parent config when the file sets no `extends`. */
const PRESET_DEPENDENCIES = ['react-scripts', 'electron-webpack']

/**
 * @param {Record<string, unknown>} config electron-builder.yml, parsed
 * @param {Record<string, unknown>} packageJson package.json, parsed
 * @returns {string[]} one line per config electron-builder reads besides electron-builder.yml
 */
function configSourceProblems(config, packageJson) {
  const problems = []
  if (packageJson.build != null) {
    problems.push(
      'package.json has a build key, which electron-builder reads in place of electron-builder.yml',
    )
  }
  if (!Object.hasOwn(config, 'extends')) {
    for (const name of PRESET_DEPENDENCIES) {
      if (
        Object.hasOwn(entriesOf(packageJson.dependencies), name) ||
        Object.hasOwn(entriesOf(packageJson.devDependencies), name)
      ) {
        problems.push(
          `${name} gives electron-builder a parent config unless electron-builder.yml sets extends: null`,
        )
      }
    }
  } else if (config.extends !== null) {
    problems.push(
      'extends adds a parent config, which electron-builder merges beneath electron-builder.yml',
    )
  }
  return problems
}

/**
 * @param {string} yamlText contents of electron-builder.yml
 * @param {Record<string, unknown>} packageJson package.json, parsed
 * @returns {string[]} one line per way the config lets a build sign with a certificate, and per
 *   config electron-builder reads besides electron-builder.yml
 */
function signingConfigProblems(yamlText, packageJson) {
  const config = yaml.load(yamlText) ?? {}
  const problems = configSourceProblems(config, packageJson)
  const mac = config.mac
  if (mac === null || typeof mac !== 'object' || !Object.hasOwn(mac, 'identity')) {
    problems.push(
      'mac.identity must be set to null, or electron-builder signs with any keychain identity',
    )
  } else if (mac.identity === '-') {
    problems.push(
      'mac.identity must be null, not "-", which signs with any keychain identity whose name holds a hyphen before it falls back to ad-hoc',
    )
  } else if (mac.identity !== null) {
    problems.push(`mac.identity must be null, not ${JSON.stringify(mac.identity)}`)
  }
  const win = config.win
  if (win === null || typeof win !== 'object' || !Object.hasOwn(win, 'signExecutable')) {
    problems.push(
      'win.signExecutable must be set to false, or a Windows build signs with any CSC_LINK set',
    )
  } else if (win.signExecutable !== false) {
    problems.push(`win.signExecutable must be false, not ${JSON.stringify(win.signExecutable)}`)
  }
  for (const block of SIGNED_PACKAGE_BLOCKS) {
    if (Object.hasOwn(config, block)) problems.push(`${block} builds a signed package`)
  }
  const rest = Object.fromEntries(
    Object.entries(config).filter(([key]) => !SIGNED_PACKAGE_BLOCKS.includes(key)),
  )
  return [...problems, ...deniedPaths(rest, '', [])]
}

/** How a shell chains one command to the next: `&&`, `||`, a semicolon, a pipe or a new line. */
const COMMAND_SEPARATOR = /&&|\|\||;|\||\n/

/**
 * @param {Record<string, string>} scripts package.json scripts
 * @returns {string[]} one line per script command that runs electron-builder other than through
 *   tools/package-unsigned.mjs. A command that is `electron-builder install-app-deps` alone only
 *   rebuilds native modules, so it is exempt.
 */
function packagingScriptProblems(scripts) {
  const problems = []
  for (const [name, script] of Object.entries(scripts)) {
    for (const command of builderCommands(script)) {
      problems.push(`${name} runs "${command}" outside tools/package-unsigned.mjs`)
    }
  }
  return problems
}

/**
 * @param {string} script a shell command line
 * @returns {string[]} each command in it that runs electron-builder, less one that is
 *   `electron-builder install-app-deps` alone
 */
function builderCommands(script) {
  return script
    .split(COMMAND_SEPARATOR)
    .map((part) => part.trim())
    .filter((command) => {
      const runs = command.match(/\belectron-builder\b/g)?.length ?? 0
      return runs > 1 || (runs === 1 && !command.startsWith('electron-builder install-app-deps'))
    })
}

/** The step a packaging job runs before it packages, which refuses a signing credential. */
const SIGNING_ENV_CHECK = 'node tools/package-unsigned.mjs --check'

/** A step that packages: a packaging script, a matrix build, or electron-builder. */
const PACKAGES = /build:(?:mac|win|linux|unpack)\b|matrix\.build|electron-builder|package-unsigned/

/** Environment variables electron-builder reads a certificate, identity or notary login from. */
const SIGNING_ENV = [
  'CSC_LINK',
  'CSC_KEY_PASSWORD',
  'CSC_NAME',
  'CSC_KEYCHAIN',
  'CSC_INSTALLER_LINK',
  'CSC_INSTALLER_KEY_PASSWORD',
  'WIN_CSC_LINK',
  'WIN_CSC_KEY_PASSWORD',
  'APPLE_ID',
  'APPLE_ID_PASSWORD',
  'APPLE_APP_SPECIFIC_PASSWORD',
  'APPLE_TEAM_ID',
  'APPLE_API_KEY',
  'APPLE_API_KEY_ID',
  'APPLE_API_ISSUER',
  'APPLE_KEYCHAIN',
  'APPLE_KEYCHAIN_PROFILE',
]

/** A secret read by a signing variable's name, as in `${{ secrets.CSC_LINK }}`. */
const SIGNING_SECRET = new RegExp(`\\bsecrets\\.(${SIGNING_ENV.join('|')})\\b`)

/** A matrix value a step's command reads, as in `${{ matrix.build }}`. */
const MATRIX_VALUE = /\$\{\{\s*matrix\.([\w-]+)\s*\}\}/g

/** An env value a step's command reads, as in `${{ env.BUILD }}`, `$BUILD` or `${BUILD}`. */
const ENV_VALUE = /\$\{\{\s*env\.([\w-]+)\s*\}\}|\$\{?([A-Za-z_]\w*)\}?/g

/** A signing variable a command writes to GITHUB_ENV, as `CSC_LINK=...` or `CSC_LINK<<EOF`. */
const SIGNING_EXPORT = new RegExp(`\\b(${SIGNING_ENV.join('|')})(?:=|<<)`, 'g')

/** The repository a local action's `uses: ./...` resolves against. */
const REPOSITORY = join(__dirname, '..')

/** The names a local action's metadata file can take. */
const ACTION_FILES = ['action.yml', 'action.yaml']

/** `value` when it is a YAML map, otherwise an empty one. */
function entriesOf(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

/**
 * @param {string} run a step's command
 * @param {Record<string, unknown> | undefined} matrix the job's `strategy.matrix`
 * @returns {string[]} the command, and the command with each value the matrix gives a key it reads
 */
function matrixRuns(run, matrix) {
  const runs = [run]
  for (const [expression, key] of run.matchAll(MATRIX_VALUE)) {
    const values = [
      ...(Array.isArray(matrix?.[key]) ? matrix[key] : []),
      ...(Array.isArray(matrix?.include) ? matrix.include.map((entry) => entry?.[key]) : []),
    ]
    for (const value of values) {
      if (value !== undefined) runs.push(run.split(expression).join(String(value)))
    }
  }
  return runs
}

/**
 * @param {string} text a step's command or input
 * @param {Record<string, unknown>} env the env the step runs with
 * @returns {string} the text with each env value it reads put in place
 */
function withEnv(text, env) {
  return text.replace(ENV_VALUE, (expression, inExpression, inShell) => {
    const key = inExpression ?? inShell
    return Object.hasOwn(env, key) ? String(env[key]) : expression
  })
}

/**
 * @param {string} where the env's, inputs' or secrets' owner, as a problem names it
 * @param {string} kind `env`, `input` or `secret`
 * @param {unknown} entries an `env`, `with` or `secrets` map
 * @returns {string[]} one line per entry named for a signing variable or reading a signing secret
 */
function credentialProblems(where, kind, entries) {
  const problems = []
  for (const [key, value] of Object.entries(entriesOf(entries))) {
    if (SIGNING_ENV.includes(key)) problems.push(`${where} ${kind} sets ${key}`)
    const secret = String(value).match(SIGNING_SECRET)
    if (secret) problems.push(`${where} ${kind} reads secrets.${secret[1]}`)
  }
  return problems
}

/**
 * @param {string} root the repository folder
 * @param {string} uses a step's `uses`, such as `./.github/actions/pack`
 * @returns {unknown[] | null} the steps of the composite action there, empty for an action of
 *   another kind, null when the folder holds no action file
 */
function localActionSteps(root, uses) {
  const file = ACTION_FILES.map((name) => join(root, uses, name)).find((at) => existsSync(at))
  if (file === undefined) return null
  const action = yaml.load(readFileSync(file, 'utf8'))
  return action?.runs?.using === 'composite' && Array.isArray(action.runs.steps)
    ? action.runs.steps
    : []
}

/**
 * @param {unknown} steps a job's or a composite action's `steps`
 * @param {string} label how a problem names one of them, before its name
 * @param {{ root: string, env: Record<string, unknown>, matrix: unknown, seen: Set<string> }} scope
 *   what the steps run with, `seen` holding the local actions already being read
 * @param {string[]} problems where a local action with no action file is reported
 * @returns {object[]} each step in order, a local composite action's steps after the step that uses
 *   it, with the commands it runs once env and matrix values are read in
 */
function jobSteps(steps, label, scope, problems) {
  return (Array.isArray(steps) ? steps : []).flatMap((step) => {
    const uses = String(step?.uses ?? '')
    const run = String(step?.run ?? '').trim()
    const env = { ...scope.env, ...entriesOf(step?.env) }
    const where = `${label} "${step?.name ?? (uses || run)}"`
    const runs = [...new Set([run, withEnv(run, env)])].flatMap((r) => matrixRuns(r, scope.matrix))
    const inputs = Object.values(entriesOf(step?.with)).map((value) => withEnv(String(value), env))
    const commands = [...runs, ...inputs]
    const record = { step, where, run, runs, commands, texts: [...commands, uses] }
    if (!uses.startsWith('./') || scope.seen.has(uses)) return [record]
    const inner = localActionSteps(scope.root, uses)
    if (inner === null) {
      problems.push(`${where} uses ${uses}, which holds no action file`)
      return [record]
    }
    const seen = new Set([...scope.seen, uses])
    return [record, ...jobSteps(inner, `${where}, action step`, { ...scope, env, seen }, problems)]
  })
}

/**
 * @param {string} yamlText a GitHub workflow
 * @param {string} [root] the repository folder its local actions resolve against
 * @returns {string[]} one line per job that packages before running SIGNING_ENV_CHECK, per step
 *   that runs electron-builder outside tools/package-unsigned.mjs, per env, input or secret that
 *   passes a signing credential, and per step that exports one to GITHUB_ENV. A local composite
 *   action's steps count as the job's own.
 */
function workflowSigningProblems(yamlText, root = REPOSITORY) {
  const workflow = yaml.load(yamlText)
  const problems = credentialProblems('the workflow', 'env', workflow?.env)
  for (const [job, spec] of Object.entries(entriesOf(workflow?.jobs))) {
    problems.push(...credentialProblems(job, 'env', spec?.env))
    problems.push(...credentialProblems(job, 'input', spec?.with))
    problems.push(...credentialProblems(job, 'secret', spec?.secrets))
    const env = { ...entriesOf(workflow?.env), ...entriesOf(spec?.env) }
    const scope = { root, env, matrix: spec?.strategy?.matrix, seen: new Set() }
    const steps = jobSteps(spec?.steps, `${job} step`, scope, problems)
    const packs = steps.findIndex(
      ({ run, texts }) => run !== SIGNING_ENV_CHECK && texts.some((text) => PACKAGES.test(text)),
    )
    if (packs >= 0 && !steps.slice(0, packs).some(({ run }) => run === SIGNING_ENV_CHECK)) {
      problems.push(`${job} packages before running ${SIGNING_ENV_CHECK}`)
    }
    for (const { step, where, run, runs, commands } of steps) {
      const action = /\belectron-builder\b/.test(String(step?.uses ?? ''))
      if (action || commands.some((command) => builderCommands(command).length > 0)) {
        problems.push(`${where} runs electron-builder outside tools/package-unsigned.mjs`)
      }
      const secret = run.match(SIGNING_SECRET)
      if (secret) problems.push(`${where} reads secrets.${secret[1]}`)
      if (/\bGITHUB_ENV\b/.test(run)) {
        const exported = new Set(
          runs.flatMap((r) => [...r.matchAll(SIGNING_EXPORT)].map((m) => m[1])),
        )
        for (const name of exported) problems.push(`${where} exports ${name} to GITHUB_ENV`)
      }
      problems.push(...credentialProblems(where, 'env', step?.env))
      problems.push(...credentialProblems(where, 'input', step?.with))
    }
  }
  return problems
}

/**
 * @param {string} codesignOutput what `codesign -dvv` prints for one file
 * @returns {string[]} the certificate authorities its signature names, empty for an ad-hoc or
 *   unsigned file
 */
function signatureAuthorities(codesignOutput) {
  return codesignOutput
    .split('\n')
    .filter((line) => line.startsWith('Authority='))
    .map((line) => line.slice('Authority='.length).trim())
}

/**
 * @param {string} codesignOutput what `codesign -dv` prints for one file
 * @returns {boolean} whether the file carries an ad-hoc signature, which names no certificate
 */
function isAdHocSignature(codesignOutput) {
  return codesignOutput.split('\n').some((line) => line.trim() === 'Signature=adhoc')
}

/** Mach-O and universal-binary magic numbers, as the first four bytes of a file read them. */
const MACH_O_MAGIC = new Set(['feedface', 'feedfacf', 'cefaedfe', 'cffaedfe', 'cafebabe'])

/**
 * @param {Buffer} head at least the first four bytes of a file
 * @returns {boolean} whether the file is a Mach-O binary or a universal binary
 */
function isMachO(head) {
  return head.length >= 4 && MACH_O_MAGIC.has(head.subarray(0, 4).toString('hex'))
}

/** The Electron release VENDOR_SIGNED_SHA256 was read from, which the lockfile has to pin. */
const VENDOR_SIGNED_ELECTRON = '43.7.6'

/**
 * SHA-256 of the files Electron's win32-x64 release ships with a vendor's Authenticode signature,
 * each reviewed by hand. Keyed by content, so a file signed here cannot pass under an allowed name.
 */
const VENDOR_SIGNED_SHA256 = new Set([
  // d3dcompiler_47.dll, signed by Microsoft, Electron 43.7.6
  'a05f99734f7c4822fefc12b367af21fd0976ed6608752fb1e1e80b6ece7ecbbb',
  // dxil.dll, signed by Microsoft, Electron 43.7.6
  '77e039c905030a641e53658a008b74e90635a5ea9b6b79eabd0f2003bdfca59a',
])

/** The data directory entry that records a PE file's Authenticode signature. */
const SECURITY_DIRECTORY = 4

/** Where the data directories start in a PE32 and a PE32+ optional header, by its magic number. */
const DIRECTORIES_AT = { 0x10b: 96, 0x20b: 112 }

/**
 * @param {Buffer} head the start of a file, its PE headers included
 * @returns {'not-pe' | 'unsigned' | 'signed' | 'unreadable'} whether the file is a Windows binary
 *   and whether it carries an Authenticode signature. A file that starts like one but whose
 *   headers do not read as PE is unreadable.
 */
function authenticodeState(head) {
  if (head.length < 64 || head.readUInt16LE(0) !== 0x5a4d) return 'not-pe'
  const pe = head.readUInt32LE(0x3c)
  if (pe + 26 > head.length || head.readUInt32LE(pe) !== 0x00004550) return 'unreadable'
  const optional = pe + 24
  const directoriesAt = DIRECTORIES_AT[head.readUInt16LE(optional)]
  if (directoriesAt === undefined || optional + directoriesAt > head.length) return 'unreadable'
  const directories = optional + directoriesAt
  if (head.readUInt32LE(directories - 4) <= SECURITY_DIRECTORY) return 'unsigned'
  const entry = directories + SECURITY_DIRECTORY * 8
  if (entry + 8 > head.length) return 'unreadable'
  return head.readUInt32LE(entry + 4) > 0 ? 'signed' : 'unsigned'
}

/** How much of each file authenticodeState reads, which holds the headers of any usual PE file. */
const PE_HEAD_BYTES = 64 * 1024

/** The first `bytes` bytes of a file, or all of it when shorter. */
function readHead(file, bytes) {
  const fd = openSync(file, 'r')
  try {
    const head = Buffer.alloc(bytes)
    return head.subarray(0, readSync(fd, head, 0, bytes, 0))
  } finally {
    closeSync(fd)
  }
}

/**
 * @param {string} file a file on disk
 * @param {string} name how a problem names it
 * @param {Set<string>} [allowed] SHA-256 of vendor-signed files to pass
 * @returns {string | null} what is wrong when the file is a Windows binary that carries an
 *   Authenticode signature, or whose headers do not read
 */
function authenticodeProblem(file, name, allowed = VENDOR_SIGNED_SHA256) {
  const state = authenticodeState(readHead(file, PE_HEAD_BYTES))
  if (state === 'unreadable')
    return `${name} starts like a Windows binary but its headers do not read`
  if (state !== 'signed') return null
  const hash = createHash('sha256').update(readFileSync(file)).digest('hex')
  return allowed.has(hash) ? null : `${name} is signed with a certificate`
}

/**
 * @param {string} dir a Windows build folder, such as dist/win-unpacked
 * @param {Set<string>} [allowed] SHA-256 of vendor-signed files to pass
 * @returns {string[]} authenticodeProblem for every file under `dir`, by path relative to it
 */
function authenticodeProblems(dir, allowed = VENDOR_SIGNED_SHA256) {
  const problems = []
  const walk = (folder) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const full = join(folder, entry.name)
      if (entry.isDirectory()) {
        walk(full)
      } else if (entry.isFile()) {
        const problem = authenticodeProblem(
          full,
          relative(dir, full).split('\\').join('/'),
          allowed,
        )
        if (problem) problems.push(problem)
      }
    }
  }
  walk(dir)
  return problems
}

module.exports = {
  signingConfigProblems,
  packagingScriptProblems,
  signatureAuthorities,
  isAdHocSignature,
  isMachO,
  authenticodeState,
  authenticodeProblem,
  authenticodeProblems,
  workflowSigningProblems,
  SIGNING_ENV,
  SIGNING_NAME,
  SIGNING_DENIED_KEYS,
  SIGNING_RULED_KEYS,
  SIGNING_ALLOWED_KEYS,
  SIGNED_PACKAGE_BLOCKS,
  VENDOR_SIGNED_ELECTRON,
}
