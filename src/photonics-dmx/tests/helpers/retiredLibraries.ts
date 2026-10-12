import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

const BUNDLED_NODE_DATA = path.resolve(__dirname, '../../../../resources/defaults/node-data')

/** The last shipped yarg-alt1 library, which the app does not bundle. */
export const RETIRED_ALT1 = path.resolve(__dirname, '../retired/yarg-alt1.json')

/**
 * A data folder holding the bundled effects and yarg-alt1, for tests that run that library.
 * `dispose` removes it.
 */
export function alt1DataDir(): { baseDir: string; dispose: () => void } {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'retired-alt1-'))
  fs.cpSync(path.join(BUNDLED_NODE_DATA, 'effects'), path.join(baseDir, 'node-data', 'effects'), {
    recursive: true,
  })
  const cuesDir = path.join(baseDir, 'node-data', 'cues', 'yarg')
  fs.mkdirSync(cuesDir, { recursive: true })
  fs.copyFileSync(RETIRED_ALT1, path.join(cuesDir, 'yarg-alt1.json'))
  return { baseDir, dispose: () => fs.rmSync(baseDir, { recursive: true, force: true }) }
}

/** yarg-alt1 as wire scenario `cueFiles`, laid over the bundled node data. */
export function alt1CueFiles(): Record<string, unknown> {
  return { 'cues/yarg/yarg-alt1.json': JSON.parse(fs.readFileSync(RETIRED_ALT1, 'utf8')) }
}
