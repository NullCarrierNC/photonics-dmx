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
    markBlockingCall('Helios WriteFrame')
    expect(readBlockingCall(views)?.label).toBe('Helios WriteFrame')
    markBlockingCall('Helios GetStatus')
    expect(readBlockingCall(views)?.label).toBe('Helios GetStatus')
    clearBlockingCall()
    expect(readBlockingCall(views)).toBeNull()
  })

  it('does nothing with no buffer attached', () => {
    const buffer = new SharedArrayBuffer(MARKER_BUFFER_BYTES)
    const views = markerViews(buffer)
    beatHeart()
    markBlockingCall('Helios WriteFrame')
    expect(readHeartbeat(views)).toBe(0)
    expect(readBlockingCall(views)).toBeNull()
  })
})
