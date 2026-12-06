/**
 * The cue-sim check's worker: runs the cues cueSimWatchdog.cjs sends it through the real
 * CueSimulator, each on its rig with Math.random seeded from its seed, and sends back the rows.
 */
/* eslint-disable @typescript-eslint/no-require-imports -- ts-node's hook loads the engine */
const { join } = require('node:path')

require('ts-node').register({
  project: join(__dirname, '..', 'tsconfig.sim.json'),
  transpileOnly: true,
})
const { CueSimulator } = require('../src/photonics-dmx/sim/CueSimulator')
const { SETTINGS, SIMULATOR_OPTIONS, scenarioFor, seededRandom } = require('./cueSimCore.cjs')

/**
 * @param {{ key: string, domain: 'yarg' | 'rb3' | 'audio', library: string, cue: string,
 *   motion?: { groupId: string, cueId: string },
 *   rig?: { frontCount: number, backCount: number, strobeCount: number }, seed?: string }} cue
 *   `rig` replaces the fixed rig's light counts, and `seed` defaults to the key
 */
async function simulate({ key, domain, library, cue, motion, rig, seed }) {
  const realRandom = Math.random
  Math.random = seededRandom(seed ?? key)
  try {
    const sim = await CueSimulator.create({
      library,
      domain,
      ...SIMULATOR_OPTIONS,
      ...rig,
      ...(motion ? { motion } : {}),
    })
    try {
      sim.setCue(cue)
      sim.loadScenario(scenarioFor(domain, cue))
      const timeline = await sim.run(SETTINGS.durationMs)
      return timeline.samples.map(({ timeMs, lights }) => ({ timeMs, lights }))
    } finally {
      sim.dispose()
    }
  } finally {
    Math.random = realRandom
  }
}

process.on('message', async ({ cues }) => {
  for (const cue of cues) {
    process.send({ type: 'start', key: cue.key })
    try {
      process.send({ type: 'result', key: cue.key, value: await simulate(cue) })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      process.send({ type: 'failed', key: cue.key, message })
    }
  }
  process.send({ type: 'finished' })
})
process.send({ type: 'ready' })
