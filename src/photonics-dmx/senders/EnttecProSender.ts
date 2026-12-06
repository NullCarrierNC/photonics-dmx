import { EnttecUSBDMXProDriver } from 'dmx-ts'
import { ENTTEC_PRO_DEFAULT_REFRESH_RATE_HZ } from '../../shared/dmxOutputRefresh'
import { SenderError } from './BaseSender'
import { DmxTsSender } from './DmxTsSender'
import { createLogger } from '../../shared/logger'
const log = createLogger('EnttecProSender')

/**
 * The Enttec Pro driver, reporting the loss of the serial port it opens. A failed write raises an
 * error, and a port that finds its device gone closes with an error and raises none. One unplug
 * can do both, so the loss is reported once.
 */
class ReportingEnttecProDriver extends EnttecUSBDMXProDriver {
  private lost = false

  constructor(
    port: string,
    options: ConstructorParameters<typeof EnttecUSBDMXProDriver>[1],
    private readonly onPortLost: (err: Error) => void,
  ) {
    super(port, options)
  }

  override init(): Promise<void> {
    const opening = super.init()
    this.serialPort.on('error', this.reportLoss)
    this.serialPort.on('close', (err?: Error | null) => {
      if (err) this.reportLoss(err)
    })
    return opening
  }

  private readonly reportLoss = (err: Error): void => {
    if (this.lost) return
    this.lost = true
    this.onPortLost(err)
  }
}

export class EnttecProSender extends DmxTsSender {
  private dmxUniverse: number

  constructor(
    private port: string,
    private options = { dmxSpeed: ENTTEC_PRO_DEFAULT_REFRESH_RATE_HZ },
    private universeName: string = 'uni1',
    universe: number = 0,
  ) {
    super('Enttec Pro', log)
    this.dmxUniverse = universe
  }

  public async start(): Promise<void> {
    this.universe = await this.dmx.addUniverse(
      this.universeName,
      new ReportingEnttecProDriver(this.port, this.options, (err) =>
        this.reportLibraryError(err, 'enttecpro'),
      ),
    )
  }

  /** The driver writes its buffer `dmxSpeed` times a second, the default rate when unset. */
  public override getOutputRateHz(): number {
    return this.options.dmxSpeed || ENTTEC_PRO_DEFAULT_REFRESH_RATE_HZ
  }

  protected describeTarget(): string {
    return `port ${this.port}`
  }

  /** The serial driver is 1-based, so the blackout goes to the universe as it is. */
  protected writeBlackout(buffer: Record<number, number>): void {
    this.universe?.update(buffer)
  }

  /** At least two driver intervals, so a low configured rate still gets the blackout out. */
  protected override blackoutSettleMs(): number {
    return Math.max(100, Math.round(2000 / this.options.dmxSpeed))
  }

  public async send(universeBuffer: Record<number, number>): Promise<boolean> {
    try {
      this.verifySenderStarted()
      this.universe!.update(universeBuffer)
      return true
    } catch (err) {
      log.error('EnttecProSender error:', err)
      // update() only copies into the driver's buffer, so this is a send with no universe. A
      // failed serial write arrives on the port's error event.
      const errorEvent = new SenderError(err, { senderId: 'enttecpro', shouldDisable: true })
      this.emitSenderError(errorEvent)
      return false
    }
  }

  protected verifySenderStarted(): void {
    if (!this.universe) {
      throw new Error("EnttecProSender isn't started.")
    }
  }

  public getUniverse(): number {
    return this.dmxUniverse
  }
}
