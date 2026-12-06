import { afterEach, describe, expect, it } from '@jest/globals'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

/* eslint-disable @typescript-eslint/no-require-imports */
const {
  loadTimeRequires,
  packageName,
  bundleRequires,
  devOnlyProblems,
  builtBundleProblems,
} = require('../../../../tools/bundleDevDepsCore.cjs')
/* eslint-enable @typescript-eslint/no-require-imports */

const LOCK = {
  packages: {
    '': { name: 'photonics-dmx' },
    'node_modules/electron': { dev: true },
    'node_modules/dmx-ts': {},
    'node_modules/@scope/prod': {},
    'node_modules/devpkg': { dev: true },
    'node_modules/lazy-dev': { dev: true },
  },
}

describe('loadTimeRequires', () => {
  it('lists the requires a bundle runs as it loads', () => {
    const source = '"use strict";const a=require("fs"),b=require(\'dmx-ts\');require("./chunk.js");'
    expect(loadTimeRequires(source)).toEqual(['fs', 'dmx-ts', './chunk.js'])
  })

  it('leaves out a require inside a function that has not run', () => {
    const source = [
      'function a(){return require("x")}',
      'const b=()=>require("y")',
      'class C{m(){require("z")}}',
      'const d={get e(){return require("w")}}',
    ].join(';')
    expect(loadTimeRequires(source)).toEqual([])
  })

  it('counts a require inside a function called where it is defined', () => {
    expect(loadTimeRequires('(function(){require("x")})();(()=>require("y"))()')).toEqual([
      'x',
      'y',
    ])
  })

  it('counts a require inside a block or a condition', () => {
    expect(loadTimeRequires('if(a){const b=require("x")}else{c=d?require("y"):0}')).toEqual([
      'x',
      'y',
    ])
  })

  it('leaves out a require with a computed name', () => {
    expect(loadTimeRequires('require(name);require(`x${y}`)')).toEqual([])
  })
})

describe('packageName', () => {
  it.each([
    ['dmx-ts', 'dmx-ts'],
    ['ajv/dist/2020', 'ajv'],
    ['@electron-toolkit/utils', '@electron-toolkit/utils'],
    ['@scope/prod/sub/path', '@scope/prod'],
    ['fs', null],
    ['fs/promises', null],
    ['node:events', null],
    ['./chunks/a.js', null],
    ['../b.js', null],
    ['/abs/c.js', null],
  ])('reads %s as %s', (specifier, name) => {
    expect(packageName(specifier)).toBe(name)
  })
})

describe('bundleRequires', () => {
  it('follows a relative require the entry runs at load', () => {
    const [entry, a, b] = ['index.js', 'chunks/a.js', 'chunks/b.js'].map((file) =>
      resolve('/b/main', file),
    )
    const files: Record<string, string> = {
      [entry]: 'require("dmx-ts");require("./chunks/a.js")',
      [a]: 'require("devpkg");require("./b")',
      [b]: 'require("./a.js")',
    }
    expect(bundleRequires(entry, (file: string) => files[file])).toEqual([
      { file: entry, specifier: 'dmx-ts' },
      { file: a, specifier: 'devpkg' },
    ])
  })
})

