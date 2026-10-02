import { afterEach, describe, expect, it } from '@jest/globals'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

/* eslint-disable @typescript-eslint/no-require-imports */
const {
  signingConfigProblems,
  packagingScriptProblems,
  signatureAuthorities,
  isMachO,
  authenticodeState,
  authenticodeProblems,
  workflowSigningProblems,
  SIGNING_NAME,
  SIGNING_DENIED_KEYS,
  SIGNING_RULED_KEYS,
  SIGNING_ALLOWED_KEYS,
  SIGNED_PACKAGE_BLOCKS,
  VENDOR_SIGNED_ELECTRON,
} = require('../../../../tools/codeSigningCore.cjs')
/* eslint-enable @typescript-eslint/no-require-imports */

const ROOT = join(__dirname, '..', '..', '..', '..')

/** A config that signs nothing, ending in the mac block so indented lines extend it. */
const UNSIGNED = 'win:\n  signExecutable: false\nmac:\n  identity: null\n'

describe('signingConfigProblems', () => {
  it('accepts identity null on mac and signing off on Windows', () => {
    expect(signingConfigProblems(`${UNSIGNED}  notarize: false\n`)).toEqual([])
  })

  it.each([
    ['no mac block', 'win:\n  signExecutable: false\n'],
    ['a mac block without identity', 'win:\n  signExecutable: false\nmac:\n  notarize: false\n'],
    [
      'a named identity',
      'win:\n  signExecutable: false\nmac:\n  identity: "Someone (ABCDE12345)"\n',
    ],
    [
      'ad-hoc signing through electron-builder',
      'win:\n  signExecutable: false\nmac:\n  identity: "-"\n',
    ],
    ['no win block', 'mac:\n  identity: null\n'],
    [
      'a win block that leaves signing on',
      'win:\n  executableName: Example\nmac:\n  identity: null\n',
    ],
    ['Windows signing set on', 'win:\n  signExecutable: true\nmac:\n  identity: null\n'],
  ])('refuses %s', (_label, yamlText) => {
    expect(signingConfigProblems(yamlText)).toHaveLength(1)
  })

  it('names the Windows setting that signs', () => {
    expect(
      signingConfigProblems('win:\n  signExecutable: "false"\nmac:\n  identity: null\n'),
    ).toEqual(['win.signExecutable must be false, not "false"'])
  })

  it('holds the repository electron-builder.yml to no identity', () => {
    expect(signingConfigProblems(readFileSync(join(ROOT, 'electron-builder.yml'), 'utf8'))).toEqual(
      [],
    )
  })

  it.each([
    ['win.certificateSubjectName', '  certificateSubjectName: Example\n'],
    ['win.signtoolOptions', '  signtoolOptions:\n    certificateSha1: 0000\n'],
  ])('reports %s added to a copy of the repository file', (path, lines) => {
    const repository = readFileSync(join(ROOT, 'electron-builder.yml'), 'utf8')
    expect(signingConfigProblems(repository.replace('\nwin:\n', `\nwin:\n${lines}`))).toEqual([
      `${path} configures code signing`,
    ])
  })

  it('reports the entitlements and hardened runtime a mac block carries', () => {
    const yamlText = [
      'win:',
      '  signExecutable: false',
      'mac:',
      '  identity: null',
      '  entitlements: build/entitlements.mac.plist',
      '  entitlementsInherit: build/entitlements.mac.plist',
      '  notarize: false',
      '  hardenedRuntime: true',
      '',
    ].join('\n')
    expect(signingConfigProblems(yamlText)).toEqual([
      'mac.entitlements configures code signing',
      'mac.entitlementsInherit configures code signing',
      'mac.hardenedRuntime configures code signing',
    ])
  })

  it.each([
    ['a custom sign hook under dmg', 'dmg:\n  sign: true\n', 'dmg.sign'],
    ['a top-level afterSign hook', 'afterSign: scripts/sign.js\n', 'afterSign'],
    ['forced code signing', 'forceCodeSigning: true\n', 'forceCodeSigning'],
    ['a certificate link', 'cscLink: cert.p12\n', 'cscLink'],
    [
      'a provisioning profile',
      '  provisioningProfile: a.provisionprofile\n',
      'mac.provisioningProfile',
    ],
    [
      'a login helper entitlement',
      '  entitlementsLoginHelper: a.plist\n',
      'mac.entitlementsLoginHelper',
    ],
  ])('reports %s', (_label, extra, path) => {
    expect(signingConfigProblems(`${UNSIGNED}${extra}`)).toEqual([
      `${path} configures code signing`,
    ])
  })

  it.each(['mas', 'masDev', 'pkg'])('reports a %s block', (block) => {
    expect(signingConfigProblems(`${UNSIGNED}${block}:\n  category: x\n`)).toEqual([
      `${block} builds a signed package`,
    ])
  })

  it('reports notarize set anything but false', () => {
    expect(signingConfigProblems(`${UNSIGNED}  notarize: true\n`)).toEqual([
      'mac.notarize must be false',
    ])
  })
})

