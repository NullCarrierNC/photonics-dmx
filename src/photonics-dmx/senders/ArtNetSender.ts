import { ArtnetDriver } from 'dmx-ts'
import type { Socket } from 'dgram'
import { createLogger } from '../../shared/logger'
import { hzToThrottleIntervalMs } from '../../shared/dmxOutputRefresh'
import { SenderError } from './BaseSender'
import { DmxTsSender } from './DmxTsSender'

const log = createLogger('ArtNetSender')

/** Default Art-Net output rate in Hz. */
export const ARTNET_DEFAULT_MAX_OUTPUT_RATE = 44

export interface ArtNetSenderOptions {
  universe?: number
  net?: number
  subnet?: number
  port?: number
  /** How long (ms) nothing new goes out before the last frame is resent. Default 1000. */
  base_refresh_interval?: number
  /** Max packets per second (Hz). 0 = no limit. */
  maxOutputRate?: number
}

type Dmxnet = ArtnetDriver['dmxnet']
type Interval = ReturnType<typeof setInterval>

/**
 * Builds a value, recording the intervals it starts. dmxnet starts one in its constructor and keeps
 * no handle to it, so the sender holds it for stop to clear.
 */
function recordingIntervals<T>(build: () => T): { value: T; intervals: Interval[] } {
  const realSetInterval = globalThis.setInterval
  const intervals: Interval[] = []
  globalThis.setInterval = new Proxy(realSetInterval, {
    apply(target, thisArg, args) {
      const interval: Interval = Reflect.apply(target, thisArg, args)
      intervals.push(interval)
      return interval
    },
  })
  try {
    return { value: build(), intervals }
  } finally {
    globalThis.setInterval = realSetInterval
  }
}

export class ArtNetSender extends DmxTsSender {
  /** The dmxnet instance under the driver, with the intervals it started. */
  private dmxnet: { instance: Dmxnet; intervals: Interval[] } | null = null

  constructor(
    private host: string = '127.0.0.1',
    private options: ArtNetSenderOptions = {
      universe: 1,
      net: 0,
      subnet: 0,
      port: 6454,
      base_refresh_interval: 1000,
      maxOutputRate: ARTNET_DEFAULT_MAX_OUTPUT_RATE,
    },
  ) {
    super('ArtNet', log)
    const rate = this.options.maxOutputRate ?? ARTNET_DEFAULT_MAX_OUTPUT_RATE
    this.minIntervalMs = hzToThrottleIntervalMs(rate)
    this.refreshIntervalMs = this.options.base_refresh_interval ?? 1000
  }

  public async start(): Promise<void> {
    try {
      const { value: driver, intervals } = recordingIntervals(
        () => new ArtnetDriver(this.host, this.options),
      )
      this.dmxnet = { instance: driver.dmxnet, intervals }
      this.reportDmxnetErrors(driver.dmxnet)
      this.universe = await this.dmx.addUniverse('artnet-universe', driver)
      // dmxnet resends on a fixed timer alongside new frames, which doubles the packet rate while
      // the look changes, and has no setting to turn it off. send() arms the resends instead.
      clearInterval(driver.universe?.interval)
      if (driver.universe) {
        driver.universe.socket.on('error', (err) => this.reportLibraryError(err, 'artnet'))
        this.reportDeliveredDatagrams(driver.universe.socket)
      }
    } catch (err) {
      this.releaseDmxnet()
      const errorEvent = new SenderError(err, { senderId: 'artnet' })
      this.emitSenderError(errorEvent)
      throw err // Re-throw to allow SenderManager to handle it
    }
  }

  /** Stops the universe as every dmx-ts sender does, then closes what dmxnet opened. */
  public override async stop(): Promise<void> {
    try {
      await super.stop()
    } finally {
      this.releaseDmxnet()
    }
  }

  /** dmxnet's own handler on its listener rethrows every socket error, so it is replaced. */
  private reportDmxnetErrors(dmxnet: Dmxnet): void {
    dmxnet.listener4.removeAllListeners('error')
    for (const socket of [dmxnet.listener4, dmxnet.socket]) {
      socket.on('error', (err) => this.reportLibraryError(err, 'artnet'))
    }
  }

  /**
   * dmxnet answers each datagram in a callback that throws when the send failed, which reaches the
   * process as an uncaught exception. A datagram that went out is reported from the same callback.
   */
  private reportDeliveredDatagrams(socket: Socket): void {
    socket.send = new Proxy(socket.send, {
      apply: (target, thisArg, args: unknown[]) => {
        const at = args.findIndex((arg) => typeof arg === 'function')
        const callback = args[at]
        if (typeof callback === 'function') {
          args[at] = (err: Error | null, ...rest: unknown[]): unknown => {
            if (!err) this.reportSendDelivered('artnet')
            return Reflect.apply(callback, undefined, [err, ...rest])
          }
        }
        return Reflect.apply(target, thisArg, args)
      },
    })
  }

  /** Closes dmxnet's listener and broadcast sockets and clears the interval it started. */
  private releaseDmxnet(): void {
    if (!this.dmxnet) {
      return
    }
    const { instance, intervals } = this.dmxnet
    this.dmxnet = null
    for (const interval of intervals) {
      clearInterval(interval)
    }
    for (const socket of [instance.listener4, instance.socket]) {
      try {
        socket.close()
      } catch (err) {
        log.warn('dmxnet socket was already closed:', err)
      }
    }
  }

  protected describeTarget(): string {
    return `host ${this.host}`
  }

  /**
   * The blackout goes through send(), which converts the 1-based DMX channels to the 0-based keys
   * dmxnet expects (its prepChannel rejects channel 512).
   */
  protected async writeBlackout(buffer: Record<number, number>): Promise<void> {
    await this.send(buffer)
  }

  public async send(universeBuffer: Record<number, number>): Promise<boolean> {
    try {
      this.verifySenderStarted()

      const held = this.throttleSend(universeBuffer)
      if (held) {
        return await held
      }

      // Convert from 1-based DMX indexing to 0-based ArtNet indexing
      const convertedBuffer: Record<number, number> = {}
      for (const channelStr in universeBuffer) {
        const channel = parseInt(channelStr, 10)
        convertedBuffer[channel - 1] = universeBuffer[channel]
      }

      this.scheduleRefresh(universeBuffer)
      this.universe!.update(convertedBuffer)
      return true
    } catch (err: unknown) {
      // The resend stays armed, so a look that stops changing is still tried again.
      const error = this.toSenderError(err, 'artnet')
      // A failed send is logged by the manager, once for the whole run.
      if (!error.failedSend) log.error('ArtNetSender error:', err)
      this.emitSenderError(error)
      return false
    }
  }

  protected verifySenderStarted(): void {
    if (!this.universe) {
      throw new Error("ArtNetSender isn't started.")
    }
  }

  public getUniverse(): number {
    return this.options.universe || 1
  }

  public override getConfiguredPort(): number {
    return this.options.port ?? 6454
  }

  public override getConfiguredHost(): string {
    return this.host
  }
}
