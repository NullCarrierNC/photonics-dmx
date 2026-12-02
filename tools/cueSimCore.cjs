/**
 * The cue-sim check's rules: the fixed run each bundled cue gets, reducing a simulated timeline to
 * a fingerprint, the committed fingerprint list, describing a cue whose fingerprint moved, a new
 * cue that lights nothing, a cue that leaves a row or a colour out on a smaller rig, the list of
 * known gaps, and the cueVersion guard.
 * cue-sim-check.mjs owns git, the filesystem and the exit code.
 */
// eslint-disable-next-line @typescript-eslint/no-require-imports -- this file is CommonJS
const { createHash } = require('node:crypto')
// eslint-disable-next-line @typescript-eslint/no-require-imports -- this file is CommonJS
const { isMissingCommit, isReleaseTag, releaseBases } = require('./coverageThresholdCore.cjs')
// eslint-disable-next-line @typescript-eslint/no-require-imports -- this file is CommonJS
const { branchBase, workingTreeBases, namedBases } = require('./coverageThresholdCore.cjs')
// eslint-disable-next-line @typescript-eslint/no-require-imports -- this file is CommonJS
const { versioned } = require('./cueVersionManifestCore.cjs')

/**
 * The rig, tempo and length every cue runs with, the width of a fingerprint window, and when a row
 * is recorded: at every light-state publish, so a state that holds for one frame shows.
 */
const SETTINGS = {
  durationMs: 4000,
  frontCount: 4,
  backCount: 4,
  strobeCount: 2,
  bpm: 120,
  level: 0.6,
  windowMs: 250,
  sampling: 'publish',
}

/** The CueSimulator options every cue runs with, beside its library and domain. */
const SIMULATOR_OPTIONS = {
  frontCount: SETTINGS.frontCount,
  backCount: SETTINGS.backCount,
  strobeCount: SETTINGS.strobeCount,
  bpm: SETTINGS.bpm,
  level: SETTINGS.level,
  sampling: SETTINGS.sampling,
}

/** One fixed scenario per domain, applied at `at` ms into the run. */
const SCENARIOS = {
  yarg: [
    { at: 300, event: 'keyframe-first' },
    { at: 450, event: 'drum-blue-cymbal' },
    { at: 600, event: 'drum-red' },
    { at: 700, event: 'drum-yellow' },
    { at: 800, event: 'guitar-blue' },
    { at: 900, event: 'drum-green-cymbal' },
    { at: 1000, event: 'keyframe-next' },
    { at: 1100, event: 'drum-blue' },
    { at: 1200, event: 'vocal-note' },
    { at: 1350, event: 'drum-yellow-cymbal' },
    { at: 1500, event: 'drum-kick' },
    { at: 1650, event: 'drum-green' },
    { at: 1800, event: 'keyframe-next' },
    { at: 1900, event: 'guitar-open' },
    { at: 1950, event: 'guitar-green' },
    { at: 2000, event: 'guitar-red' },
    { at: 2050, event: 'guitar-yellow' },
    { at: 2100, event: 'bass-green' },
    { at: 2150, event: 'guitar-orange' },
    { at: 2200, event: 'bass-open' },
    { at: 2250, event: 'bass-red' },
    { at: 2300, event: 'bass-yellow' },
    { at: 2350, event: 'bass-blue' },
    { at: 2400, event: 'vocal-note-off' },
    { at: 2450, event: 'bass-orange' },
    { at: 2600, event: 'keyframe-previous' },
    { at: 2700, event: 'keys-open' },
    { at: 2750, event: 'keys-green' },
    { at: 2800, event: 'keys-red' },
    { at: 2850, event: 'keys-yellow' },
    { at: 2900, event: 'keys-blue' },
    { at: 2950, event: 'keys-orange' },
    { at: 3000, venue: 'Small' },
    { at: 3200, event: 'keyframe-next' },
    { at: 3400, event: 'drum-blue-cymbal' },
    { at: 3600, event: 'drum-green-cymbal' },
  ],
  rb3: [
    { at: 0, ledBanks: { red: 0b00001111, green: 0, blue: 0, yellow: 0 } },
    { at: 700, ledBanks: { red: 0, green: 0b11110000, blue: 0, yellow: 0 } },
    { at: 1400, ledBanks: { red: 0b10101010, green: 0, blue: 0b01010101, yellow: 0 } },
    { at: 2100, ledBanks: { red: 0xff, green: 0xff, blue: 0xff, yellow: 0xff } },
    { at: 2800, ledBanks: { red: 0, green: 0, blue: 0, yellow: 0b00110011 } },
    { at: 3400, ledBanks: { red: 0, green: 0, blue: 0, yellow: 0 } },
  ],
  audio: [
    { at: 0, level: 0.2 },
    { at: 400, level: 0.8, spectrum: 'bass' },
    { at: 800, level: 0.95, spectrum: 'flat' },
    { at: 1200, level: 0.8, spectrum: 'treble' },
    { at: 1600, level: 0.0, spectrum: 'flat' },
    { at: 2000, level: 0.8, spectrum: 'mid' },
    { at: 2400, level: 0.6, spectrum: 'flat' },
    { at: 2800, level: 0.8, spectrum: 'bass' },
    { at: 3200, level: 0.4, spectrum: 'flat' },
    { at: 3600, level: 0.8, spectrum: 'treble' },
  ],
}

/**
 * Steps a cue runs with on top of its domain's scenario, by domain and cue. Star power plays over
 * a YARG look in a slot of its own, so only the star power cue runs with each player's star power
 * going on and off at its own times, and every other cue's fingerprint holds its own look.
 */
const CUE_SCENARIOS = {
  yarg: {
    StarPower: [
      { at: 0, starPower: [true, false, false, false] },
      { at: 750, starPower: [true, true, false, false] },
      { at: 1250, starPower: [true, true, true, false] },
      { at: 1750, starPower: [true, true, true, true] },
      { at: 2000, starPower: [false, true, true, true] },
      { at: 2500, starPower: [false, true, false, true] },
      { at: 3000, starPower: [false, false, false, true] },
      { at: 3400, starPower: [false, false, false, false] },
    ],
  },
}

