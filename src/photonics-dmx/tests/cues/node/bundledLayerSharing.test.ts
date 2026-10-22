import { describe, expect, it } from '@jest/globals'
import * as fs from 'fs'
import * as path from 'path'

const NODE_DATA = path.resolve(__dirname, '../../../../../resources/defaults/node-data')

interface ValueJson {
  source?: string
  value?: unknown
  name?: string
}
interface ActionJson {
  layer?: ValueJson
}
interface RaiserJson {
  effectId: string
  parameterValues?: Record<string, ValueJson>
}
interface EffectJson {
  id: string
  variables?: { name: string; isParameter?: boolean; initialValue?: unknown }[]
  nodes?: { actions?: ActionJson[] }
}
interface CueJson {
  id: string
  cueType?: string
  style?: string
  kind?: string
  effects?: { effectId: string; effectFileId: string }[]
  nodes?: { actions?: ActionJson[]; effectRaisers?: RaiserJson[] }
}

const jsonFiles = (dir: string): string[] =>
  fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.json'))

const effects = new Map<string, EffectJson>()
for (const file of jsonFiles(path.join(NODE_DATA, 'effects'))) {
  const parsed: { group: { id: string }; effects: EffectJson[] } = JSON.parse(
    fs.readFileSync(path.join(NODE_DATA, 'effects', file), 'utf8'),
  )
  for (const effect of parsed.effects) {
    effects.set(`${parsed.group.id}/${effect.id}`, effect)
  }
}

const literalNumber = (value: ValueJson | undefined): number[] =>
  value?.source === 'literal' && typeof value.value === 'number' ? [value.value] : []

/**
 * The literal layers an effect raiser writes: the effect's literal action layers, and each layer
 * its actions read from a parameter, as the raiser sets it or from the parameter's initial value.
 */
function raisedLayers(cue: CueJson, raiser: RaiserJson): number[] {
  const declared = cue.effects?.find((e) => e.effectId === raiser.effectId)
  const effect = declared && effects.get(`${declared.effectFileId}/${declared.effectId}`)
  if (!effect) throw new Error(`${cue.id} raises ${raiser.effectId}, which no bundled file holds`)
  return (effect.nodes?.actions ?? []).flatMap(({ layer }) => {
    if (layer?.source !== 'variable') return literalNumber(layer)
    const parameter = effect.variables?.find((v) => v.isParameter && v.name === layer.name)
    if (!parameter) return []
    const given = raiser.parameterValues?.[parameter.name]
    if (given) return literalNumber(given)
    return typeof parameter.initialValue === 'number' ? [parameter.initialValue] : []
  })
}

function literalLayers(cue: CueJson): Set<number> {
  return new Set([
    ...(cue.nodes?.actions ?? []).flatMap(({ layer }) => literalNumber(layer)),
    ...(cue.nodes?.effectRaisers ?? []).flatMap((raiser) => raisedLayers(cue, raiser)),
  ])
}

const isStrobe = (cue: CueJson): boolean =>
  cue.style === 'strobe' || (cue.cueType ?? '').startsWith('Strobe_')

/** The looks a library runs at once: a strobe over any other look, a secondary over a primary. */
function concurrentPairs(cues: CueJson[]): [CueJson, CueJson][] {
  const looks = cues.filter((cue) => cue.kind === 'lighting')
  const strobes = looks.filter(isStrobe)
  const others = looks.filter((cue) => !isStrobe(cue))
  const primaries = others.filter((cue) => cue.style === 'primary')
  const secondaries = others.filter((cue) => cue.style === 'secondary')
  return [
    ...strobes.flatMap((strobe) => others.map((look): [CueJson, CueJson] => [strobe, look])),
    ...secondaries.flatMap((over) => primaries.map((under): [CueJson, CueJson] => [over, under])),
  ]
}

const libraries = jsonFiles(path.join(NODE_DATA, 'cues')).map((file) => {
  const parsed: { cues: CueJson[] } = JSON.parse(
    fs.readFileSync(path.join(NODE_DATA, 'cues', file), 'utf8'),
  )
  return { file, cues: parsed.cues }
})

describe('bundled cue libraries', () => {
  it('include libraries with looks that run over others', () => {
    const layered = libraries.filter(({ cues }) => concurrentPairs(cues).length > 0)

    expect(layered.map(({ file }) => file)).toEqual(
      expect.arrayContaining([
        path.join('audio', 'audio-stagekit.json'),
        path.join('rb3', 'rb3-stagekit.json'),
        path.join('yarg', 'yarg-fade.json'),
        path.join('yarg', 'yarg-stagekit.json'),
      ]),
    )
  })

  it.each(libraries.map(({ file, cues }): [string, CueJson[]] => [file, cues]))(
    '%s gives a look that runs over another layers of its own',
    (_file, cues) => {
      const shared = concurrentPairs(cues).flatMap(([over, under]) => {
        const underLayers = literalLayers(under)
        const layers = [...literalLayers(over)].filter((layer) => underLayers.has(layer))
        return layers.length > 0 ? [`${over.id} and ${under.id} both write layer ${layers}`] : []
      })
      expect(shared).toEqual([])
    },
  )
})
