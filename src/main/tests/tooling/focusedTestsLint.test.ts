import { describe, expect, it } from '@jest/globals'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

const REPO = join(__dirname, '../../../..')

type Message = { line: number; ruleId: string | null }

/** Lints `lines` as a test file under the repository's own ESLint config. */
function lintTestFile(lines: string[]): Message[] {
  const result = spawnSync(
    process.execPath,
    [
      join(REPO, 'node_modules/eslint/bin/eslint.js'),
      '--format',
      'json',
      '--stdin',
      '--stdin-filename',
      join(REPO, 'tools/focus.test.ts'),
    ],
    { cwd: REPO, input: lines.join('\n') + '\n', encoding: 'utf8' },
  )
  const reports: Array<{ messages: Message[] }> = JSON.parse(result.stdout)
  return reports[0].messages
}

const refusedLines = (messages: Message[]): number[] =>
  messages.filter((message) => message.ruleId === 'no-restricted-syntax').map(({ line }) => line)

describe('lint on focused and skipped tests', () => {
  it('refuses .only, .skip, xit, xdescribe, xtest, fit and fdescribe', () => {
    const messages = lintTestFile([
      "it.only('a', () => {})",
      "describe.only('b', () => {})",
      "test.only.each([1])('c %s', () => {})",
      "it.skip('d', () => {})",
      "describe.skip('e', () => {})",
      "test.skip.each([1])('f %s', () => {})",
      "xit('g', () => {})",
      "xdescribe('h', () => {})",
      "xtest('i', () => {})",
      "fit('j', () => {})",
      "fdescribe('k', () => {})",
    ])

    expect(refusedLines(messages)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11])
  }, 60_000)

  it('refuses an aliased or conditional skip and a concurrent focus', () => {
    const messages = lintTestFile([
      'const later = it.skip',
      "later('a', () => {})",
      'const skipInCi = process.env.CI ? it.skip : it',
      "skipInCi('b', () => {})",
      'const block = describe.skip',
      "block('c', () => {})",
      "it.concurrent.only('d', async () => {})",
      "test.concurrent.skip('e', async () => {})",
      "const focused = process.platform === 'win32' ? it.only : it",
    ])

    expect(refusedLines(messages)).toEqual([1, 3, 5, 7, 8, 9])
  }, 60_000)

  it('refuses a destructured, computed, renamed or reached-through skip or focus', () => {
    const messages = lintTestFile([
      "import { it as spec, describe } from '@jest/globals'",
      'const { skip } = it',
      "skip('a', () => {})",
      'const { only: focus } = describe',
      "focus('b', () => {})",
      "it['skip']('c', () => {})",
      "test.concurrent['only']('d', async () => {})",
      'const block = describe',
      "block.skip('e', () => {})",
      "globalThis.it.skip('f', () => {})",
      "spec('g', () => {})",
    ])

    expect(refusedLines(messages)).toEqual([1, 2, 4, 6, 7, 8, 10])
  }, 60_000)

  it('accepts plain tests and a skip chosen by platform', () => {
    const messages = lintTestFile([
      "const itUnlessWin32 = process.platform === 'win32' ? it.skip : it",
      "itUnlessWin32('a', () => {})",
      "const itAsUser = process.platform === 'win32' || process.getuid?.() === 0 ? it.skip : it",
      "itAsUser('b', () => {})",
      "const describeOnWin32 = process.platform !== 'win32' ? describe.skip : describe",
      "const itOnWin32 = process.platform === 'win32' ? it : it['skip']",
      'const { each } = it',
      "describe('c', () => {",
      "  it.each([1])('d %s', () => {})",
      "  test('e', () => {})",
      '})',
    ])

    expect(refusedLines(messages)).toEqual([])
  }, 60_000)
})