/**
 * @param {'yarg' | 'rb3' | 'audio'} domain
 * @param {string} cue
 * @returns {object[]} the steps `cue` runs with in the fixed run
 */
function scenarioFor(domain, cue) {
  return [...SCENARIOS[domain], ...(CUE_SCENARIOS[domain]?.[cue] ?? [])]
}

const DOMAINS = /** @type {const} */ (['yarg', 'rb3', 'audio'])

/**
 * @param {'yarg' | 'rb3' | 'audio'} domain
 * @param {Array<{ at: number, event?: string, bpm?: number, level?: number,
 *   starPower?: boolean[], ledBanks?: { red: number, green: number, blue: number, yellow: number },
 *   fog?: boolean }>} steps the steps a fixed run plays
 * @returns {Set<string>} the event types the run raises: the cue lifecycle events, the beats and
 *   measures its tempo draws, each step's event, and the edges of the vocal, star power, LED and
 *   fog state its steps set
 */
function eventsPlayed(domain, steps) {
  const played = new Set(['cue-started', 'cue-called'])
  const ordered = [...steps].sort((a, b) => a.at - b.at)
  if (SETTINGS.bpm > 0 || ordered.some((step) => (step.bpm ?? 0) > 0)) {
    played.add('beat')
    if (domain !== 'audio') played.add('measure')
  }
  if (domain === 'audio') {
    // An audio frame carries a beat and nothing else a step can name.
    if (ordered.some((step) => step.event !== undefined)) played.add('beat')
    return played
  }
  let vocal = false
  let starPower = [false, false, false, false]
  let leds = 0
  let fog = false
  for (const step of ordered) {
    if (step.starPower) {
      const now = starPower.map((_, player) => step.starPower[player] === true)
      now.forEach((on, player) => {
        if (on !== starPower[player]) played.add(`star-power-${player + 1}-${on ? 'on' : 'off'}`)
      })
      starPower = now
    }
    if (step.ledBanks) {
      const { red, green, blue, yellow } = step.ledBanks
      const mask = (red | green | blue | yellow) & 0xff
      for (let position = 0; position < 8; position++) {
        const was = (leds & (1 << position)) !== 0
        const lit = (mask & (1 << position)) !== 0
        if (lit && !was) played.add(`led-${position + 1}`)
        if (was && !lit) played.add(`led-${position + 1}-off`)
      }
      leds = mask
    }
    if (step.fog !== undefined && step.fog !== fog) {
      played.add(step.fog ? 'fog-on' : 'fog-off')
      fog = step.fog
    }
    if (step.event === 'vocal-note' || step.event === 'vocal-note-off') {
      const singing = step.event === 'vocal-note'
      if (singing !== vocal) played.add(step.event)
      vocal = singing
    } else if (step.event !== undefined) {
      played.add(step.event)
      if (step.event.startsWith('keyframe-')) played.add('keyframe')
    }
  }
  return played
}

/**
 * @param {unknown} graph a cue or effect as its library file holds it
 * @param {ReadonlySet<string>} vocabulary every event name of its domain
 * @returns {{ nodes: Array<{ id: string, eventType: string }>, literals: string[] }} its event
 *   nodes, and each literal value that names an event, sorted, as an action's wait and an effect
 *   parameter passed to a wait name them
 */
function eventsListenedFor(graph, vocabulary) {
  /** @type {Array<{ id: string, eventType: string }>} */
  const nodes = []
  /** @type {Set<string>} */
  const literals = new Set()
  const visit = (/** @type {unknown} */ node) => {
    if (Array.isArray(node)) {
      node.forEach(visit)
      return
    }
    if (!node || typeof node !== 'object') return
    const record = /** @type {Record<string, unknown>} */ (node)
    if (record.type === 'event' && typeof record.eventType === 'string') {
      nodes.push({ id: String(record.id), eventType: record.eventType })
    }
    if (
      record.source === 'literal' &&
      typeof record.value === 'string' &&
      vocabulary.has(record.value)
    ) {
      literals.add(record.value)
    }
    Object.values(record).forEach(visit)
  }
  visit(graph)
  return { nodes, literals: [...literals].sort() }
}

/**
 * @param {unknown} graph @param {ReadonlySet<string>} vocabulary
 * @returns {string[]} every event type it listens for, by node or literal, sorted
 */
function eventTypesListenedFor(graph, vocabulary) {
  const { nodes, literals } = eventsListenedFor(graph, vocabulary)
  return [...new Set([...nodes.map(({ eventType }) => eventType), ...literals])].sort()
}

/**
 * @typedef {{ file: string, library: { group?: { id?: string },
 *   cues?: Array<Record<string, unknown>>,
 *   effects?: Array<Record<string, unknown>> } }} LibraryFile
 */

/**
 * An audio cue's event nodes count as played once its fixed run starts them, since whether a band
 * trigger or HFC gate fires depends on the frames it reads.
 * @param {{
 *   domain: 'yarg' | 'rb3' | 'audio',
 *   cues: LibraryFile[],
 *   effects: LibraryFile[],
 *   vocabulary: ReadonlySet<string>,
 *   nodesRun?: Map<string, ReadonlySet<string>>,
 * }} input `nodesRun` holds the nodes each audio cue's fixed run ran, by cue key
 * @returns {string[]} one problem per event a cue or effect listens for that the fixed run never
 *   plays, and per audio event node it never starts
 */
