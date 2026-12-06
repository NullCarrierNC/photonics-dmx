import { describe, expect, it, jest } from '@jest/globals'

jest.mock('electron', () => ({
  app: { getPath: jest.fn(() => '/tmp/photonics-test') },
  ipcMain: { handle: jest.fn() },
}))

jest.mock('../../utils/copyDefaultData', () => ({ copyDefaultData: jest.fn(async () => {}) }))

jest.mock('../../utils/windowUtils', () => ({
  sendToAllWindows: jest.fn(),
  hasBrowserWindows: () => false,
  mainRuntimeBroadcaster: { emit: jest.fn() },
}))

import type { ControllerManager } from '../../controllers/ControllerManager'
import { lifecycleAt, lifecycleBlockedOn, listenerStub, stubbedManager } from './lifecycleStub'

const CONSOLE_HOLDS_WIRE = 'Close the DMX Console before enabling an input.'

type Listeners = ReturnType<typeof listenerStub>

const ENABLES: Array<
  [string, (manager: ControllerManager) => Promise<unknown>, (listeners: Listeners) => jest.Mock]
> = [
  ['audio', (manager) => manager.enableAudio(), (listeners) => listeners.audio.enableAudio],
  ['YARG', (manager) => manager.enableYarg(), (listeners) => listeners.yargRb3.enableYarg],
  ['RB3E', (manager) => manager.enableRb3(), (listeners) => listeners.yargRb3.enableRb3],
]

describe('an input enable while the DMX Console holds the wire', () => {
  it.each(ENABLES)('refuses %s and leaves it off', async (_input, enable, started) => {
    const { manager, listeners, lifecycle } = stubbedManager({
      lifecycle: lifecycleAt('consoleMode'),
    })

    await expect(enable(manager)).rejects.toThrow(CONSOLE_HOLDS_WIRE)

    expect(started(listeners)).not.toHaveBeenCalled()
    expect(lifecycle.phase).toBe('consoleMode')
  })

  it.each(ENABLES)(
    'refuses %s when its turn comes once the console holds the wire',
    async (_input, enable, started) => {
      let release = (): void => {}
      const held = new Promise<void>((resolve) => (release = resolve))
      const { manager, listeners, lifecycle } = stubbedManager({
        lifecycle: lifecycleBlockedOn(held),
      })

      const enabling = enable(manager)
      lifecycle.setPhase('consoleMode')
      release()

      await expect(enabling).rejects.toThrow(CONSOLE_HOLDS_WIRE)
      expect(started(listeners)).not.toHaveBeenCalled()
    },
  )
})
