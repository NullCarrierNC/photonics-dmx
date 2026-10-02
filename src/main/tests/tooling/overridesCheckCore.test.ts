import { describe, expect, it } from '@jest/globals'

/* eslint-disable @typescript-eslint/no-require-imports */
const {
  parseRange,
  isWithin,
  resolveSpec,
  unneededOverrides,
  forcedOutside,
  overrideReasonProblems,
} = require('../../../../tools/overridesCheckCore.cjs')
/* eslint-enable @typescript-eslint/no-require-imports */

describe('parseRange', () => {
  it.each([
    ['4.3.2', { low: [4, 3, 2], high: [4, 3, 3] }],
    ['^4.3.0', { low: [4, 3, 0], high: [5, 0, 0] }],
    ['^0.8.3', { low: [0, 8, 3], high: [0, 9, 0] }],
    ['^0.0.4', { low: [0, 0, 4], high: [0, 0, 5] }],
    ['~0.8.2', { low: [0, 8, 2], high: [0, 9, 0] }],
    ['>= 4.21.0', { low: [4, 21, 0], high: null }],
    ['*', { low: [0, 0, 0], high: null }],
  ])('reads %s as an interval', (range, interval) => {
    expect(parseRange(range)).toEqual(interval)
  })

  it.each(['1.x', '^1.0.0 || ^2.0.0', 'npm:other@1.0.0', '1.0.0-beta.1'])(
    'does not read %s',
    (range) => {
      expect(parseRange(range)).toBeNull()
    },
  )
})

describe('isWithin', () => {
  it.each([
    ['4.3.2', '^4.3.0', true],
    ['^4.3.2', '^4.3.0', true],
    ['^4.3.0', '4.3.2', false],
    ['~0.8.2', '^0.8.3', false],
    ['^0.7.8', '^0.8.0', false],
    ['30.0.0', '^30.2.0', false],
    ['>= 4.21.0', '^4.28.9', false],
    ['^4.30.0', '>= 4.21.0', true],
    ['1.x', '*', false],
  ])('%s inside %s is %s', (inner, outer, within) => {
    expect(isWithin(inner, outer)).toBe(within)
  })
})

describe('resolveSpec', () => {
  it('reads a $ reference from the root dev dependencies', () => {
    expect(resolveSpec('$jest', { devDependencies: { jest: '^30.2.0' } })).toBe('^30.2.0')
  })
})

describe('unneededOverrides', () => {
  const lockWith = (ranges: string[]) => ({
    packages: Object.fromEntries(
      ranges.map((range, i) => [`node_modules/dep-${i}`, { dependencies: { target: range } }]),
    ),
  })

  it('keeps an override some dependent asks for a wider range than', () => {
    expect(unneededOverrides({ overrides: { target: '^1.2.0' } }, lockWith(['^1.0.0']))).toEqual([])
  })

  it('names an override every dependent already asks inside', () => {
    expect(
      unneededOverrides({ overrides: { target: '^1.2.0' } }, lockWith(['^1.3.0', '1.2.5'])),
    ).toEqual([expect.stringContaining('target')])
  })

  it('names an override nothing depends on', () => {
    expect(unneededOverrides({ overrides: { target: '^1.2.0' } }, lockWith([]))).toEqual([
      expect.stringContaining('nothing'),
    ])
  })

  it('keeps an override when a dependent range is a form it does not read', () => {
    expect(unneededOverrides({ overrides: { target: '^1.2.0' } }, lockWith(['1.x']))).toEqual([])
  })

  it('names an override the lock resolves inside every dependent range without it', () => {
    const lock = {
      packages: {
        ...lockWith(['^1.0.0', '>= 1.1.0']).packages,
        'node_modules/target': { version: '1.3.0' },
      },
    }
    expect(unneededOverrides({ overrides: { target: '^1.2.0' } }, lock)).toEqual([
      expect.stringContaining('target: the lock resolves'),
    ])
  })

  it('keeps an override that holds a dependent outside the range it asks for', () => {
    const lock = {
      packages: {
        ...lockWith(['^1.0.0', '^2.0.0']).packages,
        'node_modules/target': { version: '2.1.0' },
      },
    }
    expect(unneededOverrides({ overrides: { target: '^2.1.0' } }, lock)).toEqual([])
  })

  it('keeps an override when a dependent copy is a version it does not read', () => {
    const lock = {
      packages: {
        ...lockWith(['^1.0.0']).packages,
        'node_modules/target': { version: '1.3.0-beta.1' },
      },
    }
    expect(unneededOverrides({ overrides: { target: '^1.2.0' } }, lock)).toEqual([])
  })

  it('compares a $ reference against the root range it names', () => {
    const manifest = { overrides: { target: '$root' }, devDependencies: { root: '^2.1.0' } }
    expect(unneededOverrides(manifest, lockWith(['2.0.0']))).toEqual([])
    expect(unneededOverrides(manifest, lockWith(['2.2.0']))).toHaveLength(1)
  })
})

