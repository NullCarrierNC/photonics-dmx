import { describe, expect, it, jest } from '@jest/globals'

jest.mock('../../utils/windowUtils', () => ({
  sendToAllWindows: jest.fn(),
}))

import { FAULT_HELD_MESSAGE, phaseRefusal } from '../../controllers/ControllerLifecycle'
import { enterConsoleMode } from '../../controllers/ConsoleModeController'
import { setupSimulationHandlers } from '../../ipc/simulation-handlers'
import { LIGHT } from '../../../shared/ipcChannels'
import type { LifecyclePhase } from '../../../shared/ipcTypes'
import { fakeIpcMain, simulationHost } from '../helpers/simulationHost'
import { consoleModeStub, lifecycleAt } from './lifecycleStub'

const UNAVAILABLE =
  'The lighting controllers are restarting or shutting down. Try again in a moment.'

describe('phaseRefusal', () => {
  it.each([
    ['initializing', null],
    ['running', null],
    ['consoleMode', null],
    ['failed', 'failed'],
    ['restarting', 'unavailable'],
    ['shuttingDown', 'unavailable'],
    ['stopped', 'unavailable'],
  ] as const)('answers %s with %s', (phase, refusal) => {
    expect(phaseRefusal(phase)).toBe(refusal)
  })
})

describe('simulation requests in each phase', () => {
  function startTestEffectIn(phase: LifecyclePhase): Promise<unknown> {
    const { ipcMain, invoke } = fakeIpcMain()
    setupSimulationHandlers(ipcMain, simulationHost({ getLifecyclePhase: () => phase }))
    return invoke(LIGHT.START_TEST_EFFECT, { effectId: 'Chorus' })
  }

  it.each(['restarting', 'shuttingDown', 'stopped'] as const)(
    'are refused while %s',
    async (phase) => {
      expect(await startTestEffectIn(phase)).toEqual({ success: false, error: UNAVAILABLE })
    },
  )

  it('are refused with a restart prompt while the controllers are held failed', async () => {
    expect(await startTestEffectIn('failed')).toEqual({
      success: false,
      error: 'Restart the lighting controllers before simulating cues',
    })
  })

  it.each(['running', 'consoleMode'] as const)('start while %s', async (phase) => {
    expect(await startTestEffectIn(phase)).toEqual({ success: true })
  })
})

describe('console entry in each phase', () => {
  function enterIn(phase: LifecyclePhase) {
    const enableConsoleMode = jest.fn(async (_rigId: string) => ({ success: true as const }))
    const consoleMode = { ...consoleModeStub(), enableConsoleMode }
    const answer = enterConsoleMode(lifecycleAt(phase), consoleMode, 'rig-1', () =>
      Promise.resolve(),
    )
    return { answer, enableConsoleMode }
  }

  it('is refused with the Retry prompt while a fault is held', async () => {
    const { answer, enableConsoleMode } = enterIn('failed')
    expect(await answer).toEqual({ success: false, error: FAULT_HELD_MESSAGE })
    expect(enableConsoleMode).not.toHaveBeenCalled()
  })

  it.each(['restarting', 'shuttingDown'] as const)('is refused while %s', async (phase) => {
    const { answer, enableConsoleMode } = enterIn(phase)
    expect(await answer).toEqual({
      success: false,
      error:
        'The lighting controllers are restarting or shutting down. Try the console again in a moment.',
    })
    expect(enableConsoleMode).not.toHaveBeenCalled()
  })

  it.each(['running', 'consoleMode'] as const)('opens while %s', async (phase) => {
    const { answer, enableConsoleMode } = enterIn(phase)
    expect(await answer).toEqual({ success: true })
    expect(enableConsoleMode).toHaveBeenCalledWith('rig-1')
  })
})
