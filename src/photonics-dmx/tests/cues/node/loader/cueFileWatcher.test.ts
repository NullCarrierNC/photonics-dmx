import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterEach, beforeEach, describe, expect, it } from '@jest/globals'
import { NodeCueLoader } from '../../../../cues/node/loader/NodeCueLoader'
import { CueRegistry } from '../../../../cues/registries/CueRegistry'
import { AudioCueRegistry } from '../../../../cues/registries/AudioCueRegistry'
import { noopRuntimeBroadcaster } from '../../../../runtime/broadcaster'
import { waitFor } from '../../../helpers/waitFor'
import { shippedLibraries } from '../../../helpers/shippedLibraries'

const FADE = path.join(
  __dirname,
  '../../../../../../resources/defaults/node-data/cues/yarg/yarg-fade.json',
)

/** The watcher waits for a file to settle before it reports, so each event takes a while. */
const SETTLE_MS = 10000

/**
 * The OS can drop an event made in the first moments of a watch, so rewrite a marker file until the
 * watcher reports it, then remove it and wait for that too.
 */
async function untilWatching(loader: NodeCueLoader, marker: string): Promise<void> {
  let reports = 0
  const onChanged = (): void => {
    reports++
  }
  loader.on('changed', onChanged)
  try {
    for (let attempt = 0; attempt < 20 && reports === 0; attempt++) {
      fs.writeFileSync(marker, JSON.stringify({ attempt }), 'utf-8')
      await waitFor(() => reports > 0, 1000)
    }
    const seen = reports
    fs.unlinkSync(marker)
    await waitFor(() => reports > seen, SETTLE_MS)
  } finally {
    loader.off('changed', onChanged)
  }
}

function userFile(name: string): string {
  const parsed = JSON.parse(fs.readFileSync(FADE, 'utf-8'))
  return JSON.stringify({ ...parsed, bundled: false, group: { id: 'watched', name } })
}

describe('the cue folder watcher', () => {
  let baseDir: string
  let yarg: CueRegistry
  let loader: NodeCueLoader

  const filePath = (): string => path.join(baseDir, 'node-data', 'cues', 'yarg', 'watched.json')

  beforeEach(async () => {
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cue-file-watcher-'))
    AudioCueRegistry.getInstance().reset()
    yarg = CueRegistry.create()
    loader = new NodeCueLoader({
      shipped: shippedLibraries(),
      baseDir,
      registries: { yarg, rb3: CueRegistry.create(), audio: AudioCueRegistry.getInstance() },
      runtimeBroadcaster: noopRuntimeBroadcaster(),
    })
    await loader.loadAll()
    await loader.startWatching()
    await untilWatching(loader, path.join(baseDir, 'node-data', 'cues', 'yarg', 'marker.json'))
  }, 30000)

  afterEach(async () => {
    await loader.dispose()
    AudioCueRegistry.getInstance().reset()
    fs.rmSync(baseDir, { recursive: true, force: true })
  })

  it('loads a file added to the folder', async () => {
    fs.writeFileSync(filePath(), userFile('Watched'), 'utf-8')

    await waitFor(() => yarg.getAllGroups().includes('watched'), SETTLE_MS)

    expect(yarg.getGroup('watched')?.name).toBe('Watched')
  }, 20000)

  it('reloads a file changed on disk', async () => {
    fs.writeFileSync(filePath(), userFile('Watched'), 'utf-8')
    await waitFor(() => yarg.getAllGroups().includes('watched'), SETTLE_MS)

    fs.writeFileSync(filePath(), userFile('Renamed'), 'utf-8')
    await waitFor(() => yarg.getGroup('watched')?.name === 'Renamed', SETTLE_MS)

    expect(yarg.getGroup('watched')?.name).toBe('Renamed')
  }, 30000)

  it('drops the group of a file removed from the folder', async () => {
    fs.writeFileSync(filePath(), userFile('Watched'), 'utf-8')
    await waitFor(() => yarg.getAllGroups().includes('watched'), SETTLE_MS)

    fs.unlinkSync(filePath())
    await waitFor(() => !yarg.getAllGroups().includes('watched'), SETTLE_MS)

    expect(yarg.getAllGroups()).not.toContain('watched')
  }, 30000)
})
