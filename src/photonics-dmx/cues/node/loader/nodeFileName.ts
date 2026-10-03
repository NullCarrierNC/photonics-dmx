import * as path from 'path'

/**
 * The name a saved node file takes in its mode folder, with `.json` added when it is missing.
 * Refuses a path, and a name Windows cannot hold, on every platform.
 */
export function nodeFileName(filename: string): string {
  const baseName = path.basename(filename)
  if (!baseName || baseName === '.' || baseName === '..') {
    throw new Error('Invalid filename.')
  }
  if (baseName !== filename) {
    throw new Error('Invalid filename. Subdirectories are not allowed.')
  }
  // Windows refuses these characters in a file name, and reads a colon as a stream name.
  if (/[<>:"/\\|?*]/.test(baseName) || [...baseName].some((ch) => ch.charCodeAt(0) < 32)) {
    throw new Error(
      `Invalid filename. '${baseName}' holds a character a file name cannot (< > : " / \\ | ? *).`,
    )
  }
  const named = baseName.endsWith('.json') ? baseName : `${baseName}.json`
  // Windows opens a device for these names whatever extension follows them, and reads the name
  // without the spaces that end it. The ports take a digit or a superscript 1, 2 or 3.
  if (/^(con|prn|aux|nul|conin\$|conout\$|(com|lpt)[0-9\u00b9\u00b2\u00b3]) *\./i.test(named)) {
    throw new Error(`Invalid filename. '${named}' is a device name on Windows.`)
  }
  return named
}
