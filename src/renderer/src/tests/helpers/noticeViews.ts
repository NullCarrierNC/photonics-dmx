import type { NoticeView } from '../../../../shared/notices'

/** A shown notice as main hands it over, with any field replaced. */
export function noticeView(overrides: Partial<NoticeView> = {}): NoticeView {
  return {
    id: 716,
    kind: 'news',
    severity: 'info',
    title: 'Photonics news',
    summary: 'Line one\nLine two',
    linkHost: null,
    image: null,
    yargVersions: [],
    published: '2026-10-08T15:58:29Z',
    read: false,
    ...overrides,
  }
}
