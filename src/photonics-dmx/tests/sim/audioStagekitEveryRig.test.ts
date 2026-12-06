import { describe, it, expect, jest } from '@jest/globals'
import { CueSimulator } from '../../sim/CueSimulator'

// Loads a cue library and runs many virtual frames, over the 5s default on a slower CI runner.
jest.setTimeout(30000)

const RIGS = [
  ['2+2', 2, 2],
  ['4+4', 4, 4],
  ['3+3', 3, 3],
] as const

const NAMES: Record<string, string> = {
  '255,0,0': 'red',
  '255,255,0': 'yellow',
}

interface Shown {
  /** Every colour a light showed, by name. */
  colours: string[]
  /** Each set of colours that showed on the rig at the same moment, by name. */
  together: string[]
}

/** What the rig shows while `cue` plays at 120 BPM. */
async function shownBy(cue: string, front: number, back: number): Promise<Shown> {
  const sim = await CueSimulator.create({
    library: 'audio-stagekit',
    domain: 'audio',
    frontCount: front,
    backCount: back,
    bpm: 120,
  })
  try {
    sim.setCue(cue)
    const timeline = await sim.run(4000)
    const ids = [...timeline.lightOrder.front, ...timeline.lightOrder.back]
    const colours = new Set<string>()
    const together = new Set<string>()
    for (const { lights } of timeline.samples) {
      const frame = new Set<string>()
      for (const id of ids) {
        const light = lights[id]
        if (!light || light.intensity === 0 || light.red + light.green + light.blue === 0) continue
        const rgb = `${light.red},${light.green},${light.blue}`
        frame.add(NAMES[rgb] ?? rgb)
      }
      frame.forEach((name) => colours.add(name))
      if (frame.size > 0) together.add([...frame].sort().join(' and '))
    }
    return { colours: [...colours].sort(), together: [...together].sort() }
  } finally {
    sim.dispose()
  }
}

describe('audio Stage Kit cues on every rig', () => {
  it.each(RIGS)('Harmony chases yellow and red round a %s rig', async (_rig, front, back) => {
    const shown = await shownBy('audio-sk-harmony', front, back)

    expect(shown.colours).toEqual(['red', 'yellow'])
    expect(shown.together).toContain('red and yellow')
  })

  it.each(RIGS)(
    'Searchlights chases yellow with red following round a %s rig',
    async (_rig, front, back) => {
      const shown = await shownBy('audio-sk-searchlights', front, back)

      expect(shown.colours).toEqual(['red', 'yellow'])
      expect(shown.together).toContain('red and yellow')
    },
  )

  it.each(RIGS)('Sweep crosses a %s rig in red alone', async (_rig, front, back) => {
    const shown = await shownBy('audio-sk-sweep', front, back)

    expect(shown.colours).toEqual(['red'])
    expect(shown.together).toEqual(['red'])
  })
})
