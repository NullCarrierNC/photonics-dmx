// src/senders/SacnSender.ts
import { createLogger } from '../../shared/logger'
import { hzToThrottleIntervalMs } from '../../shared/dmxOutputRefresh'
import { blackoutUniverse } from '../helpers/dmxHelpers'
import { BaseSender, SenderError } from './BaseSender'
import { Sender } from 'sacn'
import { Socket } from 'dgram'
import * as os from 'os'

const log = createLogger('SacnSender')

/** Default sACN output rate in Hz. */
export const SACN_DEFAULT_MAX_OUTPUT_RATE = 44

/** The UDP port sACN uses. */
const SACN_PORT = 5568

/** How long a destination may go on failing to resolve before sACN turns itself off. */
const SACN_LOOKUP_FAILURE_DISABLE_MS = 5000

/** A send whose destination name did not resolve. */
function isLookupFailure(err: unknown): boolean {
  return (
    err !== null && typeof err === 'object' && 'syscall' in err && err.syscall === 'getaddrinfo'
  )
}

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
  /** The run of sends whose destination has not resolved, cleared by the next good send. */
  private lookupFailure: { since: number; disableReported: boolean } | null = null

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

      const held = this.throttleSend(universeBuffer)
      if (held) {
        return await held
      }

      this.scheduleRefresh(universeBuffer)
      await this.sender!.send({ payload: universeBuffer })
      this.lookupFailure = null
      return true
    } catch (err: unknown) {
      // The resend stays armed, so a look that stops changing is still tried again.
      if (isLookupFailure(err)) {
        this.reportLookupFailure(err)
      } else {
        log.error('SacnSender error:', err)
        this.emitSenderError(this.toSenderError(err, 'sacn'))
      }
      return false
    }
  }

  /**
   * A destination that does not resolve fails every send, so the run is reported when it starts,
   * and again to turn sACN off once it has lasted {@link SACN_LOOKUP_FAILURE_DISABLE_MS}.
   */
  private reportLookupFailure(err: unknown): void {
    const now = performance.now()
    if (!this.lookupFailure) {
      this.lookupFailure = { since: now, disableReported: false }
      log.error(`sACN destination ${this.config.unicastDestination} does not resolve:`, err)
      this.emitSenderError(new SenderError(err, { senderId: 'sacn' }))
    } else if (
      !this.lookupFailure.disableReported &&
      now - this.lookupFailure.since >= SACN_LOOKUP_FAILURE_DISABLE_MS
    ) {
      this.lookupFailure.disableReported = true
      log.error(`sACN destination ${this.config.unicastDestination} still does not resolve:`, err)
      this.emitSenderError(new SenderError(err, { senderId: 'sacn', shouldDisable: true }))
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
