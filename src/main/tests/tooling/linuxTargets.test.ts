import { describe, expect, it } from '@jest/globals'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// eslint-disable-next-line @typescript-eslint/no-require-imports -- js-yaml ships no types
const yaml = require('js-yaml') as { load: (text: string) => unknown }

/** The target names in a `linux.target` entry, written as a name, a list, or `{ target }` items. */
function targetNames(target: unknown): string[] {
  const items = Array.isArray(target) ? target : [target]
  return items.flatMap((item): string[] => {
    if (typeof item === 'string') return [item]
    if (item && typeof item === 'object' && 'target' in item && typeof item.target === 'string') {
      return [item.target]
    }
    return []
  })
}

function linuxTargets(config: unknown): string[] {
  if (!config || typeof config !== 'object' || !('linux' in config)) return []
  const { linux } = config
  if (!linux || typeof linux !== 'object' || !('target' in linux)) return []
  return targetNames(linux.target)
}

describe('the repository electron-builder.yml', () => {
  const config = yaml.load(
    readFileSync(join(__dirname, '..', '..', '..', '..', 'electron-builder.yml'), 'utf8'),
  )

  it('packages Linux as AppImage and deb, with no snap', () => {
    const targets = linuxTargets(config).map((name) => name.toLowerCase())

    expect(targets).toEqual(expect.arrayContaining(['appimage', 'deb']))
    expect(targets).not.toContain('snap')
  })

  it('reads a target written as a name, a list or target objects', () => {
    expect(linuxTargets({ linux: { target: 'snap' } })).toEqual(['snap'])
    expect(linuxTargets({ linux: { target: ['deb', { target: 'snap', arch: ['x64'] }] } })).toEqual(
      ['deb', 'snap'],
    )
  })
})
