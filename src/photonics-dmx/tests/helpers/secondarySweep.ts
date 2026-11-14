import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

const BUNDLED_NODE_DATA = path.resolve(__dirname, '../../../../resources/defaults/node-data')

interface CueLibraryJson {
  cues: { cueType?: string; style?: string }[]
}

/**
 * Makes the library's Sweep a secondary look. The bundled YARG libraries ship strobes and star
 * power as their only looks over the primary, each in a slot of its own.
 */
export function withSecondarySweep<T extends CueLibraryJson>(library: T): T {
  const sweep = library.cues.find((cue) => cue.cueType === 'Sweep')
  if (!sweep) throw new Error('The library has no Sweep cue')
  sweep.style = 'secondary'
  return library
}

/**
 * A copy of the bundled node data whose Fade Based Sweep is a secondary look. `dispose` removes it.
 */
export function secondarySweepDataDir(): { baseDir: string; dispose: () => void } {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'secondary-sweep-'))
  fs.cpSync(BUNDLED_NODE_DATA, path.join(baseDir, 'node-data'), { recursive: true })
  const file = path.join(baseDir, 'node-data', 'cues', 'yarg', 'yarg-fade.json')
  const library: CueLibraryJson = JSON.parse(fs.readFileSync(file, 'utf8'))
  fs.writeFileSync(file, JSON.stringify(withSecondarySweep(library)))
  return { baseDir, dispose: () => fs.rmSync(baseDir, { recursive: true, force: true }) }
}
