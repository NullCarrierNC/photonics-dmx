import { afterEach, describe, expect, it } from '@jest/globals'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

/* eslint-disable @typescript-eslint/no-require-imports */
const {
  signingConfigProblems,
  packagingScriptProblems,
  signatureAuthorities,
  isAdHocSignature,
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

/** A package.json that names no builder config and no dependency with a builder preset. */
const PLAIN_PACKAGE = { name: 'example', dependencies: {}, devDependencies: {} }

const problemsIn = (yamlText: string): string[] => signingConfigProblems(yamlText, PLAIN_PACKAGE)

describe('signingConfigProblems', () => {
  it('accepts identity null on mac and signing off on Windows', () => {
    expect(problemsIn(`${UNSIGNED}  notarize: false\n`)).toEqual([])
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
    expect(problemsIn(yamlText)).toHaveLength(1)
  })

  it('names the keychain search behind identity "-"', () => {
    expect(problemsIn('win:\n  signExecutable: false\nmac:\n  identity: "-"\n')).toEqual([
      'mac.identity must be null, not "-", which signs with any keychain identity whose name holds a hyphen before it falls back to ad-hoc',
    ])
  })

  it('names the Windows setting that signs', () => {
    expect(problemsIn('win:\n  signExecutable: "false"\nmac:\n  identity: null\n')).toEqual([
      'win.signExecutable must be false, not "false"',
    ])
  })

  it('holds the repository electron-builder.yml and package.json to no identity', () => {
    const packageJson = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
    expect(
      signingConfigProblems(readFileSync(join(ROOT, 'electron-builder.yml'), 'utf8'), packageJson),
    ).toEqual([])
  })

  it.each([
    ['win.certificateSubjectName', '  certificateSubjectName: Example\n'],
    ['win.signtoolOptions', '  signtoolOptions:\n    certificateSha1: 0000\n'],
  ])('reports %s added to a copy of the repository file', (path, lines) => {
    const repository = readFileSync(join(ROOT, 'electron-builder.yml'), 'utf8')
    expect(problemsIn(repository.replace('\nwin:\n', `\nwin:\n${lines}`))).toEqual([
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
    expect(problemsIn(yamlText)).toEqual([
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
    expect(problemsIn(`${UNSIGNED}${extra}`)).toEqual([`${path} configures code signing`])
  })

  it.each(['mas', 'masDev', 'pkg'])('reports a %s block', (block) => {
    expect(problemsIn(`${UNSIGNED}${block}:\n  category: x\n`)).toEqual([
      `${block} builds a signed package`,
    ])
  })

  it('reports notarize set anything but false', () => {
    expect(problemsIn(`${UNSIGNED}  notarize: true\n`)).toEqual(['mac.notarize must be false'])
  })

  it('refuses a build key in package.json, which electron-builder reads in place of the file', () => {
    const packageJson = { ...PLAIN_PACKAGE, build: { afterSign: 'scripts/sign.js' } }
    expect(signingConfigProblems(UNSIGNED, packageJson)).toEqual([
      'package.json has a build key, which electron-builder reads in place of electron-builder.yml',
    ])
  })

  it('accepts a build key in package.json set to null', () => {
    expect(signingConfigProblems(UNSIGNED, { ...PLAIN_PACKAGE, build: null })).toEqual([])
  })

  it.each([
    ['a file', 'extends: ./parent.yml\n'],
    ['a list of files', 'extends:\n  - ./parent.yml\n'],
  ])('refuses extends naming %s, which adds a parent config', (_label, extra) => {
    expect(problemsIn(`${extra}${UNSIGNED}`)).toEqual([
      'extends adds a parent config, which electron-builder merges beneath electron-builder.yml',
    ])
  })

  it.each([
    ['react-scripts', 'dependencies'],
    ['react-scripts', 'devDependencies'],
    ['electron-webpack', 'devDependencies'],
  ])('refuses %s in %s while the file leaves extends unset', (name, field) => {
    const packageJson = { ...PLAIN_PACKAGE, [field]: { [name]: '1.0.0' } }
    expect(signingConfigProblems(UNSIGNED, packageJson)).toEqual([
      `${name} gives electron-builder a parent config unless electron-builder.yml sets extends: null`,
    ])
    expect(signingConfigProblems(`extends: null\n${UNSIGNED}`, packageJson)).toEqual([])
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

  it('names a job whose action packages before the check', () => {
    const workflow = [
      'jobs:',
      '  build:',
      '    steps:',
      '      - name: Package',
      '        uses: example/action-electron-builder@v1',
      '      - run: node tools/package-unsigned.mjs --check',
    ].join('\n')
    expect(workflowSigningProblems(workflow)).toContain(
      'build packages before running node tools/package-unsigned.mjs --check',
    )
  })

  it.each([
    ['a command', ['      - name: Package', '        run: npx electron-builder --mac']],
    ['an action', ['      - name: Package', '        uses: example/action-electron-builder@v1']],
    [
      'an action input',
      [
        '      - name: Package',
        '        uses: example/run-script@v1',
        '        with:',
        '          script: npx electron-builder --win',
      ],
    ],
  ])('names electron-builder run through %s after the check', (_label, step) => {
    const workflow = [
      'jobs:',
      '  build:',
      '    steps:',
      '      - run: node tools/package-unsigned.mjs --check',
      ...step,
    ].join('\n')
    expect(workflowSigningProblems(workflow)).toEqual([
      'build step "Package" runs electron-builder outside tools/package-unsigned.mjs',
    ])
  })

  it('accepts a native module rebuild on its own line of a step', () => {
    const workflow = [
      'jobs:',
      '  build:',
      '    steps:',
      '      - run: node tools/package-unsigned.mjs --check',
      '      - run: |',
      '          npm ci',
      '          electron-builder install-app-deps',
    ].join('\n')
    expect(workflowSigningProblems(workflow)).toEqual([])
  })

  it('names electron-builder run through a matrix value', () => {
    const workflow = [
      'jobs:',
      '  build:',
      '    strategy:',
      '      matrix:',
      '        include:',
      '          - build: npm run build:linux',
      '          - build: npx electron-builder --mac',
      '    steps:',
      '      - run: node tools/package-unsigned.mjs --check',
      '      - name: Package',
      '        run: ${{ matrix.build }}',
    ].join('\n')
    expect(workflowSigningProblems(workflow)).toEqual([
      'build step "Package" runs electron-builder outside tools/package-unsigned.mjs',
    ])
  })

  it.each([
    [
      'the workflow env',
      ['env:', '  CSC_LINK: x', 'jobs:', '  build:', '    steps:'],
      'the workflow env sets CSC_LINK',
    ],
    [
      'a job env',
      ['jobs:', '  build:', '    env:', '      APPLE_ID: x', '    steps:'],
      'build env sets APPLE_ID',
    ],
  ])('names a signing variable set in %s', (_label, head, problem) => {
    const workflow = [
      ...head,
      '      - run: node tools/package-unsigned.mjs --check',
      '      - run: npm run build:mac',
    ].join('\n')
    expect(workflowSigningProblems(workflow)).toEqual([problem])
  })

  it.each([
    ['env', ['        env:', '          WIN_CSC_LINK: x'], 'env sets WIN_CSC_LINK'],
    ['input', ['        with:', '          CSC_NAME: x'], 'input sets CSC_NAME'],
    [
      'input',
      ['        with:', '          certificate: ${{ secrets.CSC_LINK }}'],
      'input reads secrets.CSC_LINK',
    ],
  ])('names a signing credential a step passes through its %s', (_label, lines, problem) => {
    const workflow = [
      'jobs:',
      '  build:',
      '    steps:',
      '      - run: node tools/package-unsigned.mjs --check',
      '      - name: Upload',
      '        uses: example/upload@v1',
      ...lines,
    ].join('\n')
    expect(workflowSigningProblems(workflow)).toEqual([`build step "Upload" ${problem}`])
  })

  it('names a step command that reads a signing secret', () => {
    const run = 'CSC_LINK=${{ secrets.CSC_LINK }} npm run build:mac'
    const workflow = job(['node tools/package-unsigned.mjs --check', run])
    expect(workflowSigningProblems(workflow)).toEqual([
      `build step "${run}" reads secrets.CSC_LINK`,
    ])
  })

  it('accepts an action input or env that names no signing credential', () => {
    const workflow = [
      'jobs:',
      '  build:',
      '    env:',
      '      NODE_OPTIONS: --max-old-space-size=4096',
      '    steps:',
      '      - run: node tools/package-unsigned.mjs --check',
      '      - run: npm run build:mac',
      '      - uses: example/release@v2',
      '        with:',
      '          files: dist/*.dmg',
      '        env:',
      '          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}',
    ].join('\n')
    expect(workflowSigningProblems(workflow)).toEqual([])
  })

  it.each([
    ['echo "CSC_LINK=${{ secrets.MAC_CERT }}" >> "$GITHUB_ENV"', 'CSC_LINK'],
    ['echo "APPLE_ID_PASSWORD<<EOF" >> $GITHUB_ENV', 'APPLE_ID_PASSWORD'],
  ])('names a step that exports a signing variable to GITHUB_ENV: %s', (run, name) => {
    const workflow = [
      'jobs:',
      '  build:',
      '    steps:',
      '      - run: node tools/package-unsigned.mjs --check',
      '      - name: Export',
      `        run: '${run}'`,
    ].join('\n')
    expect(workflowSigningProblems(workflow)).toEqual([
      `build step "Export" exports ${name} to GITHUB_ENV`,
    ])
  })

  it.each([
    ['with', 'input', ['      CSC_NAME: x'], 'sets CSC_NAME'],
    ['with', 'input', ['      cert: ${{ secrets.CSC_LINK }}'], 'reads secrets.CSC_LINK'],
    ['secrets', 'secret', ['      CSC_LINK: ${{ secrets.MAC_CERT }}'], 'sets CSC_LINK'],
    [
      'secrets',
      'secret',
      ['      cert: ${{ secrets.WIN_CSC_LINK }}'],
      'reads secrets.WIN_CSC_LINK',
    ],
  ])(
    'names a signing credential a reusable workflow job passes through %s',
    (block, kind, lines, problem) => {
      const workflow = [
        'jobs:',
        '  release:',
        '    uses: ./.github/workflows/publish.yml',
        `    ${block}:`,
        ...lines,
      ].join('\n')
      expect(workflowSigningProblems(workflow)).toEqual([`release ${kind} ${problem}`])
    },
  )

  it.each(['${{ env.BUILD }}', '$BUILD'])(
    'names electron-builder run through an env value the command reads as %s',
    (run) => {
      const workflow = [
        'env:',
        '  BUILD: npx electron-builder --mac',
        'jobs:',
        '  build:',
        '    steps:',
        '      - run: node tools/package-unsigned.mjs --check',
        '      - name: Package',
        `        run: ${run}`,
      ].join('\n')
      expect(workflowSigningProblems(workflow)).toEqual([
        'build step "Package" runs electron-builder outside tools/package-unsigned.mjs',
      ])
    },
  )

  describe('a local composite action', () => {
    let root: string | undefined

    afterEach(() => {
      if (root) rmSync(root, { recursive: true, force: true })
      root = undefined
    })

    /** A repository holding .github/actions/pack/action.yml with these composite steps. */
    const repository = (steps: string[]): string => {
      root = mkdtempSync(join(tmpdir(), 'workflow-action-'))
      const action = join(root, '.github', 'actions', 'pack')
      mkdirSync(action, { recursive: true })
      const runs = ['runs:', '  using: composite', '  steps:', ...steps].join('\n')
      writeFileSync(join(action, 'action.yml'), `name: Pack\n${runs}\n`)
      return root
    }

    const workflow = (steps: string[]): string =>
      ['jobs:', '  build:', '    steps:', ...steps].join('\n')

    const usesPack = ['      - name: Pack', '        uses: ./.github/actions/pack']

    it('names electron-builder one of its steps runs', () => {
      const repo = repository([
        '    - name: Build',
        '      run: npx electron-builder --mac',
        '      shell: bash',
      ])
      const problems = workflowSigningProblems(
        workflow(['      - run: node tools/package-unsigned.mjs --check', ...usesPack]),
        repo,
      )
      expect(problems).toEqual([
        'build step "Pack", action step "Build" runs electron-builder outside ' +
          'tools/package-unsigned.mjs',
      ])
    })

    it('names a signing credential one of its steps passes', () => {
      const repo = repository([
        '    - name: Upload',
        '      uses: example/upload@v1',
        '      env:',
        '        CSC_LINK: x',
      ])
      const problems = workflowSigningProblems(
        workflow(['      - run: node tools/package-unsigned.mjs --check', ...usesPack]),
        repo,
      )
      expect(problems).toEqual(['build step "Pack", action step "Upload" env sets CSC_LINK'])
    })

    it('names a job whose action packages before the check', () => {
      const repo = repository(['    - run: npm run build:mac', '      shell: bash'])
      const problems = workflowSigningProblems(
        workflow([...usesPack, '      - run: node tools/package-unsigned.mjs --check']),
        repo,
      )
      expect(problems).toEqual([
        'build packages before running node tools/package-unsigned.mjs --check',
      ])
    })

    it('accepts an action whose own steps run the check before packaging', () => {
      const repo = repository([
        '    - run: node tools/package-unsigned.mjs --check',
        '      shell: bash',
        '    - run: npm run build:mac',
        '      shell: bash',
      ])
      expect(workflowSigningProblems(workflow(usesPack), repo)).toEqual([])
    })

    it('names a step whose local action has no action file', () => {
      const repo = repository([])
      const problems = workflowSigningProblems(
        workflow(['      - name: Sign', '        uses: ./.github/actions/sign']),
        repo,
      )
      expect(problems).toEqual([
        'build step "Sign" uses ./.github/actions/sign, which holds no action file',
      ])
    })
  })

  const workflowFiles = readdirSync(join(ROOT, '.github', 'workflows')).filter((file) =>
    /\.ya?ml$/.test(file),
  )

  it.each(workflowFiles)('holds the repository %s to the check before packaging', (file) => {
    const workflow = readFileSync(join(ROOT, '.github', 'workflows', file), 'utf8')
    expect(workflowSigningProblems(workflow)).toEqual([])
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

describe('isAdHocSignature', () => {
  it('reads an ad-hoc signature', () => {
    const output = 'Identifier=com.example\nSignature=adhoc\nTeamIdentifier=not set\n'
    expect(isAdHocSignature(output)).toBe(true)
  })

  it.each([
    [
      'a certificate signature',
      'Identifier=com.example\nSignature size=9000\nAuthority=Apple Root CA\n',
    ],
    ['an unsigned file', 'Example.app: code object is not signed at all\n'],
  ])('refuses %s', (_label, output) => {
    expect(isAdHocSignature(output)).toBe(false)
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
  it('names the Electron version the lockfile pins', () => {
    const lock: { packages: Record<string, { version: string }> } = JSON.parse(
      readFileSync(join(ROOT, 'package-lock.json'), 'utf8'),
    )
    expect(lock.packages['node_modules/electron'].version).toBe(VENDOR_SIGNED_ELECTRON)
  })
})