describe('forcedOutside', () => {
  const lock = {
    packages: {
      'node_modules/three-stdlib': { version: '2.36.1', dependencies: { fflate: '^0.6.9' } },
      'node_modules/@types/three': { version: '0.180.0', dependencies: { fflate: '~0.8.2' } },
      'node_modules/fflate': { version: '0.8.3' },
    },
  }

  it('names a dependent the override forces outside the range it asks for', () => {
    expect(forcedOutside({ overrides: { fflate: '^0.8.3' } }, lock)).toEqual([
      { name: 'fflate', dependent: 'node_modules/three-stdlib', asked: '^0.6.9', version: '0.8.3' },
    ])
  })

  it('reads the copy nearest the dependent', () => {
    const nested = {
      packages: {
        ...lock.packages,
        'node_modules/three-stdlib/node_modules/fflate': { version: '0.6.11' },
      },
    }
    expect(forcedOutside({ overrides: { fflate: '^0.8.3' } }, nested)).toEqual([])
  })

  it('leaves out a dependent whose range or copy it does not read', () => {
    const unread = {
      packages: {
        'node_modules/a': { version: '1.0.0', dependencies: { fflate: '0.6.x' } },
        'node_modules/b': { version: '1.0.0', optionalDependencies: { fflate: '^0.6.9' } },
      },
    }
    expect(forcedOutside({ overrides: { fflate: '^0.8.3' } }, unread)).toEqual([])
  })
})

describe('overrideReasonProblems', () => {
  const manifest = { overrides: { fflate: '^0.8.3' } }
  const lock = {
    packages: {
      'node_modules/three-stdlib': { version: '2.36.1', dependencies: { fflate: '^0.6.9' } },
      'node_modules/fflate': { version: '0.8.3' },
    },
  }
  const advisory = 'GHSA-px8p-9vwx-vf98'

  it('accepts a reason whose allow-list names each dependent forced outside its range', () => {
    const reasons = {
      fflate: { advisories: [advisory], forcedOutside: { 'node_modules/three-stdlib': '^0.6.9' } },
    }
    expect(overrideReasonProblems(manifest, lock, reasons)).toEqual([])
  })

  it('names a dependent forced outside its range that the allow-list leaves out', () => {
    expect(overrideReasonProblems(manifest, lock, { fflate: { advisories: [advisory] } })).toEqual([
      expect.stringContaining('node_modules/three-stdlib asks ^0.6.9'),
    ])
  })

  it('names an allow-list entry for a range the dependent does not ask for', () => {
    const reasons = {
      fflate: { advisories: [advisory], forcedOutside: { 'node_modules/three-stdlib': '^0.6.8' } },
    }
    expect(overrideReasonProblems(manifest, lock, reasons)).toEqual([
      expect.stringContaining('node_modules/three-stdlib asks ^0.6.9'),
      expect.stringContaining('node_modules/three-stdlib at ^0.6.8'),
    ])
  })

  it('names an override with no reason and a reason with no override', () => {
    const reasons = { esbuild: { incompatibility: 'vite asks for a newer esbuild' } }
    expect(overrideReasonProblems(manifest, lock, reasons)).toEqual([
      expect.stringContaining('fflate has no reason'),
      expect.stringContaining('esbuild'),
    ])
  })

  it.each([
    [{}],
    [{ advisories: [] }],
    [{ advisories: ['CVE-2026-1'] }],
    [{ incompatibility: ' ' }],
  ])('names a reason with no advisory id or incompatibility: %j', (reason) => {
    const reasons = {
      fflate: { ...reason, forcedOutside: { 'node_modules/three-stdlib': '^0.6.9' } },
    }
    expect(overrideReasonProblems(manifest, lock, reasons)).toEqual([
      expect.stringContaining('fflate'),
    ])
  })
})
