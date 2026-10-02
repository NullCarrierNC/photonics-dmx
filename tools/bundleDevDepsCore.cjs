/**
 * The packages a built bundle requires as it loads, and which of them package-lock.json marks
 * dev-only, which a packaged build leaves out.
 */
// eslint-disable-next-line @typescript-eslint/no-require-imports -- the tests require this core
const { existsSync, readdirSync, readFileSync } = require('node:fs')
// eslint-disable-next-line @typescript-eslint/no-require-imports -- the tests require this core
const { builtinModules } = require('node:module')
// eslint-disable-next-line @typescript-eslint/no-require-imports -- the tests require this core
const { dirname, join, relative, resolve, sep } = require('node:path')
// eslint-disable-next-line @typescript-eslint/no-require-imports -- the tests require this core
const ts = require('typescript')

const BUILTIN = new Set(builtinModules)

/** Packages the Electron runtime provides. */
const RUNTIME = new Set(['electron'])

/** Nodes whose body runs only when called. */
const DEFERRED = new Set([
  ts.SyntaxKind.FunctionDeclaration,
  ts.SyntaxKind.FunctionExpression,
  ts.SyntaxKind.ArrowFunction,
  ts.SyntaxKind.MethodDeclaration,
  ts.SyntaxKind.GetAccessor,
  ts.SyntaxKind.SetAccessor,
  ts.SyntaxKind.Constructor,
])

/** A function expression called where it is defined, whose body runs at load. */
function invokedFunction(call) {
  let callee = call.expression
  while (ts.isParenthesizedExpression(callee)) callee = callee.expression
  return ts.isFunctionExpression(callee) || ts.isArrowFunction(callee) ? callee : null
}

/**
 * @param {string} source a bundle's JavaScript
 * @returns {string[]} the specifier of each `require('literal')` that runs as the bundle loads
 */
function loadTimeRequires(source) {
  const file = ts.createSourceFile('bundle.js', source, ts.ScriptTarget.Latest, false)
  const found = []
  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const [first] = node.arguments
      if (
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'require' &&
        node.arguments.length === 1 &&
        (ts.isStringLiteral(first) || ts.isNoSubstitutionTemplateLiteral(first))
      ) {
        found.push(first.text)
      }
      const invoked = invokedFunction(node)
      if (invoked) visit(invoked.body)
    }
    if (DEFERRED.has(node.kind)) return
    ts.forEachChild(node, visit)
  }
  visit(file)
  return found
}

/**
 * @param {string} specifier what a require names
 * @returns {string | null} the package it loads from node_modules, or null for a Node built-in
 *   or a file of the bundle's own
 */
function packageName(specifier) {
  if (/^[./]/.test(specifier) || specifier.startsWith('node:') || BUILTIN.has(specifier)) {
    return null
  }
  const parts = specifier.split('/')
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]
}

/**
 * The requires an entry file runs at load, following the bundle's own chunks it requires then.
 * @param {string} entry the entry file's path
 * @param {(file: string) => string} readFile
 * @returns {Array<{ file: string, specifier: string }>} each package require, with its file
 */
function bundleRequires(entry, readFile) {
  const requires = []
  const seen = new Set()
  const walk = (file) => {
    if (seen.has(file)) return
    seen.add(file)
    for (const specifier of loadTimeRequires(readFile(file))) {
      if (/^\.\.?\//.test(specifier)) {
        const target = resolve(dirname(file), specifier)
        walk(target.endsWith('.js') ? target : `${target}.js`)
      } else {
        requires.push({ file, specifier })
      }
    }
  }
  walk(entry)
  return requires
}

/**
 * @param {Array<{ file: string, specifier: string }>} requires what bundleRequires found
 * @param {{ packages?: Record<string, { dev?: boolean }> }} lock package-lock.json
 * @returns {string[]} one line per package required at load that a packaged build leaves out
 */
function devOnlyProblems(requires, lock) {
  const problems = []
  for (const { file, specifier } of requires) {
    const name = packageName(specifier)
    if (name === null || RUNTIME.has(name)) continue
    const entry = lock.packages?.[`node_modules/${name}`]
    if (!entry) {
      problems.push(`${file} requires ${name} as it loads, and package-lock.json does not hold it`)
    } else if (entry.dev === true) {
      problems.push(`${file} requires ${name} as it loads, and package-lock.json marks it dev-only`)
    }
  }
  return problems
}

/** The folders electron-vite builds the bundles that load in a packaged app into. */
const BUNDLE_DIRS = ['out/main', 'out/preload']

/** The entries every build holds, relative to the project. */
const REQUIRED_ENTRIES = ['out/main/index.js', 'out/preload/index.js']

/** The folder electron-vite writes shared chunks to, which load when an entry requires them. */
const CHUNKS = 'chunks'

/**
 * @param {string} root the project folder
 * @returns {string[]} every built entry: each script in BUNDLE_DIRS outside a CHUNKS folder, a
 *   worker included, by its path from `root`
 */
function bundleEntries(root) {
  return BUNDLE_DIRS.flatMap((dir) =>
    readdirSync(join(root, dir), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
      .map((entry) => relative(join(root, dir), join(entry.parentPath ?? entry.path, entry.name)))
      .map((path) => path.split(sep))
      .filter((parts) => !parts.includes(CHUNKS))
      .map((parts) => [dir, ...parts].join('/')),
  ).sort()
}

/**
 * @param {string} root the project folder, which holds out/ and package-lock.json
 * @returns {{ missing: string[], problems: string[], packages: string[] }} the entries not built,
 *   one line per dev-only require, and the packages the bundles require as they load
 */
function builtBundleProblems(root) {
  const missing = REQUIRED_ENTRIES.filter((entry) => !existsSync(join(root, entry)))
  if (missing.length > 0) return { missing, problems: [], packages: [] }
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'))
  const found = new Map()
  for (const entry of bundleEntries(root)) {
    for (const { file, specifier } of bundleRequires(join(root, entry), (path) =>
      readFileSync(path, 'utf8'),
    )) {
      const from = relative(root, file).split(sep).join('/')
      found.set(`${from}\0${specifier}`, { file: from, specifier })
    }
  }
  const requires = [...found.values()]
  const packages = [...new Set(requires.map(({ specifier }) => packageName(specifier)))]
  return {
    missing,
    problems: devOnlyProblems(requires, lock),
    packages: packages.filter((name) => name !== null),
  }
}

module.exports = {
  loadTimeRequires,
  packageName,
  bundleRequires,
  devOnlyProblems,
  builtBundleProblems,
}
