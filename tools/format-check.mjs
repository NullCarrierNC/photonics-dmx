/**
 * `prettier --check` over the files a commit would hold. Files Prettier has no parser for, and
 * those .gitignore or .prettierignore name, are left out as the Prettier CLI leaves them out.
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { committableFiles } from './committableFiles.mjs'

const require = createRequire(import.meta.url)
const prettier = require('prettier')
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const ignorePath = [join(root, '.gitignore'), join(root, '.prettierignore')]

console.log('Checking formatting...')
/** @type {string[]} */
const unformatted = []
let checked = 0
for (const path of committableFiles(root)) {
  const file = join(root, path)
  const info = await prettier.getFileInfo(file, { ignorePath })
  if (info.ignored || info.inferredParser === null) continue
  const options = await prettier.resolveConfig(file)
  checked++
  if (!(await prettier.check(readFileSync(file, 'utf8'), { ...options, filepath: file }))) {
    unformatted.push(path)
  }
}
if (unformatted.length > 0) {
  for (const path of unformatted) console.warn(`[warn] ${path}`)
  const files = unformatted.length === 1 ? 'the above file' : `${unformatted.length} files`
  console.warn(`[warn] Code style issues found in ${files}. Run Prettier with --write to fix.`)
  process.exit(1)
}
console.log(`All matched files use Prettier code style! (${checked} files)`)