function unplayedEventProblems({ domain, cues, effects, vocabulary, nodesRun }) {
  /** @type {string[]} */
  const problems = []
  for (const { file, library } of cues) {
    const groupId = library.group?.id ?? file.replace(/\.json$/, '')
    const simulated = [
      ...cuesInLibrary(domain, file, library),
      ...motionCuesInLibrary(domain, file, library),
    ]
    simulated.forEach(({ key, cue }, index) => {
      const graph = library.cues?.[index]
      const played = eventsPlayed(domain, scenarioFor(domain, cue))
      const unplayed = (/** @type {string} */ event) =>
        `${key} listens for ${event}, which its fixed run never plays`
      if (domain !== 'audio') {
        for (const event of eventTypesListenedFor(graph, vocabulary)) {
          if (!played.has(event)) problems.push(unplayed(event))
        }
        return
      }
      const { nodes, literals } = eventsListenedFor(graph, vocabulary)
      const ran = nodesRun?.get(key)
      for (const { id, eventType } of nodes) {
        if (!ran?.has(`${groupId}:${graph?.id}:${id}`)) {
          problems.push(
            `${key} listens for ${eventType} at ${id}, which its fixed run never starts`,
          )
        }
      }
      for (const event of literals) {
        if (!played.has(event)) problems.push(unplayed(event))
      }
    })
  }
  const played = eventsPlayed(domain, SCENARIOS[domain])
  for (const { file, library } of effects) {
    for (const effect of library.effects ?? []) {
      for (const event of eventTypesListenedFor(effect, vocabulary)) {
        if (!played.has(event)) {
          problems.push(
            `${file} effect ${effect.id} listens for ${event}, which the ${domain} fixed run never plays`,
          )
        }
      }
    }
  }
  return problems
}

/** @param {string} text @returns {number} 32-bit FNV-1a */
function fnv1a(text) {
  let hash = 2166136261
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619)
  return hash >>> 0
}

/**
 * @param {string} key a cue key
 * @returns {() => number} a mulberry32 generator seeded from the key
 */
function seededRandom(key) {
  let state = fnv1a(key)
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * @typedef {{
 *   key: string,
 *   domain: string,
 *   library: string,
 *   cue: string,
 *   motion?: { groupId: string, cueId: string },
 *   rig?: Rig,
 *   seed?: string,
 * }} SimCue
 *   `motion` is a manual motion cue played beside the lighting cue, on moving heads. `rig` replaces
 *   the fixed rig's light counts, and `seed` is the key Math.random is seeded from, the run's own
 *   key when it has none.
 * @typedef {{ frontCount: number, backCount: number, strobeCount: number }} Rig
 */

/**
 * @param {string} domain
 * @param {string} fileName the library's file name
 * @param {{ group?: { id?: string }, cues?: Array<Record<string, unknown>> }} library parsed JSON
 * @returns {SimCue[]} its cues, or none for a motion library, which the simulator does not drive
 */
function cuesInLibrary(domain, fileName, library) {
  const id = library.group?.id ?? fileName.replace(/\.json$/, '')
  if (id.includes('motion')) return []
  return (library.cues ?? []).map((entry) => {
    const cue = String(entry.cueType ?? entry.cueTypeId ?? entry.id)
    return { key: `${domain}__${id}__${cue}`, domain, library: id, cue }
  })
}

/** The steady lighting cue each domain's motion cues run beside. */
const MOTION_BESIDE = {
  yarg: { library: 'yarg-stagekit', cue: 'Cool_Automatic' },
  rb3: { library: 'rb3-stagekit', cue: 'RB3' },
  audio: { library: 'audio-stagekit', cue: 'audio-sk-cool-auto' },
}

/**
 * @param {string} domain
 * @param {string} fileName the library's file name
 * @param {{ group?: { id?: string }, cues?: Array<Record<string, unknown>> }} library parsed JSON
 * @returns {SimCue[]} each cue of a motion library, run beside its domain's steady lighting cue,
 *   or none for a lighting library
 */
function motionCuesInLibrary(domain, fileName, library) {
  const id = library.group?.id ?? fileName.replace(/\.json$/, '')
  const beside = MOTION_BESIDE[/** @type {keyof typeof MOTION_BESIDE} */ (domain)]
  if (!id.includes('motion') || !beside) return []
  return (library.cues ?? []).map((entry) => {
    const cueId = String(entry.id)
    return {
      key: `${domain}__${id}__${cueId}`,
      domain,
      ...beside,
      motion: { groupId: id, cueId },
    }
  })
}

/**
 * @typedef {{ red: number, green: number, blue: number, intensity: number, opacity: number,
 *   blendMode: string, pan?: number, tilt?: number } | null} LightState
 * @typedef {{ timeMs: number, lights: Record<string, LightState> }} Sample
 * @typedef {{ lights: string[], changes: Record<string, Array<[number, string]>> }} Reduced
 */

/** @param {LightState} state @returns {string} */
function stateCode(state) {
  if (!state) return 'off'
  const { red, green, blue, intensity, opacity, blendMode, pan, tilt } = state
  const aim = pan === undefined && tilt === undefined ? '' : ` p${pan} t${tilt}`
  return `rgb ${red},${green},${blue} i${intensity} o${opacity} ${blendMode}${aim}`
}

/**
 * @param {Sample[]} samples the simulator's rows, in time order
 * @returns {Reduced} each light's states at the times they change, the first at the first row
 */
function reduceTimeline(samples) {
  const lights = samples.length > 0 ? Object.keys(samples[0].lights) : []
  /** @type {Record<string, Array<[number, string]>>} */
  const changes = Object.fromEntries(lights.map((light) => [light, []]))
  for (const { timeMs, lights: states } of samples) {
    for (const light of lights) {
      const code = stateCode(states[light] ?? null)
      const list = changes[light]
      if (list.length === 0 || list[list.length - 1][1] !== code) list.push([timeMs, code])
    }
  }
  return { lights, changes }
}

/** @param {string} text @param {number} length @returns {string} */
function digestOf(text, length) {
  return createHash('sha256').update(text).digest('hex').slice(0, length)
}

/** @typedef {{ digest: string, lights: string[], windows: string[] }} Fingerprint */

/**
 * @param {Reduced} reduced
 * @returns {Fingerprint} a digest of the whole timeline, one per light, and one per window of the
 *   changes that fall in it, so a moved digest can say which lights and when
 */
function fingerprintOf(reduced) {
  const windowCount = Math.ceil(SETTINGS.durationMs / SETTINGS.windowMs) + 1
  /** @type {string[][]} */
  const byWindow = Array.from({ length: windowCount }, () => [])
  for (const light of reduced.lights) {
    for (const [t, code] of reduced.changes[light]) {
      const index = Math.min(windowCount - 1, Math.floor(t / SETTINGS.windowMs))
      byWindow[index].push(`${light}@${t}=${code}`)
    }
  }
  return {
    digest: digestOf(JSON.stringify(reduced), 12),
    lights: reduced.lights.map((light) => digestOf(JSON.stringify(reduced.changes[light]), 6)),
    windows: byWindow.map((entries) => digestOf(entries.join('\n'), 4)),
  }
}

function settingsLine() {
  const s = SETTINGS
  return (
    `duration ${s.durationMs} bpm ${s.bpm} front ${s.frontCount} back ${s.backCount}` +
    ` strobe ${s.strobeCount} level ${s.level} window ${s.windowMs} sampling ${s.sampling}`
  )
}

const NOTES = [
  'Auto-generated: seeded bundled-cue simulations. Each line holds the cue, its timeline digest, a digest per light in rig order and a digest per window.',
  'A key ending @front/back/strobe is the same cue run on that smaller rig.',
  'Rewrite with `npm run cue-sim:check -- --write` in the commit whose cue or engine change moved them.',
]

/**
 * @param {Map<string, Fingerprint>} entries by cue key
 * @returns {string} the committed list, sorted by key
 */
function renderList(entries) {
  return `${[settingsLine(), ...NOTES, ...entryLines(entries)].join('\n')}\n`
}

/** @param {Map<string, Fingerprint>} entries @returns {string[]} one line per cue, sorted by key */
function entryLines(entries) {
  return [...entries]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, fp]) => `${key} ${fp.digest} ${fp.lights.join('.')} ${fp.windows.join('.')}`)
}

