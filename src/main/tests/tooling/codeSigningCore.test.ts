import { describe, expect, it } from '@jest/globals'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/* eslint-disable @typescript-eslint/no-require-imports */
const {
  signingConfigProblems,
  packagingScriptProblems,
  signatureAuthorities,
  isMachO,
  SIGNING_NAME,
  SIGNING_DENIED_KEYS,
  SIGNING_RULED_KEYS,
  SIGNING_ALLOWED_KEYS,
  SIGNED_PACKAGE_BLOCKS,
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
