/**
 * The package check's signing rules. No build is signed with a certificate: electron-builder.yml
 * sets mac.identity to null and names no key that configures signing, every script that packages
 * turns identity discovery off, and a packaged binary may carry an ad-hoc signature but never a
 * certificate authority.
 */
// eslint-disable-next-line @typescript-eslint/no-require-imports -- the tests require this core
const { createRequire } = require('node:module')

/** js-yaml as electron-builder resolves it, so the file reads here the way a build reads it. */
const yaml = createRequire(require.resolve('app-builder-lib'))('js-yaml')

const DISCOVERY_OFF = 'cross-env CSC_IDENTITY_AUTO_DISCOVERY=false electron-builder'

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

/**
 * @param {string} yamlText contents of electron-builder.yml
 * @returns {string[]} one line per way the config lets a build sign with a certificate
 */
function signingConfigProblems(yamlText) {
  const config = yaml.load(yamlText) ?? {}
  const problems = []
  const mac = config.mac
  if (mac === null || typeof mac !== 'object' || !Object.hasOwn(mac, 'identity')) {
    problems.push(
      'mac.identity must be set to null, or electron-builder signs with any keychain identity',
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

/** How a shell chains one command to the next: `&&`, `||`, `;` or a pipe. */
const COMMAND_SEPARATOR = /&&|\|\||;|\|/

/**
 * @param {Record<string, string>} scripts package.json scripts
 * @returns {string[]} one line per script command that runs electron-builder to package without
 *   turning identity discovery off. A command that is `electron-builder install-app-deps` alone
 *   only rebuilds native modules, so it is exempt.
 */
function packagingScriptProblems(scripts) {
  const problems = []
  for (const [name, script] of Object.entries(scripts)) {
    for (const command of script.split(COMMAND_SEPARATOR).map((part) => part.trim())) {
      const runs = command.match(/\belectron-builder\b/g)?.length ?? 0
      if (runs === 0) continue
      const single = runs === 1
      if (single && command.startsWith('electron-builder install-app-deps')) continue
      if (!single || !command.startsWith(DISCOVERY_OFF)) {
        problems.push(`${name} runs "${command}" without CSC_IDENTITY_AUTO_DISCOVERY=false`)
      }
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

/** Mach-O and universal-binary magic numbers, as the first four bytes of a file read them. */
const MACH_O_MAGIC = new Set(['feedface', 'feedfacf', 'cefaedfe', 'cffaedfe', 'cafebabe'])

/**
 * @param {Buffer} head at least the first four bytes of a file
 * @returns {boolean} whether the file is a Mach-O binary or a universal binary
 */
function isMachO(head) {
  return head.length >= 4 && MACH_O_MAGIC.has(head.subarray(0, 4).toString('hex'))
}

module.exports = {
  signingConfigProblems,
  packagingScriptProblems,
  signatureAuthorities,
  isMachO,
  SIGNING_NAME,
  SIGNING_DENIED_KEYS,
  SIGNING_RULED_KEYS,
  SIGNING_ALLOWED_KEYS,
  SIGNED_PACKAGE_BLOCKS,
}
