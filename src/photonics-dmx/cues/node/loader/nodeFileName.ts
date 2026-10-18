import * as fs from 'fs/promises'
import * as path from 'path'

/**
 * The name a saved node file takes in its mode folder, with `.json` added when it is missing.
 * Refuses a path on every platform.
 */
export function nodeFileName(filename: string): string {
  const baseName = path.basename(filename)
  if (!baseName || baseName === '.' || baseName === '..') {
    throw new Error('Invalid filename.')
  }
  if (baseName !== filename) {
    throw new Error('Invalid filename. Subdirectories are not allowed.')
  }
  return baseName.endsWith('.json') ? baseName : `${baseName}.json`
}

/** Why Windows cannot hold a node file named `named`, or null when it can. */
function windowsNameProblem(named: string): string | null {
  // Windows refuses these characters in a file name, and reads a colon as a stream name.
  if (/[<>:"/\\|?*]/.test(named) || [...named].some((ch) => ch.charCodeAt(0) < 32)) {
    return `'${named}' holds a character a file name cannot (< > : " / \\ | ? *).`
  }
  // Windows opens a device for these names whatever extension follows them, and reads the name
  // without the spaces that end it. The ports take a digit or a superscript 1, 2 or 3.
  if (/^(con|prn|aux|nul|conin\$|conout\$|(com|lpt)[0-9\u00b9\u00b2\u00b3]) *\./i.test(named)) {
    return `'${named}' is a device name on Windows.`
  }
  return null
}

/** What a loaded node file named `named` tells the user about a name Windows cannot hold. */
export function renameAdvice(named: string): string | undefined {
  const problem = windowsNameProblem(named)
  return problem
    ? `Windows cannot hold this name. ${problem} Rename the file in its folder.`
    : undefined
}

/**
 * Refuses a save to `filePath` under a name Windows cannot hold, apart from a save that replaces a
 * file already in the folder under exactly that name, which an older build may have written.
 */
export async function assertSavableName(filePath: string, createOnly: boolean): Promise<void> {
  const name = path.basename(filePath)
  const problem = windowsNameProblem(name)
  if (!problem) return
  const held = createOnly ? [] : await fs.readdir(path.dirname(filePath)).catch(() => [])
  if (!held.includes(name)) throw new Error(`Invalid filename. ${problem}`)
}