describe('the signing deny-list against the installed electron-builder schema', () => {
  const schema = JSON.parse(
    readFileSync(join(dirname(require.resolve('app-builder-lib')), '..', 'scheme.json'), 'utf8'),
  )

  function propertyNames(node: unknown, names = new Set<string>()): Set<string> {
    if (node === null || typeof node !== 'object') return names
    const properties = 'properties' in node ? node.properties : null
    if (properties !== null && typeof properties === 'object') {
      for (const name of Object.keys(properties)) names.add(name)
    }
    for (const child of Object.values(node)) propertyNames(child, names)
    return names
  }

  const names = propertyNames(schema)
  const reviewed = (): Set<string> =>
    new Set([...SIGNING_DENIED_KEYS, ...SIGNING_RULED_KEYS, ...Object.keys(SIGNING_ALLOWED_KEYS)])

  it('reviews every signing key the schema names', () => {
    const known = reviewed()
    expect([...names].filter((name) => SIGNING_NAME.test(name) && !known.has(name))).toEqual([])
  })

  it('names only keys the schema has', () => {
    expect([...reviewed()].filter((name) => !names.has(name))).toEqual([])
    expect(SIGNED_PACKAGE_BLOCKS.filter((block: string) => !(block in schema.properties))).toEqual(
      [],
    )
  })
})

describe('packagingScriptProblems', () => {
  it('accepts a packaging command that goes through the wrapper', () => {
    expect(
      packagingScriptProblems({
        'build:mac': 'electron-builder install-app-deps && node tools/package-unsigned.mjs --mac',
      }),
    ).toEqual([])
  })

  it('leaves install-app-deps alone', () => {
    expect(packagingScriptProblems({ postinstall: 'electron-builder install-app-deps' })).toEqual(
      [],
    )
  })

  it.each([
    ['electron-builder --dir'],
    ['cross-env CSC_IDENTITY_AUTO_DISCOVERY=false electron-builder --dir'],
    ['npx electron-builder --win'],
    ['node node_modules/electron-builder/cli.js --mac'],
  ])('names %s', (command) => {
    expect(packagingScriptProblems({ 'build:unpack': `npm run build && ${command}` })).toEqual([
      `build:unpack runs "${command}" outside tools/package-unsigned.mjs`,
    ])
  })

  it.each([
    [
      'a semicolon',
      'electron-builder install-app-deps; electron-builder --mac',
      'electron-builder --mac',
    ],
    [
      'an or',
      'electron-builder install-app-deps || electron-builder --dir',
      'electron-builder --dir',
    ],
    [
      'a pipe',
      'electron-builder install-app-deps | electron-builder --dir',
      'electron-builder --dir',
    ],
    [
      'an or after the wrapper',
      'node tools/package-unsigned.mjs --dir || electron-builder --mac',
      'electron-builder --mac',
    ],
  ])('names a packaging command after %s', (_label, script, command) => {
    expect(packagingScriptProblems({ pack: script })).toEqual([
      `pack runs "${command}" outside tools/package-unsigned.mjs`,
    ])
  })

  it.each([
    ['names install-app-deps as an argument', 'electron-builder --mac install-app-deps'],
    ['runs a second electron-builder', 'electron-builder install-app-deps electron-builder --mac'],
  ])('names a command that %s', (_label, script) => {
    expect(packagingScriptProblems({ pack: script })).toEqual([
      `pack runs "${script}" outside tools/package-unsigned.mjs`,
    ])
  })

  it('holds every repository script that packages to the wrapper', () => {
    const { scripts } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
    expect(packagingScriptProblems(scripts)).toEqual([])
  })
})

