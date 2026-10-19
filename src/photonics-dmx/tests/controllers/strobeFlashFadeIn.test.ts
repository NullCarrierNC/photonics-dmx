import { describe, expect, it } from '@jest/globals'
import { StrobeFlashStart } from '../../controllers/strobeStopHold'
import type { Effect } from '../../types'

/** A one-step effect drawing `level` white, fading in for `fadeMs`. */
function flash(level: number, fadeMs: number): Effect {
  return {
    id: 'flash',
    description: '',
    transitions: [
      {
        lights: [],
        layer: 200,
        waitForCondition: 'none',
        waitForTime: 0,
        transform: {
          color: {
            red: level,
            green: level,
            blue: level,
            intensity: level,
            opacity: 1,
            blendMode: 'replace',
          },
          easing: 'linear',
          duration: fadeMs,
        },
        waitUntilCondition: 'none',
        waitUntilTime: 0,
      },
    ],
  }
}

describe('StrobeFlashStart fade-in', () => {
  it('keeps the fade-in when a submission lights nothing', () => {
    const start = new StrobeFlashStart()
    start.submittedWithFade(flash(255, 10))

    start.submittedWithFade(flash(0, 40))
    start.submittedWithFade(flash(Number.NaN, 40))

    expect(start.fadeInMs()).toBe(10)
  })

  it('starts over from a given flash and fade-in', () => {
    const start = new StrobeFlashStart()
    start.submittedWithFade(flash(255, 10))

    start.resetWithFade(5, 25)

    expect(start.startedAt).toBe(5)
    expect(start.fadeInMs()).toBe(25)
  })
})
