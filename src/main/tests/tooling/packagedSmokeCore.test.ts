import { describe, expect, it, jest } from '@jest/globals'
import { join } from 'node:path'
import { PACKAGED_SMOKE_ENV } from '../../packagedSmoke'

jest.mock('electron', () => ({
  app: { isPackaged: true, getPath: () => '' },
  protocol: { registerSchemesAsPrivileged: () => {}, handle: () => {} },
}))

/* eslint-disable @typescript-eslint/no-require-imports */
const core = require('../../../../tools/packagedSmokeCore.cjs')
/* eslint-enable @typescript-eslint/no-require-imports */

const DIST = [
  'mac-arm64',
  'win-unpacked',
  'linux-unpacked',
  'photonics-dmx-0.8.0.dmg',
  'photonics-dmx-0.8.0-setup.exe',
  'builder-debug.yml',
]

describe('buildDirsFor', () => {
  it.each([
    ['darwin', ['mac-arm64']],
    ['win32', ['win-unpacked']],
    ['linux', ['linux-unpacked']],
    ['freebsd', []],
  ])('starts only the %s builds in dist/', (platform, expected) => {
    expect(core.buildDirsFor(platform, DIST)).toEqual(expected)
  })

  it('takes every architecture a platform built', () => {
    expect(core.buildDirsFor('win32', ['win-unpacked', 'win-arm64-unpacked'])).toEqual([
      'win-arm64-unpacked',
      'win-unpacked',
    ])
  })
})

describe('executableIn', () => {
  it('finds the macOS executable inside the app bundle', () => {
    expect(core.executableIn('darwin', 'dist/mac-arm64', ['Photonics.app'], 'photonics-dmx')).toBe(
      join('dist/mac-arm64', 'Photonics.app', 'Contents', 'MacOS', 'Photonics'),
    )
  })

  it('finds the Windows executable beside the Electron files', () => {
    const entries = ['Photonics.exe', 'ffmpeg.dll', 'resources', 'LICENSE.electron.txt']
    expect(core.executableIn('win32', 'dist/win-unpacked', entries, 'photonics-dmx')).toBe(
      join('dist/win-unpacked', 'Photonics.exe'),
    )
  })

  it('finds the Linux executable by the package name', () => {
    const entries = ['photonics-dmx', 'chrome-sandbox', 'resources', 'libffmpeg.so']
    expect(core.executableIn('linux', 'dist/linux-unpacked', entries, 'photonics-dmx')).toBe(
      join('dist/linux-unpacked', 'photonics-dmx'),
    )
  })

  it.each([
    ['darwin', []],
    ['darwin', ['Photonics.app', 'Other.app']],
    ['win32', ['Photonics.exe', 'Other.exe']],
    ['linux', ['chrome-sandbox']],
  ])('finds nothing in a %s build holding %j', (platform, entries) => {
    expect(core.executableIn(platform, 'dist/build', entries, 'photonics-dmx')).toBeNull()
  })
})

describe('launchCommand', () => {
  it('starts macOS and Windows builds as they are', () => {
    expect(core.launchCommand('darwin', '/app/Photonics', {})).toEqual({
      command: '/app/Photonics',
      args: [],
    })
    expect(core.launchCommand('win32', 'C:\\app\\Photonics.exe', {})).toEqual({
      command: 'C:\\app\\Photonics.exe',
      args: [],
    })
  })

  it('starts a Linux build under xvfb-run without a display, with the sandbox off', () => {
    expect(core.launchCommand('linux', '/app/photonics-dmx', {})).toEqual({
      command: 'xvfb-run',
      args: ['-a', '/app/photonics-dmx', '--no-sandbox'],
    })
    expect(core.launchCommand('linux', '/app/photonics-dmx', { DISPLAY: ':0' })).toEqual({
      command: '/app/photonics-dmx',
      args: ['--no-sandbox'],
    })
  })
})

describe('smokeProblems', () => {
  const passed = JSON.stringify({ passed: true, detail: 'rendered and answered' })

  it('passes a run that wrote a passing result and exited 0', () => {
    expect(core.smokeProblems({ exitCode: 0, timedOut: false, resultText: passed })).toEqual([])
  })

  it.each([
    [
      'a failing result',
      { exitCode: 1, timedOut: false, resultText: '{"passed":false,"detail":"no answer"}' },
      ['the check failed: no answer', 'the app exited with 1'],
    ],
    [
      'an exit before any result',
      { exitCode: 0, timedOut: false, resultText: null },
      ['the app wrote no result'],
    ],
    [
      'a passing result from a crashed app',
      { exitCode: null, timedOut: false, resultText: passed },
      ['the app exited with a signal'],
    ],
    [
      'a result that is not JSON',
      { exitCode: 0, timedOut: false, resultText: '{' },
      ['the app wrote a result that is not JSON: {'],
    ],
    [
      'a run that ran out of time',
      { exitCode: null, timedOut: true, resultText: null },
      ['the app was still running when the smoke run ran out of time'],
    ],
  ])('fails %s', (_case, run, expected) => {
    expect(core.smokeProblems(run)).toEqual(expected)
  })

  it('names the variable the app reads', () => {
    expect(core.PACKAGED_SMOKE_ENV).toBe(PACKAGED_SMOKE_ENV)
  })
})
