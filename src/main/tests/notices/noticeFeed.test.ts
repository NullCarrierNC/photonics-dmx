import { describe, expect, it } from '@jest/globals'
import {
  isAllowedNoticeImageUrl,
  isAllowedNoticeLink,
  parseNoticeFeed,
  validateNotice,
} from '../../notices/noticeFeed'
import { feedItem, IMAGE_BASES, releaseItem } from '../helpers/noticeFeed'

const image = {
  url: 'https://photonics.rocks/wp-content/uploads/2026/09/dmx-loop.webp',
  width: 1024,
  height: 576,
  alt: '',
}

describe('validateNotice', () => {
  it('keeps a valid item with the fields the app reads', () => {
    const notice = validateNotice(releaseItem({ image }), IMAGE_BASES)

    expect(notice).toEqual({
      schema: 1,
      id: 709,
      kind: 'release',
      channel: 'all',
      severity: 'info',
      title: 'Photonics 0.8.1 is out',
      summary: 'Line one\nLine two',
      url: 'https://github.com/NullCarrierNC/photonics-dmx/releases/tag/v0.8.1',
      version: '0.8.1',
      appliesTo: '<0.8.1',
      yargVersions: [],
      published: '2026-10-08T15:58:29Z',
      expires: null,
      image,
    })
  })

  it('keeps an item with unknown extra keys and leaves them behind', () => {
    const notice = validateNotice(feedItem({ colour: 'red', extra: { a: 1 } }), IMAGE_BASES)

    expect(notice).not.toBeNull()
    expect(notice).not.toHaveProperty('colour')
    expect(notice).not.toHaveProperty('extra')
  })

  it('skips an item from a newer feed format', () => {
    expect(validateNotice(feedItem({ schema: 2 }), IMAGE_BASES)).toBeNull()
  })

  it.each([
    ['schema missing', { schema: undefined }],
    ['schema as a string', { schema: '1' }],
    ['id zero', { id: 0 }],
    ['id negative', { id: -4 }],
    ['id fractional', { id: 1.5 }],
    ['id as a string', { id: '709' }],
    ['unknown kind', { kind: 'update' }],
    ['unknown channel', { channel: 'beta' }],
    ['unknown severity', { severity: 'urgent' }],
    ['empty title', { title: '' }],
    ['blank title', { title: '   ' }],
    ['title over 200 characters', { title: 'x'.repeat(201) }],
    ['title not a string', { title: 7 }],
    ['empty summary', { summary: '' }],
    ['summary over 280 characters', { summary: 'x'.repeat(281) }],
    ['url off the allowlist', { url: 'https://example.com/' }],
    ['url not a string', { url: 42 }],
    ['news with a version', { version: '0.8.1' }],
    ['invalid appliesTo', { appliesTo: 'not a range' }],
    ['appliesTo missing', { appliesTo: undefined }],
    ['appliesTo over 64 characters', { appliesTo: `${'<0.8.1 || '.repeat(7)}<0.8.1` }],
    ['yargVersions not an array', { yargVersions: '6.0.0' }],
    ['yargVersions holding a number', { yargVersions: ['6.0.0', 6] }],
    ['more than 20 yargVersions', { yargVersions: Array.from({ length: 21 }, (_, i) => `${i}`) }],
    ['a yargVersions entry over 32 characters', { yargVersions: ['x'.repeat(33)] }],
    ['unparseable published', { published: 'yesterday' }],
    ['published without a zone', { published: '2026-10-08T15:58:29' }],
    ['published as a date only', { published: '2026-10-08' }],
    ['unparseable expires', { expires: '2030-13-45T00:00:00Z' }],
    ['image missing', { image: undefined }],
  ])('drops an item with %s', (_label, overrides) => {
    const item = feedItem(overrides)
    for (const [key, value] of Object.entries(overrides)) {
      if (value === undefined) delete item[key]
    }

    expect(validateNotice(item, IMAGE_BASES)).toBeNull()
  })

  it('keeps a title of exactly 200 characters, counting each emoji once', () => {
    expect(validateNotice(feedItem({ title: '🎸'.repeat(200) }), IMAGE_BASES)).not.toBeNull()
  })

  it('keeps 20 yargVersions of up to 32 characters each', () => {
    const yargVersions = Array.from({ length: 20 }, (_, i) => `${i}`.padEnd(32, 'x'))

    expect(validateNotice(feedItem({ yargVersions }), IMAGE_BASES)?.yargVersions).toEqual(
      yargVersions,
    )
  })

  it('keeps an image whose alt is exactly 200 characters', () => {
    const notice = validateNotice(
      feedItem({ image: { ...image, alt: 'x'.repeat(200) } }),
      IMAGE_BASES,
    )

    expect(notice?.image?.alt).toHaveLength(200)
  })

  it('drops a release whose version is missing or not semver', () => {
    expect(validateNotice(releaseItem({ version: null }), IMAGE_BASES)).toBeNull()
    expect(validateNotice(releaseItem({ version: 'v0.8' }), IMAGE_BASES)).toBeNull()
  })

  it('drops a release whose version runs over 64 characters', () => {
    const version = `1.0.0-${'a'.repeat(59)}`

    expect(validateNotice(releaseItem({ version }), IMAGE_BASES)).toBeNull()
  })

  it('keeps an appliesTo and a release version of exactly 64 characters', () => {
    const appliesTo = `${'<0.8.1 || '.repeat(5)}>=0.0.0-${'a'.repeat(6)}`
    const version = `1.0.0-${'a'.repeat(58)}`
    const notice = validateNotice(releaseItem({ appliesTo, version }), IMAGE_BASES)

    expect([notice?.appliesTo.length, notice?.version?.length]).toEqual([64, 64])
  })

  it('keeps a notice whose url is null', () => {
    expect(validateNotice(feedItem({ url: null }), IMAGE_BASES)?.url).toBeNull()
  })

  it.each([
    ['an SVG off the uploads folder', { ...image, url: 'https://photonics.rocks/logo.svg' }],
    ['another host', { ...image, url: 'https://evil.example/wp-content/uploads/a.png' }],
    ['http', { ...image, url: 'http://photonics.rocks/wp-content/uploads/a.png' }],
    ['no width', { ...image, width: undefined }],
    ['a zero height', { ...image, height: 0 }],
    ['alt not a string', { ...image, alt: null }],
    ['alt over 200 characters', { ...image, alt: 'x'.repeat(201) }],
    ['a string', 'https://photonics.rocks/wp-content/uploads/a.png'],
  ])('keeps the notice without its image when the image has %s', (_label, badImage) => {
    const notice = validateNotice(feedItem({ image: badImage }), IMAGE_BASES)

    expect(notice).not.toBeNull()
    expect(notice?.image).toBeNull()
  })
})

