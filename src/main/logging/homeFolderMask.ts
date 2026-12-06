/** Characters a folder name continues with, so a match followed by one is a different folder. */
const NAME_CHAR = '[\\p{L}\\p{N}\\p{M}_\\-]'

/** Any run of either slash, which is how a separator reads once a path is escaped or mixed. */
const SEPARATOR_RUN = '[\\\\/]+'

/** A Windows 8.3 short name, such as `SAMSMI~1`. */
const SHORT_NAME_RE = /^[^~.\\/]{1,6}~[0-9]{1,6}(?:\.[^.\\/]{1,3})?$/

export interface HomeFolderMaskOptions {
  /** The OS the lines come from (default `process.platform`). */
  platform?: NodeJS.Platform
  /** The temp folder, whose path on Windows can name the home folder by its short name. */
  tempDir?: string
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * The home folder's segments as the temp folder's path writes them, when that is the home's short
 * name: the segments before the temp folder's `AppData`, with every one that differs from the
 * home's being an 8.3 short name. Null when the temp folder gives no such form.
 */
function shortNameSegments(homeSegments: string[], tempDir: string): string[] | null {
  const temp = tempDir.split(/[\\/]+/)
  const appData = temp.findIndex((segment) => segment.toLowerCase() === 'appdata')
  if (appData !== homeSegments.length) {
    return null
  }
  let differs = false
  for (let i = 0; i < appData; i++) {
    if (temp[i].toLowerCase() === homeSegments[i].toLowerCase()) {
      continue
    }
    if (!SHORT_NAME_RE.test(temp[i])) {
      return null
    }
    differs = true
  }
  return differs ? temp.slice(0, appData) : null
}

/** A pattern for a path of `segments`, each as written or URL-encoded, between separator runs. */
function segmentsPattern(segments: string[]): string {
  const [first, ...rest] = segments
  // A leading empty segment is the root, a single separator, so `file:///` keeps its slashes.
  const lead = first === '' ? '[\\\\/]' : segmentPattern(first) + SEPARATOR_RUN
  return lead + rest.map(segmentPattern).join(SEPARATOR_RUN)
}

function segmentPattern(segment: string): string {
  const forms = new Set([segment, encodeURI(segment)])
  return `(?:${[...forms].map(escapeRegExp).join('|')})`
}

/**
 * A function that writes `homeDir` as `~` in a log line, in each form a line carries it: with any
 * run of either slash between its folders, which covers mixed slashes and JSON escaping at any
 * depth, URL-encoded, by its short name where the temp folder's path gives one, and in any letter
 * case for a Windows or macOS home. A folder whose name only begins with the home folder's name
 * is left as it is.
 */
export function homeFolderMask(
  homeDir: string,
  options: HomeFolderMaskOptions = {},
): (line: string) => string {
  const home = homeDir.replace(/[\\/]+$/, '')
  if (home === '' || /^[A-Za-z]:$/.test(home)) {
    return (line) => line
  }
  const platform = options.platform ?? process.platform
  const windows = /^[A-Za-z]:|\\/.test(home)
  const ignoreCase = windows || platform === 'win32' || platform === 'darwin'
  const segments = home.split(/[\\/]+/)
  const alternatives = [segmentsPattern(segments)]
  const shortName =
    windows && options.tempDir !== undefined ? shortNameSegments(segments, options.tempDir) : null
  if (shortName) {
    alternatives.push(segmentsPattern(shortName))
  }
  const pattern = new RegExp(
    `(?:${alternatives.join('|')})(?!${NAME_CHAR}|\\.${NAME_CHAR})`,
    ignoreCase ? 'giu' : 'gu',
  )
  return (line) => line.replace(pattern, '~')
}
