// src/senders/SacnSender.ts
import { createLogger } from '../../shared/logger'
import { hzToThrottleIntervalMs } from '../../shared/dmxOutputRefresh'
import { blackoutUniverse } from '../helpers/dmxHelpers'
import { BaseSender } from './BaseSender'
import { Sender } from 'sacn'
import { Socket } from 'dgram'
import { isIPv4 } from 'net'
import { sacnSendingAddress } from './sacnInterfaces'

const log = createLogger('SacnSender')

/** Default sACN output rate in Hz. */
export const SACN_DEFAULT_MAX_OUTPUT_RATE = 44

/** The UDP port sACN uses. */
const SACN_PORT = 5568

/** Whether the socket bound, once it has either bound or failed to. */
function bindSettled(socket: Socket): Promise<boolean> {
  return new Promise((resolve) => {
    const settle = (bound: boolean): void => {
      socket.off('listening', onListening)
      socket.off('error', onError)
      resolve(bound)
    }
    const onListening = (): void => settle(true)
    const onError = (): void => settle(false)
    socket.once('listening', onListening)
    socket.once('error', onError)
  })
}

/**
 * The IPv4 address multicast goes out from for a chosen interface, held as an address or a name.
 * Throws when no interface on this machine has it.
 */
function sendingAddress(networkInterface: string): string {
  const address = sacnSendingAddress(networkInterface)
  if (address !== undefined) return address
  throw new Error(
    isIPv4(networkInterface)
      ? `Network interface address '${networkInterface}' not found`
      : `Network interface '${networkInterface}' not found`,
  )
}

export interface SacnConfig {
  universe?: number
  /**
   * The interface to send from, as one of its IPv4 addresses or, as Alpha 7 stored it, its name.
   * Absent lets the system choose.
   */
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
    // Its `iface` stays off too, since it sets the interface inside its bind callback where a
    // refusal is thrown with nothing to catch it. The interface is set below once the socket binds.
    const senderOptions: {
      universe: number
      port: number
      reuseAddr: boolean
      defaultPacketOptions: { sourceName: string; useRawDmxValues: boolean }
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

    const multicastAddress = networkInterface ? sendingAddress(networkInterface) : undefined

    // Add unicast destination if specified
    if (useUnicast && unicastDestination) {
      senderOptions.useUnicastDestination = unicastDestination
    }

    const sender = new Sender(senderOptions)
    this.sender = sender
    const socket = this.reportSocketErrors(sender)
    if (multicastAddress) {
      await this.sendMulticastFrom(sender, socket, multicastAddress)
    }
  }

  /**
   * sacn binds its socket as it is built and listens for none of that socket's errors. Answers the
   * socket, or null when the library holds none.
   */
  private reportSocketErrors(sender: Sender): Socket | null {
    const socket: unknown = sender['socket']
    if (socket instanceof Socket) {
      socket.on('error', (err) => this.reportLibraryError(err, 'sacn'))
      return socket
    }
    log.warn('The sacn sender has no socket to watch, so its socket errors go unreported')
    return null
  }

  /**
   * Sends multicast from `address` once the socket has bound. An address the system refuses for
   * multicast fails the start, which leaves the other senders running. A socket that fails to bind
   * has already reported it through its error listener.
   */
  private async sendMulticastFrom(
    sender: Sender,
    socket: Socket | null,
    address: string,
  ): Promise<void> {
    try {
      if (!socket) throw new Error('the sACN library holds no socket to set it on')
      if (!(await bindSettled(socket))) return
      socket.setMulticastInterface(address)
    } catch (err) {
      sender.close()
      this.sender = undefined
      const reason = err instanceof Error ? err.message : String(err)
      throw new Error(`Network interface address '${address}' cannot send sACN: ${reason}`)
    }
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
      this.reportSendDelivered('sacn')
      return true
    } catch (err: unknown) {
      // The resend stays armed, so a look that stops changing is still tried again.
      const error = this.toSenderError(err, 'sacn')
      // A failed send is logged by the manager, once for the whole run.
      if (!error.failedSend) log.error('SacnSender error:', err)
      this.emitSenderError(error)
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
