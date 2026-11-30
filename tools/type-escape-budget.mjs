/**
 * Counts casts through `unknown`, `any` or `never` and the comment directives that switch type
 * checking off, single casts to `never`, and casts the checker cannot check, in every source under
 * `src/` with the tests included, against metrics/type-escape-budget.txt. Each file is typed by the
 * tsconfig project that holds it. Double casts through other middle types and helpers whose body
 * is a cast are reported beside them and never fail the check.
 *
 * `--typecheck` also reports each project's compile errors as `tsc --noEmit -p <project>
 * --composite false` does, from the programs the count reads, and fails on any before counting.
 */
import { existsSync, readdirSync } from 'node:fs'
import { join, dirname, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { runCountBudget } from './ruleBudgetCore.mjs'

const require = createRequire(import.meta.url)
const ts = require('typescript')
const { typeEscapesIn } = require('./typeEscapesCore.cjs')

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
/** Script and TypeScript sources, in every module flavour. */
const SOURCE = /\.(?:[cm]?[jt]s|[jt]sx)$/
/** The projects the typecheck runs, which between them type every source file under src/. */
const PROJECTS = ['tsconfig.node.json', 'tsconfig.web.json', 'tsconfig.test.json']
const TYPECHECK = process.argv.includes('--typecheck')

/** @param {string} name @returns {import('typescript').Program} */
function projectProgram(name) {
  const path = join(root, name)
  const { config, error } = ts.readConfigFile(path, ts.sys.readFile)
  const parsed = ts.parseJsonConfigFileContent(config, ts.sys, root, undefined, path)
  return ts.createProgram({
    rootNames: parsed.fileNames,
    options: { ...parsed.options, noEmit: true, composite: false },
    projectReferences: parsed.projectReferences,
    configFileParsingDiagnostics: error === undefined ? parsed.errors : [error, ...parsed.errors],
  })
}

/**
 * What `tsc --noEmit` reports for a program, in the order it reports it: the semantic errors only
 * once the syntax, options and globals are clean.
 * @param {import('typescript').Program} program
 * @returns {import('typescript').Diagnostic[]}
 */
function compileErrors(program) {
  const found = [...program.getConfigFileParsingDiagnostics()]
  const parsing = found.length
  found.push(...program.getSyntacticDiagnostics())
  if (found.length !== parsing) return found
  found.push(...program.getOptionsDiagnostics(), ...program.getGlobalDiagnostics())
  if (found.length !== parsing) return found
  found.push(...program.getSemanticDiagnostics())
  return found
}

const files = readdirSync(join(root, 'src'), { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && SOURCE.test(entry.name))
  .map((entry) => join(entry.parentPath ?? entry.path, entry.name))
const projects = PROJECTS.filter((name) => existsSync(join(root, name)))
const programs = projects.map(projectProgram)
if (TYPECHECK) {
  const errors = programs.flatMap(compileErrors)
  if (errors.length > 0) {
    /** @type {import('typescript').FormatDiagnosticsHost} */
    const host = {
      getCanonicalFileName: (name) => name,
      getCurrentDirectory: () => root,
      getNewLine: () => ts.sys.newLine,
    }
    const format = process.stderr.isTTY
      ? ts.formatDiagnosticsWithColorAndContext
      : ts.formatDiagnostics
    console.error(format(errors, host))
    console.error(`Typecheck: ${errors.length} error${errors.length === 1 ? '' : 's'}`)
    process.exit(1)
  }
  console.log(`Typecheck: ${projects.join(', ')} clean`)
}
const programOf = (/** @type {string} */ path) => programs.find((p) => p.getSourceFile(path))
// A file no project holds is typed with the others like it, on the compiler's defaults.
const unheld = files.filter((path) => programOf(path) === undefined)
if (unheld.length > 0) {
  programs.push(ts.createProgram(unheld, { allowJs: true, noEmit: true, strict: true }))
}

let count = 0
let neverCasts = 0
let uncheckedCasts = 0
let otherDoubleCasts = 0
/** @type {string[]} */
const castHelpers = []
for (const path of files) {
  const program = programOf(path)
  const source = program?.getSourceFile(path)
  if (program === undefined || source === undefined) throw new Error(`${path} has no program`)
  const escapes = typeEscapesIn(source, program.getTypeChecker())
  count += escapes.casts + escapes.directives
  neverCasts += escapes.neverCasts
  uncheckedCasts += escapes.uncheckedCasts
  otherDoubleCasts += escapes.otherDoubleCasts
  for (const { name, line } of escapes.castHelpers) {
    castHelpers.push(`${relative(root, path)}:${line} ${name}`)
  }
}

console.log(`Reported only: double casts through another middle type ${otherDoubleCasts}`)
for (const helper of castHelpers) {
  console.warn(`warning: ${helper} only casts its parameter. Type what flows or check it`)
}

runCountBudget({
  counts: new Map([
    ['escapes', count],
    ['never-casts', neverCasts],
    ['unchecked-casts', uncheckedCasts],
  ]),
  budgetFile: 'metrics/type-escape-budget.txt',
  label: 'Type',
  counted:
    'escapes are casts through unknown, any or never, and @ts-expect-error, @ts-ignore and @ts-nocheck directives. never-casts are single casts to never. unchecked-casts are single casts to any and casts of a value typed any or unknown. All under src/ with the tests included.',
  note: 'Lower these when removing type escapes or casts to never. Do not raise them without a deliberate pass.',
})
