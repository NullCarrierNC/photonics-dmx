/** The border and fill of a text, number or select field, as Preferences draws them. */
const FIELD_FRAME =
  'border border-gray-300 dark:border-gray-600 rounded-sm px-3 py-2 bg-white dark:bg-gray-700'

/** A text, number or select field, readable in light and dark mode. */
export const FIELD_CLASS = `${FIELD_FRAME} text-gray-900 dark:text-white`

/** A field holding a value that needs fixing, such as a master dimmer with no DMX channel. */
export const FIELD_ERROR_CLASS = `${FIELD_FRAME} text-red-500 font-bold`