describe('workflowSigningProblems', () => {
  const job = (steps: string[]): string =>
    `jobs:\n  build:\n    steps:\n${steps.map((run) => `      - run: ${run}\n`).join('')}`

  it('accepts a job that checks for signing credentials before it packages', () => {
    const workflow = job(['npm ci', 'node tools/package-unsigned.mjs --check', 'npm run build:mac'])
    expect(workflowSigningProblems(workflow)).toEqual([])
  })

  it.each([
    ['a packaging script', 'npm run build:win'],
    ['a matrix build', '${{ matrix.build }}'],
    ['electron-builder', 'npx electron-builder --dir'],
  ])('names a job that runs %s before the check', (_label, run) => {
    expect(workflowSigningProblems(job(['npm ci', run]))).toEqual([
      'build packages before running node tools/package-unsigned.mjs --check',
    ])
  })

  it('names a job that checks only after it packages', () => {
    const workflow = job(['npm run build:mac', 'node tools/package-unsigned.mjs --check'])
    expect(workflowSigningProblems(workflow)).toHaveLength(1)
  })

  it('leaves a job that does not package alone', () => {
    expect(workflowSigningProblems(job(['npm ci', 'npx electron-vite build']))).toEqual([])
  })

  it.each(['release.yml', 'build.yml', 'verify.yml', 'ci.yml'])(
    'holds the repository %s to the check before packaging',
    (file) => {
      const workflow = readFileSync(join(ROOT, '.github', 'workflows', file), 'utf8')
      expect(workflowSigningProblems(workflow)).toEqual([])
    },
  )
})

describe('signatureAuthorities', () => {
  it('lists the authorities a certificate signature names', () => {
    const output = [
      'Executable=/tmp/Example.app/Contents/MacOS/Example',
      'Identifier=com.example',
      'Authority=Apple Development: Example Person (ABCDE12345)',
      'Authority=Apple Worldwide Developer Relations Certification Authority',
      'Authority=Apple Root CA',
      'TeamIdentifier=ABCDE12345',
    ].join('\n')
    expect(signatureAuthorities(output)).toEqual([
      'Apple Development: Example Person (ABCDE12345)',
      'Apple Worldwide Developer Relations Certification Authority',
      'Apple Root CA',
    ])
  })

  it('finds none in an ad-hoc signature', () => {
    const output = 'Identifier=com.example\nSignature=adhoc\nTeamIdentifier=not set\n'
    expect(signatureAuthorities(output)).toEqual([])
  })
})

describe('isMachO', () => {
  it.each(['cffaedfe', 'cefaedfe', 'feedfacf', 'feedface', 'cafebabe'])(
    'recognises the %s magic number',
    (magic) => {
      expect(isMachO(Buffer.from(`${magic}00000000`, 'hex'))).toBe(true)
    },
  )

  it('rejects other files and anything shorter than a magic number', () => {
    expect(isMachO(Buffer.from('{"name":"x"}'))).toBe(false)
    expect(isMachO(Buffer.from('cffa', 'hex'))).toBe(false)
  })
})

/** A minimal PE file: DOS header, PE signature, COFF header and optional header directories. */
function peFile({ plus = false, securitySize = 0, directories = 16 } = {}): Buffer {
  const pe = 0x80
  const optional = pe + 24
  const directoriesAt = optional + (plus ? 112 : 96)
  const bytes = Buffer.alloc(directoriesAt + directories * 8 + 64)
  bytes.write('MZ', 0, 'latin1')
  bytes.writeUInt32LE(pe, 0x3c)
  bytes.write('PE\0\0', pe, 'latin1')
  bytes.writeUInt16LE(plus ? 0x20b : 0x10b, optional)
  bytes.writeUInt32LE(directories, directoriesAt - 4)
  if (directories > 4) {
    bytes.writeUInt32LE(securitySize > 0 ? bytes.length : 0, directoriesAt + 32)
    bytes.writeUInt32LE(securitySize, directoriesAt + 36)
  }
  return bytes
}

