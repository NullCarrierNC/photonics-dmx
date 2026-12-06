/**
 * The cue and effect libraries a build ships, read from its defaults folder. A file counts as the
 * build's by the name it sits at.
 */
import * as fs from 'fs'
import * as path from 'path'
import { isPlainObject } from '../../../../shared/plainObject'
import { parseStoredJson } from '../../../../shared/storedJson'
import { createLogger } from '../../../../shared/logger'
import { errorCode } from '../../../helpers/atomicFileWrite'

const log = createLogger('ShippedNodeFiles')

/** Where library files sit under `node-data`: cue files or effect files. */
export type NodeFileKind = 'cues' | 'effects'

/** One shipped library file. `folder` is where it is seeded under `node-data`, e.g. `cues/yarg`. */
export interface ShippedNodeFile {
  folder: string
  name: string
}

/** The folders in `dir`, none when it is missing. */
function foldersIn(dir: string): string[] {
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true })
    return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name)
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return []
    throw error
  }
}

/** The shipped file `filePath` holds, or undefined for one without a group id. */
function readShippedFile(folder: string, filePath: string): ShippedNodeFile | undefined {
  const parsed = parseStoredJson(fs.readFileSync(filePath, 'utf-8'))
  if (!isPlainObject(parsed) || !isPlainObject(parsed.group)) return undefined
  if (typeof parsed.group.id !== 'string') return undefined
  return { folder, name: path.basename(filePath) }
}

export class ShippedNodeFiles {
  private constructor(private readonly files: readonly ShippedNodeFile[]) {}

  static of(files: readonly ShippedNodeFile[]): ShippedNodeFiles {
    return new ShippedNodeFiles(files)
  }

  /**
   * Reads every `node-data/<kind>/<mode>/*.json` under `defaultsDir`. A file that does not read as
   * a library is logged and left out.
   */
  static read(defaultsDir: string): ShippedNodeFiles {
    const files: ShippedNodeFile[] = []
    for (const kind of ['cues', 'effects'] satisfies NodeFileKind[]) {
      const kindDir = path.join(defaultsDir, 'node-data', kind)
      for (const mode of foldersIn(kindDir)) {
        const folder = `${kind}/${mode}`
        const names = fs.readdirSync(path.join(kindDir, mode))
        for (const name of names.filter((n) => n.toLowerCase().endsWith('.json'))) {
          const filePath = path.join(kindDir, mode, name)
          try {
            const file = readShippedFile(folder, filePath)
            if (file) files.push(file)
            else log.error(`Shipped file ${filePath} has no group id, so it counts as unshipped`)
          } catch (error) {
            log.error(`Shipped file ${filePath} does not read, so it counts as unshipped:`, error)
          }
        }
      }
    }
    return new ShippedNodeFiles(files)
  }

  /** Whether `name` is one this build seeds into `folder`, whatever its case. */
  isShippedName(folder: string, name: string): boolean {
    const lower = name.toLowerCase()
    return this.files.some((file) => file.folder === folder && file.name.toLowerCase() === lower)
  }
}