/**
 * @param {string | null} text a fingerprint list, or null for none
 * @returns {string | null} what the list records: its settings line, its entries sorted by key, and
 *   any line that does not parse, trimmed and sorted. Lists that hold the same fingerprints read the
 *   same however their lines are ordered or spaced.
 */
function listContent(text) {
  if (text === null) return null
  const { entries, malformed } = parseList(text)
  const settings = text.trim().split(/\r?\n/)[0].trim()
  const unparsed = malformed.map((line) => line.trim()).sort()
  return [settings, ...entryLines(entries), ...unparsed].join('\n')
}

/**
 * @param {string} text the committed list
 * @returns {{ settingsMatch: boolean, entries: Map<string, Fingerprint>, malformed: string[] }}
 */
function parseList(text) {
  const lines = text.trim().split(/\r?\n/)
  /** @type {Map<string, Fingerprint>} */
  const entries = new Map()
  /** @type {string[]} */
  const malformed = []
  for (const line of lines.slice(1)) {
    if (line.trim() === '' || NOTES.includes(line)) continue
    const match = /^(\S+) ([0-9a-f]{12}) ([0-9a-f.]+) ([0-9a-f.]+)$/.exec(line)
    if (match) {
      entries.set(match[1], {
        digest: match[2],
        lights: match[3].split('.'),
        windows: match[4].split('.'),
      })
    } else {
      malformed.push(line)
    }
  }
  return { settingsMatch: lines[0] === settingsLine(), entries, malformed }
}

/**
 * @param {Map<string, Fingerprint>} expected the committed list
 * @param {Map<string, Fingerprint>} actual this run
 * @returns {{ moved: string[], added: string[], missing: string[] }} cue keys, sorted
 */
function compareFingerprints(expected, actual) {
  const sorted = (/** @type {string[]} */ keys) => keys.sort()
  return {
    moved: sorted(
      [...actual.keys()].filter(
        (key) => expected.has(key) && expected.get(key)?.digest !== actual.get(key)?.digest,
      ),
    ),
    added: sorted([...actual.keys()].filter((key) => !expected.has(key))),
    missing: sorted([...expected.keys()].filter((key) => !actual.has(key))),
  }
}

/**
 * Cue types whose fixed run lights nothing by design: each reacts to the cue played before it, and
 * the fixed run plays none.
 */
const DARK_BY_DESIGN = new Set(['Silhouettes_Spotlight'])

/** @param {string} code a light state as stateCode writes it @returns {boolean} */
function showsLight(code) {
  const match = /^rgb ([\d.]+),([\d.]+),([\d.]+) i([\d.]+) o([\d.]+)/.exec(code)
  if (!match) return false
  const [red, green, blue, intensity, opacity] = match.slice(1).map(Number)
  return red + green + blue > 0 && intensity > 0 && opacity > 0
}

/**
 * @param {Reduced} timeline
 * @param {(light: string) => boolean} [counts] which lights count, every light by default
 * @returns {boolean} whether a light that counts shows light at some row
 */
function lightsSomething(timeline, counts = () => true) {
  return timeline.lights.some(
    (light) => counts(light) && timeline.changes[light].some(([, code]) => showsLight(code)),
  )
}

/**
 * @param {{
 *   cues: SimCue[],
 *   reduced: Map<string, Reduced>,
 *   bases: Array<{ against: string, keys: Set<string> }>,
 * }} run the cues simulated, their timelines, and the cue keys each base's list holds
 * @returns {string[]} one problem per cue a base does not hold whose fixed run lights no light,
 *   unless its cue type is dark by design
 */
