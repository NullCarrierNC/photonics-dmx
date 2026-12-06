const BYTE_ORDER_MARK = '\uFEFF'

/**
 * Parses the text of a JSON file read from disk. A leading byte order mark, which some Windows
 * editors and scripts write, is dropped first. Throws as `JSON.parse` does on anything else.
 */
export function parseStoredJson(text: string): unknown {
  return JSON.parse(text.startsWith(BYTE_ORDER_MARK) ? text.slice(1) : text)
}
