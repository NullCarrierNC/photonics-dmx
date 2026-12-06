import * as fs from 'fs'
import * as path from 'path'

jest.mock('electron', () => ({
  app: { isPackaged: false, getAppPath: () => '' },
}))

import { RETIRED_SEEDED_FILES } from '../utils/copyDefaultData'
import type { ShippedNodeFiles } from '../../photonics-dmx/cues/node/loader/shippedNodeFiles'
import { shippedLibraries } from '../../photonics-dmx/tests/helpers/shippedLibraries'

const HISTORICAL = path.join(__dirname, '../../photonics-dmx/tests/historical')

interface CorpusManifest {
  sets: { id: string; files: { to: string; bundled?: boolean }[] }[]
}

/**
 * The libraries a corpus release seeded that this build neither ships nor retires, by their path
 * under the defaults.
 */
function unretiredLibraries(
  manifest: CorpusManifest,
  shipped: ShippedNodeFiles,
  retired: Readonly<Record<string, readonly string[]>>,
): string[] {
  const released = new Set(
    manifest.sets
      .flatMap((set) =>
        set.files.filter((file) => file.bundled && file.to.startsWith('node-data/')),
      )
      .map((file) => file.to),
  )
  return [...released]
    .filter((to) => {
      const folder = path.posix.dirname(to)
      const name = path.posix.basename(to)
      const shippedFolder = path.posix.relative('node-data', folder)
      return !shipped.isShippedName(shippedFolder, name) && !retired[folder]?.includes(name)
    })
    .sort()
}

describe('the retired seeded files', () => {
  it('hold every library a release seeded that this build does not ship', () => {
    const manifest: CorpusManifest = JSON.parse(
      fs.readFileSync(path.join(HISTORICAL, 'manifest.json'), 'utf-8'),
    )

    expect(unretiredLibraries(manifest, shippedLibraries(), RETIRED_SEEDED_FILES)).toEqual([])
  })

  it('miss a released library this build stops shipping without an entry', () => {
    const manifest: CorpusManifest = {
      sets: [
        {
          id: 'next',
          files: [
            { to: 'node-data/cues/yarg/yarg-dropped.json', bundled: true },
            { to: 'node-data/cues/yarg/yarg-alt1.json', bundled: true },
            { to: 'node-data/cues/yarg/yarg-stagekit.json', bundled: true },
            { to: 'node-data/cues/yarg/my-library.json' },
          ],
        },
      ],
    }

    expect(unretiredLibraries(manifest, shippedLibraries(), RETIRED_SEEDED_FILES)).toEqual([
      'node-data/cues/yarg/yarg-dropped.json',
    ])
  })
})