describe('devOnlyProblems', () => {
  it('names a package the lockfile marks dev-only, with the file that requires it', () => {
    const requires = [
      { file: 'out/main/index.js', specifier: 'dmx-ts' },
      { file: 'out/main/index.js', specifier: '@scope/prod/sub' },
      { file: 'out/main/chunks/a.js', specifier: 'devpkg' },
    ]
    expect(devOnlyProblems(requires, LOCK)).toEqual([
      'out/main/chunks/a.js requires devpkg as it loads, and package-lock.json marks it dev-only',
    ])
  })

  it('names a package the lockfile does not hold', () => {
    expect(devOnlyProblems([{ file: 'out/main/index.js', specifier: 'gone' }], LOCK)).toEqual([
      'out/main/index.js requires gone as it loads, and package-lock.json does not hold it',
    ])
  })

  it('accepts electron, which the runtime provides, and Node built-ins', () => {
    const requires = ['electron', 'fs', 'node:events', 'worker_threads'].map((specifier) => ({
      file: 'out/main/index.js',
      specifier,
    }))
    expect(devOnlyProblems(requires, LOCK)).toEqual([])
  })

  it('fails a fixture bundle that requires a dev-only package at load', () => {
    const files: Record<string, string> = {
      '/b/index.js':
        'const a=require("dmx-ts"),b=require("devpkg");function f(){require("lazy-dev")}',
    }
    expect(
      devOnlyProblems(
        bundleRequires('/b/index.js', (file: string) => files[file]),
        LOCK,
      ),
    ).toEqual(['/b/index.js requires devpkg as it loads, and package-lock.json marks it dev-only'])
  })
})

describe('builtBundleProblems', () => {
  let project = ''

  afterEach(() => {
    if (project) rmSync(project, { recursive: true, force: true })
    project = ''
  })

  function build(main: string): string {
    project = mkdtempSync(join(tmpdir(), 'bundle-dev-deps-'))
    mkdirSync(join(project, 'out', 'main', 'chunks'), { recursive: true })
    mkdirSync(join(project, 'out', 'preload'), { recursive: true })
    writeFileSync(join(project, 'out', 'main', 'index.js'), main)
    writeFileSync(join(project, 'out', 'main', 'chunks', 'a.js'), 'require("devpkg")')
    writeFileSync(join(project, 'out', 'preload', 'index.js'), 'require("electron")')
    writeFileSync(join(project, 'package-lock.json'), JSON.stringify(LOCK))
    return project
  }

  it('fails a built bundle whose chunk requires a dev-only package at load', () => {
    expect(builtBundleProblems(build('require("dmx-ts");require("./chunks/a.js")'))).toEqual({
      missing: [],
      problems: [
        'out/main/chunks/a.js requires devpkg as it loads, and package-lock.json marks it dev-only',
      ],
      packages: ['dmx-ts', 'devpkg', 'electron'],
    })
  })

  it('fails a worker entry that requires a dev-only package at load', () => {
    const root = build('require("dmx-ts")')
    mkdirSync(join(root, 'out', 'main', 'workers'))
    writeFileSync(
      join(root, 'out', 'main', 'workers', 'hangWatchdog.js'),
      'require("worker_threads");require("devpkg")',
    )

    expect(builtBundleProblems(root).problems).toEqual([
      'out/main/workers/hangWatchdog.js requires devpkg as it loads, and package-lock.json marks it dev-only',
    ])
  })

  it('fails a second preload entry that requires a dev-only package at load', () => {
    const root = build('require("dmx-ts")')
    writeFileSync(join(root, 'out', 'preload', 'other.js'), 'require("devpkg")')

    expect(builtBundleProblems(root).problems).toEqual([
      'out/preload/other.js requires devpkg as it loads, and package-lock.json marks it dev-only',
    ])
  })

  it('names a chunk two entries load once', () => {
    const root = build('require("./chunks/a.js")')
    mkdirSync(join(root, 'out', 'main', 'workers'))
    writeFileSync(join(root, 'out', 'main', 'workers', 'w.js'), 'require("../chunks/a.js")')

    expect(builtBundleProblems(root).problems).toEqual([
      'out/main/chunks/a.js requires devpkg as it loads, and package-lock.json marks it dev-only',
    ])
  })

  it('passes a built bundle that loads its chunk only when called', () => {
    const { problems } = builtBundleProblems(build('function f(){require("./chunks/a.js")}'))
    expect(problems).toEqual([])
  })

  it('names an entry that has not been built', () => {
    project = mkdtempSync(join(tmpdir(), 'bundle-dev-deps-'))
    expect(builtBundleProblems(project).missing).toEqual([
      'out/main/index.js',
      'out/preload/index.js',
    ])
  })
})
