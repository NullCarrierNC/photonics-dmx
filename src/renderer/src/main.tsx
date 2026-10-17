import './styles/app.css'
import * as React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import { DarkModeProvider } from './DarkModeProvider'
import CueEditorWindow from './windows/CueEditorWindow'
import AudioPreviewWindow from './windows/AudioPreviewWindow'
import DmxPreviewWindow from './windows/DmxPreviewWindow'
import WindowShell from './components/WindowShell'
import { CONSOLE_PREVIEW_RIG_STORAGE_KEY } from './atoms'

const getRootComponent = () => {
  const params = new URLSearchParams(window.location.search)
  const windowType = params.get('window')
  if (windowType === 'cue-editor') {
    return <CueEditorWindow />
  }
  if (windowType === 'audio-preview') {
    return <AudioPreviewWindow />
  }
  if (windowType === 'dmx-preview') {
    return <DmxPreviewWindow />
  }
  // A main window that quit with the DMX Console page open never cleared its rig, and this one
  // starts with no console page showing.
  localStorage.removeItem(CONSOLE_PREVIEW_RIG_STORAGE_KEY)
  return <App />
}

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <DarkModeProvider>
      <WindowShell>{getRootComponent()}</WindowShell>
    </DarkModeProvider>
  </React.StrictMode>,
)
