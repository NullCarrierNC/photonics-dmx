/**
 * The overrides check's pure core. An override is needed while at least one package asks for a
 * range it narrows. When every dependent's declared range already sits inside the override, npm
 * resolves inside it without one. When every dependent's copy in the lock already sits inside the
 * range that dependent asks for, the lock resolves the same without it. Each override also carries
 * a reason in override-reasons.json, with every dependent it forces outside the range that
 * dependent asks for listed there.
 *
 * Ranges are compared as intervals. Only the forms the overrides here use are understood: exact
 * versions, `^`, `~`, `>=`, `*` and `$name` references to a root dependency. Any other form counts
 * as narrowed, so an unfamiliar range can keep an override but never fail one.
 */

/** @typedef {[number, number, number]} Version */
/**
 * @typedef {{ low: Version, high: Version | null }} Interval high is exclusive, null is unbounded
 */

/**
 * @param {string} text
 * @returns {Version | null}
 */
function parseVersion(text) {
  const match = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(text.trim())
  if (!match) {
    return null
  }
  return [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)]
}

/**
 * @param {Version} a
 * @param {Version} b
 */
function compare(a, b) {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
}

/**
 * @param {string} range
 * @returns {Interval | null} null for a form this core does not read
 */
function parseRange(range) {
  const text = range.trim()
  if (text === '*' || text === '') {
    return { low: [0, 0, 0], high: null }
  }
  const at = /^>=\s*(.+)$/.exec(text)
  if (at) {
    const low = parseVersion(at[1])
    return low && { low, high: null }
  }
  const operator = text[0] === '^' || text[0] === '~' ? text[0] : ''
  const low = parseVersion(text.slice(operator.length))
  if (!low) {
    return null
  }
  const [major, minor, patch] = low
  if (operator === '~') {
    return { low, high: [major, minor + 1, 0] }
  }
  if (operator === '^') {
    if (major > 0) return { low, high: [major + 1, 0, 0] }
    if (minor > 0) return { low, high: [0, minor + 1, 0] }
    return { low, high: [0, 0, patch + 1] }
  }
  return { low, high: [major, minor, patch + 1] }
}

/**
 * Whether every version `inner` allows is one `outer` allows.
 * @param {string} inner
 * @param {string} outer
 */
function isWithin(inner, outer) {
  const a = parseRange(inner)
  const b = parseRange(outer)
  if (!a || !b) {
    return false
  }
  if (compare(a.low, b.low) < 0) {
    return false
  }
  if (b.high === null) {
    return true
  }
  return a.high !== null && compare(a.high, b.high) <= 0
}

/**
 * Resolves `$name` to the root manifest's range for `name`, as npm does.
 * @param {string} spec
 * @param {Record<string, any>} manifest
 */
function resolveSpec(spec, manifest) {
  if (!spec.startsWith('$')) {
    return spec
  }
  const name = spec.slice(1)
  return manifest.dependencies?.[name] ?? manifest.devDependencies?.[name] ?? spec
}

const DEPENDENCY_FIELDS = ['dependencies', 'optionalDependencies', 'peerDependencies']

/**
 * The overrides nothing needs, each with the reason.
 * @param {Record<string, any>} manifest package.json
 * @param {Record<string, any>} lock package-lock.json (lockfileVersion 2 or 3)
 * @returns {string[]}
 */
function unneededOverrides(manifest, lock) {
  /** @type {string[]} */
  const unneeded = []
  const packages = lock.packages ?? {}
  for (const [name, value] of Object.entries(manifest.overrides ?? {})) {
    const raw = typeof value === 'string' ? value : value?.['.']
    if (typeof raw !== 'string') {
      continue
    }
    const spec = resolveSpec(raw, manifest)
    /** @type {string[]} */
    const asked = []
    let heldInside = true
    for (const [dependent, meta] of Object.entries(packages)) {
      for (const field of DEPENDENCY_FIELDS) {
        const range = meta?.[field]?.[name]
        if (typeof range === 'string') {
          asked.push(range)
          const version = resolvedCopy(packages, dependent, name)?.version
          heldInside &&= typeof version === 'string' && isWithin(version, range)
        }
      }
    }
    if (asked.length === 0) {
      unneeded.push(`${name}: nothing in the lock depends on it`)
    } else if (asked.every((range) => isWithin(range, spec))) {
      unneeded.push(`${name}: every dependent already asks for a range inside ${spec}`)
    } else if (heldInside) {
      unneeded.push(
        `${name}: the lock resolves every dependent inside the range it asks for without it`,
      )
    }
  }
  return unneeded
}

