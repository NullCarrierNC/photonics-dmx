import { describe, expect, it, jest } from '@jest/globals'

jest.mock('../../utils/windowUtils', () => ({
  sendToAllWindows: jest.fn(),
  hasBrowserWindows: () => false,
  mainRuntimeBroadcaster: { emit: jest.fn() },
}))

import { SimulationParticipants } from '../../controllers/SimulationParticipants'
import { listenerStub, stubbedManager, stubConfig } from './lifecycleStub'

/** A manager whose YARG test-effect runner reports each stop to `stopTestEffect`. */
function managerWithTestEffect(listeners = listenerStub(), rb3Mode?: 'direct' | 'cue') {
  const stopTestEffect = jest.fn(async () => {})
  const { manager } = stubbedManager({
    listeners,
    testEffectRunner: { cancel: jest.fn(), stopTestEffect },
    ...(rb3Mode ? { config: stubConfig({ rb3Prefs: { processingMode: rb3Mode } }) } : {}),
  })
  return { manager, stopTestEffect }
}

describe('SimulationParticipants', () => {
  it('stops every participant when one fails to stop', async () => {
    const participants = new SimulationParticipants()
    const stopped: string[] = []
    participants.add({
      name: 'first',
      stop: () => {
        throw new Error('stop failed')
      },
    })
    participants.add({ name: 'second', stop: async () => void stopped.push('second') })

    await expect(participants.stopAll()).resolves.toBeUndefined()
    expect(stopped).toEqual(['second'])
  })

  it('leaves a removed participant running', async () => {
    const participants = new SimulationParticipants()
    const stop = jest.fn<() => void>()
    const remove = participants.add({ name: 'motion simulation', stop })

    remove()
    await participants.stopAll()

    expect(stop).not.toHaveBeenCalled()
  })
})

describe('the simulations stop before an input takes the rig chains', () => {
  it.each([
    ['YARG', 'getIsYargEnabled', 'enableYarg'],
    ['RB3', 'getIsRb3Enabled', 'enableRb3'],
  ] as const)('when a restart restores %s', async (_, isEnabled, enable) => {
    const listeners = listenerStub()
    listeners.yargRb3[isEnabled].mockReturnValue(true)
    const { manager, stopTestEffect } = managerWithTestEffect(listeners)
    const participant = jest.fn<() => void>()
    manager.addSimulationParticipant({ name: 'motion simulation', stop: participant })

    await manager.restartControllers()

    const enabledAt = listeners.yargRb3[enable].mock.invocationCallOrder[0]
    expect(stopTestEffect.mock.invocationCallOrder[0]).toBeLessThan(enabledAt)
    expect(participant.mock.invocationCallOrder[0]).toBeLessThan(enabledAt)
  })

  it('when a restart restores audio', async () => {
    const listeners = listenerStub()
    listeners.audio.getIsAudioEnabled.mockReturnValue(true)
    const { manager, stopTestEffect } = managerWithTestEffect(listeners)

    await manager.restartControllers()

    expect(stopTestEffect.mock.invocationCallOrder[0]).toBeLessThan(
      listeners.audio.enableAudio.mock.invocationCallOrder[0],
    )
  })

  it('when an RB3 mode change starts the session again', async () => {
    const listeners = listenerStub()
    listeners.yargRb3.getIsRb3Enabled.mockReturnValue(true)
    listeners.yargRb3.getRb3Mode.mockReturnValue('direct')
    const { manager, stopTestEffect } = managerWithTestEffect(listeners, 'cue')

    await manager.applyRb3ProcessingMode()

    const { disableRb3, enableRb3 } = listeners.yargRb3
    expect(stopTestEffect).toHaveBeenCalled()
    expect(disableRb3.mock.invocationCallOrder[0]).toBeLessThan(
      stopTestEffect.mock.invocationCallOrder[0],
    )
    expect(stopTestEffect.mock.invocationCallOrder[0]).toBeLessThan(
      enableRb3.mock.invocationCallOrder[0],
    )
  })

  it('skips the stop when a restart restores no input', async () => {
    const { manager, stopTestEffect } = managerWithTestEffect()

    await manager.restartControllers()

    expect(stopTestEffect).not.toHaveBeenCalled()
  })
})
