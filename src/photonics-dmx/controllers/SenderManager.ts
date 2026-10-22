// src/managers/SenderManager.ts
import { EventEmitter } from 'node:events'
import { createLogger } from '../../shared/logger'
import {
  normalizeEnttecProDmxSpeedHz,
  normalizeOpenDmxSpeedHz,
} from '../../shared/dmxOutputRefresh'
import { BaseSender, SenderError } from '../senders/BaseSender'
import type { OutputPacing } from './outputPacing'
import { IpcSender } from '../senders/IpcSender'
import { ArtNetSender } from '../senders/ArtNetSender'
import { SacnSender } from '../senders/SacnSender'
import { EnttecProSender } from '../senders/EnttecProSender'
import { OpenDmxSender } from '../senders/OpenDmxSender'
import type { SenderConfig, WireSenderId } from '../types'
import { WIRE_SENDER_IDS } from '../types'
import type { DmxValuesPayload } from '../../shared/ipcTypes'
import type { RuntimeBroadcaster } from '../runtime/broadcaster'

const log = createLogger('SenderManager')

/** How long a sender's start may take before the enable fails and the sender is stopped. */
export const SENDER_START_TIMEOUT_MS = 10_000

export type SenderManagerIpcOptions = {
  broadcaster: RuntimeBroadcaster
  hasReceivers: () => boolean
}

/**
 * Per sender id, settles once a sender let go of after a failed start or a network error has
 * stopped.
 */
export type SenderLetGoRecords = Map<string, Promise<void>>

/**
 * Senders are responsible for actually broadcasting the
 * DMX data the light fixtures. The specific method
 * will depend on which sender(s) are enabled.
 *
 * sACN and Enttec Pro are example senders.
 */
export class SenderManager {
  private enabledSenders: Map<string, BaseSender>
  private eventEmitter: EventEmitter
  private ipcSender: IpcSender | null = null
  private initializingSenders: Set<string> = new Set()
  /** Each sender's enable, disable and restart run one at a time, in the order they were asked. */
  private readonly senderOps = new Map<string, Promise<void>>()
  private failedDuringInit: Set<string> = new Set()
  private initializingSenderPorts: Map<string, number | null> = new Map()
  private onSenderEnabledCallback: ((senderId: string) => void) | null = null
  private onWireSenderStartedCallback: ((wireId: WireSenderId) => void) | null = null

  /**
   * @param lettingGo The let-go records, held by the owner when a manager that replaces this one
   *   must wait on the starts this one let go of.
   */
  /** `outputPacing` is where the slowest enabled wire output's rate is recorded. */
  constructor(
    private readonly ipcOptions: SenderManagerIpcOptions,
    private readonly outputPacing: OutputPacing,
    private readonly lettingGo: SenderLetGoRecords = new Map(),
  ) {
    this.enabledSenders = new Map<string, BaseSender>()
    this.eventEmitter = new EventEmitter()
  }

  /**
   * Set a callback to be invoked when a sender is successfully enabled.
   * This is used to clear error tracking state when a sender is re-enabled after a network error.
   * @param callback Function to call with the sender ID when a sender is enabled
   */
  public setOnSenderEnabled(callback: (senderId: string) => void): void {
    this.onSenderEnabledCallback = callback
  }

  /**
   * Set a callback run with a wire sender's id each time it has started and takes frames, so the
   * output the other senders carry can reach it.
   */
  public setOnWireSenderStarted(callback: ((wireId: WireSenderId) => void) | null): void {
    this.onWireSenderStartedCallback = callback
  }

  /**
   * Mark a sender as failed during initialization (e.g. network error during start()).
   * Used by the uncaught-exception handler so enableSender can abort after start() resolves.
   */
  public markInitFailed(senderId: string): void {
    this.failedDuringInit.add(senderId)
  }

  /**
   * Enables a sender by starting it and registering its error handler.
   * @param id A unique string identifier for the sender.
   * @param senderType The type of sender to create ('artnet', 'sacn', 'enttecpro', 'ipc').
   * @param config Configuration for the sender.
   */
  public enableSender(
    id: string,
    senderType: 'artnet' | 'sacn' | 'enttecpro' | 'opendmx' | 'ipc',
    config: SenderConfig,
  ): Promise<void> {
    return this.queueSenderOp(id, () => this.enableNow(id, senderType, config))
  }

