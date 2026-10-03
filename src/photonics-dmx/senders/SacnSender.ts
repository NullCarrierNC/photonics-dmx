// src/senders/SacnSender.ts
import { createLogger } from '../../shared/logger'
import { hzToThrottleIntervalMs } from '../../shared/dmxOutputRefresh'
import { blackoutUniverse } from '../helpers/dmxHelpers'
import { BaseSender } from './BaseSender'
import { Sender } from 'sacn'
import { Socket } from 'dgram'
import * as os from 'os'

const log = createLogger('SacnSender')

/** Default sACN output rate in Hz. */
export const SACN_DEFAULT_MAX_OUTPUT_RATE = 44

/** The UDP port sACN uses. */
const SACN_PORT = 5568

export interface SacnConfig {
  universe?: number
  networkInterface?: string
  useUnicast?: boolean
  unicastDestination?: string
  /**
   * The UDP port the sender binds and sends to. Default 5568. A unicast receiver on this machine
   * hears the packets only when it binds the port before the sender starts.
   */
  port?: number
  /** Max packets per second (Hz). 0 = no limit. Default 44. */
  maxOutputRate?: number
  /**
   * How often (Hz) the last frame is resent while nothing new goes out. Defaults to the effective
   * max output rate. 0 = no resends.
   */
  minRefreshRate?: number
}

export class SacnSender extends BaseSender {
  private sender: Sender | undefined
  private config: SacnConfig

  constructor(config: SacnConfig = {}) {
    super()
    this.config = config
    const throttleHz =
      config.maxOutputRate !== undefined && config.maxOutputRate !== null
        ? config.maxOutputRate
        : config.minRefreshRate ?? SACN_DEFAULT_MAX_OUTPUT_RATE
    this.minIntervalMs = hzToThrottleIntervalMs(throttleHz)
    this.refreshIntervalMs = hzToThrottleIntervalMs(
      config.minRefreshRate ?? config.maxOutputRate ?? SACN_DEFAULT_MAX_OUTPUT_RATE,
    )
  }

  public async start(): Promise<void> {
    const universe = this.config.universe !== undefined ? this.config.universe : 1
    const networkInterface = this.config.networkInterface
    const unicastDestination = this.config.unicastDestination
    const useUnicast = this.config.useUnicast || false

    // Ensure universe is a valid number (0-63999)
    const validUniverse = Math.max(0, Math.min(63999, Number(universe)))

    // Configure sender options (sacn library does not export types for Sender options). The
    // library's own `minRefreshRate` stays off: it resends on a fixed timer alongside new frames,
    // which doubles the packet rate while the look changes, so send() arms the resends instead.
    const senderOptions: {
      universe: number
      port: number
      reuseAddr: boolean
      defaultPacketOptions: { sourceName: string; useRawDmxValues: boolean }
      iface?: string
      useUnicastDestination?: string
    } = {
      universe: validUniverse,
      port: this.getConfiguredPort(),
      reuseAddr: true,
      defaultPacketOptions: {
        sourceName: 'Photonics-DMX',
        useRawDmxValues: true,
      },
    }

    // Only add iface if we have a specific interface selected (not auto-detect)
    if (networkInterface) {
      const networkInterfaces = os.networkInterfaces()
      const iface = this.getNetworkInterfaceAddress(networkInterface, networkInterfaces)

      if (!iface) {
        throw new Error(`Network interface '${networkInterface}' not found`)
      }

      senderOptions.iface = iface
    }

    // Add unicast destination if specified
    if (useUnicast && unicastDestination) {
      senderOptions.useUnicastDestination = unicastDestination
    }

    this.sender = new Sender(senderOptions)
    this.reportSocketErrors(this.sender)
  }

  /** sacn binds its socket as it is built and listens for none of that socket's errors. */
  private reportSocketErrors(sender: Sender): void {
    const socket: unknown = sender['socket']
    if (socket instanceof Socket) {
      socket.on('error', (err) => this.reportLibraryError(err, 'sacn'))
    } else {
      log.warn('The sacn sender has no socket to watch, so its socket errors go unreported')
    }
  }

  private getNetworkInterfaceAddress(
    interfaceName: string,
    networkInterfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]>,
  ): string | undefined {
    const interfaces = networkInterfaces[interfaceName]
    if (!interfaces) {
      return undefined
    }

    // Find the first IPv4 address that's not internal
    for (const iface of interfaces) {
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address
      }
    }

    // Fallback to first IPv4 address (even if internal)
    for (const iface of interfaces) {
      if (iface.family === 'IPv4') {
        return iface.address
      }
    }

    return undefined
  }

  public async stop(): Promise<void> {
    if (!this.sender) {
      return
    }

    // Cancel any queued trailing flush so it cannot fire after the sender closes.
    this.cancelThrottledSend()

    try {
      await this.send(blackoutUniverse())
    } catch (error) {
      log.error('Failed to send zero values before stopping:', error)
    } finally {
      this.cancelRefresh()
      this.sender.close()
      this.sender = undefined
    }
  }

  public async send(universeBuffer: Record<number, number>): Promise<boolean> {
    try {
      this.verifySenderStarted()

      if (this.throttleSend(universeBuffer)) {
        return true
      }

      this.scheduleRefresh(universeBuffer)
      await this.sender!.send({ payload: universeBuffer })
      return true
    } catch (err: unknown) {
      this.cancelRefresh()
      log.error('SacnSender error:', err)
      this.emitSenderError(this.toSenderError(err, 'sacn'))
      return false
    }
  }

  protected verifySenderStarted(): void {
    if (!this.sender) {
      throw new Error("SacnSender isn't running.")
    }
  }

  public getUniverse(): number {
    return this.config.universe !== undefined ? this.config.universe : 1
  }

  public override getConfiguredPort(): number {
    return this.config.port ?? SACN_PORT
  }
}
