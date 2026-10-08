export const IMAGE_BASES = ['https://photonics.rocks/wp-content/uploads/']

/** A schema 1 feed item that passes validation, with any field replaced. */
export function feedItem(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: 1,
    id: 709,
    kind: 'news',
    channel: 'all',
    severity: 'info',
    title: 'Photonics news',
    summary: 'Line one\nLine two',
    url: 'https://photonics.rocks/news/item/',
    version: null,
    appliesTo: '*',
    yargVersions: [],
    published: '2026-10-08T15:58:29Z',
    expires: null,
    image: null,
    ...overrides,
  }
}

export function releaseItem(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return feedItem({
    kind: 'release',
    title: 'Photonics 0.8.1 is out',
    url: 'https://github.com/NullCarrierNC/photonics-dmx/releases/tag/v0.8.1',
    version: '0.8.1',
    appliesTo: '<0.8.1',
    ...overrides,
  })
}
