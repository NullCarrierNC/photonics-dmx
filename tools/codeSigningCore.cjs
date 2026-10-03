/**
 * The package check's signing rules. No build is signed with a certificate: electron-builder.yml
 * sets mac.identity to null and names no key that configures signing, every script that packages
 * goes through tools/package-unsigned.mjs, a packaged Mach-O file may carry an ad-hoc signature but
 * never a certificate authority, and a packaged Windows binary carries no Authenticode signature
 * unless Electron ships it signed by its vendor.
 */
// eslint-disable-next-line @typescript-eslint/no-require-imports -- the tests require this core
const { createHash } = require('node:crypto')
// eslint-disable-next-line @typescript-eslint/no-require-imports -- the tests require this core
const { closeSync, openSync, readdirSync, readFileSync, readSync } = require('node:fs')
// eslint-disable-next-line @typescript-eslint/no-require-imports -- the tests require this core
const { createRequire } = require('node:module')
// eslint-disable-next-line @typescript-eslint/no-require-imports -- the tests require this core
const { join, relative } = require('node:path')

/** js-yaml as electron-builder resolves it, so the file reads here the way a build reads it. */
const yaml = createRequire(require.resolve('app-builder-lib'))('js-yaml')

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
 * @returns {string[]} one line per script command that runs electron-builder other than through
 *   tools/package-unsigned.mjs. A command that is `electron-builder install-app-deps` alone only
 *   rebuilds native modules, so it is exempt.
 */
function packagingScriptProblems(scripts) {
  const problems = []
  for (const [name, script] of Object.entries(scripts)) {
    for (const command of script.split(COMMAND_SEPARATOR).map((part) => part.trim())) {
      const runs = command.match(/\belectron-builder\b/g)?.length ?? 0
      if (runs === 0) continue
      if (runs === 1 && command.startsWith('electron-builder install-app-deps')) continue
      problems.push(`${name} runs "${command}" outside tools/package-unsigned.mjs`)
    }
  }
  return problems
}

/** The step a packaging job runs before it packages, which refuses a signing credential. */
const SIGNING_ENV_CHECK = 'node tools/package-unsigned.mjs --check'

/** A step command that packages: a packaging script, a matrix build, or electron-builder. */
const PACKAGES = /build:(?:mac|win|linux|unpack)\b|matrix\.build|electron-builder|package-unsigned/

/**
 * @param {string} yamlText a GitHub workflow
 * @returns {string[]} one line per job that packages before running SIGNING_ENV_CHECK
 */
function workflowSigningProblems(yamlText) {
  const problems = []
  for (const [job, spec] of Object.entries(yaml.load(yamlText)?.jobs ?? {})) {
    const runs = (spec?.steps ?? []).map((step) => String(step?.run ?? '').trim())
    const packs = runs.findIndex((run) => run !== SIGNING_ENV_CHECK && PACKAGES.test(run))
    if (packs >= 0 && !runs.slice(0, packs).includes(SIGNING_ENV_CHECK)) {
      problems.push(`${job} packages before running ${SIGNING_ENV_CHECK}`)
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
  isMachO,
  authenticodeState,
  authenticodeProblem,
  authenticodeProblems,
  workflowSigningProblems,
  SIGNING_NAME,
  SIGNING_DENIED_KEYS,
  SIGNING_RULED_KEYS,
  SIGNING_ALLOWED_KEYS,
  SIGNED_PACKAGE_BLOCKS,
  VENDOR_SIGNED_ELECTRON,
}
