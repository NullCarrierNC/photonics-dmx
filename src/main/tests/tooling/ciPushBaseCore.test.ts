import { describe, expect, it, jest } from '@jest/globals'

/* eslint-disable @typescript-eslint/no-require-imports */
const { pushBase } = require('../../../../tools/ciPushBaseCore.cjs')
/* eslint-enable @typescript-eslint/no-require-imports */

const ZERO = '0'.repeat(40)
const GREEN = 'a'.repeat(40)
const TARGET = 'b'.repeat(40)

type Gh = (args: string[]) => string

function find(event: { prBase?: string; refType: string; branch: string }, printed: string) {
  const gh = jest.fn<Gh>(() => printed)
  const sha: string = pushBase({ repository: 'owner/photonics', gh, ...event })
  return { sha, gh }
}

describe('pushBase', () => {
  it('is the target of a pull request', () => {
    const { sha, gh } = find({ prBase: TARGET, refType: 'branch', branch: 'feature' }, '')

    expect(sha).toBe(TARGET)
    expect(gh).not.toHaveBeenCalled()
  })

  it('is the commit of the newest successful ci.yml push run on a pushed branch', () => {
    const { sha, gh } = find({ prBase: '', refType: 'branch', branch: 'development' }, `${GREEN}\n`)

    expect(sha).toBe(GREEN)
    expect(gh.mock.calls).toEqual([
      [
        [
          'api',
          '-X',
          'GET',
          'repos/owner/photonics/actions/workflows/ci.yml/runs',
          '-f',
          'branch=development',
          '-f',
          'event=push',
          '-f',
          'status=success',
          '-f',
          'per_page=1',
          '--jq',
          '.workflow_runs[0].head_sha // empty',
        ],
      ],
    ])
  })

  it('is the all-zero id for a branch CI has not passed on', () => {
    expect(find({ refType: 'branch', branch: 'feature' }, '\n').sha).toBe(ZERO)
  })

  it('is the all-zero id for a tag', () => {
    const { sha, gh } = find({ prBase: '', refType: 'tag', branch: 'v1.0.0' }, `${GREEN}\n`)

    expect(sha).toBe(ZERO)
    expect(gh).not.toHaveBeenCalled()
  })

  it('fails when gh prints something other than a commit id', () => {
    expect(() => find({ refType: 'branch', branch: 'feature' }, 'Not Found\n')).toThrow('Not Found')
  })

  it('fails when gh fails', () => {
    const gh = jest.fn<Gh>(() => {
      throw new Error('HTTP 403')
    })

    expect(() =>
      pushBase({ refType: 'branch', branch: 'feature', repository: 'owner/photonics', gh }),
    ).toThrow('HTTP 403')
  })
})