  private queueSenderOp(id: string, op: () => Promise<void>): Promise<void> {
    // Both arms run the op, and a failed op settles its slot so the ones behind it still run.
    const run = (this.senderOps.get(id) ?? Promise.resolve()).then(op, op)
    const settled = run.then(
      () => undefined,
      () => undefined,
    )
    this.senderOps.set(id, settled)
    void settled.then(() => {
      if (this.senderOps.get(id) === settled) {
        this.senderOps.delete(id)
      }
    })
    return run
  }

  private async enableNow(
    id: string,
    senderType: 'artnet' | 'sacn' | 'enttecpro' | 'opendmx' | 'ipc',
    config: SenderConfig,
  ): Promise<void> {
    if (this.enabledSenders.has(id) || this.initializingSenders.has(id)) {
      log.warn(`Sender with ID "${id}" is already enabled or initializing.`)
      return
    }
    await this.awaitLetGo(id)
    await this.startSender(id, senderType, config)
  }

  /**
   * Waits for a sender of `id` this manager let go of to stop, so a retry never opens the device
   * beside it. A sender still open after one more start bound refuses the retry.
   */
  private async awaitLetGo(id: string): Promise<void> {
    const letGo = this.lettingGo.get(id)
    if (!letGo) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const outOfTime = new Promise<'out of time'>((resolve) => {
      timer = setTimeout(() => resolve('out of time'), SENDER_START_TIMEOUT_MS)
    })
    try {
      const outcome = await Promise.race([letGo.then(() => 'let go' as const), outOfTime])
      if (outcome === 'let go') return
    } finally {
      clearTimeout(timer)
    }
    throw new Error(`Sender "${id}" is still letting go of its device`)
  }

  private async startSender(
    id: string,
    senderType: 'artnet' | 'sacn' | 'enttecpro' | 'opendmx' | 'ipc',
    config: SenderConfig,
  ): Promise<void> {
    // Mark this sender as initializing
    this.initializingSenders.add(id)

    // Clear any error tracking for this sender so errors during start() can be handled
    if (this.onSenderEnabledCallback) {
      this.onSenderEnabledCallback(id)
    }
    this.failedDuringInit.delete(id)

    try {
      if (senderType === 'ipc') {
        // Handle IPC sender separately (runs in main process)
        if (this.ipcSender) {
          log.warn('IPC sender is already enabled.')
          this.initializingSenders.delete(id)
          return
        }

        this.ipcSender = new IpcSender(this.ipcOptions.broadcaster, this.ipcOptions.hasReceivers)
        await this.ipcSender.start()

        log.info('IPC sender enabled and started successfully.')
        this.initializingSenders.delete(id)
      } else {
        // Handle network senders directly
        log.info(`Creating direct sender for ${senderType} with ID "${id}"`)

        let sender: BaseSender

        // Create sender instance based on type (switch on config.sender for type narrowing)
        switch (config.sender) {
          case 'artnet': {
            const host = config.host || '127.0.0.1'
            const artnetOptions = {
              universe: config.universe ?? 1,
              net: config.net ?? 0,
              subnet: config.subnet ?? 0,
              port: config.port ?? 6454,
              base_refresh_interval: config.base_refresh_interval ?? 1000,
              maxOutputRate: config.maxOutputRate,
            }
            sender = new ArtNetSender(host, artnetOptions)
            break
          }

          case 'sacn': {
            sender = new SacnSender({
              universe: config.universe,
              networkInterface: config.networkInterface,
              useUnicast: config.useUnicast,
              unicastDestination: config.unicastDestination,
              maxOutputRate: config.maxOutputRate,
              minRefreshRate: config.minRefreshRate,
            })
            break
          }

          case 'enttecpro': {
            const devicePath = config.devicePath
            if (!devicePath) {
              throw new Error('Device path (port) is required for EnttecPro sender')
            }
            // USB adapters are single-universe; always universe 0
            const USB_UNIVERSE = 0
            sender = new EnttecProSender(
              devicePath,
              { dmxSpeed: normalizeEnttecProDmxSpeedHz(config.dmxSpeed) },
              'uni1',
              USB_UNIVERSE,
            )
            break
          }

          case 'opendmx': {
            const openDevicePath = config.devicePath
            if (!openDevicePath) {
              throw new Error('Device path (port) is required for OpenDMX sender')
            }
            // USB adapters are single-universe; always universe 0
            const USB_UNIVERSE = 0
            sender = new OpenDmxSender(
              openDevicePath,
              { dmxSpeed: normalizeOpenDmxSpeedHz(config.dmxSpeed) },
              'uni1',
              USB_UNIVERSE,
            )
            break
          }

          case 'ipc':
            // IPC is handled above; should not reach here
            throw new Error('IPC sender must be enabled via ipc branch')

          default:
            throw new Error(`Unknown sender type: ${senderType}`)
        }

        log.info(`Direct sender created for "${id}"`)

        // Track this sender's port so getSenderIdByPort works during initialization
        this.initializingSenderPorts.set(id, sender.getConfiguredPort())

        // Register error handler before starting
        sender.onSendError(this.handleSenderError)

        // Start the sender and wait for it to complete
        log.info(`Starting sender "${id}"...`)
        await this.startWithin(id, sender)

        if (this.failedDuringInit.has(id)) {
          this.failedDuringInit.delete(id)
          this.initializingSenders.delete(id)
          this.initializingSenderPorts.delete(id)
          sender.removeSendError(this.handleSenderError)
          this.recordLetGo(
            id,
            sender
              .stop()
              .catch((err) => log.error(`Error stopping ${id} after init failure:`, err)),
          )
          throw new Error(`Sender "${id}" encountered a network error during initialization`)
        }

        log.info(`Sender "${id}" started successfully`)

        // Only add to enabled senders after successful startup
        this.enabledSenders.set(id, sender)
        this.recordWireOutputRate()
        log.info(`Direct sender with ID "${id}" enabled and started successfully.`)

        // Remove from initializing set
        this.initializingSenders.delete(id)
        this.initializingSenderPorts.delete(id)
        this.notifyWireSenderStarted(id)
      }
    } catch (err) {
      log.error(`Error starting sender with ID "${id}":`, err)
      // Remove from initializing set on error
      this.initializingSenders.delete(id)
      this.initializingSenderPorts.delete(id)

      // Re-throw the error so the IPC handler can catch it and send the failure notification
      throw err
    }
  }