describe('parseNoticeFeed', () => {
  it('fails a body that is not an array', () => {
    expect(parseNoticeFeed({ items: [feedItem()] }, IMAGE_BASES)).toBeNull()
    expect(parseNoticeFeed(null, IMAGE_BASES)).toBeNull()
  })

  it('accepts an empty feed', () => {
    expect(parseNoticeFeed([], IMAGE_BASES)).toEqual([])
  })

  it('drops bad items, keeps the rest and orders them newest first', () => {
    const notices = parseNoticeFeed(
      [
        feedItem({ id: 1, published: '2026-10-01T00:00:00Z' }),
        feedItem({ id: 2, kind: 'bogus' }),
        feedItem({ id: 3, published: '2026-10-05T00:00:00Z' }),
        'not an object',
      ],
      IMAGE_BASES,
    )

    expect(notices?.map((notice) => notice.id)).toEqual([3, 1])
  })

  it('keeps the first of two items sharing an id', () => {
    const notices = parseNoticeFeed(
      [feedItem({ title: 'First' }), feedItem({ title: 'Second' })],
      IMAGE_BASES,
    )

    expect(notices?.map((notice) => notice.title)).toEqual(['First'])
  })
})

describe('isAllowedNoticeLink', () => {
  it.each([
    'https://photonics.rocks/',
    'https://photonics.rocks/news/yarg-v6/',
    'https://github.com/NullCarrierNC',
    'https://github.com/NullCarrierNC/photonics-dmx/releases/tag/v0.8.1',
  ])('allows %s', (url) => {
    expect(isAllowedNoticeLink(url)).toBe(true)
  })

  it.each([
    ['http', 'http://photonics.rocks/'],
    ['another GitHub owner', 'https://github.com/someone-else/photonics'],
    ['a GitHub owner sharing the prefix', 'https://github.com/NullCarrierNCevil/repo'],
    ['the owner in another case', 'https://github.com/nullcarriernc/photonics-dmx'],
    ['GitHub outside the owner', 'https://github.com/'],
    ['a lookalike host', 'https://photonics.rocks.evil.example/'],
    ['a subdomain', 'https://www.photonics.rocks/'],
    ['userinfo', 'https://photonics.rocks@evil.example/'],
    ['a username on the allowed host', 'https://user@photonics.rocks/'],
    ['a port', 'https://photonics.rocks:8443/'],
    ['javascript', 'javascript:alert(1)'],
    ['an unparseable string', 'not a url'],
  ])('refuses %s', (_label, url) => {
    expect(isAllowedNoticeLink(url)).toBe(false)
  })
})

describe('isAllowedNoticeImageUrl', () => {
  it('allows an image under the uploads folder', () => {
    expect(
      isAllowedNoticeImageUrl('https://photonics.rocks/wp-content/uploads/2026/a.png', IMAGE_BASES),
    ).toBe(true)
  })

  it('refuses a path that climbs out of the uploads folder', () => {
    expect(
      isAllowedNoticeImageUrl(
        'https://photonics.rocks/wp-content/uploads/../secret.png',
        IMAGE_BASES,
      ),
    ).toBe(false)
    expect(
      isAllowedNoticeImageUrl(
        'https://photonics.rocks/wp-content/uploads/%2e%2e/secret.png',
        IMAGE_BASES,
      ),
    ).toBe(false)
  })

  it('allows a development upload folder only when it is listed', () => {
    const url = 'http://photonics2.local/wp-content/uploads/2026/09/dmx-loop.webp'

    expect(isAllowedNoticeImageUrl(url, IMAGE_BASES)).toBe(false)
    expect(
      isAllowedNoticeImageUrl(url, [...IMAGE_BASES, 'http://photonics2.local/wp-content/uploads/']),
    ).toBe(true)
  })
})
