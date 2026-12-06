/**
 * ProcessorManager tests: direct/cue mode selection, getCurrentMode, getProcessorStats, destroy,
 * and the RB3 switch timer each cue-mode getter feeds.
 */
import { EventEmitter } from 'events'
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { ProcessorManager, DEFAULT_PROCESSOR_CONFIG } from '../../processors/ProcessorManager'
import { DmxLightManager } from '../../controllers/DmxLightManager'
import { ILightingController } from '../../controllers/sequencer/interfaces'
import { ChainFanout } from '../../controllers/ChainFanout'
import { ChainCueRuntime } from '../../controllers/ChainCueRuntime'
import type { RigChain } from '../../controllers/RigChain'
import { createMockLightingConfig } from '../helpers/testFixtures'
import { fakeLightingController } from '../helpers/fakeLightingController'
import { normalizeRb3ProcessingMode } from '../../../services/configuration/configurationDefaults'

describe('ProcessorManager', () => {
  let mockLightManager: DmxLightManager
  let mockSequencer: ILightingController
  let manager: ProcessorManager
  let chainFanout: ChainFanout

  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {})
    jest.spyOn(console, 'warn').mockImplementation(() => {})
    jest.spyOn(console, 'error').mockImplementation(() => {})

    const config = createMockLightingConfig()
    mockLightManager = new DmxLightManager(config)
    mockSequencer = fakeLightingController()

    // Single-rig fanout for these tests — they exercise the manager's lifecycle, not the
    // multi-rig render path (that's covered by Rb3StageKitDirectProcessor.multiRig.test).
    chainFanout = new ChainFanout()
    chainFanout.setChains([
      {
        rigId: 'primary',
        isPrimary: true,
        dmxLightManager: mockLightManager,
        sequencer: mockSequencer,
        cueHandlers: {
          yarg: null,
          rb3: null,
        },
        audioCueHandler: null,
        rb3MenuCueHandler: null,
      } as unknown as RigChain,
    ])

    manager = new ProcessorManager(chainFanout, { mode: 'direct' })
  })

  afterEach(() => {
    manager.destroy()
  })

  it('constructs with default config when mode is direct', () => {
    expect(manager.getCurrentMode()).toBe('direct')
    const stats = manager.getProcessorStats()
    expect(stats.currentMode).toBe('direct')
    expect(stats.networkListenerActive).toBe(false)
  })

  it('getCurrentMode returns initial mode', () => {
    expect(manager.getCurrentMode()).toBe('direct')
  })

  it('getProcessorStats returns expected shape', () => {
    const stats = manager.getProcessorStats()
    expect(stats).toEqual({
      currentMode: 'direct',
      stageKitProcessorActive: false,
      networkListenerActive: false,
    })
  })

  it('getConfig returns config with default values', () => {
    const config = manager.getConfig()
    expect(config.mode).toBe('direct')
    expect(config.debug).toBe(DEFAULT_PROCESSOR_CONFIG.debug)
  })

  it('isModeActive returns true for current mode', () => {
    expect(manager.isModeActive('direct')).toBe(true)
  })

  it('destroy cleans up and getProcessorStats reflects no active processors', () => {
    manager.destroy()
    const stats = manager.getProcessorStats()
    expect(stats.stageKitProcessorActive).toBe(false)
  })

  it('runs the mode a missing RB3 preference runs when built with none', () => {
    const unset = new ProcessorManager(chainFanout)
    expect(unset.getCurrentMode()).toBe(normalizeRb3ProcessingMode(undefined))
  })

  it('reports cue as the current mode when constructed in cue mode', () => {
    const cueManager = new ProcessorManager(chainFanout, { mode: 'cue' })
    expect(cueManager.getCurrentMode()).toBe('cue')
    expect(cueManager.isModeActive('cue')).toBe(true)
  })

  it('stats report the cue processor as active once cue mode is listening', () => {
    const cueManager = new ProcessorManager(chainFanout, { mode: 'cue' })
    expect(cueManager.getProcessorStats().stageKitProcessorActive).toBe(false)
    cueManager.setNetworkListener(new EventEmitter())
    expect(cueManager.getProcessorStats()).toEqual({
      currentMode: 'cue',
      stageKitProcessorActive: true,
      networkListenerActive: true,
    })
    cueManager.destroy()
  })

  it('forwards each direct-mode cue once however many listeners it is given', () => {
    const forwarded: unknown[] = []
    manager.on('cueHandled', (cueData) => forwarded.push(cueData))

    manager.setNetworkListener(new EventEmitter())
    manager.setNetworkListener(new EventEmitter())
    manager.getStageKitDirectProcessor()!.emit('cueHandled', { lightingCue: 'StageKitDirect' })

    expect(forwarded).toHaveLength(1)
  })

  describe('RB3 switch timers in cue mode', () => {
    afterEach(() => {
      jest.useRealTimers()
    })

    it('rotates the group on the lighting range and re-rolls motion on the motion range', () => {
      jest.useFakeTimers()
      const runtime = new ChainCueRuntime(chainFanout, 'rb3')
      const requestMotionRepick = jest.spyOn(runtime, 'requestMotionRepick')
      const onRb3PrimaryCueChange = jest.fn()
      const cueManager = new ProcessorManager(chainFanout, {
        mode: 'cue',
        cueRuntime: runtime,
        getRb3LightingSwitchRangeSec: () => ({ min: 10, max: 10 }),
        getRb3MotionCueDurationRangeSec: () => ({ min: 3, max: 3 }),
        getRb3PrimaryGroupPool: () => ['g1', 'g2'],
        onRb3PrimaryCueChange,
      })
      const listener = new EventEmitter()
      cueManager.setNetworkListener(listener)
      let lit = false
      // Each call turns Light 1 on or off, the edge both switches wait for once they are due.
      const toggleLight1 = () => {
        lit = !lit
        listener.emit('stagekit:data', {
          positions: lit ? [0] : [],
          color: 'red',
          fog: false,
          leftChannel: lit ? 1 : 0,
          rightChannel: 0x80,
          timestamp: 0,
        })
      }

      toggleLight1()
      onRb3PrimaryCueChange.mockClear()

      jest.advanceTimersByTime(3500)
      toggleLight1()
      expect(requestMotionRepick).toHaveBeenCalledTimes(1)
      expect(onRb3PrimaryCueChange).not.toHaveBeenCalled()

      jest.advanceTimersByTime(7000)
      toggleLight1()
      expect(onRb3PrimaryCueChange).toHaveBeenCalledTimes(1)
      expect(requestMotionRepick).toHaveBeenCalledTimes(2)
      cueManager.destroy()
    })
  })
})
