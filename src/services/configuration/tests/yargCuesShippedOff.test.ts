import * as fs from 'fs'
import * as path from 'path'
import { isPlainObject } from '../../../shared/plainObject'
import { CueType } from '../../../photonics-dmx/cues/types/cueTypeCatalog'
import { DEFAULT_PREFERENCES } from '../configurationDefaults'
import {
  CUE_DOMAINS,
  YARG_CUES_SHIPPED_OFF,
  createDefaultCueDomainPrefs,
  createDefaultCueDomains,
} from '../cueDomainTypes'

const SHIPPED_OFF = {
  'yarg-fade': ['Verse', 'Chorus'],
  'yarg-sweeps': ['Verse', 'Chorus'],
  'yarg-symmetry': ['Verse', 'Chorus'],
  'yarg-wash': ['Verse', 'Chorus'],
}

const YARG_LIBRARIES = path.join(__dirname, '../../../../resources/defaults/node-data/cues/yarg')

/** The song section cues a bundled library may ship turned off. */
const SECTION_CUES: readonly string[] = [CueType.Verse, CueType.Chorus]

/** Each bundled YARG lighting library's group id, with the cue types its cues carry. */
function bundledLightingLibraries(): Map<string, Set<string>> {
  const libraries = new Map<string, Set<string>>()
  for (const name of fs.readdirSync(YARG_LIBRARIES).filter((n) => n.endsWith('.json'))) {
    const file: unknown = JSON.parse(fs.readFileSync(path.join(YARG_LIBRARIES, name), 'utf-8'))
    if (!isPlainObject(file) || !isPlainObject(file.group) || !Array.isArray(file.cues)) continue
    const groupId = file.group.id
    const cueTypes = new Set<string>()
    for (const cue of file.cues) {
      if (isPlainObject(cue) && typeof cue.cueType === 'string') cueTypes.add(cue.cueType)
    }
    if (typeof groupId === 'string' && cueTypes.size > 0) libraries.set(groupId, cueTypes)
  }
  return libraries
}

describe('the cue domain defaults', () => {
  it('turn off Verse and Chorus in the four YARG libraries that carry them', () => {
    expect(createDefaultCueDomainPrefs('yarg').disabledCues).toEqual(SHIPPED_OFF)
    expect(createDefaultCueDomains().yarg.disabledCues).toEqual(SHIPPED_OFF)
    expect(DEFAULT_PREFERENCES.cueDomains.yarg.disabledCues).toEqual(SHIPPED_OFF)
  })

  it.each(CUE_DOMAINS.filter((domain) => domain !== 'yarg'))(
    'turn off nothing in the %s domain',
    (domain) => {
      expect(createDefaultCueDomainPrefs(domain).disabledCues).toEqual({})
      expect(createDefaultCueDomains()[domain].disabledCues).toEqual({})
    },
  )

  it('give each call its own map and lists', () => {
    const first = createDefaultCueDomainPrefs('yarg').disabledCues
    const second = createDefaultCueDomainPrefs('yarg').disabledCues
    const all = createDefaultCueDomains().yarg.disabledCues
    expect(second).not.toBe(first)
    expect(all).not.toBe(first)
    for (const groupId of Object.keys(SHIPPED_OFF)) {
      expect(second[groupId]).not.toBe(first[groupId])
      expect(first[groupId]).not.toBe(YARG_CUES_SHIPPED_OFF[groupId])
    }
    first['yarg-fade'].push('Intro')
    first.mine = ['Verse']
    expect(createDefaultCueDomainPrefs('yarg').disabledCues).toEqual(SHIPPED_OFF)
    expect(second).toEqual(SHIPPED_OFF)
    expect(YARG_CUES_SHIPPED_OFF).toEqual(SHIPPED_OFF)
  })

  it.each<[string, Record<string, string[]>]>([
    ['with Verse back on in Fade Based', { 'yarg-fade': ['Chorus'] }],
    ['with no Fade Based entry', { 'yarg-wash': ['Verse', 'Chorus'] }],
    ['with nothing off', {}],
  ])('keep a disabled-cue map they are given whole, %s', (_, disabledCues) => {
    const built = createDefaultCueDomainPrefs('yarg', { disabledCues })
    expect(built.disabledCues).toEqual(disabledCues)
    expect(built.disabledCues).not.toBe(disabledCues)
  })
})

describe('the YARG cues shipped off', () => {
  const libraries = bundledLightingLibraries()

  it('are checked against the bundled lighting libraries', () => {
    expect(libraries.has('yarg-stagekit')).toBe(true)
    expect(libraries.has('yarg-motion-default')).toBe(false)
  })

  it('list Verse and Chorus for every bundled library that carries them', () => {
    const missing: Record<string, string[]> = {}
    for (const [groupId, cueTypes] of libraries) {
      const listed: readonly string[] = YARG_CUES_SHIPPED_OFF[groupId] ?? []
      const unlisted = SECTION_CUES.filter((t) => cueTypes.has(t) && !listed.includes(t))
      if (unlisted.length > 0) missing[groupId] = unlisted
    }
    expect(missing).toEqual({})
  })

  it('name only groups and cue types the bundled libraries have', () => {
    const unknown: Record<string, string[]> = {}
    for (const [groupId, listed] of Object.entries(YARG_CUES_SHIPPED_OFF)) {
      const cueTypes = libraries.get(groupId)
      const absent = listed.filter((t) => !cueTypes?.has(t))
      if (absent.length > 0) unknown[groupId] = absent
    }
    expect(unknown).toEqual({})
  })
})
