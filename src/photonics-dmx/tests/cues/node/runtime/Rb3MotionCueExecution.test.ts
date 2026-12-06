/**
 * The bundled RB3 motion cues must submit a motion pattern when executed (the same as YARG motion
 * cues), so simulating one actually drives the moving heads.
 */
import fs from 'fs'
import path from 'path'
import { describe, expect, it } from '@jest/globals'
import { NodeCueCompiler } from '../../../../cues/node/compiler/NodeCueCompiler'
import { MotionNodeCue } from '../../../../cues/node/runtime/MotionNodeCue'
import { validateRb3NodeCueFile } from '../../../../cues/node/schema/validation'
import { DmxLightManager } from '../../../../controllers/DmxLightManager'
import { createMockLightingConfig, rgbLight } from '../../../helpers/testFixtures'
import { defaultCueData } from '../../../../cues/types/cueTypes'
import type { CueData } from '../../../../cues/types/cueTypes'
import { fakeLightingController } from '../../../helpers/fakeLightingController'

function mockSequencer() {
  return fakeLightingController()
}

function loadRb3MotionCues() {
  const filePath = path.join(
    __dirname,
    '../../../../../../resources/defaults/node-data/cues/rb3/rb3-motion-default.json',
  )
  const result = validateRb3NodeCueFile(JSON.parse(fs.readFileSync(filePath, 'utf8')))
  if (!result.valid) throw new Error('rb3-motion-default.json failed validation')
  return result.data.cues
}

const cueData: CueData = { ...defaultCueData, currentScene: 'Gameplay', trackMode: 'simulated' }

/** A counter rotating cue runs one pattern per half of the rig, any other pattern cue runs one. */
const RUNS_PER_CUE: Record<string, number> = {
  'rb3-motion-counter-rotating': 2,
  'rb3-motion-counter-rotating-fan': 2,
}

describe('bundled RB3 motion cues execute', () => {
  it('the Wave pattern cue adds a motion pattern on cue-started', () => {
    const wave = loadRb3MotionCues().find((c) => c.id === 'rb3-motion-wave')!
    const cue = new MotionNodeCue('rb3-motion-default', NodeCueCompiler.compileCue(wave, 'rb3'))
    const lightManager = new DmxLightManager(createMockLightingConfig())
    const sequencer = mockSequencer()

    cue.execute(cueData, sequencer, lightManager)

    expect(sequencer.addMotionPattern).toHaveBeenCalledTimes(1)
  })

  it('the Still cue executes without error (a static set-position hold, not a pattern)', () => {
    const still = loadRb3MotionCues().find((c) => c.id === 'rb3-motion-still')!
    const cue = new MotionNodeCue('rb3-motion-default', NodeCueCompiler.compileCue(still, 'rb3'))
    const lightManager = new DmxLightManager(createMockLightingConfig())
    const sequencer = mockSequencer()

    expect(() => cue.execute(cueData, sequencer, lightManager)).not.toThrow()
    expect(sequencer.addMotionPattern).not.toHaveBeenCalled()
  })

  it('every pattern cue adds a motion pattern', () => {
    const lightManager = new DmxLightManager(
      createMockLightingConfig({
        frontLights: [
          rgbLight({ id: 'front-1', position: 1 }),
          rgbLight({ id: 'front-2', position: 2 }),
        ],
      }),
    )
    for (const def of loadRb3MotionCues()) {
      if (def.id === 'rb3-motion-still') continue
      const cue = new MotionNodeCue('rb3-motion-default', NodeCueCompiler.compileCue(def, 'rb3'))
      const sequencer = mockSequencer()
      cue.execute(cueData, sequencer, lightManager)
      expect(sequencer.addMotionPattern).toHaveBeenCalledTimes(RUNS_PER_CUE[def.id] ?? 1)
    }
  })
})