  /**
   * Starts `sender` within {@link SENDER_START_TIMEOUT_MS}. A start still open at the bound fails
   * the enable, and the sender is stopped then and again if its start settles later.
   */
  private async startWithin(id: string, sender: BaseSender): Promise<void> {
    const started = sender.start()
    let timer: ReturnType<typeof setTimeout> | undefined
    const outOfTime = new Promise<'out of time'>((resolve) => {
      timer = setTimeout(() => resolve('out of time'), SENDER_START_TIMEOUT_MS)
    })
    try {
      const outcome = await Promise.race([started.then(() => 'started' as const), outOfTime])
      if (outcome === 'started') return
    } finally {
      clearTimeout(timer)
    }
    sender.removeSendError(this.handleSenderError)
    const discard = (): Promise<void> =>
      sender
        .stop()
        .catch((err) => log.error(`Error stopping ${id} after its start timed out:`, err))
    this.recordLetGo(
      id,
      Promise.all([
        discard(),
        started.then(discard, (err) =>
          log.warn(`Sender "${id}" failed after its start timed out:`, err),
        ),
      ]),
    )
    throw new Error(`Sender "${id}" did not start within ${SENDER_START_TIMEOUT_MS / 1000} seconds`)
  }

  /** Records `stopping` as a let-go of `id`, alongside any let-go of it still open. */
  private recordLetGo(id: string, stopping: Promise<unknown>): void {
    const open = this.lettingGo.get(id)
    const letGo = Promise.all([open, stopping]).then(() => undefined)
    this.lettingGo.set(id, letGo)
    void letGo.then(() => {
      if (this.lettingGo.get(id) === letGo) this.lettingGo.delete(id)
    })
  }

  /**
   * Disables a sender by stopping it and removing its error handler. A sender still starting is
   * stopped once its start settles.
   * @param id The unique identifier for the sender to disable.
   */
  public disableSender(id: string): Promise<void> {
    return this.queueSenderOp(id, () => this.disableNow(id))
  }

  private async disableNow(id: string): Promise<void> {
    if (id === 'ipc') {
      // Handle IPC sender separately
      if (this.ipcSender) {
        try {
          await this.ipcSender.stop()
          this.ipcSender = null
          this.initializingSenders.delete(id)
          log.info('IPC sender disabled.')
        } catch (err) {
          log.error('Error stopping IPC sender:', err)
        }
      }
      return
    }

    const sender = this.enabledSenders.get(id)
    if (!sender) {
      log.warn(`No enabled sender with ID "${id}" found.`)
      return
    }

    // Detach the sender before stopping it. stop() blacks the universe out and then waits briefly
    // before closing; while it runs, the publisher must no longer route frames here (send() gates
    // on enabledSenders) or a live cue frame would land after the blackout and hold the last state
    // on the wire. Removing the error handler first also prevents a stop()-time error from
    // re-entering disableSender.
    sender.removeSendError(this.handleSenderError)
    this.enabledSenders.delete(id)
    this.initializingSenders.delete(id)
    this.recordWireOutputRate()

    try {
      await sender.stop()
    } catch (err) {
      log.error(`Error stopping sender with ID "${id}":`, err)
    }
    log.info(`Sender with ID "${id}" disabled.`)
  }

