import { ConfigurationManager } from '../../services/configuration/ConfigurationManager'
import { createLogger } from '../../shared/logger'
import {
  SenderManager,
  type SenderLetGoRecords,
  type SenderManagerIpcOptions,
} from '../../photonics-dmx/controllers/SenderManager'
import { SenderError, SenderId } from '../../photonics-dmx/senders/BaseSender'
import type { WireSenderId } from '../../photonics-dmx/types'
import type { OutputPacing } from '../../photonics-dmx/controllers/outputPacing'
import { createSenderErrorHandler } from './senderErrorHandler'
import { sendToAllWindows } from '../utils/windowUtils'
import { ipcError } from '../ipc/ipcResult'
import { RENDERER_RECEIVE } from '../../shared/ipcChannels'
import type { SenderNetworkStatePayload } from '../../shared/ipcTypes'
import {
  isSenderErrorHandled,
  markSenderErrorHandled,
  getLastErrorHandledTime,
  removeSenderErrorHandled,
} from '../senderErrorTracking'
import {
  artNetBaseRefreshIntervalMs,
  dmxOutputRefreshRateHzFromUnknownPayload,
  normalizeEnttecProDmxSpeedHz,
  normalizeOpenDmxSpeedHz,
} from '../../shared/dmxOutputRefresh'
import {
  validateSerialDevicePath,
  validateStoredArtNetConfig,
  validateStoredSacnConfig,
} from '../ipc/inputValidation'

const log = createLogger('SenderLifecycle')

interface NetworkErrorLike {
  code?: string
  syscall?: string
  port?: number
  address?: string
}

function isNetworkErrorLike(err: unknown): err is NetworkErrorLike {
  return err !== null && typeof err === 'object' && 'code' in err && 'syscall' in err
}

/**
 * A failed UDP send, whatever its code, which a wire sender's library raises uncaught. The sender
 * it belongs to is found by the port it was sent to.
 */
export function isNetworkSendError(err: unknown): err is NetworkErrorLike {
  return isNetworkErrorLike(err) && err.syscall === 'send'
}

/** Tells every window why a sender stayed off, with the push a failed switch press sends. */
function pushStartFailed(sender: SenderId, reason: unknown): void {
  sendToAllWindows(RENDERER_RECEIVE.SENDER_START_FAILED, { sender, error: ipcError(reason).error })
}

/**
 * The serial port a USB sender's stored config names, held to the rule `SENDER_ENABLE` applies,
 * because the file is editable by hand. Null when none is stored or it is not a serial device,
 * and every window is told why.
 */
function storedSerialPort(
  sender: 'enttecpro' | 'opendmx',
  port: string | undefined,
  label: string,
): string | null {
  if (!port) {
    log.error(`Leaving the ${label} sender off, it has no stored port`)
    pushStartFailed(sender, 'Device path is required')
    return null
  }
  const checked = validateSerialDevicePath(port)
  if (!checked.ok) {
    log.error(`Leaving the ${label} sender off, its stored port is invalid: ${checked.error}`)
    pushStartFailed(sender, checked.error)
    return null
  }
  return checked.value
}

function pushNetworkState(state: SenderNetworkStatePayload): void {
  sendToAllWindows(RENDERER_RECEIVE.SENDER_NETWORK_STATE, state)
}

export type OutputSenderStateSnapshot = {
  sacn: boolean
  artnet: boolean
  enttecpro: boolean
  opendmx: boolean
  ipc: boolean
}

export class SenderLifecycleController {
  private senderManager: SenderManager | null
  private readonly senderErrorHandler: (error: SenderError) => void
  private senderErrorTrackingCallback: ((senderId: string) => void) | null = null
  private wireSenderStartedCallback: ((wireId: WireSenderId) => void) | null = null
  /** Senders still letting go, kept across a restart so the next manager waits on them. */
  private readonly lettingGo: SenderLetGoRecords = new Map()

  /** `outputPacing` is where each sender manager records the wire outputs' rate. */
  constructor(
    private readonly getConfig: () => ConfigurationManager,
    private readonly ipcSenderOptions: SenderManagerIpcOptions,
    private readonly outputPacing: OutputPacing,
  ) {
    this.senderManager = new SenderManager(ipcSenderOptions, outputPacing, this.lettingGo)
    this.senderErrorHandler = createSenderErrorHandler(
      () => this.getSenderManager(),
      sendToAllWindows,
    )
    this.senderManager.onSendError(this.senderErrorHandler)
    this.senderManager.onNetworkState(pushNetworkState)
  }

  public ensureSenderManager(): void {
    if (this.senderManager === null) {
      this.senderManager = new SenderManager(
        this.ipcSenderOptions,
        this.outputPacing,
        this.lettingGo,
      )
      this.senderManager.onSendError(this.senderErrorHandler)
      this.senderManager.onNetworkState(pushNetworkState)
      if (this.senderErrorTrackingCallback) {
        this.senderManager.setOnSenderEnabled(this.senderErrorTrackingCallback)
      }
      this.senderManager.setOnWireSenderStarted(this.wireSenderStartedCallback)
    }
  }

