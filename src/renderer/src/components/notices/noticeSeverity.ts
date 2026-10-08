import type { NoticeView } from '../../../../shared/notices'

type Severity = NoticeView['severity']

const SEVERITY_RANK: Record<Severity, number> = { info: 0, warning: 1, critical: 2 }

/** The dot an unread notification of each severity carries. */
export const SEVERITY_DOT: Record<Severity, string> = {
  critical: 'bg-red-500',
  warning: 'bg-amber-400',
  info: 'bg-blue-500',
}

/** The most severe unread notification's severity, or null when everything is read. */
export function mostSevereUnread(notices: readonly NoticeView[]): Severity | null {
  let most: Severity | null = null
  for (const notice of notices) {
    if (!notice.read && (most === null || SEVERITY_RANK[notice.severity] > SEVERITY_RANK[most])) {
      most = notice.severity
    }
  }
  return most
}