  /**
   * Restarts a sender with new configuration. A sender still starting up is restarted once its
   * start settles, so a configuration sent while it comes up is not dropped. One whose start fails
   * is left off.
   * @param id The unique string identifier for the sender.
   * @param config New configuration for the sender.
   */
  public restartSender(id: string, config: SenderConfig): Promise<void> {
    return this.queueSenderOp(id, async () => {
      if (!this.enabledSenders.has(id)) {
        log.warn(`Sender with ID "${id}" is not enabled, cannot restart.`)
        return
      }
      log.info(`Restarting sender with ID "${id}" with new configuration`)
      await this.disableNow(id)
      await this.enableNow(id, config.sender || 'sacn', config)
    })
  }

  /**
   * Disables all senders: detach EVERY sender first (error handler off, removed from
   * `enabledSenders` so `send()` drops frames for all of them), then stop them concurrently.
   * Detaching before any `stop()` runs means a frame published at any point during the bulk
   * disable cannot land after a sender's blackout and hold the last state on the wire.
   */
  public async disableAllSenders(): Promise<void> {
    log.info('SenderManager: disabling all senders')
    const detached = [...this.enabledSenders.entries()]
    for (const [, sender] of detached) {
      sender.removeSendError(this.handleSenderError)
    }
    this.enabledSenders.clear()
    this.initializingSenders.clear()
    this.recordWireOutputRate()
    await Promise.all(
      detached.map(async ([id, sender]) => {
        try {
          await sender.stop()
        } catch (err) {
          log.error(`Error stopping sender with ID "${id}":`, err)
        }
        log.info(`Sender with ID "${id}" disabled.`)
      }),
    )
    log.info('All senders disabled and removed from manager')
  }

  /**
   * Sends a pre-built universe buffer to the specified wire-sender slot. The publisher decides
   * which slot receives which buffer (per-rig routing happens upstream); this method just
   * dispatches. Calls for a slot that is not currently enabled are silently dropped — handles
   * the race where a sender gets disabled between dispatch and send.
   *
   * IPC is **not** a wire sender and is dispatched separately via {@link sendIpc} because its
   * payload shape (per-rig tagged union) differs from the flat wire buffer.
   *
   * @param slotId Which wire-sender slot to send to.
   * @param universeBuffer Complete DMX universe buffer (channel -> value mapping).
   */
  public send(slotId: WireSenderId, universeBuffer: Record<number, number>): Promise<boolean> {
    const sender = this.enabledSenders.get(slotId)
    if (!sender) {
      return Promise.resolve(false)
    }
    // A sender answers whether the frame reached the wire, and reports the reason separately
    // through its error emitter. The rejection arm is for a sender that throws outright.
    return Promise.resolve(sender.send(universeBuffer)).then(
      (delivered) => delivered,
      (error) => {
        log.error(`Error sending data with ${sender.constructor.name}:`, error)
        if (error instanceof SenderError && error.shouldDisable) {
          this.handleSenderError(error)
        }
        return false
      },
    )
  }

  /**
   * Dispatches a {@link DmxValuesPayload} to the IPC preview channel. No-op if IPC is not
   * currently enabled. IPC is handled separately from wire senders because its payload is a
   * tagged per-rig (or manual) structure rather than a flat channel buffer — keeping it off
   * the per-wire-slot governor pipeline keeps the IPC path simple and free of dirty-skip
   * complexity it doesn't need.
   */
  public sendIpc(payload: DmxValuesPayload): void {
    if (!this.ipcSender) {
      return
    }
    Promise.resolve(this.ipcSender.send(payload)).catch((error) => {
      log.error('Error sending payload to IPC sender:', error)
    })
  }

  /**
   * Returns the currently enabled wire-sender ids (i.e. excluding the IPC preview channel).
   * Used by the publisher to materialise per-rig output routing — rigs with `outputs: undefined`
   * publish to whatever this returns at the current frame.
   */
  public getEnabledWireSenders(): WireSenderId[] {
    const result: WireSenderId[] = []
    for (const id of WIRE_SENDER_IDS) {
      if (this.enabledSenders.has(id)) {
        result.push(id)
      }
    }
    return result
  }

