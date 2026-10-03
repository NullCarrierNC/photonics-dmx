import { afterEach, describe, expect, it } from '@jest/globals'
import {
  MARKER_BUFFER_BYTES,
  attachMarkerBuffer,
  beatHeart,
  clearBlockingCall,
  markBlockingCall,
  markerViews,
  readBlockingCall,
  readHeartbeat,
} from '../../../shared/blockingCallMarker'

describe('blockingCallMarker', () => {
  afterEach(() => attachMarkerBuffer(null))

  it('shares the heartbeat and the blocking call through the buffer', () => {
    const buffer = new SharedArrayBuffer(MARKER_BUFFER_BYTES)
    const views = markerViews(buffer)
    attachMarkerBuffer(buffer)

    beatHeart()
    beatHeart()
    expect(readHeartbeat(views)).toBe(2)

    expect(readBlockingCall(views)).toBeNull()
    markBlockingCall('read prefs.json')
    expect(readBlockingCall(views)?.label).toBe('read prefs.json')
    markBlockingCall('rename prefs.json')
    expect(readBlockingCall(views)?.label).toBe('rename prefs.json')
    clearBlockingCall()
    expect(readBlockingCall(views)).toBeNull()
  })

  it('does nothing with no buffer attached', () => {
    const buffer = new SharedArrayBuffer(MARKER_BUFFER_BYTES)
    const views = markerViews(buffer)
    beatHeart()
    markBlockingCall('read prefs.json')
    expect(readHeartbeat(views)).toBe(0)
    expect(readBlockingCall(views)).toBeNull()
  })
})
