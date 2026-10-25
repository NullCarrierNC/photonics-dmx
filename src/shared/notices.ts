/**
 * Release notes, advisories and news read from the Photonics website's notice feed, plus the
 * shapes main hands the renderer to show them.
 */

export const NOTICE_KINDS = ['release', 'advisory', 'news'] as const
export const NOTICE_CHANNELS = ['public', 'laser', 'all'] as const
export const NOTICE_SEVERITIES = ['info', 'warning', 'critical'] as const

type NoticeKind = (typeof NOTICE_KINDS)[number]
export type NoticeChannel = (typeof NOTICE_CHANNELS)[number]
type NoticeSeverity = (typeof NOTICE_SEVERITIES)[number]

/** The notice channel this build reads, alongside notices sent to `all`. */
export const BUILD_NOTICE_CHANNEL: Exclude<NoticeChannel, 'all'> = 'public'

export interface NoticeImage {
  url: string
  width: number
  height: number
  alt: string
}

/** One feed item that passed validation, holding only the fields the app reads. */
export interface Notice {
  schema: 1
  id: number
  kind: NoticeKind
  channel: NoticeChannel
  severity: NoticeSeverity
  title: string
  summary: string
  url: string | null
  version: string | null
  appliesTo: string
  yargVersions: string[]
  published: string
  expires: string | null
  image: NoticeImage | null
}

/** A notice as the renderer shows it. The link and image stay in main and are reached by id. */
export interface NoticeView {
  id: number
  kind: NoticeKind
  severity: NoticeSeverity
  title: string
  summary: string
  /** The host the link opens on, or null when the notice has no link. */
  linkHost: string | null
  image: { width: number; height: number; alt: string } | null
  yargVersions: string[]
  published: string
  /** Opened by the user, which lasts across launches. */
  read: boolean
}

export interface NoticesSnapshot {
  enabled: boolean
  /** False until the user has said yes or no to the checks, which the main window asks once. */
  permissionAnswered: boolean
  /** Every notice that applies to this build now, newest first. */
  notices: NoticeView[]
}

export type NoticeCheckResult =
  | { outcome: 'new'; count: number }
  | { outcome: 'up-to-date' }
  | { outcome: 'failed' }
  | { outcome: 'disabled' }
  | { outcome: 'not-asked' }

/**
 * A listener is rejecting a run of datagrams with none accepted, so the game is sending a packet
 * format this build does not recognise. `datagramVersion` is the YARG datagram version the
 * rejected packets carried, when they carried one.
 */
export interface PacketFormatWarning {
  source: 'yarg' | 'rb3e'
  datagramVersion?: number
}

/**
 * The toast a manual check ends with. Unasked, it points at the first-run question while that is
 * on screen, and at Preferences otherwise.
 */
export function noticeCheckMessage(
  result: NoticeCheckResult,
  { questionShown }: { questionShown: boolean },
): string {
  switch (result.outcome) {
    case 'new':
      return result.count === 1 ? '1 new notification' : `${result.count} new notifications`
    case 'up-to-date':
      return "You're up to date. No new notifications."
    case 'failed':
      return "Couldn't reach photonics.rocks. Showing saved notifications."
    case 'disabled':
      return 'Notifications are turned off in Preferences.'
    case 'not-asked':
      return questionShown
        ? 'Checking starts once you answer the Notifications question.'
        : 'Checking starts once you allow it under Notifications on the Advanced tab of Preferences.'
  }
}