  /**
   * Returns true if the IPC preview slot is currently enabled. The IPC slot always receives
   * every active rig (the renderer's existing preview rig-selector filters for display).
   */
  public isIpcEnabled(): boolean {
    return this.ipcSender !== null
  }

  /**
   * Shuts down the manager by disabling all senders.
   */
  public async shutdown(): Promise<void> {
    log.info('SenderManager shutdown: starting')
    try {
      await this.disableAllSenders()

      // Stop IPC sender if it's running
      if (this.ipcSender) {
        try {
          await this.ipcSender.stop()
          this.ipcSender = null
          log.info('IPC sender shutdown: completed')
        } catch (err) {
          log.error('Error shutting down IPC sender:', err)
        }
      }

      log.info('SenderManager shutdown: completed')
    } catch (error) {
      log.error('SenderManager shutdown error:', error)
      throw error
    }
  }

  /**
   * Registers an event listener for sender errors.
   * @param listener The callback to handle sender errors.
   */
  public onSendError(listener: (error: SenderError) => void): void {
    this.eventEmitter.on('SenderError', listener)
  }

  /**
   * Removes an event listener for sender errors.
   * @param listener The callback to remove.
   */
  public removeSendError(listener: (error: SenderError) => void): void {
    this.eventEmitter.off('SenderError', listener)
  }

  /**
   * Get the list of enabled sender IDs
   * @returns Array of enabled sender IDs
   */
  public getEnabledSenders(): string[] {
    return Array.from(this.enabledSenders.keys())
  }

  /**
   * Check if a specific sender is enabled or currently initializing
   * @param senderId The sender ID to check
   * @returns True if the sender is enabled or initializing, false otherwise
   */
  public isSenderEnabled(senderId: string): boolean {
    if (senderId === 'ipc') {
      return this.ipcSender !== null || this.initializingSenders.has(senderId)
    }
    return this.enabledSenders.has(senderId) || this.initializingSenders.has(senderId)
  }

  /**
   * Get the sender ID whose configured port matches the given port (for network error identification).
   * @param port The port number from the error
   * @returns The sender ID, or null if no enabled sender uses this port
   */
  public getSenderIdByPort(port: number): string | null {
    for (const [id, sender] of this.enabledSenders) {
      if (sender.getConfiguredPort() === port) {
        return id
      }
    }
    // Also check senders that are still being initialized
    for (const [id, senderPort] of this.initializingSenderPorts) {
      if (senderPort === port) {
        return id
      }
    }
    return null
  }

  /**
   * Takes an enabled sender off the wire at once after an uncaught network error and stops it, on
   * its op queue and as a let-go, so a re-enable opens the device only once it has closed. Returns
   * whether the sender was enabled.
   */
  public stopAfterNetworkError(senderId: string): boolean {
    const sender = this.enabledSenders.get(senderId)
    if (!sender) {
      return false
    }
    sender.removeSendError(this.handleSenderError)
    this.enabledSenders.delete(senderId)
    this.recordWireOutputRate()
    const stopping = sender
      .stop()
      .catch((err: unknown) =>
        log.error(`Error stopping ${senderId} sender after network error:`, err),
      )
    this.recordLetGo(senderId, stopping)
    void this.queueSenderOp(senderId, () => stopping)
    return true
  }

  /** Records the slowest rate among the enabled wire senders for the flash sizes cues read. */
  private recordWireOutputRate(): void {
    const rates = [...this.enabledSenders.values()]
      .map((sender) => sender.getOutputRateHz())
      .filter((hz) => hz > 0)
    this.outputPacing.setWireRateHz(rates.length > 0 ? Math.min(...rates) : 0)
  }

  /** A callback that throws is logged, and the sender that started stays enabled. */
  private notifyWireSenderStarted(id: string): void {
    const wireId = WIRE_SENDER_IDS.find((wire) => wire === id)
    if (wireId === undefined) {
      return
    }
    try {
      this.onWireSenderStartedCallback?.(wireId)
    } catch (err) {
      log.error('Error sending current output to a started sender:', err)
    }
  }

  // Using an arrow function to ensure correct "this" binding.
  private handleSenderError = (senderErr: SenderError): void => {
    this.eventEmitter.emit('SenderError', senderErr)
  }

  /**
   * Emit a sender error through the manager (e.g. when error occurs during initializing).
   */
  public emitSenderError(error: SenderError): void {
    this.handleSenderError(error)
  }
}

/** The part of SenderManager a DmxPublisher sends through. */
export type PublisherSenders = Pick<
  SenderManager,
  'send' | 'sendIpc' | 'getEnabledWireSenders' | 'isIpcEnabled'
>
