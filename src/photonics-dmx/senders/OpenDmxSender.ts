/**
 * OpenDMX USB sender using enttec-open-dmx-usb.
 *
 * dmxSpeed (Hz) is mapped to send interval (ms) as: interval = 1000 / dmxSpeed.
 *
 * usleep: enttec-open-dmx-usb bit-bangs DMX512 and times the BREAK/MAB with
 * setTimeout unless given a microsecond sleep. We supply a precise busy-wait
 * (see ./usleep) so the break/mark-after-break framing meets the DMX spec,
 * which avoids flicker on FTDI adapters.
 */

import { EnttecOpenDMXUSBDevice } from 'enttec-open-dmx-usb'
import { createLogger } from '../../shared/logger'
import {
  OPEN_DMX_DEFAULT_REFRESH_RATE_HZ,
  hzToThrottleIntervalMs,
} from '../../shared/dmxOutputRefresh'
import { blackoutUniverse } from '../helpers/dmxHelpers'
import { BaseSender, SenderError } from './BaseSender'
import { usleep } from './usleep'

const log = createLogger('OpenDmxSender')

/** Function that blocks for n microseconds (used for precise DMX break timing). */
type UsleepFn = (microSeconds: number) => unknown

interface OpenDmxDeviceOptions {
  dmxSpeed?: number
  onError?: (err: Error) => void
  usleep?: UsleepFn | null
}

/**
 * Converts dmxSpeed (Hz) to send interval in ms for enttec-open-dmx-usb.
 * interval = 1000 / dmxSpeed; e.g. 20 Hz -> 50 ms. Unlike the network senders, OpenDMX always
 * throttles, so a zero or invalid speed falls back to the default rate instead of "no throttle".
 */
function dmxSpeedToIntervalMs(dmxSpeed: number): number {
  return hzToThrottleIntervalMs(dmxSpeed) || 1000 / OPEN_DMX_DEFAULT_REFRESH_RATE_HZ
}

/** How long the stop path waits for the blackout frame to reach the port before closing it. */
const FINAL_FRAME_TIMEOUT_MS = 100

/**
 * Puts the buffer the device currently holds on the port once, bounded so a device that has gone
 * away cannot hold the stop open.
 */
async function sendFinalFrame(device: EnttecOpenDMXUSBDevice): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      device._sendUniverse(),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, FINAL_FRAME_TIMEOUT_MS)
      }),
    ])
  } catch (err) {
    log.error('OpenDMX blackout frame failed to reach the port:', err)
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer)
    }
  }
}

/** The part of the serial port the device library opens that the adapter uses. */
interface DevicePort {
  readonly isOpen: boolean
  on(event: 'close', listener: (err?: Error | null) => void): unknown
  off(event: 'close', listener: (err?: Error | null) => void): unknown
  drain(cb: (err?: Error | null) => void): void
  close(cb: (err?: Error | null) => void): void
}

/** The device library keeps its port private. */
function devicePort(device: EnttecOpenDMXUSBDevice): DevicePort {
  return device['port']
}

/** Minimal device interface used by OpenDmxSender (and by tests for injection). */
interface IOpenDmxDeviceAdapter {
  start(): Promise<void>
  writeChannels(buffer: Record<number, number>): void
  stop(): Promise<void>
}

/** Internal adapter wrapping enttec-open-dmx-usb for lifecycle and channel writes. */
class OpenDmxDeviceAdapter implements IOpenDmxDeviceAdapter {
  private device: EnttecOpenDMXUSBDevice | null = null
  private readonly path: string
  private readonly intervalMs: number
  private readonly onError?: (err: Error) => void
  private readonly usleep?: UsleepFn | null
  private lost = false

