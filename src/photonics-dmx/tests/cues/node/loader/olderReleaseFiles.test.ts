import * as fs from 'fs'
import * as path from 'path'
import { describe, expect, it } from '@jest/globals'
import { isPlainObject } from '../../../../../shared/plainObject'
import { isOlderReleaseFile } from '../../../../cues/node/loader/olderReleaseFiles'
import type { NodeFileKind } from '../../../../cues/node/loader/shippedNodeFiles'

const HISTORICAL = path.join(__dirname, '../../../historical')
const NODE_DATA = path.resolve(__dirname, '../../../../../../resources/defaults/node-data')

type LibraryCase = [label: string, kind: NodeFileKind, file: Record<string, unknown>]

interface CorpusSet {
  id: string
  files: { file: string; to: string; bundled?: boolean }[]
}

function readLibrary(filePath: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf-8'))
  if (!isPlainObject(parsed)) throw new Error(`${filePath} is not a JSON object`)
  return parsed
}

/** The kind of a `node-data/<kind>/<mode>/<name>` path. */
function kindOf(to: string): NodeFileKind {
  const kind = to.split('/')[1]
  if (kind !== 'cues' && kind !== 'effects') throw new Error(`${to} is not a library path`)
  return kind
}

/** The libraries v0.7.0-alpha.7 shipped, as the historical corpus keeps them. */
function alpha7Libraries(): LibraryCase[] {
  const manifest: { sets: CorpusSet[] } = JSON.parse(
    fs.readFileSync(path.join(HISTORICAL, 'manifest.json'), 'utf-8'),
  )
  const release = manifest.sets.find((set) => set.id === 'v0.7.0-alpha.7')
  if (!release) throw new Error('the historical corpus has no v0.7.0-alpha.7 set')
  return release.files
    .filter((entry) => entry.bundled === true)
    .map((entry) => [entry.to, kindOf(entry.to), readLibrary(path.join(HISTORICAL, entry.file))])
}

/** The libraries this build ships. */
function shippedLibraries(): LibraryCase[] {
  return (['cues', 'effects'] as const).flatMap((kind) =>
    fs
      .readdirSync(path.join(NODE_DATA, kind), { withFileTypes: true })
      .filter((mode) => mode.isDirectory())
      .flatMap((mode) =>
        fs
          .readdirSync(path.join(NODE_DATA, kind, mode.name))
          .filter((name) => name.endsWith('.json'))
          .map((name): LibraryCase => {
            const file = readLibrary(path.join(NODE_DATA, kind, mode.name, name))
            return [`${kind}/${mode.name}/${name}`, kind, file]
          }),
      ),
  )
}

const cueVersionOf = (file: Record<string, unknown>): number =>
  typeof file.cueVersion === 'number' ? file.cueVersion : 0

describe('isOlderReleaseFile', () => {
  it.each([
    ['with no shipped marker', {}],
    ['marked as not shipped', { bundled: false }],
  ])('reads a format 1 file %s as older', (_label, marker) => {
    const file = { version: 1, mode: 'yarg', group: { id: 'my-yarg' }, cues: [], ...marker }

    expect(isOlderReleaseFile('cues', file)).toBe(true)
  })

  it('reads a format 2 file as current', () => {
    expect(isOlderReleaseFile('cues', { version: 2, group: { id: 'my-yarg' }, cues: [] })).toBe(
      false,
    )
  })

  it('reads a marked format 1 file under a group id v0.7.0-alpha.7 did not ship as current', () => {
    const file = { version: 1, bundled: true, mode: 'yarg', group: { id: 'my-yarg' }, cues: [] }

    expect(isOlderReleaseFile('cues', file)).toBe(false)
  })

  it('reads a v0.7.0-alpha.7 library marked into another folder as current', () => {
    const [, , file] = alpha7Libraries().find(([label]) => label.endsWith('/yarg-stagekit.json'))!

    expect(isOlderReleaseFile('effects', file)).toBe(false)
    expect(isOlderReleaseFile('cues', { ...file, mode: 'rb3' })).toBe(false)
  })

  it.each(alpha7Libraries())(
    'reads %s as v0.7.0-alpha.7 shipped it as older',
    (_label, kind, file) => {
      expect(isOlderReleaseFile(kind, file)).toBe(true)
    },
  )

  it.each(alpha7Libraries())(
    'reads %s one cueVersion above v0.7.0-alpha.7 as current',
    (_label, kind, file) => {
      expect(isOlderReleaseFile(kind, { ...file, cueVersion: cueVersionOf(file) + 1 })).toBe(false)
    },
  )

  it.each(shippedLibraries())('reads the shipped %s as current', (_label, kind, file) => {
    expect(isOlderReleaseFile(kind, file)).toBe(false)
  })
})