describe('authenticodeState', () => {
  it.each([
    ['an unsigned PE32 file', 'unsigned', peFile()],
    ['an unsigned PE32+ file', 'unsigned', peFile({ plus: true })],
    ['a PE32 file with a security directory', 'signed', peFile({ securitySize: 0x2000 })],
    ['a PE32+ file with a security directory', 'signed', peFile({ plus: true, securitySize: 8 })],
    ['a PE file with too few directories to hold one', 'unsigned', peFile({ directories: 4 })],
    ['a Mach-O file', 'not-pe', Buffer.from('cffaedfe'.padEnd(256, '0'), 'hex')],
    ['a text file', 'not-pe', Buffer.from('MZ is how this line starts')],
    ['a file shorter than a DOS header', 'not-pe', Buffer.from('MZ')],
  ])('reads %s as %s', (_label, state, bytes) => {
    expect(authenticodeState(bytes)).toBe(state)
  })

  it('reads a DOS header whose PE signature is missing as unreadable', () => {
    const bytes = peFile()
    bytes.write('XX', 0x80, 'latin1')
    expect(authenticodeState(bytes)).toBe('unreadable')
  })

  it('reads a PE file cut off before its security directory as unreadable', () => {
    expect(authenticodeState(peFile({ securitySize: 8 }).subarray(0, 0x80 + 24 + 100))).toBe(
      'unreadable',
    )
  })
})

describe('authenticodeProblems', () => {
  let build = ''

  afterEach(() => {
    if (build) rmSync(build, { recursive: true, force: true })
    build = ''
  })

  function write(path: string, bytes: Buffer): string {
    const full = join(build, path)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, bytes)
    return full
  }

  function signedBuild(): void {
    build = mkdtempSync(join(tmpdir(), 'authenticode-'))
    write('Photonics.exe', peFile({ plus: true }))
    write('ffmpeg.dll', peFile({ plus: true, securitySize: 8 }))
    write('resources/app.asar.unpacked/x/x.node', peFile({ securitySize: 8 }))
    write('LICENSE', Buffer.from('MIT'))
  }

  it('fails every signed Windows binary by its path, and passes the unsigned ones', () => {
    signedBuild()
    expect(authenticodeProblems(build).sort()).toEqual([
      'ffmpeg.dll is signed with a certificate',
      'resources/app.asar.unpacked/x/x.node is signed with a certificate',
    ])
  })

  it('passes an unsigned build', () => {
    build = mkdtempSync(join(tmpdir(), 'authenticode-'))
    write('Photonics.exe', peFile({ plus: true }))
    write('ffmpeg.dll', peFile({ plus: true }))
    expect(authenticodeProblems(build)).toEqual([])
  })

  it('passes a vendor-signed DLL whose content is on the reviewed list', () => {
    build = mkdtempSync(join(tmpdir(), 'authenticode-'))
    write('Photonics.exe', peFile({ plus: true }))
    const dll = write('d3dcompiler_47.dll', peFile({ plus: true, securitySize: 0x2000 }))
    const allowed = new Set([createHash('sha256').update(readFileSync(dll)).digest('hex')])

    expect(authenticodeProblems(build)).toEqual(['d3dcompiler_47.dll is signed with a certificate'])
    expect(authenticodeProblems(build, allowed)).toEqual([])
  })

  it('passes a signed file whose content is on the reviewed list', () => {
    signedBuild()
    const dll = readFileSync(join(build, 'ffmpeg.dll'))
    const allowed = new Set([createHash('sha256').update(dll).digest('hex')])
    expect(authenticodeProblems(build, allowed)).toEqual([
      'resources/app.asar.unpacked/x/x.node is signed with a certificate',
    ])
  })

  it('fails a signed file one byte away from a reviewed one', () => {
    build = mkdtempSync(join(tmpdir(), 'authenticode-'))
    const bytes = peFile({ plus: true, securitySize: 0x2000 })
    const allowed = new Set([createHash('sha256').update(bytes).digest('hex')])
    bytes[bytes.length - 1] ^= 1
    write('d3dcompiler_47.dll', bytes)

    expect(authenticodeProblems(build, allowed)).toEqual([
      'd3dcompiler_47.dll is signed with a certificate',
    ])
  })
})

describe('the vendor-signed allow-list', () => {
  it('was read from the Electron version the lockfile pins', () => {
    const lock: { packages: Record<string, { version: string }> } = JSON.parse(
      readFileSync(join(ROOT, 'package-lock.json'), 'utf8'),
    )
    expect(lock.packages['node_modules/electron'].version).toBe(VENDOR_SIGNED_ELECTRON)
  })
})
