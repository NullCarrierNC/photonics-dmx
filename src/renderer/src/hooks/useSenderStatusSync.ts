import { useSetAtom } from 'jotai'
import {
  senderArtNetEnabledAtom,
  senderEnttecProEnabledAtom,
  senderOpenDmxEnabledAtom,
  senderSacnEnabledAtom,
  sendersNotReachingNetworkAtom,
} from '../atoms'
import { getSystemStatus } from '../ipcApi'
import { onPush, useMainState } from './useMainState'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import { createLogger } from '../../../shared/logger'

const log = createLogger('useSenderStatusSync')

const SWITCHED_SENDERS = ['sacn', 'artnet', 'enttecpro', 'opendmx'] as const
type SwitchedSender = (typeof SWITCHED_SENDERS)[number]

function isSwitchedSender(sender: string): sender is SwitchedSender {
  return SWITCHED_SENDERS.some((name) => name === sender)
}

/**
 * Keeps the output sender switches on the senders main runs: read on mount and after a restart,
 * which restores senders from preferences, and switched off when main announces a sender failed
 * to start or lost its network. A running sender main reports as not reaching the network, on the
 * same read or as it happens, is held in sendersNotReachingNetworkAtom until main reports it
 * reaching it again.
 */
export function useSenderStatusSync(): void {
  const running: Record<SwitchedSender, (value: boolean) => void> = {
    sacn: useSetAtom(senderSacnEnabledAtom),
    artnet: useSetAtom(senderArtNetEnabledAtom),
    enttecpro: useSetAtom(senderEnttecProEnabledAtom),
    opendmx: useSetAtom(senderOpenDmxEnabledAtom),
  }
  const stopped = ({ sender }: { sender: string }): void => {
    if (isSwitchedSender(sender)) running[sender](false)
  }

  useMainState({
    read: getSystemStatus,
    apply: (status) => {
      if (!status.success) return
      for (const sender of SWITCHED_SENDERS) running[sender](status.senderStatus[sender])
    },
    failed: (error) => log.error('Failed to read which senders are running:', error),
    rereadOn: [RENDERER_RECEIVE.CONTROLLERS_RESTARTED],
    pushes: [
      onPush(RENDERER_RECEIVE.SENDER_START_FAILED, stopped),
      onPush(RENDERER_RECEIVE.SENDER_NETWORK_ERROR, stopped),
    ],
  })

  const setNotReaching = useSetAtom(sendersNotReachingNetworkAtom)
  useMainState({
    read: getSystemStatus,
    apply: (status) => {
      if (!status.success) return
      const notReaching: Partial<Record<SwitchedSender, string>> = {}
      for (const sender of SWITCHED_SENDERS) {
        const error = status.notReachingNetwork[sender]
        if (error !== undefined) notReaching[sender] = error
      }
      setNotReaching(notReaching)
    },
    failed: (error) => log.error('Failed to read which senders reach the network:', error),
    rereadOn: [RENDERER_RECEIVE.CONTROLLERS_RESTARTED],
    pushes: [
      onPush(RENDERER_RECEIVE.SENDER_NETWORK_STATE, ({ sender, failing, error }) => {
        if (!isSwitchedSender(sender)) return
        setNotReaching((current) => {
          const next = { ...current }
          if (failing) {
            next[sender] = error ?? ''
          } else {
            delete next[sender]
          }
          return next
        })
      }),
    ],
  })
}
