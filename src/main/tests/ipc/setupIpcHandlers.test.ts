import { describe, expect, it, jest } from '@jest/globals'
import { setupIpcHandlers } from '../../ipc'
import {
  ALL_INVOKE_CHANNELS,
  ALL_SEND_CHANNELS,
  CONFIG,
  EFFECTS,
  LIGHT,
  NODE_CUES,
  RENDERER_SEND,
} from '../../../shared/ipcChannels'
import { fakeNoticeService } from '../helpers/noticeFeed'
import { eventFromPage, rendererEvent } from '../helpers/rendererEvent'
import { withCapturedLogEntries } from '../captureLogSink'

jest.mock('../../utils/windowUtils', () => ({ sendToAllWindows: jest.fn() }))

/**
 * A collaborator whose every member is a function answering another stub, so each setup function
 * can reach whatever it needs at registration. A member named in `members` answers that value.
 */
function deepStub(members: Record<string, unknown> = {}): unknown {
  const fn = (): unknown => deepStub()
  return new Proxy(fn, {
    get: (_target, prop) => {
      if (prop === 'then') return undefined
      if (typeof prop === 'string' && prop in members) return members[prop]
      return deepStub()
    },
  })
}

type Registered = (event: unknown, ...args: unknown[]) => unknown

function register(
  controllerManager: unknown = deepStub(),
  windowManager: unknown = deepStub(),
  onBlackoutShortcutChanged: () => void = () => {},
) {
  const handled: string[] = []
  const listened: string[] = []
  const invokes = new Map<string, Registered>()
  const listeners = new Map<string, Registered>()
  const notices = fakeNoticeService()
  const ipcMain = {
    handle: (channel: string, handler: Registered) => {
      handled.push(channel)
      invokes.set(channel, handler)
    },
    on: (channel: string, listener: Registered) => {
      listened.push(channel)
      listeners.set(channel, listener)
    },
  }
  setupIpcHandlers(
    ipcMain as never,
    controllerManager as never,
    windowManager as never,
    onBlackoutShortcutChanged,
    notices,
  )
  return { handled, listened, invokes, listeners, notices }
}

const sorted = (channels: readonly string[]): string[] => [...channels].sort()

/** A collaborator that answers every member and call with another one, noting each call's path. */
function recordingStub(path: string, calls: string[]): unknown {
  const fn = (): unknown => {
    calls.push(path)
    return recordingStub(`${path}()`, calls)
  }
  return new Proxy(fn, {
    get: (_target, prop) =>
      prop === 'then' ? undefined : recordingStub(`${path}.${String(prop)}`, calls),
  })
}

/**
 * Every handler as registered, over collaborators that record what a handler calls. `calls` and
 * the notice service's mocks start empty once registration is done.
 */
function registerRecording() {
  const calls: string[] = []
  const { invokes, listeners, notices } = register(
    recordingStub('controllerManager', calls),
    recordingStub('windowManager', calls),
    () => calls.push('onBlackoutShortcutChanged'),
  )
  calls.length = 0
  const noticeCalls = (): string[] =>
    Object.entries(notices).flatMap(([name, member]) =>
      jest.isMockFunction(member) && member.mock.calls.length > 0 ? [`notices.${name}`] : [],
    )
  return { calls, invokes, listeners, noticeCalls }
}

/** The sending web contents, which no assertion reads. */
const sender = (): unknown => recordingStub('sender', [])

const FOREIGN_FRAMES = [
  ['a web page', eventFromPage('https://evil.example/', { sender: sender() })],
  ['a local file', eventFromPage('file:///tmp/page.html', { sender: sender() })],
  ['a look-alike host', eventFromPage('photonics://renderer.evil/page.html', { sender: sender() })],
  ['a frame that has gone', { senderFrame: null, sender: sender() }],
] as const

/** Arguments shaped like the ones the renderer sends, so a handler body gets past its checks. */
const ARGS = [{ rigId: 'rig', buffer: { 1: 255 } }, true]

/** The channels that write strings or collections the page sends to disk, and the save checks. */
const PERSISTING_CHANNELS = [
  NODE_CUES.SAVE,
  NODE_CUES.VALIDATE,
  EFFECTS.SAVE,
  EFFECTS.VALIDATE,
  CONFIG.SAVE_PREFS,
  CONFIG.SAVE_MY_LIGHTS,
  CONFIG.SAVE_DMX_RIG,
  CONFIG.SAVE_ACCESSORIES,
  CONFIG.SAVE_AUDIO_CONFIG,
  CONFIG.SET_AUDIO_GAME_MODE,
  CONFIG.SET_ACTIVE_AUDIO_MOTION_CUE,
  CONFIG.SET_ACTIVE_YARG_MOTION_CUE,
  CONFIG.SET_ACTIVE_RB3_MOTION_CUE,
  CONFIG.SET_CUE_GROUP_WEIGHTS,
  CONFIG.SET_PREFERRED_YARG_CUES,
  CONFIG.SET_ENABLED_CUE_GROUPS,
  CONFIG.SET_ENABLED_AUDIO_CUE_GROUPS,
  CONFIG.SET_ENABLED_RB3_CUE_GROUPS,
  CONFIG.SET_ENABLED_YARG_MOTION_CUE_GROUPS,
  CONFIG.SET_ENABLED_AUDIO_MOTION_CUE_GROUPS,
  CONFIG.SET_ENABLED_RB3_MOTION_CUE_GROUPS,
  CONFIG.SET_DISABLED_YARG_CUES,
  CONFIG.SET_DISABLED_AUDIO_CUES,
  CONFIG.SET_DISABLED_RB3_CUES,
  CONFIG.SET_DISABLED_YARG_MOTION_CUES,
  CONFIG.SET_DISABLED_AUDIO_MOTION_CUES,
  CONFIG.SET_DISABLED_RB3_MOTION_CUES,
  LIGHT.CONSOLE_SET_FIXTURE_CONFIG,
  LIGHT.UPDATE_SACN_CONFIG,
  LIGHT.UPDATE_ARTNET_CONFIG,
  LIGHT.UPDATE_ENTTEC_CONFIG,
]

