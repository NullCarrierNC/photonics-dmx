/** @jest-environment jsdom */
import { afterEach, describe, expect, it, jest } from '@jest/globals'
import { RENDERER_SEND } from '../../shared/ipcChannels'
import { resetLogConfiguration } from '../../shared/logger'
import { installWindowApi } from '@renderer/tests/helpers/windowApiStub'

const api = installWindowApi()

// App logs an error as its module loads, the way any import that fails while loading would.
jest.mock('./App', () => {
  jest
    .requireActual<typeof import('../../shared/logger')>('../../shared/logger')
    .createLogger('App')
    .error('App failed to load')
  return { __esModule: true, default: () => null }
})
jest.mock('./styles/app.css', () => ({}))
jest.mock('react-dom/client', () => ({
  __esModule: true,
  default: { createRoot: () => ({ render: () => {} }) },
}))
jest.mock('./DarkModeProvider', () => ({ DarkModeProvider: () => null }))
jest.mock('./windows/CueEditorWindow', () => ({ __esModule: true, default: () => null }))
jest.mock('./windows/AudioPreviewWindow', () => ({ __esModule: true, default: () => null }))
jest.mock('./windows/DmxPreviewWindow', () => ({ __esModule: true, default: () => null }))
jest.mock('./components/WindowShell', () => ({ __esModule: true, default: () => null }))

afterEach(() => {
  resetLogConfiguration()
  jest.restoreAllMocks()
})

describe('renderer entry point', () => {
  it('forwards what an import logs while the entry point loads it', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {})

    await import('./main')

    expect(api.sendToMain).toHaveBeenCalledWith(RENDERER_SEND.LOG_ENTRY, {
      level: 'error',
      scope: 'App',
      message: 'App failed to load',
      details: [],
    })
  })
})
