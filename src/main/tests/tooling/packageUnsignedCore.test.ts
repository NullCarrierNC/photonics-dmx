import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/* eslint-disable @typescript-eslint/no-require-imports */
const {
  packageUnsigned,
  signingEnvSet,
  SIGNING_ENV,
  SIGNING_OFF_ARGS,
} = require('../../../../tools/packageUnsignedCore.cjs')
/* eslint-enable @typescript-eslint/no-require-imports */

const ROOT = join(__dirname, '..', '..', '..', '..')
const CONFIG = readFileSync(join(ROOT, 'electron-builder.yml'), 'utf8')
const PACKAGE = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))

type Run = (command: string, args: string[], env: NodeJS.ProcessEnv) => number

function wrapper(
  args: string[],
  env: NodeJS.ProcessEnv = {},
  statuses: number[] = [0, 0],
  configText = CONFIG,
  packageJson = PACKAGE,
) {
  const lines: string[] = []
  const run = jest.fn<Run>(() => statuses.shift() ?? 0)
  const status: number = packageUnsigned({
    args,
    env,
    configText,
    packageJson,
    node: 'node',
    builderCli: 'electron-builder/cli.js',
    packageCheck: 'tools/packaged-files-check.mjs',
    run,
    error: (line: string) => lines.push(line),
  })
  return { status, run, output: lines.join('\n') }
}

describe('packageUnsigned', () => {
  it('refuses to start with CSC_LINK set, naming the variable and never its value', () => {
    const { status, run, output } = wrapper(['--mac'], { CSC_LINK: '/secret/identity.p12' })

    expect(status).toBe(1)
    expect(run).not.toHaveBeenCalled()
    expect(output).toContain('CSC_LINK')
    expect(output).not.toContain('/secret/identity.p12')
  })

  it.each(SIGNING_ENV as string[])('refuses to start with %s set', (name) => {
    const { status, run } = wrapper(['--win'], { [name]: 'x' })

    expect(status).toBe(1)
    expect(run).not.toHaveBeenCalled()
  })

  it('refuses a variable set to an empty value', () => {
    expect(wrapper(['--dir'], { WIN_CSC_LINK: '' }).run).not.toHaveBeenCalled()
  })

  it('refuses a config that could sign', () => {
    const { status, run, output } = wrapper(
      ['--dir'],
      {},
      [0, 0],
      CONFIG.replace('  identity: null\n', ''),
    )

    expect(status).toBe(1)
    expect(run).not.toHaveBeenCalled()
    expect(output).toContain('mac.identity')
  })

  it('refuses a package.json build key, which electron-builder reads in place of the file', () => {
    const { status, run, output } = wrapper(['--dir'], {}, [0, 0], CONFIG, {
      ...PACKAGE,
      build: { afterSign: 'scripts/sign.js' },
    })

    expect(status).toBe(1)
    expect(run).not.toHaveBeenCalled()
    expect(output).toContain('package.json has a build key')
  })

  it.each([
    '-c.mac.identity=Someone',
    '--config.win.signExecutable=true',
    '--config',
    '-c',
    '--c.afterSign=./x.js',
    '--c afterSign=./x.js',
    'mas',
    'mas-dev:arm64',
    '--mac=mas',
    '--mac=mas-dev',
    'pkg',
    '--projectDir=../other',
    '--projectDir ../other',
    '--project-dir=../other',
    '--publish always',
    '--publish',
  ])('refuses %s', (args) => {
    const { status, run } = wrapper(['--mac', ...args.split(' ')])

    expect(status).toBe(1)
    expect(run).not.toHaveBeenCalled()
  })

  it('takes the arguments each packaging script passes', () => {
    const { scripts }: { scripts: Record<string, string> } = JSON.parse(
      readFileSync(join(ROOT, 'package.json'), 'utf8'),
    )
    const passed = Object.values(scripts).flatMap((script) =>
      [...script.matchAll(/package-unsigned\.mjs((?: [^&|;]+)?)/g)].map((m) => m[1].trim()),
    )

    expect(passed.length).toBeGreaterThan(0)
    for (const args of passed) {
      expect(wrapper(args.split(' ')).status).toBe(0)
    }
  })

  it('runs electron-builder with discovery off and signing overridden off', () => {
    const { run } = wrapper(['--mac', '--publish', 'never'], { PATH: '/usr/bin' })

    expect(run.mock.calls[0]).toEqual([
      'node',
      ['electron-builder/cli.js', '--mac', '--publish', 'never', ...SIGNING_OFF_ARGS],
      { PATH: '/usr/bin', CSC_IDENTITY_AUTO_DISCOVERY: 'false' },
    ])
  })

  it('overrides a discovery setting the environment turns on', () => {
    const { run } = wrapper(['--dir'], { CSC_IDENTITY_AUTO_DISCOVERY: 'true' })

    expect(run.mock.calls[0][2]).toEqual({ CSC_IDENTITY_AUTO_DISCOVERY: 'false' })
  })

  it('runs the package check on what it built', () => {
    const { status, run } = wrapper(['--dir'])

    expect(status).toBe(0)
    expect(run.mock.calls[1]).toEqual(['node', ['tools/packaged-files-check.mjs'], {}])
  })

  it('fails when the package check fails', () => {
    expect(wrapper(['--dir'], {}, [0, 1]).status).toBe(1)
  })

  it('runs the package check after a failed build and keeps its status', () => {
    const { status, run } = wrapper(['--dir'], {}, [7, 0])

    expect(run).toHaveBeenCalledTimes(2)
    expect(status).toBe(7)
  })

  it('packages nothing under --check', () => {
    const { status, run } = wrapper(['--check'])

    expect(status).toBe(0)
    expect(run).not.toHaveBeenCalled()
  })

  it('refuses under --check with a credential set', () => {
    expect(wrapper(['--check'], { APPLE_ID: 'x' }).status).toBe(1)
  })
})