function darkNewCueProblems({ cues, reduced, bases }) {
  /** @type {string[]} */
  const problems = []
  for (const { key, cue } of cues) {
    if (DARK_BY_DESIGN.has(cue)) continue
    const newSince = bases.find(({ keys }) => !keys.has(key))
    const timeline = reduced.get(key)
    if (!newSince || !timeline) continue
    if (!lightsSomething(timeline)) {
      problems.push(`${key}: new since ${newSince.against}, and its fixed run lights nothing`)
    }
  }
  return problems
}

/**
 * The smaller rigs each lighting cue also runs on, with its fixed run's scenario, tempo, level,
 * length and seed: the two-light minimum, two rows of three, and a front row of five alone. Their
 * fingerprints are recorded beside the fixed run's.
 */
const SMALL_RIGS = [
  { frontCount: 2, backCount: 0, strobeCount: 0 },
  { frontCount: 3, backCount: 3, strobeCount: 0 },
  { frontCount: 5, backCount: 0, strobeCount: 0 },
]

/** @param {Rig} rig @returns {string} */
function rigName({ frontCount, backCount, strobeCount }) {
  return `${frontCount} front, ${backCount} back and ${strobeCount} strobe lights`
}

/**
 * @param {string} key a cue key @param {Rig} rig
 * @returns {string} the key of its run on `rig`, with the front, back and strobe light counts
 */
function smallRigKey(key, { frontCount, backCount, strobeCount }) {
  return `${key}@${frontCount}/${backCount}/${strobeCount}`
}

/**
 * @param {SimCue} cue
 * @returns {boolean} whether the small rigs run it: a lighting cue, not a motion cue
 */
function runsOnSmallRigs({ motion }) {
  return !motion
}

/**
 * @param {SimCue[]} cues the cues the fixed run simulates
 * @returns {SimCue[]} a run of each lighting cue on each small rig
 */
function smallRigRuns(cues) {
  return cues
    .filter(runsOnSmallRigs)
    .flatMap((cue) =>
      SMALL_RIGS.map((rig) => ({ ...cue, key: smallRigKey(cue.key, rig), rig, seed: cue.key })),
    )
}

/** The rows a cue is held to, each with its light count in a rig. */
const ROWS = /** @type {const} */ ([
  ['front', 'frontCount'],
  ['back', 'backCount'],
])

/** @param {string} row @returns {(light: string) => boolean} whether a light id is in `row` */
function inRow(row) {
  return (light) => light.startsWith(`${row}-`)
}

/**
 * The palette as the app draws it (colorMap in dmxHelpers.ts), one name per hue: purple reads as
 * magenta, teal as cyan and vermilion as red. Black and transparent show no light.
 */
const PALETTE = {
  red: [255, 0, 0],
  orange: [255, 127, 0],
  amber: [255, 191, 0],
  yellow: [255, 255, 0],
  chartreuse: [127, 255, 0],
  green: [0, 255, 0],
  cyan: [0, 255, 255],
  blue: [0, 0, 255],
  violet: [138, 43, 226],
  magenta: [255, 0, 255],
  white: [255, 255, 255],
}
const SAME_HUE = { purple: 'magenta', teal: 'cyan', vermilion: 'red' }

/** @param {number[]} rgb @returns {number | null} its hue in degrees, or null when it is grey */
function hueOf([red, green, blue]) {
  const max = Math.max(red, green, blue)
  const spread = max - Math.min(red, green, blue)
  // A light within a quarter of its brightest channel on every channel reads as white.
  if (spread <= max / 4) return null
  const hue =
    max === red
      ? (green - blue) / spread
      : max === green
        ? (blue - red) / spread + 2
        : (red - green) / spread + 4
  return (hue * 60 + 360) % 360
}

const HUES = Object.entries(PALETTE).flatMap(([name, rgb]) => {
  const hue = hueOf(rgb)
  return hue === null ? [] : [{ name, hue }]
})

/**
 * @param {number[]} rgb a lit colour
 * @returns {string} the palette name nearest its hue, or white when it has none
 */
function colourName(rgb) {
  const hue = hueOf(rgb)
  if (hue === null) return 'white'
  const away = (/** @type {number} */ other) => {
    const apart = Math.abs(other - hue)
    return Math.min(apart, 360 - apart)
  }
  return HUES.reduce((near, next) => (away(next.hue) < away(near.hue) ? next : near)).name
}

/**
 * @param {unknown} graph a cue as its library file holds it
 * @returns {string[]} each palette colour it names anywhere, by its palette name, sorted
 */
function coloursNamed(graph) {
  /** @type {Set<string>} */
  const named = new Set()
  const visit = (/** @type {unknown} */ node) => {
    if (typeof node === 'string') {
      const name = SAME_HUE[/** @type {keyof typeof SAME_HUE} */ (node)] ?? node
      if (Object.hasOwn(PALETTE, name)) named.add(name)
    } else if (Array.isArray(node)) {
      node.forEach(visit)
    } else if (node && typeof node === 'object') {
      Object.values(node).forEach(visit)
    }
  }
  visit(graph)
  return [...named].sort()
}

/**
 * @param {string} domain
 * @param {string} fileName the library's file name
 * @param {{ group?: { id?: string }, cues?: Array<Record<string, unknown>> }} library parsed JSON
 * @returns {Array<[string, string[]]>} the colours each lighting cue names, by cue key
 */
function cueColours(domain, fileName, library) {
  return cuesInLibrary(domain, fileName, library).map(({ key }, index) => [
    key,
    coloursNamed(library.cues?.[index]),
  ])
}

/**
 * The colours a light state shows. A colour added over another that reads as neither of the
 * cue's own colours shows each of the cue's colours it holds, as cyan holds a green chase and
 * a blue one. A mix that reads as one of the cue's colours, or as white, shows only itself.
 * @param {string} code a light state as stateCode writes it
 * @param {ReadonlySet<string>} named the colours the cue names
 * @returns {string[]}
 */
