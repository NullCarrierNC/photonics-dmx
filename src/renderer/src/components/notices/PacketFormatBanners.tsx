import React from 'react'
import { useAtom, useAtomValue } from 'jotai'
import {
  dismissedPacketWarningsAtom,
  packetFormatWarningsAtom,
  pairedAdvisories,
} from '../../hooks/usePacketFormatWarnings'
import { noticesAtom, useCheckForNotices } from '../../hooks/useNotices'
import { Pages } from '../../types'
import { useGuardedNavigate } from '../../hooks/useGuardedNavigate'
import { useOpenNoticeLink } from './noticeActions'
import type { PacketFormatWarning } from '../../../../shared/notices'

const SOURCE_NAME: Record<PacketFormatWarning['source'], string> = {
  yarg: 'YARG',
  rb3e: 'RB3E',
}

const BUTTON = 'shrink-0 px-3 py-1 rounded font-semibold bg-gray-900 text-amber-300'

/**
 * Says when YARG or RB3E is sending packets this build cannot read, with any advisory from the
 * notice feed that explains it. Raised from the listeners themselves, so it shows offline and with
 * notices turned off.
 */
const PacketFormatBanners: React.FC = () => {
  const warnings = useAtomValue(packetFormatWarningsAtom)
  const [dismissed, setDismissed] = useAtom(dismissedPacketWarningsAtom)
  const { notices } = useAtomValue(noticesAtom)
  const { check, checking } = useCheckForNotices()
  const navigate = useGuardedNavigate()
  // The check reads the Photonics notification feed, so its result shows on that page.
  const checkOnNotificationsPage = async (): Promise<void> => {
    if (await navigate(Pages.Notifications)) await check()
  }
  const openLink = useOpenNoticeLink()
  const shown = warnings.filter((warning) => !dismissed.has(warning.source))

  if (shown.length === 0) {
    return null
  }

  return (
    <div className="shrink-0">
      {shown.map((warning) => {
        const name = SOURCE_NAME[warning.source]
        return (
          <section
            key={warning.source}
            role="alert"
            aria-label={`${name} packet format`}
            className="flex items-start gap-3 px-4 py-2 text-sm shadow-md bg-amber-400 text-gray-900">
            <div className="flex-grow min-w-0 space-y-2">
              <p className="font-semibold">
                {name} is sending network data in a format this version of Photonics does not
                recognise.
              </p>
              {pairedAdvisories(warning, notices).map((advisory) => (
                <div key={advisory.id}>
                  <p className="font-semibold">{advisory.title}</p>
                  <p className="whitespace-pre-line">{advisory.summary}</p>
                  {advisory.linkHost && (
                    <button
                      type="button"
                      onClick={() => void openLink(advisory.id)}
                      className={`${BUTTON} mt-1`}>
                      Open {advisory.linkHost}
                    </button>
                  )}
                </div>
              ))}
            </div>
            <button
              type="button"
              onClick={() => void checkOnNotificationsPage()}
              disabled={checking}
              className={`${BUTTON} disabled:opacity-60`}>
              {checking ? 'Checking...' : 'Check for updates'}
            </button>
            <button
              type="button"
              onClick={() => setDismissed((held) => new Set([...held, warning.source]))}
              aria-label={`Dismiss the ${name} packet format warning`}
              className={BUTTON}>
              Dismiss
            </button>
          </section>
        )
      })}
    </div>
  )
}

export default PacketFormatBanners