  public getSenderManager(): SenderManager {
    this.ensureSenderManager()
    return this.senderManager!
  }

  /** For restart: snapshot of which outputs are enabled, or null if no manager yet. */
  public getActiveOutputSenderSnapshotIfAny(): OutputSenderStateSnapshot | null {
    if (!this.senderManager) return null
    const sm = this.senderManager
    return {
      sacn: sm.isSenderEnabled('sacn'),
      artnet: sm.isSenderEnabled('artnet'),
      enttecpro: sm.isSenderEnabled('enttecpro'),
      opendmx: sm.isSenderEnabled('opendmx'),
      ipc: sm.isSenderEnabled('ipc'),
    }
  }

  /** Enabled-state of each output sender, for status displays and diagnostics. */
  public getOutputSenderStatus(): OutputSenderStateSnapshot {
    const sm = this.getSenderManager()
    return {
      sacn: sm.isSenderEnabled('sacn'),
      artnet: sm.isSenderEnabled('artnet'),
      enttecpro: sm.isSenderEnabled('enttecpro'),
      opendmx: sm.isSenderEnabled('opendmx'),
      ipc: sm.isSenderEnabled('ipc'),
    }
  }

  /** The senders on but not reaching the network, each with the error that opened its run. */
  public getSendersNotReachingNetwork(): Record<string, string> {
    return this.getSenderManager().getFailingRunErrors()
  }

  public setSenderErrorTrackingCallback(callback: (senderId: string) => void): void {
    this.senderErrorTrackingCallback = callback
    this.ensureSenderManager()
    this.senderManager!.setOnSenderEnabled(callback)
  }

  /** Run `callback` each time a wire sender starts, on this manager and any that replaces it. */
  public setOnWireSenderStarted(callback: (wireId: WireSenderId) => void): void {
    this.wireSenderStartedCallback = callback
    this.getSenderManager().setOnWireSenderStarted(callback)
  }

  public async shutdownSenderOnAppExit(): Promise<void> {
    if (this.senderManager) {
      try {
        await this.senderManager.shutdown()
      } catch (err) {
        log.error('Error shutting down sender manager:', err)
      }
    }
  }

  /** Shut down the current manager and clear the reference so the next `init` creates a new instance. */
  public async resetSenderForControllerRestart(): Promise<void> {
    if (this.senderManager) {
      try {
        await this.senderManager.shutdown()
      } catch (err) {
        log.error('Error shutting down sender manager:', err)
      }
    }
    this.senderManager = null
  }