function coloursShown(code, named) {
  const match = /^rgb ([\d.]+),([\d.]+),([\d.]+) i([\d.]+) o([\d.]+) (\S+)/.exec(code)
  if (!match || !showsLight(code)) return []
  const rgb = match.slice(1, 4).map(Number)
  const name = colourName(rgb)
  if (match[6] !== 'add' || name === 'white' || named.has(name)) return [name]
  const max = Math.max(...rgb)
  const parts = [...named].filter(
    (colour) =>
      colour !== 'white' &&
      PALETTE[/** @type {keyof typeof PALETTE} */ (colour)].every(
        (level, channel) => level <= (rgb[channel] / max) * 255 + 1,
      ),
  )
  return [name, ...parts]
}

/**
 * @param {Reduced} timeline
 * @param {(light: string) => boolean} counts which lights count
 * @param {ReadonlySet<string>} named the colours the cue names
 * @returns {Map<string, number>} how long the lights that count show each colour, summed, in ms
 */
function colourTimes(timeline, counts, named) {
  /** @type {Map<string, number>} */
  const times = new Map()
  for (const light of timeline.lights.filter(counts)) {
    const changes = timeline.changes[light]
    changes.forEach(([at, code], index) => {
      const until = index + 1 < changes.length ? changes[index + 1][0] : SETTINGS.durationMs
      for (const colour of coloursShown(code, named)) {
        times.set(colour, (times.get(colour) ?? 0) + Math.max(until - at, 1))
      }
    })
  }
  return times
}

/**
 * What a cue's fixed run shows that it leaves out on a smaller rig by design, by cue key.
 * @type {Record<string, { rows?: string[], colours?: string[] }>}
 */
const SMALL_RIG_BY_DESIGN = {
  // Red joins these searchlights on 8 lights or more, as each description says.
  'yarg__yarg-stagekit__Searchlights': { colours: ['red'] },
  'yarg__yarg-wash__Searchlights': { colours: ['red'] },
  // Star power lights the back row only when it has a light for each player.
  'yarg__yarg-stagekit__StarPower': { rows: ['back'] },
}

/**
 * @typedef {{ gap: string, message: string }} SmallRigProblem `gap` names the run on the small rig
 *   and the row or colour it leaves out, as a line of the known-gaps list names it
 */

/**
 * A lighting cue is held, on each small rig, to the rows of that rig its fixed run lights, and to
 * each colour the cue names that its fixed run shows in those rows for a window's length or more
 * in all. Each row must show light and each colour must show at some time. The small rigs have no
 * strobe lights and two have no back row, so a cue that draws on the strobe group alone is held to
 * nothing, and one that lights the back row alone is held to the rig with a back row.
 * @param {{ cues: SimCue[], reduced: Map<string, Reduced>, colours: Map<string, string[]> }} run
 *   the cues the fixed run simulates, the timelines of their fixed runs and their small-rig runs by
 *   key, and the colours each cue names by key
 * @returns {SmallRigProblem[]} one per row and per colour a small rig leaves out, unless its cue
 *   type is dark by design or SMALL_RIG_BY_DESIGN allows it
 */
function smallRigProblems({ cues, reduced, colours }) {
  /** @type {SmallRigProblem[]} */
  const problems = []
  for (const cue of cues.filter(runsOnSmallRigs)) {
    const fixed = reduced.get(cue.key)
    if (DARK_BY_DESIGN.has(cue.cue) || !fixed) continue
    const named = new Set(colours.get(cue.key) ?? [])
    const allowed = SMALL_RIG_BY_DESIGN[cue.key] ?? {}
    for (const rig of SMALL_RIGS) {
      const key = smallRigKey(cue.key, rig)
      const timeline = reduced.get(key)
      const held = ROWS.filter(
        ([row, count]) => rig[count] > 0 && lightsSomething(fixed, inRow(row)),
      ).map(([row]) => row)
      if (!timeline || held.length === 0) continue
      const dark = held.filter((row) => !lightsSomething(timeline, inRow(row)))
      const unlit = dark.filter((row) => !allowed.rows?.includes(row))
      for (const row of unlit) {
        problems.push({
          gap: `${key} row ${row}`,
          message: `${cue.key}: its fixed run lights the ${row} row, which stays dark on ${rigName(rig)}`,
        })
      }
      // A row that stays dark shows none of its colours, so its row gap says it all.
      if (unlit.length > 0) continue
      const shows = held.filter((row) => !dark.includes(row))
      const counts = (/** @type {string} */ light) => shows.some((row) => inRow(row)(light))
      const shown = colourTimes(timeline, counts, named)
      const wanted = [...colourTimes(fixed, counts, named)]
        .filter(([colour, ms]) => named.has(colour) && ms >= SETTINGS.windowMs)
        .map(([colour]) => colour)
        .sort()
      for (const colour of wanted) {
        if (allowed.colours?.includes(colour) || shown.has(colour)) continue
        problems.push({
          gap: `${key} colour ${colour}`,
          message: `${cue.key}: its fixed run shows ${colour}, which never shows on ${rigName(rig)}`,
        })
      }
    }
  }
  return problems
}

/** A line of the known-gaps list: a small-rig run and the row or colour it leaves out. */
const GAP_LINE = /^\S+@\d+\/\d+\/\d+ (?:row (?:front|back)|colour [a-z]+)$/

/**
 * @param {string} text the known-gaps list: comment lines start with `#`
 * @returns {{ gaps: Set<string>, malformed: string[] }}
 */
function parseKnownGaps(text) {
  /** @type {Set<string>} */
  const gaps = new Set()
  /** @type {string[]} */
  const malformed = []
  for (const line of text.split(/\r?\n/).map((entry) => entry.trim())) {
    if (line === '' || line.startsWith('#')) continue
    if (GAP_LINE.test(line)) gaps.add(line)
    else malformed.push(line)
  }
  return { gaps, malformed }
}

/**
 * @param {SmallRigProblem[]} problems this run's
 * @param {ReadonlySet<string>} known the known-gaps list
 * @returns {{ unlisted: SmallRigProblem[], fixed: string[] }} the problems the list does not name,
 *   and the listed gaps this run no longer shows, sorted
 */
