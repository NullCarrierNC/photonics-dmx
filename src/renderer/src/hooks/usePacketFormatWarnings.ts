import { useEffect } from 'react'
import { atom, useSetAtom } from 'jotai'
import { registerIpcListener } from '../utils/ipcHelpers'
import { RENDERER_RECEIVE } from '../../../shared/ipcChannels'
import type { NoticeView, PacketFormatWarning } from '../../../shared/notices'

/** The listeners rejecting a packet format this build does not recognise, one entry each. */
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

/** Follows the packet format warnings main announces. The main window runs it, once. */
export function usePacketFormatWarningsSync(): void {
  const setWarnings = useSetAtom(packetFormatWarningsAtom)

  useEffect(
    () =>
      registerIpcListener(RENDERER_RECEIVE.PACKET_FORMAT_UNRECOGNISED, (warning) =>
        setWarnings((held) => [
          ...held.filter((entry) => entry.source !== warning.source),
          warning,
        ]),
      ),
    [setWarnings],
  )
}
