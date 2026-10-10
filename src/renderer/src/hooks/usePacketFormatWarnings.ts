import { useEffect } from 'react'
import { atom, useSetAtom } from 'jotai'
import { getPacketFormatWarnings } from '../ipcApi'
import { registerIpcListener } from '../utils/ipcHelpers'
import { useLatestGenerationGate } from './useLatestGenerationGate'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import type { NoticeView, PacketFormatWarning } from '../../../shared/notices'
import { createLogger } from '../../../shared/logger'

const log = createLogger('usePacketFormatWarnings')

/**
 * The listeners rejecting a packet format this build does not recognise, one entry each, as main
 * last announced them.
 */
export const packetFormatWarningsAtom = atom<PacketFormatWarning[]>([])

/** Sources whose warning the user dismissed. They stay hidden until the app restarts. */
export const dismissedPacketWarningsAtom = atom<ReadonlySet<PacketFormatWarning['source']>>(
  new Set<PacketFormatWarning['source']>(),
)

/**
 * The feed advisories that explain a YARG warning: those naming YARG versions, narrowed to the
 * rejected packets' datagram version when the listener read one. RB3E advisories carry no
 * versions to match, so an RB3E warning pairs with none.
 */
export function pairedAdvisories(
  warning: PacketFormatWarning,
  notices: readonly NoticeView[],
): NoticeView[] {
  if (warning.source !== 'yarg') return []
  const version = warning.datagramVersion === undefined ? null : String(warning.datagramVersion)
  return notices.filter(
    (notice) =>
      notice.kind === 'advisory' &&
      notice.yargVersions.length > 0 &&
      (version === null || notice.yargVersions.includes(version)),
  )
}

/**
 * Keeps packetFormatWarningsAtom on the warnings main holds: read once on mount, then followed as
 * main announces them. The main window runs it, once.
 */
export function usePacketFormatWarningsSync(): void {
  const setWarnings = useSetAtom(packetFormatWarningsAtom)
  const { nextGeneration, isCurrentGeneration } = useLatestGenerationGate()

  useEffect(() => {
    const stop = registerIpcListener(RENDERER_RECEIVE.PACKET_FORMAT_WARNINGS, (warnings) => {
      // An announcement is newer than any read still under way.
      nextGeneration()
      setWarnings(warnings)
    })
    const token = nextGeneration()
    getPacketFormatWarnings().then(
      (warnings) => {
        if (isCurrentGeneration(token)) setWarnings(warnings)
      },
      (error: unknown) => log.error('Failed to read the packet format warnings:', error),
    )
    return stop
  }, [setWarnings, nextGeneration, isCurrentGeneration])
}