function compareGaps(problems, known) {
  const found = new Set(problems.map(({ gap }) => gap))
  return {
    unlisted: problems.filter(({ gap }) => !known.has(gap)),
    fixed: [...known].filter((gap) => !found.has(gap)).sort(),
  }
}

/** How many of a light's changes in the first differing window are printed. */
const SHOWN_CHANGES = 6

/**
 * @param {string} key
 * @param {Fingerprint} expected the committed fingerprint
 * @param {Fingerprint} actual this run's fingerprint
 * @param {Reduced} reduced this run's timeline
 * @returns {string[]} where the timeline first differs, and what each changed light shows there now
 */
function describeMove(key, expected, actual, reduced) {
  const window = actual.windows.findIndex((digest, i) => digest !== expected.windows[i])
  const lines = [`${key}:`]
  if (window < 0) {
    lines.push('  the timeline differs, but no window or light digest points to where')
    return lines
  }
  const from = window * SETTINGS.windowMs
  const to = from + SETTINGS.windowMs
  lines.push(`  first differs between ${from} and ${to} ms`)
  const changed = reduced.lights.filter((_, i) => actual.lights[i] !== expected.lights[i])
  if (changed.length === 0) lines.push('  no single light digest moved')
  for (const light of changed) {
    const changes = reduced.changes[light]
    const held = changes.filter(([t]) => t < from).pop()
    const inWindow = changes.filter(([t]) => t >= from && t < to)
    const shown = [
      ...(held ? [`held ${held[1]}`] : []),
      ...inWindow.slice(0, SHOWN_CHANGES).map(([t, code]) => `${t} ms ${code}`),
      ...(inWindow.length > SHOWN_CHANGES ? [`${inWindow.length - SHOWN_CHANGES} more`] : []),
    ]
    lines.push(`  ${light} now: ${shown.join(', ')}`)
  }
  return lines
}

/**
 * @param {Array<{ path: string, base: string | null, current: string | null }>} files a bundled
 *   cue or effect file at the base and in the working tree, null where it does not exist
 * @returns {string[]} one problem per file whose content changed without its cueVersion rising
 */
function cueVersionProblems(files) {
  /** @type {string[]} */
  const problems = []
  for (const { path, base, current } of files) {
    if (base === null || current === null) continue
    let before
    let after
    try {
      before = versioned(base)
      after = versioned(current)
    } catch (error) {
      problems.push(`${path}: not valid JSON (${error instanceof Error ? error.message : error})`)
      continue
    }
    if (before.body !== after.body && after.version <= before.version) {
      problems.push(
        `${path}: content changed but cueVersion is ${after.version}, not above the base's ${before.version}`,
      )
    }
  }
  return problems
}

/**
 * @typedef {{ localRef: string, localSha: string, remoteRef: string, remoteSha: string }} PushedRef
 * @typedef {{ what: string, commit: string | null, base: string, against: string }} VersionBase
 *   `commit` is the commit whose files are compared, or null for the working tree
 * @typedef {{
 *   pushed: PushedRef[] | null,
 *   staged: boolean,
 *   namedBase: string | undefined,
 *   hasCommit: (sha: string) => boolean,
 *   upstreamOf: (ref: string) => string | null,
 *   mergeBase: (commit: string, other: string) => string | null,
 *   commitOf: (ref: string) => string | null,
 *   releaseBefore: (commit: string) => string | null,
 * }} VersionBaseInput
 *   `upstreamOf` names the ref a branch, or HEAD, tracks, and `releaseBefore` the last release tag
 *   before `commit`, or null when there is none
 */

/**
 * What the cueVersion guard compares bundled files against. Without the refs of a push, the working
 * tree is held to its workingTreeBases in coverageThresholdCore.cjs, and the staged changes to the
 * last commit alone. With them, as the pre-push hook gives them, each pushed commit is held to
 * what the remote already has, or to its branchBase when the remote has nothing for it yet. A new
 * release tag is held to its releaseBases, as CI holds it. A named base, which CI gives as
 * the commit it last passed on for a push or the target of a pull request, also holds the working
 * tree to each base namedBases in coverageThresholdCore.cjs gives that it is not held to already,
 * as the coverage guard holds it.
 * A base that cannot be found is a problem, so the guard never passes having compared nothing.
 * @param {VersionBaseInput} input
 * @returns {{ bases: VersionBase[], problems: string[], notes: string[] }} `notes` says when a
 *   named base was read as the all-zero id
 */
function cueVersionBases({
  pushed,
  staged,
  namedBase,
  hasCommit,
  upstreamOf,
  mergeBase,
  commitOf,
  releaseBefore,
}) {
  /** @type {VersionBase[]} */
  const bases = []
  /** @type {string[]} */
  const problems = []
  const readers = { mergeBase, commitOf, releaseBefore }
  const notFound = (/** @type {string} */ what, /** @type {string} */ against) =>
    `${what}: found no commit at ${against} to compare bundled files with`
  if (pushed === null) {
    const treeBases = workingTreeBases({
      ...readers,
      upstream: upstreamOf('HEAD'),
      named: Boolean(namedBase),
    })
    for (const { base, against } of staged ? treeBases.slice(0, 1) : treeBases) {
      if (base) bases.push({ what: 'the working tree', commit: null, base, against })
      else problems.push(notFound('the working tree', against))
    }
  } else {
    for (const ref of pushed) {
      if (!isMissingCommit(ref.remoteSha)) {
        if (hasCommit(ref.remoteSha)) {
          bases.push({
            what: ref.localRef,
            commit: ref.localSha,
            base: ref.remoteSha,
            against: `${ref.remoteRef} on the remote`,
          })
        } else {
          problems.push(
            `${ref.localRef}: ${ref.remoteRef} on the remote is at ${ref.remoteSha.slice(0, 8)}, which this clone does not have. Fetch it and push again.`,
          )
        }
        continue
      }
      const head = { ...readers, head: ref.localSha, name: 'it' }
      const held = isReleaseTag(ref.localRef)
        ? releaseBases(head)
        : [branchBase({ ...head, upstream: upstreamOf(ref.localRef) })]
      for (const { base, against } of held) {
        if (base) bases.push({ what: ref.localRef, commit: ref.localSha, base, against })
        else problems.push(notFound(ref.localRef, against))
      }
    }
  }
  /** @type {string[]} */
  const notes = []
  if (namedBase) {
    const named = namedBases({
      named: namedBase,
      variable: 'CUE_VERSION_BASE_REF',
      hasCommit,
      mergeBase,
      commitOf,
      releaseBefore,
    })
    if (named.note) notes.push(named.note)
    const held = new Set(bases.filter(({ commit }) => commit === null).map(({ base }) => base))
    for (const { base, against } of named.bases) {
      if (!base) {
        problems.push(notFound('the working tree', against))
      } else if (!held.has(base)) {
        held.add(base)
        bases.push({ what: 'the working tree', commit: null, base, against })
      }
    }
  }
  return { bases, problems, notes }
}