  /**
   * Re-enable the senders that were running before a controller restart, each with the
   * configuration saved for it, so output carries on without the user toggling them again. The
   * saved `dmxOutputConfig` flags say which outputs the Status page offers, not which run. A
   * sender whose stored configuration is refused or names no host or port, or whose start fails,
   * is announced to every window with the reason.
   */
  public async restoreRunningSenders(sendersToRestore: OutputSenderStateSnapshot): Promise<void> {
    const prefs = this.getConfig().getAllPreferences()

    this.ensureSenderManager()
    const sm = this.senderManager!

    if (sendersToRestore.ipc) {
      try {
        await sm.enableSender('ipc', 'ipc', { sender: 'ipc' })
        log.info('Restored IPC sender after restart')
      } catch (err) {
        log.error('Failed to restore IPC sender after restart:', err)
        pushStartFailed('ipc', err)
      }
    }

    if (sendersToRestore.sacn) {
      // Checked again on the way out, because the file is editable by hand and what it holds is
      // not necessarily what a write path would accept today.
      const stored = validateStoredSacnConfig(prefs.sacnConfig ?? {})
      if (!stored.ok) {
        log.error(
          `Leaving the sACN sender off, its stored configuration is invalid: ${stored.error}`,
        )
        pushStartFailed('sacn', stored.error)
      } else {
        const sc = stored.value
        const hz = dmxOutputRefreshRateHzFromUnknownPayload({
          refreshRateHz: sc.refreshRateHz,
        })
        try {
          await sm.enableSender('sacn', 'sacn', {
            sender: 'sacn',
            universe: sc.universe ?? 1,
            networkInterface: sc.networkInterface || undefined,
            useUnicast: sc.useUnicast ?? false,
            unicastDestination: sc.unicastDestination || undefined,
            maxOutputRate: hz,
            minRefreshRate: hz,
          })
          log.info('Restored sACN sender from preferences')
        } catch (err) {
          log.error('Failed to restore sACN sender after restart:', err)
          pushStartFailed('sacn', err)
        }
      }
    }

    if (sendersToRestore.artnet) {
      const stored = validateStoredArtNetConfig(prefs.artNetConfig ?? {})
      if (!stored.ok) {
        log.error(
          `Leaving the Art-Net sender off, its stored configuration is invalid: ${stored.error}`,
        )
        pushStartFailed('artnet', stored.error)
      } else if (!stored.value.host) {
        log.error('Leaving the Art-Net sender off, it has no stored host')
        pushStartFailed('artnet', 'Host is required')
      } else {
        const ac = stored.value
        const hz = dmxOutputRefreshRateHzFromUnknownPayload({
          refreshRateHz: ac.refreshRateHz,
        })
        try {
          await sm.enableSender('artnet', 'artnet', {
            sender: 'artnet',
            host: ac.host,
            universe: ac.universe,
            net: ac.net,
            subnet: ac.subnet,
            port: ac.port,
            base_refresh_interval: artNetBaseRefreshIntervalMs(hz),
            maxOutputRate: hz,
          })
          log.info('Restored Art-Net sender from preferences')
        } catch (err) {
          log.error('Failed to restore Art-Net sender after restart:', err)
          pushStartFailed('artnet', err)
        }
      }
    }

    if (sendersToRestore.enttecpro) {
      const ec = prefs.enttecProConfig
      const port = storedSerialPort('enttecpro', ec?.port, 'Enttec Pro')
      if (ec && port) {
        try {
          await sm.enableSender('enttecpro', 'enttecpro', {
            sender: 'enttecpro',
            devicePath: port,
            dmxSpeed: normalizeEnttecProDmxSpeedHz(ec.dmxSpeed),
          })
          log.info('Restored Enttec Pro sender from preferences')
        } catch (err) {
          log.error('Failed to restore Enttec Pro sender after restart:', err)
          pushStartFailed('enttecpro', err)
        }
      }
    }

    if (sendersToRestore.opendmx) {
      const oc = prefs.openDmxConfig
      const port = storedSerialPort('opendmx', oc?.port, 'OpenDMX')
      if (oc && port) {
        try {
          await sm.enableSender('opendmx', 'opendmx', {
            sender: 'opendmx',
            devicePath: port,
            dmxSpeed: normalizeOpenDmxSpeedHz(oc.dmxSpeed),
          })
          log.info('Restored OpenDMX sender from preferences')
        } catch (err) {
          log.error('Failed to restore OpenDMX sender after restart:', err)
          pushStartFailed('opendmx', err)
        }
      }
    }
  }

  /**
   * Handles uncaught exceptions that are network sender errors. A running sender's failed send
   * counts against its failing run, the same as a failed send the sender reports itself. One that
   * fails while the sender is still starting fails the start, through the senderErrorHandler. One
   * from a sender switched off whose stop has not settled is logged as a warning and goes no
   * further. A failed send from a sender's port to an address it does not send its frames to is
   * dropped: dmxnet broadcasts its ArtPollReply on every interface from the Art-Net port.
   * @returns true if the error was handled as a network sender error, false otherwise
   */
  public handleUncaughtException(error: unknown, getIsInitialized: () => boolean): boolean {
    if (!isNetworkSendError(error) || !this.senderManager || !getIsInitialized()) {
      return false
    }

    let senderId: string | null = null
    const senderManager = this.senderManager
    if (error.port != null) {
      senderId = senderManager.getSenderIdByPort(error.port)
      const stopping = senderId ? null : senderManager.getStoppingSenderIdByPort(error.port)
      if (stopping) {
        log.warn(`A ${stopping} send failed while it stopped:`, error)
        return true
      }
      if (senderId && !senderManager.sendsTo(senderId, error.address)) {
        log.debug(`A ${senderId} send to ${error.address} failed:`, error)
        return true
      }
    }
    if (!senderId && error.port == null && error.address) {
      if (senderManager.isSenderEnabled('artnet')) {
        senderId = 'artnet'
      } else if (senderManager.isSenderEnabled('sacn')) {
        senderId = 'sacn'
      }
    }

    if (!senderId) {
      return false
    }

    if (senderManager.reportFailedSend(senderId as SenderId, error)) {
      return true
    }

    const now = Date.now()
    if (now - getLastErrorHandledTime(senderId) < 1000) {
      return true
    }
    if (isSenderErrorHandled(senderId)) {
      return true
    }

    try {
      if (!this.senderManager.isSenderEnabled(senderId)) {
        return false
      }
      markSenderErrorHandled(senderId, now)

      const senderError = new SenderError(error, {
        senderId: senderId as SenderId,
        shouldDisable: true,
      })

      log.error(`Network sender error (${senderId}) while it starts:`, error)
      this.senderManager.markInitFailed(senderId)
      this.senderManager.emitSenderError(senderError)
      return true
    } catch (err) {
      log.error(`Error handling ${senderId} uncaught exception:`, err)
      removeSenderErrorHandled(senderId)
      return false
    }
  }
}