  constructor(path: string, options: OpenDmxDeviceOptions = {}) {
    this.path = path
    this.onError = options.onError
    this.usleep = options.usleep
    const dmxSpeed = options.dmxSpeed ?? OPEN_DMX_DEFAULT_REFRESH_RATE_HZ
    this.intervalMs = dmxSpeedToIntervalMs(dmxSpeed)
  }

  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.device = new EnttecOpenDMXUSBDevice(this.path, false, this.usleep ?? undefined)
      this.device.on('error', this.reportLoss)
      devicePort(this.device).on('close', this.reportDisconnect)
      const onReady = (): void => {
        this.device!.off('ready', onReady)
        this.device!.off('error', onError)
        try {
          this.device!.startSending(this.intervalMs)
          resolve()
        } catch (err) {
          reject(err)
        }
      }
      const onError = (err: Error): void => {
        this.device?.off('ready', onReady)
        this.device?.off('error', onError)
        reject(err)
      }
      this.device.once('ready', onReady)
      this.device.once('error', onError)
    })
  }

  /**
   * A failed write raises the device's error event, and a port that finds its device gone closes
   * with an error and raises none. One unplug can do both, so the loss is reported once.
   */
  private readonly reportLoss = (err: Error): void => {
    if (this.lost) return
    this.lost = true
    this.onError?.(err)
  }

  private readonly reportDisconnect = (err?: Error | null): void => {
    if (err) this.reportLoss(err)
  }

  writeChannels(buffer: Record<number, number>): void {
    if (this.device) {
      this.device.setChannels(buffer)
    }
  }

  async stop(): Promise<void> {
    if (!this.device) {
      return
    }
    const device = this.device
    const port = devicePort(device)

    device.off('error', this.reportLoss)
    port.off('close', this.reportDisconnect)
    // Clearing the buffer first means an in-flight pass of the device's send loop already carries
    // zeros. Stopping that loop is what makes the cleared buffer stay unsent, so the frame goes out
    // here instead, before the port closes.
    device.setChannels(blackoutUniverse(), true)
    device.stopSending()
    await sendFinalFrame(device)

    if (port.isOpen) {
      try {
        await new Promise<void>((resolve, reject) => {
          port.drain((err?: Error | null) => (err ? reject(err) : resolve()))
        })
      } catch {
        // Best effort; continue to close
      }
      try {
        await new Promise<void>((resolve, reject) => {
          port.close((err?: Error | null) => (err ? reject(err) : resolve()))
        })
      } catch (err) {
        log.error('OpenDMX serial port close failed (port may already be closed):', err)
      }
    }
    this.device = null
  }
}

export class OpenDmxSender extends BaseSender {
  private device: IOpenDmxDeviceAdapter | undefined
  private dmxUniverse: number
  private readonly deviceFactory?: (
    path: string,
    options: OpenDmxDeviceOptions,
  ) => IOpenDmxDeviceAdapter

  constructor(
    private port: string,
    private options: OpenDmxDeviceOptions = { dmxSpeed: OPEN_DMX_DEFAULT_REFRESH_RATE_HZ },
    _universeName: string = 'uni1', // All OpenDMX devices are single-universe
    universe: number = 0,
    deviceFactory?: (path: string, options: OpenDmxDeviceOptions) => IOpenDmxDeviceAdapter,
  ) {
    super()
    this.dmxUniverse = universe
    this.deviceFactory = deviceFactory
  }

  public async start(): Promise<void> {
    const onError = (err: Error): void => {
      const errorEvent = new SenderError(err, { senderId: 'opendmx', shouldDisable: true })
      this.emitSenderError(errorEvent)
    }
    const options: OpenDmxDeviceOptions = {
      dmxSpeed: this.options.dmxSpeed,
      onError,
      usleep,
    }
    const adapter = this.deviceFactory
      ? this.deviceFactory(this.port, options)
      : new OpenDmxDeviceAdapter(this.port, options)
    try {
      await adapter.start()
      this.device = adapter
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      throw new Error(
        `OpenDMX device failed to start on port "${this.port}": ${msg}. Check that the port exists and is not in use by another process.`,
      )
    }
  }

  public async stop(): Promise<void> {
    if (!this.device) {
      return
    }

    log.info(`Stopping OpenDMX sender on port ${this.port}...`)

    try {
      try {
        await this.device.stop()
        log.info('Sent zero values to all DMX channels and stopped sending')
      } catch (err) {
        log.error('Failed to stop OpenDMX device:', err)
      }

      this.removeAllSendErrorListeners()
      log.info('Removed all event listeners')
    } catch (outerErr) {
      log.error('Unhandled error during OpenDmxSender stop:', outerErr)
    } finally {
      this.device = undefined
      log.info('OpenDmxSender cleanup completed')
    }
  }

  /**
   * Copies the frame into the device's buffer, which its own send loop puts on the port. The copy
   * fails only for a sender not started or a channel or value out of DMX range. That frame is
   * dropped and reported, and the sender carries on. A failing port reaches the device's error
   * event instead, which disables the sender.
   */
  public async send(universeBuffer: Record<number, number>): Promise<boolean> {
    try {
      this.verifySenderStarted()
      this.device!.writeChannels(universeBuffer)
      return true
    } catch (err) {
      log.error('OpenDmxSender error:', err)
      this.emitSenderError(new SenderError(err, { senderId: 'opendmx' }))
      return false
    }
  }

  /** The device waits one send interval after each frame it writes. */
  public override getOutputRateHz(): number {
    return 1000 / dmxSpeedToIntervalMs(this.options.dmxSpeed ?? OPEN_DMX_DEFAULT_REFRESH_RATE_HZ)
  }

  protected verifySenderStarted(): void {
    if (!this.device) {
      throw new Error("OpenDmxSender isn't started.")
    }
  }

  public getUniverse(): number {
    return this.dmxUniverse
  }
}
