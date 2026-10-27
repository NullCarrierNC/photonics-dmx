import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import type { WireScenario } from '../../wireCheck/wireScenario'
import { runWireScenario } from '../../wireCheck/runWireScenario'

let mockAppData = ''

jest.mock('electron', () => ({
  app: { getPath: () => mockAppData, isPackaged: false },
}))

/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS tooling */
const { evaluate } = require('../../../../tools/wireCheckCore.cjs')
/* eslint-enable @typescript-eslint/no-require-imports */

jest.setTimeout(60000)

const BUNDLED_YARG = path.resolve(
  __dirname,
  '../../../../resources/defaults/node-data/cues/yarg/yarg-stagekit.json',
)
const CHART_BLACKOUT = path.join(__dirname, 'scenarios/star-power-chart-blackout.json')

/** A hand copy of the Stage Kit library as a user group, its star power cue saved primary. */
function userLibraryWithPrimaryStarPower(): Record<string, unknown> {
  const file = JSON.parse(fs.readFileSync(BUNDLED_YARG, 'utf8'))
  delete file.bundled
  file.group = { id: 'user-star-power', name: 'User Star Power', description: 'hand copy' }
  const starPower = file.cues.filter((cue: { cueType?: string }) => cue.cueType === 'StarPower')
  expect(starPower).toHaveLength(1)
  starPower[0].style = 'primary'
  return { 'cues/yarg/user-star-power.json': file }
}

describe('a star power cue saved as a primary look', () => {
  beforeEach(() => {
    mockAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'star-power-cue-style-'))
  })

  afterEach(() => {
    fs.rmSync(mockAppData, { recursive: true, force: true })
  })

  it('runs over the look and leaves nothing lit once a chart blackout stops it', async () => {
    const scenario: WireScenario = {
      ...JSON.parse(fs.readFileSync(CHART_BLACKOUT, 'utf8')),
      name: 'star-power-cue-saved-primary',
      cueFiles: userLibraryWithPrimaryStarPower(),
      yargLibrary: 'user-star-power',
    }

    const recording = await runWireScenario(scenario, mockAppData)
    const { check } = evaluate(scenario, recording)

    expect(check.lines.filter((line: string) => !line.startsWith('PASS'))).toEqual([])
    expect(check.ok).toBe(true)
  })
})
