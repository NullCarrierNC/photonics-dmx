/** Characters a folder name continues with, so a match followed by one is a different folder. */
const NAME_CHAR = '[\\p{L}\\p{N}\\p{M}_\\-]'

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * A function that writes `homeDir` as `~` in a log line, in each form a line carries it: with
 * either slash, JSON-escaped or URL-encoded, and in any letter case for a Windows home. A folder
 * whose name only begins with the home folder's name is left as it is.
 */
export function homeFolderMask(homeDir: string): (line: string) => string {
  const home = homeDir.replace(/[\\/]+$/, '')
  if (home === '' || /^[A-Za-z]:$/.test(home)) {
    return (line) => line
  }
  const windows = /^[A-Za-z]:|\\/.test(home)
  const forms = new Set<string>()
  if (windows) {
    const back = home.replace(/\//g, '\\')
    const forward = home.replace(/\\/g, '/')
    forms.add(back).add(back.replace(/\\/g, '\\\\')).add(forward).add(encodeURI(forward))
  } else {
    forms.add(home).add(encodeURI(home))
  }
  const alternatives = [...forms].map(escapeRegExp).join('|')
  const pattern = new RegExp(
    `(?:${alternatives})(?!${NAME_CHAR}|\\.${NAME_CHAR})`,
    windows ? 'giu' : 'gu',
  )
  return (line) => line.replace(pattern, '~')
}
