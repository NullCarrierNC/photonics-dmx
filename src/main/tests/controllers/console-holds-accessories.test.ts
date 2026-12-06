import { afterEach, describe, expect, it, jest } from '@jest/globals'

jest.mock('electron', () => ({
  app: { getPath: jest.fn(() => '/tmp/photonics-test') },
}))

jest.mock('../../utils/windowUtils', () => ({
  sendToAllWindows: jest.fn(),
  hasBrowserWindows: () => false,
  mainRuntimeBroadcaster: { emit: jest.fn() },
}))

import { smokeMachine } from '../../../photonics-dmx/tests/helpers/accessories'
import type { ControllerManager } from '../../controllers/ControllerManager'
import { stubbedManager } from './lifecycleStub'

let manager: ControllerManager

function managerFiring(): ControllerManager {
  const built = stubbedManager({ ownConsoleMode: true, init: async () => {} }).manager
  built.setAccessories([smokeMachine({ maxDurationMs: 60_000 })])
  expect(built.getAccessoryRuntime().test('smoke-1', 'down')).toEqual({ success: true })
  return built
}

afterEach(() => {
  manager.getAccessoryRuntime().stopAll()
})

describe('accessories while the DMX Console holds the wire', () => {
  it('ends a running burst when the console opens', async () => {
    manager = managerFiring()

    expect(await manager.enableConsoleMode('A')).toEqual({ success: true })

    expect(manager.getAccessoryOutput().isFiring('smoke-1')).toBe(false)
  })

  it('refuses a test fire while the console is open, and takes one once it closes', async () => {
    manager = managerFiring()
    await manager.enableConsoleMode('A')

    expect(manager.getAccessoryRuntime().test('smoke-1', 'down')).toEqual({
      success: false,
      error: 'The DMX Console holds the output, so no accessory can fire.',
    })
    await manager.disableConsoleMode()
    expect(manager.getAccessoryRuntime().test('smoke-1', 'down')).toEqual({ success: true })
  })
})