describe('setupIpcHandlers', () => {
  it('handles every invoke channel exactly once', () => {
    const sendChannels = new Set<string>(ALL_SEND_CHANNELS)
    const invokeChannels = ALL_INVOKE_CHANNELS.filter((channel) => !sendChannels.has(channel))

    expect(sorted(register().handled)).toEqual(sorted(invokeChannels))
  })

  it('listens once on every send channel and on the unsaved-changes and log reports', () => {
    expect(sorted(register().listened)).toEqual(
      sorted([...ALL_SEND_CHANNELS, RENDERER_SEND.UNSAVED_CHANGES, RENDERER_SEND.LOG_ENTRY]),
    )
  })

  it('writes a page log entry under the window main finds for the sending page', () => {
    const windowLabelOf = jest.fn((_webContentsId: number) => 'cue editor')
    const { listeners } = register(deepStub(), deepStub({ windowLabelOf }))
    const entries = withCapturedLogEntries((captured) => {
      listeners.get(RENDERER_SEND.LOG_ENTRY)!(rendererEvent({ sender: { id: 7 } }), {
        level: 'error',
        scope: 'CueEditor',
        message: 'Save failed',
        details: [],
      })
      return [...captured]
    })

    expect(windowLabelOf).toHaveBeenCalledWith(7)
    expect(entries).toContainEqual({
      level: 'error',
      scope: 'Renderer:cue editor',
      message: '[CueEditor] Save failed',
      data: [],
    })
  })

  it.each(FOREIGN_FRAMES)(
    'refuses every invoke from %s before its handler reaches anything',
    async (_from, event) => {
      const { calls, invokes, noticeCalls } = registerRecording()
      const answeredOtherwise: string[] = []
      for (const [channel, handler] of invokes) {
        if (!refused(await handler(event, ...ARGS))) answeredOtherwise.push(channel)
      }

      expect(answeredOtherwise).toEqual([])
      expect([...calls, ...noticeCalls()]).toEqual([])
    },
  )

  it.each(FOREIGN_FRAMES)(
    'drops every send from %s before its listener reaches anything',
    (_from, event) => {
      const { calls, listeners, noticeCalls } = registerRecording()
      for (const listener of listeners.values()) listener(event, ...ARGS)

      expect([...calls, ...noticeCalls()]).toEqual([])
    },
  )

  it('passes a Photonics page through to the handlers', async () => {
    const { calls, invokes, listeners } = registerRecording()
    const event = rendererEvent({ sender: sender() })
    for (const listener of listeners.values()) listener(event, ...ARGS)
    const listenerCalls = calls.splice(0)
    const answers = []
    for (const handler of invokes.values()) answers.push(await handler(event, ...ARGS))

    expect(listenerCalls).not.toEqual([])
    expect(calls).not.toEqual([])
    expect(answers.filter(refused)).toEqual([])
  })

  it('refuses a payload over the import cap on every persisting channel before its handler runs', async () => {
    const { calls, invokes } = registerRecording()
    const oversized = { content: { notes: 'x'.repeat(5 * 1024 * 1024) } }
    const answeredOtherwise: string[] = []
    for (const channel of PERSISTING_CHANNELS) {
      const answer = await invokes.get(channel)!(rendererEvent({ sender: sender() }), oversized)
      if (!tooLarge(answer)) answeredOtherwise.push(channel)
    }

    expect(answeredOtherwise).toEqual([])
    expect(calls).toEqual([])
  })

  it('mirrors the audio data to the window manager', () => {
    let mirror: ((data: unknown) => void) | undefined
    const controllerManager = deepStub({
      getListenerLifecycle: () =>
        deepStub({
          audio: deepStub({
            setBroadcastAudioMirror: (fn: (data: unknown) => void) => {
              mirror = fn
            },
          }),
        }),
    })
    const broadcastAudioMirror = jest.fn()
    register(controllerManager, deepStub({ broadcastAudioMirror }))

    const data = { level: 0.5 }
    mirror!(data)

    expect(broadcastAudioMirror).toHaveBeenCalledWith(data)
  })
})

function refused(answer: unknown): boolean {
  return (
    typeof answer === 'object' &&
    answer !== null &&
    'success' in answer &&
    answer.success === false &&
    'error' in answer &&
    typeof answer.error === 'string' &&
    answer.error.includes('refused: the sender is not a Photonics page')
  )
}

function tooLarge(answer: unknown): boolean {
  return (
    typeof answer === 'object' &&
    answer !== null &&
    'success' in answer &&
    answer.success === false &&
    'error' in answer &&
    typeof answer.error === 'string' &&
    answer.error.includes('refused: the payload is over 5 MB')
  )
}
