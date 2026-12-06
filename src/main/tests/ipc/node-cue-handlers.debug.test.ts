import { describe, it, expect, jest } from '@jest/globals'
import { EventEmitter } from 'events'

jest.mock('electron', () => ({ dialog: {}, ipcMain: {} }))
jest.mock('../../utils/windowUtils', () => {
  const { NodeExecutionTelemetry } = jest.requireActual<
    typeof import('../../utils/nodeExecutionTelemetry')
  >('../../utils/nodeExecutionTelemetry')
  return {
    sendToAllWindows: jest.fn(),
    nodeExecutionTelemetry: new NodeExecutionTelemetry(jest.fn()),
  }
})

import { setupNodeCueHandlers } from '../../ipc/node-cue-handlers'
import { nodeExecutionTelemetry } from '../../utils/windowUtils'
import { NODE_CUES } from '../../../shared/ipcChannels'
import { NodeCueLoader } from '../../../photonics-dmx/cues/node/loader/NodeCueLoader'
import { noopRuntimeBroadcaster } from '../../../photonics-dmx/runtime/broadcaster'
import { calledFromRenderer } from '../helpers/rendererEvent'
import { reloadPage, routePage } from '../helpers/pageNavigation'
import { shippedLibraries } from '../../../photonics-dmx/tests/helpers/shippedLibraries'

function setup() {
  const loader = new NodeCueLoader({
    shipped: shippedLibraries(),
    baseDir: '/unused',
    registries: {} as never,
    effectLoader: {} as never,
    runtimeBroadcaster: noopRuntimeBroadcaster(),
  })
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const ipcMain = {
    handle: (channel: string, fn: (...args: unknown[]) => unknown) =>
      handlers.set(channel, calledFromRenderer(fn)),
    on: jest.fn(),
  }
  setupNodeCueHandlers(ipcMain as never, { getNodeCueLoader: () => loader } as never)
  return {
    loader,
    setDebug: handlers.get(NODE_CUES.SET_DEBUG)!,
    watch: handlers.get(NODE_CUES.WATCH_EXECUTION)!,
  }
}

/** A window's web contents, whose page reloads, crashes, routes or closes on call. */
function webContents(id: number) {
  const sender = Object.assign(new EventEmitter(), { id })
  return {
    event: { sender },
    destroy: () => sender.emit('destroyed'),
    reload: () => reloadPage(sender),
    route: () => routePage(sender),
    crash: () => sender.emit('render-process-gone', {}, { reason: 'crashed' }),
  }
}

describe('node-cue debug channel', () => {
  it('turns debug logging on and off through the loader that built the cues', async () => {
    const { loader, setDebug } = setup()

    await expect(setDebug({}, true)).resolves.toEqual({ success: true, enabled: true })
    expect(loader.isDebugEnabled()).toBe(true)
    expect(nodeExecutionTelemetry.isWanted()).toBe(true)

    await expect(setDebug({}, false)).resolves.toEqual({ success: true, enabled: false })
    expect(loader.isDebugEnabled()).toBe(false)
    expect(nodeExecutionTelemetry.isWanted()).toBe(false)
  })
})

describe('node execution watch channel', () => {
  it('sends node execution while a window watches', async () => {
    const { watch } = setup()
    const window = webContents(3)

    await expect(watch(window.event, true)).resolves.toEqual({ success: true })
    expect(nodeExecutionTelemetry.isWanted()).toBe(true)

    await expect(watch(window.event, false)).resolves.toEqual({ success: true })
    expect(nodeExecutionTelemetry.isWanted()).toBe(false)
  })

  it('ends the watches of a window that goes away', async () => {
    const { watch } = setup()
    const window = webContents(4)
    await watch(window.event, true)
    await watch(window.event, true)

    window.destroy()
    expect(nodeExecutionTelemetry.isWanted()).toBe(false)
  })

  it('ends the watches of a window whose page reloads, and follows the new page', async () => {
    const { watch } = setup()
    const window = webContents(6)
    await watch(window.event, true)

    window.reload()
    expect(nodeExecutionTelemetry.isWanted()).toBe(false)

    await watch(window.event, true)
    expect(nodeExecutionTelemetry.isWanted()).toBe(true)
    window.destroy()
    expect(nodeExecutionTelemetry.isWanted()).toBe(false)
  })

  it('ends the watches of a window whose renderer stops', async () => {
    const { watch } = setup()
    const window = webContents(7)
    await watch(window.event, true)

    window.crash()
    expect(nodeExecutionTelemetry.isWanted()).toBe(false)
  })

  it('keeps the watches of a page that routes within itself', async () => {
    const { watch } = setup()
    const window = webContents(8)
    await watch(window.event, true)

    window.route()
    expect(nodeExecutionTelemetry.isWanted()).toBe(true)
    window.destroy()
  })

  it('refuses a flag that is not true or false', async () => {
    const { watch } = setup()
    await expect(watch(webContents(5).event, 'yes')).resolves.toEqual({
      success: false,
      error: 'Watch flag must be true or false',
    })
    expect(nodeExecutionTelemetry.isWanted()).toBe(false)
  })
})
