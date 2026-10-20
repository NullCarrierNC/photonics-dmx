import { describe, expect, it, jest } from '@jest/globals'
import { StrobeStateManager } from '../../controllers/StrobeStateManager'
import { MasterOutputState } from '../../controllers/MasterOutputState'

describe('StrobeStateManager', () => {
  it('starts inactive', () => {
    const mgr = new StrobeStateManager()
    expect(mgr.getActive()).toBeNull()
  })

  it('setActive transitions and emits change exactly once per change', () => {
    const mgr = new StrobeStateManager()
    const listener = jest.fn()
    mgr.on('change', listener)

    mgr.setActive('slow', 'net')
    expect(mgr.getActive()).toBe('slow')
    expect(listener).toHaveBeenCalledTimes(1)
    expect(listener).toHaveBeenLastCalledWith('slow')

    // Repeating the same slot does not emit
    mgr.setActive('slow', 'net')
    expect(listener).toHaveBeenCalledTimes(1)

    mgr.setActive('fast', 'net')
    expect(listener).toHaveBeenCalledTimes(2)
    expect(listener).toHaveBeenLastCalledWith('fast')

    mgr.setActive(null, 'net')
    expect(mgr.getActive()).toBeNull()
    expect(listener).toHaveBeenCalledTimes(3)
    expect(listener).toHaveBeenLastCalledWith(null)
  })

  it('leaves a strobe alone when the other domain ends its cue', () => {
    const mgr = new StrobeStateManager()
    mgr.setActive('fastest', 'net')

    mgr.setActive(null, 'audio')

    expect(mgr.getActive()).toBe('fastest')
  })

  it('gives up the slot for whoever took it', () => {
    const mgr = new StrobeStateManager()
    mgr.setActive('fastest', 'net')

    mgr.setActive(null, 'net')

    expect(mgr.getActive()).toBeNull()
  })

  it('lets the other domain take a slot that is already held', () => {
    // A starting strobe is a deliberate act, so the later one wins.
    const mgr = new StrobeStateManager()
    mgr.setActive('slow', 'net')

    mgr.setActive('medium', 'audio')

    expect(mgr.getActive()).toBe('medium')
  })

  it('reset gives up the slot whoever holds it', () => {
    const mgr = new StrobeStateManager()
    mgr.setActive('fast', 'audio')

    mgr.reset()

    expect(mgr.getActive()).toBeNull()
  })
})

describe('StrobeStateManager under Strobes Disabled', () => {
  it('reads whether a strobe may start from the master output', () => {
    const master = new MasterOutputState()
    const mgr = new StrobeStateManager(master)
    expect(mgr.isOutputEnabled()).toBe(true)

    master.setStrobeOutputEnabled(false)

    expect(mgr.isOutputEnabled()).toBe(false)
  })

  it('lets every strobe start without a master output', () => {
    expect(new StrobeStateManager().isOutputEnabled()).toBe(true)
  })

  it('tells its listeners when a change leaves strobes disabled', () => {
    const master = new MasterOutputState()
    const mgr = new StrobeStateManager(master)
    const listener = jest.fn()
    mgr.onOutputDisabled(listener)

    master.setDimmerPercent(50)
    master.setStrobeOutputEnabled(false)

    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('tells its listeners once per disable while the dimmer and blackout move', () => {
    const master = new MasterOutputState()
    const mgr = new StrobeStateManager(master)
    const listener = jest.fn()
    mgr.onOutputDisabled(listener)

    master.setStrobeOutputEnabled(false)
    for (const percent of [90, 60, 30]) master.setDimmerPercent(percent)
    master.setBlackout(true)
    master.setBlackout(false)
    expect(listener).toHaveBeenCalledTimes(1)

    master.setStrobeOutputEnabled(true)
    master.setStrobeOutputEnabled(false)
    expect(listener).toHaveBeenCalledTimes(2)
  })

  it('stops telling a listener once it unsubscribes', () => {
    const master = new MasterOutputState()
    const mgr = new StrobeStateManager(master)
    const listener = jest.fn()
    mgr.onOutputDisabled(listener)()

    master.setStrobeOutputEnabled(false)

    expect(listener).not.toHaveBeenCalled()
  })

  it('stops following the master output once disposed', () => {
    const master = new MasterOutputState()
    const mgr = new StrobeStateManager(master)
    const listener = jest.fn()
    mgr.onOutputDisabled(listener)

    mgr.dispose()
    master.setStrobeOutputEnabled(false)

    expect(listener).not.toHaveBeenCalled()
  })
})

describe('StrobeStateManager claims', () => {
  it('keeps the slot until every claimant of its owner gives it up', () => {
    const mgr = new StrobeStateManager()
    const [rigA, rigB] = [{}, {}]
    mgr.setActive('medium', 'audio', rigA)
    mgr.setActive('medium', 'audio', rigB)

    mgr.setActive(null, 'audio', rigB)
    expect(mgr.getActive()).toBe('medium')
    mgr.setActive(null, 'audio', rigA)
    expect(mgr.getActive()).toBeNull()
  })

  it('shows the latest claim left when a claimant gives the slot up', () => {
    const mgr = new StrobeStateManager()
    const [rigA, rigB] = [{}, {}]
    mgr.setActive('fast', 'audio', rigA)
    mgr.setActive('slow', 'audio', rigB)

    mgr.setActive(null, 'audio', rigB)

    expect(mgr.getActive()).toBe('fast')
  })

  it('gives up every claim on a release that names no claimant', () => {
    const mgr = new StrobeStateManager()
    const [rigA, rigB] = [{}, {}]
    mgr.setActive('fast', 'audio', rigA)
    mgr.setActive('fast', 'audio', rigB)

    mgr.setActive(null, 'audio')
    expect(mgr.getActive()).toBeNull()
    mgr.setActive('slow', 'audio', rigB)
    mgr.setActive(null, 'audio', rigB)
    expect(mgr.getActive()).toBeNull()
  })

  it('drops the claims when the other domain takes the slot', () => {
    const mgr = new StrobeStateManager()
    const rigA = {}
    mgr.setActive('fast', 'audio', rigA)

    mgr.setActive('slow', 'net')
    mgr.setActive(null, 'net')

    expect(mgr.getActive()).toBeNull()
  })

  it('reset gives up every claim', () => {
    const mgr = new StrobeStateManager()
    const [rigA, rigB] = [{}, {}]
    mgr.setActive('fast', 'audio', rigA)

    mgr.reset()
    mgr.setActive('slow', 'audio', rigB)
    mgr.setActive(null, 'audio', rigB)

    expect(mgr.getActive()).toBeNull()
  })
})