describe('signingEnvSet', () => {
  it('names the signing variables set, in list order', () => {
    expect(signingEnvSet({ WIN_CSC_LINK: 'a', HOME: 'b', CSC_LINK: 'c' })).toEqual([
      'CSC_LINK',
      'WIN_CSC_LINK',
    ])
  })
})

/**
 * Resolves `args` against the project in `dir` as electron-builder's CLI does, through its own
 * parser, config loader and schema validation, and answers with the config it would build with.
 * It runs in a child process, since electron-builder loads modules Jest cannot, and prints the
 * config on its last line, after electron-builder's own log.
 */
function resolvedBuilderConfig(
  dir: string,
  args: string[],
): Record<string, Record<string, unknown>> {
  const script = `
    const builder = require('electron-builder/out/builder.js')
    const { getConfig, validateConfiguration } = require('app-builder-lib/out/util/config/config.js')
    const { DebugLogger } = require('builder-util')
    const [dir, ...args] = process.argv.slice(1)
    ;(async () => {
      const parsed = builder.configureBuildCommand(builder.createYargs()).parse(args)
      const config = await getConfig(dir, null, builder.normalizeOptions(parsed).config)
      await validateConfiguration(config, new DebugLogger(false))
      process.stdout.write('\\n' + JSON.stringify(config))
    })()
  `
  const output = execFileSync(process.execPath, ['-e', script, dir, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  return JSON.parse(output.split('\n').at(-1) ?? '')
}

describe('the arguments the wrapper passes, as electron-builder resolves them', () => {
  let project: string | null = null

  afterEach(() => {
    if (project !== null) rmSync(project, { recursive: true, force: true })
    project = null
  })

  it('turn signing off over a config that signs', () => {
    project = mkdtempSync(join(tmpdir(), 'signing-off-'))
    writeFileSync(
      join(project, 'package.json'),
      JSON.stringify({ name: 'example', version: '1.0.0' }),
    )
    writeFileSync(
      join(project, 'electron-builder.yml'),
      'mac:\n  identity: Example Person (ABCDE12345)\nwin:\n  signExecutable: true\n',
    )
    const { run } = wrapper(['--win', '--dir'])
    const builderArgs = run.mock.calls[0][1].slice(1)

    const config = resolvedBuilderConfig(project, builderArgs)

    expect(config.mac.identity).toBeNull()
    expect(config.win.signExecutable).toBe(false)
  })
})