/**
 * @typedef {{
 *   path: string,
 *   base: string,
 *   commit: string | null,
 *   current: string,
 *   lastChange: (base: string | null, tip: string, path: string) => string | null,
 *   parentOf: (commit: string) => string | null,
 *   contentAt: (ref: string, path: string) => string | null,
 * }} PriorCopyInput
 *   `commit` is the commit whose copy is `current`, or null for the working tree. `lastChange`
 *   names the last commit after `base`, or in all history when `base` is null, up to `tip` that
 *   changed the file, `parentOf` a commit's first parent, and `contentAt` reads the file as a
 *   commit holds it, or null when it holds none.
 */

/**
 * The copy a bundled file the base does not have is held to: HEAD's when the working tree changes
 * it, or else the one before the last commit since the base that changed it. A file that copy
 * lacks was re-added, and is held to its copy before the commit that removed it.
 * @param {PriorCopyInput} input
 * @returns {{ at: string, content: string } | null} the commit that holds that copy, or HEAD, and
 *   its text, or null when the file has no earlier copy
 */
function priorCopy({ path, base, commit, current, lastChange, parentOf, contentAt }) {
  if (commit === null) {
    const head = contentAt('HEAD', path)
    if (head !== null && head !== current) return { at: 'HEAD', content: head }
  }
  const last = lastChange(base, commit ?? 'HEAD', path)
  const from = last === null ? commit ?? 'HEAD' : parentOf(last)
  if (from === null) return null
  const content = contentAt(from, path)
  if (content !== null) return last === null ? null : { at: from, content }
  const removed = lastChange(null, from, path)
  const before = removed === null ? null : parentOf(removed)
  const old = before === null ? null : contentAt(before, path)
  return before === null || old === null ? null : { at: before, content: old }
}

/**
 * @typedef {{ sha: string, parents: string[] }} MergeCommit
 * @typedef {{
 *   bases: VersionBase[],
 *   mergesIn: (base: string, commit: string | null) => MergeCommit[] | null,
 *   remergeTouchesList: (merge: string) => boolean | null,
 *   listAt: (commit: string) => string | null,
 *   accepted: Set<string>,
 * }} MergeFingerprintInput
 *   `mergesIn` lists the merges after `base` up to `commit`, or up to HEAD for the working tree.
 *   `remergeTouchesList` says whether the merge's list differs from git's own merge of its
 *   parents, and `listAt` reads the list a commit holds, or null when it holds none. Lists are
 *   compared by what they record, not by their text. `accepted` holds the full ids of merges the
 *   rule passes.
 */

/**
 * Merges in each compared range that record cue fingerprints of their own. A merge whose list
 * differs from git's merge of its parents and from every parent's list holds fingerprints no
 * commit recorded. A merge that keeps one parent's list, with the fingerprints re-recorded in a
 * commit after it, passes. Each merge is reported once, however many ranges hold it.
 * @param {MergeFingerprintInput} input
 * @returns {string[]}
 */
function fingerprintMergeProblems({ bases, mergesIn, remergeTouchesList, listAt, accepted }) {
  /** @type {string[]} */
  const problems = []
  const seen = new Set()
  for (const { what, commit, base, against } of bases) {
    const merges = mergesIn(base, commit)
    if (merges === null) {
      problems.push(`${what}: git could not list the merges since ${against} (${base.slice(0, 8)})`)
      continue
    }
    for (const { sha, parents } of merges) {
      if (seen.has(sha) || accepted.has(sha)) continue
      seen.add(sha)
      const touched = remergeTouchesList(sha)
      if (touched === false) continue
      if (touched === null) {
        problems.push(`${what}: git could not compare merge ${sha.slice(0, 8)} with its parents`)
        continue
      }
      const list = listContent(listAt(sha))
      if (parents.some((parent) => listContent(listAt(parent)) === list)) continue
      problems.push(
        `${what}: merge ${sha.slice(0, 8)} records cue fingerprints neither parent holds`,
      )
    }
  }
  return problems
}

module.exports = {
  SETTINGS,
  SIMULATOR_OPTIONS,
  SCENARIOS,
  scenarioFor,
  DOMAINS,
  unplayedEventProblems,
  seededRandom,
  cuesInLibrary,
  motionCuesInLibrary,
  reduceTimeline,
  fingerprintOf,
  renderList,
  parseList,
  listContent,
  compareFingerprints,
  describeMove,
  darkNewCueProblems,
  SMALL_RIGS,
  smallRigRuns,
  PALETTE,
  colourName,
  coloursNamed,
  cueColours,
  smallRigProblems,
  parseKnownGaps,
  compareGaps,
  cueVersionProblems,
  cueVersionBases,
  priorCopy,
  fingerprintMergeProblems,
}
