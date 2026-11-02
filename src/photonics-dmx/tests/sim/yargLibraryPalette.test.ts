import { describe, expect, it } from '@jest/globals'
import * as fs from 'fs'
import * as path from 'path'
import { isColor, type Color } from '../../types/lighting'

const YARG_CUES = path.resolve(__dirname, '../../../../resources/defaults/node-data/cues/yarg')

/** The colours each YARG cue type draws from, Large and Small venues together. */
const PALETTE: Record<string, readonly Color[]> = {
  Menu: ['blue'],
  Intro: ['green'],
  Silhouettes: ['green'],
  Flare_Fast: ['blue', 'cyan'],
  Flare_Slow: ['white'],
  Score: ['red', 'yellow', 'blue'],
  Warm_Automatic: ['red', 'yellow'],
  Warm_Manual: ['red', 'yellow'],
  Cool_Automatic: ['blue', 'green'],
  Cool_Manual: ['blue', 'green'],
  Harmony: ['yellow', 'red', 'cyan'],
  Searchlights: ['yellow', 'red'],
  Sweep: ['red', 'yellow', 'blue', 'green'],
  BigRockEnding: ['red', 'green', 'yellow', 'blue'],
  Default: ['blue', 'yellow'],
  Stomp: ['yellow', 'red', 'green'],
  Dischord: ['yellow', 'green', 'blue'],
  Frenzy: ['red', 'blue', 'yellow', 'green'],
  Silhouettes_Spotlight: ['green', 'white'],
  StarPower: ['white'],
  Verse: ['blue', 'yellow'],
  Chorus: ['red', 'yellow'],
  Strobe_Slow: [],
  Strobe_Medium: [],
  Strobe_Fast: [],
  Strobe_Fastest: [],
}

/** The drum-red flash, the vocal overlay and the star power flame. */
const ACCENTS: Record<string, readonly Color[]> = {
  Default: ['red'],
  Dischord: ['red'],
  Silhouettes_Spotlight: ['red', 'blue'],
  StarPower: ['orange'],
}

/** The off states, and the white of Flare_Slow, star power and the neutral sweeps. */
const EVERYWHERE: readonly Color[] = ['black', 'transparent', 'white']

/** Fallback cross-fades through random colours. */
const UNAUDITED = new Set(['Fallback'])

/** Looks a library writes outside its cue type's row, as `file/cue id/colour`. */
const KNOWN_EXCEPTIONS = new Set<string>([
  // Alt 1 Harmony's Small venue green and blue single chases.
  'stage-kit-alt-1.json/cue-sk-alt1-harmony/green',
  'stage-kit-alt-1.json/cue-sk-alt1-harmony/blue',
  // Alt 1 Searchlights' Large venue blue second chase.
  'stage-kit-alt-1.json/cue-sk-alt1-searchlights/blue',
  // Fade Menu's calm blue and teal drift.
  'yarg-fade.json/cue-fade-menu/teal',
  // Fade Harmony's cool blue to green front cross-fade.
  'yarg-fade.json/cue-fade-harmony/blue',
  'yarg-fade.json/cue-fade-harmony/green',
  // Fade Frenzy's scrolling rainbow, which includes orange.
  'yarg-fade.json/cue-fade-frenzy/orange',
])

const COLOUR_KEYS = new Set([
  'color',
  'startColor',
  'endColor',
  'color1',
  'color2',
  'color3',
  'color4',
  'lowColor',
  'dualModeSolidColor',
  'colorName',
])

interface VariableJson {
  name: string
  type: string
  initialValue?: unknown
}
interface CueJson {
  id: string
  cueType?: string
  kind?: string
  nodes?: unknown
  variables?: VariableJson[]
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const literalString = (value: unknown): string[] =>
  isRecord(value) && value.source === 'literal' && typeof value.value === 'string'
    ? [value.value]
    : []

/** Every literal string written under a colour key in a cue's node graph. */
function nodeColourLiterals(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(nodeColourLiterals)
  if (!isRecord(value)) return []
  return Object.entries(value).flatMap(([key, child]) => [
    ...(COLOUR_KEYS.has(key) ? literalString(child) : []),
    ...(key === 'color' && isRecord(child) ? literalString(child.name) : []),
    ...nodeColourLiterals(child),
  ])
}

function variableColourLiterals(variables: VariableJson[]): unknown[] {
  return variables.flatMap(({ type, initialValue }) => {
    if (type === 'color') return [initialValue]
    if (type === 'color-array' && Array.isArray(initialValue)) return initialValue
    return []
  })
}

function cueColours(cue: CueJson): Color[] {
  const literals = [
    ...nodeColourLiterals(cue.nodes),
    ...variableColourLiterals(cue.variables ?? []),
  ]
  return [...new Set(literals.filter(isColor))].sort()
}

const auditedCues = fs
  .readdirSync(YARG_CUES)
  .filter((file) => /^(yarg|stage-kit)-.*\.json$/.test(file))
  .sort()
  .flatMap((file) => {
    const parsed: { cues: CueJson[] } = JSON.parse(
      fs.readFileSync(path.join(YARG_CUES, file), 'utf8'),
    )
    return parsed.cues
      .filter((cue) => cue.kind === 'lighting')
      .map((cue): [string, string, string, CueJson] => [file, cue.id, cue.cueType ?? '', cue])
  })

describe('bundled YARG lighting libraries', () => {
  it('include the Stage Kit and the other bundled lighting groups', () => {
    expect([...new Set(auditedCues.map(([file]) => file))]).toEqual(
      expect.arrayContaining(['stage-kit-alt-1.json', 'yarg-fade.json', 'yarg-stagekit.json']),
    )
  })

  it.each(auditedCues.filter(([, , cueType]) => !UNAUDITED.has(cueType)))(
    '%s %s draws only from the %s palette',
    (file, cueId, cueType, cue) => {
      const palette = PALETTE[cueType]
      if (!palette) throw new Error(`${file} ${cueId} has cue type ${cueType}, which has no row`)
      const allowed = new Set([...palette, ...(ACCENTS[cueType] ?? []), ...EVERYWHERE])
      const outside = cueColours(cue).filter(
        (colour) => !allowed.has(colour) && !KNOWN_EXCEPTIONS.has(`${file}/${cueId}/${colour}`),
      )
      expect(outside).toEqual([])
    },
  )
})