/**
 * The lock entry a package at `from` loads `name` from, walking up the node_modules folders as
 * Node does.
 * @param {Record<string, any>} packages
 * @param {string} from lock path of the package that asks, '' for the root
 * @param {string} name
 * @returns {Record<string, any> | null}
 */
function resolvedCopy(packages, from, name) {
  let base = from
  for (;;) {
    const copy = packages[`${base ? `${base}/` : ''}node_modules/${name}`]
    if (copy) {
      return copy
    }
    if (base === '') {
      return null
    }
    const up = base.lastIndexOf('/node_modules/')
    base = up < 0 ? '' : base.slice(0, up)
  }
}

/** @typedef {{ name: string, dependent: string, asked: string, version: string }} Forced */

/**
 * The dependents whose copy of an overridden package sits outside the range they ask for. A range
 * or version this core does not read, or a dependency with no copy in the lock, is left out.
 * @param {Record<string, any>} manifest package.json
 * @param {Record<string, any>} lock package-lock.json
 * @returns {Forced[]}
 */
function forcedOutside(manifest, lock) {
  /** @type {Forced[]} */
  const forced = []
  const packages = lock.packages ?? {}
  for (const name of Object.keys(manifest.overrides ?? {})) {
    for (const [dependent, meta] of Object.entries(packages)) {
      for (const field of DEPENDENCY_FIELDS) {
        const asked = meta?.[field]?.[name]
        const version = resolvedCopy(packages, dependent, name)?.version
        if (typeof asked !== 'string' || typeof version !== 'string') {
          continue
        }
        if (parseRange(asked) && parseRange(version) && !isWithin(version, asked)) {
          forced.push({ name, dependent, asked, version })
        }
      }
    }
  }
  return forced
}

const ADVISORY_ID = /^GHSA(?:-[0-9a-z]{4}){3}$/

/**
 * What is wrong with the recorded reasons. Every override needs an entry with at least one
 * GitHub advisory id under `advisories` or a written `incompatibility`. Its `forcedOutside`
 * allow-list maps each dependent the override forces outside its range to the range it asks for,
 * so a new or changed forced dependent is named until someone reviews it and lists it.
 * @param {Record<string, any>} manifest package.json
 * @param {Record<string, any>} lock package-lock.json
 * @param {Record<string, any>} reasons override-reasons.json
 * @returns {string[]}
 */
function overrideReasonProblems(manifest, lock, reasons) {
  /** @type {string[]} */
  const problems = []
  const overrides = Object.keys(manifest.overrides ?? {})
  const forced = forcedOutside(manifest, lock)
  for (const name of overrides) {
    const reason = reasons[name]
    if (!reason || typeof reason !== 'object') {
      problems.push(`${name} has no reason in override-reasons.json`)
      continue
    }
    const advisories = Array.isArray(reason.advisories) ? reason.advisories : []
    const advised = advisories.length > 0 && advisories.every((id) => ADVISORY_ID.test(id))
    const incompatible =
      typeof reason.incompatibility === 'string' && reason.incompatibility.trim() !== ''
    if (!advised && !incompatible) {
      problems.push(`${name} needs GHSA advisory ids under advisories or a written incompatibility`)
    }
    const allowed = reason.forcedOutside ?? {}
    const mine = forced.filter((entry) => entry.name === name)
    for (const { dependent, asked, version } of mine) {
      if (allowed[dependent] !== asked) {
        problems.push(
          `${name} ${version} is outside what ${dependent} asks ${asked}, ` +
            'and its forcedOutside list does not name it',
        )
      }
    }
    for (const [dependent, asked] of Object.entries(allowed)) {
      if (!mine.some((entry) => entry.dependent === dependent && entry.asked === asked)) {
        problems.push(
          `${name} forcedOutside lists ${dependent} at ${asked}, which it does not force`,
        )
      }
    }
  }
  for (const name of Object.keys(reasons)) {
    if (!overrides.includes(name)) {
      problems.push(`override-reasons.json has a reason for ${name}, which is not overridden`)
    }
  }
  return problems
}

module.exports = {
  parseRange,
  isWithin,
  resolveSpec,
  unneededOverrides,
  forcedOutside,
  overrideReasonProblems,
}
