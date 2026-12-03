import { describe, expect, it } from 'vitest'
import {
  analyzeLinkedInFold,
  analyzePlatformPost,
  BLUESKY_MAX_BYTES,
  countGraphemes,
  countGraphemesFallback,
  countMastodonChars,
  countUtf8Bytes,
  defaultPlatformSettings,
  extractHashtags,
  extractUrls,
  insertLinkedInHookBreak,
  sliceByGraphemes,
  splitIntoThread,
  trimToLimit,
} from './socialStudio'

describe('Unicode grapheme counting & slicing', () => {
  it('counts ASCII, CJK, combining marks, skin-tone, flags, keycaps, and ZWJ emoji accurately', () => {
    const cases: Array<[string, number]> = [
      ['', 0],
      ['hello', 5],
      ['日本語テスト', 6],
      ['e\u0301', 1], // e + combining acute
      ['👍🏽', 1], // emoji + skin tone modifier
      ['👨‍👩‍👧‍👦', 1], // ZWJ family sequence (UTF-16 length 11)
      ['🇺🇸🇳🇿', 2], // two regional indicator flags
      ['1️⃣', 1], // keycap sequence
      ['line1\r\nline2', 11], // CRLF is 1 grapheme
      ['Launch 🚀 👨‍👩‍👧‍👦 日本', 13],
    ]

    for (const [text, expected] of cases) {
      expect(countGraphemes(text)).toBe(expected)
      expect(countGraphemesFallback(text)).toBe(expected)
    }
  })

  it('never splits surrogate pairs or ZWJ emoji when slicing by graphemes', () => {
    const text = 'Hi 👨‍👩‍👧‍👦👍🏽 world'
    expect(sliceByGraphemes(text, 4)).toBe('Hi 👨‍👩‍👧‍👦')
    expect(sliceByGraphemes(text, 5)).toBe('Hi 👨‍👩‍👧‍👦👍🏽')
    expect(countGraphemes(sliceByGraphemes(text, 4))).toBe(4)
  })
})

describe('Mastodon counting, hashtags, and safe URL extraction', () => {
  it('normalizes HTTP(S) URLs to 23 chars and includes Content Warning in Mastodon count', () => {
    const longUrl = 'https://pure.science/releases/2026/phase-12-social-studio-very-long-slug-path'
    const text = `Check this out ${longUrl}!`
    const result = countMastodonChars(text, 'Release notes')
    // "Check this out " (15) + URL (23) + "!" (1) = 39 body + 13 CW = 52
    expect(result.urlAdjusted).toBe(true)
    expect(result.body).toBe(39)
    expect(result.cw).toBe(13)
    expect(result.total).toBe(52)
  })

  it('extracts unique hashtags while ignoring URL fragments', () => {
    const text =
      'Shipping #OpenScience and #nostr (#openscience) — see https://pure.science/docs#installation for details #LocalFirst'
    expect(extractHashtags(text)).toEqual(['OpenScience', 'nostr', 'LocalFirst'])
  })

  it('extracts only validated HTTP(S) URLs and strips trailing punctuation', () => {
    const text =
      'Visit https://pure.science/docs, (http://example.org/test). Ignore javascript:alert(1) and data:text/html,hi'
    expect(extractUrls(text)).toEqual([
      'https://pure.science/docs',
      'http://example.org/test',
    ])
  })
})

describe('Automatic thread splitting for Bluesky (300) and Mastodon (500)', () => {
  it('keeps short posts unsplit without adding 1/1', () => {
    expect(splitIntoThread('Short note for Bluesky 🚀', { limit: 300 })).toEqual([
      'Short note for Bluesky 🚀',
    ])
  })

  it('splits long Bluesky posts into 1/N chunks where every part is strictly <= 300 graphemes', () => {
    const para =
      'Open-source research infrastructure should stay local-first, auditable, and strictly human-approved before publishing outward across decentralized networks. 🚀 '
    const longText = `${para.repeat(5)}\n\n${para.repeat(3)}`
    const parts = splitIntoThread(longText, { limit: 300, countFn: countGraphemes })

    expect(parts.length).toBeGreaterThanOrEqual(4)
    parts.forEach((part, idx) => {
      expect(part.endsWith(` ${idx + 1}/${parts.length}`)).toBe(true)
      expect(countGraphemes(part)).toBeLessThanOrEqual(300)
    })
  })

  it('handles 10+ chunk fixed-point suffix width convergence without overflowing', () => {
    const huge = Array.from({ length: 120 }, (_, i) => `segment${i}-open-science-update`).join(' ')
    const parts = splitIntoThread(huge, { limit: 300, countFn: countGraphemes })

    expect(parts.length).toBeGreaterThanOrEqual(10)
    parts.forEach((part, idx) => {
      expect(part.endsWith(` ${idx + 1}/${parts.length}`)).toBe(true)
      expect(countGraphemes(part)).toBeLessThanOrEqual(300)
    })
  })

  it('safely splits unbreakable CJK and emoji strings respecting both grapheme and UTF-8 byte limits', () => {
    const emojiBlock = '👨‍👩‍👧‍👦'.repeat(320)
    const parts = splitIntoThread(emojiBlock, {
      limit: 300,
      countFn: countGraphemes,
      maxBytes: BLUESKY_MAX_BYTES,
    })
    expect(parts.length).toBeGreaterThanOrEqual(3)
    for (const part of parts) {
      expect(countGraphemes(part)).toBeLessThanOrEqual(300)
      expect(countUtf8Bytes(part)).toBeLessThanOrEqual(BLUESKY_MAX_BYTES)
    }

    const cjk = '研究論文の公開プロセスを透明化するローカルファースト設計。'.repeat(25)
    const cjkParts = splitIntoThread(cjk, {
      limit: 300,
      countFn: countGraphemes,
      maxBytes: BLUESKY_MAX_BYTES,
    })
    expect(cjkParts.length).toBeGreaterThanOrEqual(2)
    for (const part of cjkParts) {
      expect(countGraphemes(part)).toBeLessThanOrEqual(300)
      expect(countUtf8Bytes(part)).toBeLessThanOrEqual(BLUESKY_MAX_BYTES)
    }
  })

  it('enforces Bluesky 3,000-byte UTF-8 ceiling even when grapheme count is under 300', () => {
    const defaults = defaultPlatformSettings()
    const family121 = '👨‍👩‍👧‍👦'.repeat(121) // 121 graphemes, 3,025 UTF-8 bytes
    expect(countGraphemes(family121)).toBe(121)
    expect(countUtf8Bytes(family121)).toBe(3025)

    const unsplit = analyzePlatformPost('bluesky', family121, defaults.bluesky)
    expect(unsplit.blocking).toBe(true)
    expect(unsplit.status).toBe('over-limit')

    const split = analyzePlatformPost('bluesky', family121, {
      ...defaults.bluesky,
      autoSplit: true,
    })
    expect(split.blocking).toBe(false)
    expect(split.threadParts.length).toBeGreaterThanOrEqual(2)
    for (const part of split.threadParts) {
      expect(countGraphemes(part)).toBeLessThanOrEqual(300)
      expect(countUtf8Bytes(part)).toBeLessThanOrEqual(BLUESKY_MAX_BYTES)
    }
  })

  it('does not normalize URLs inside Mastodon Content Warnings', () => {
    const body = 'a'.repeat(460)
    const cwUrl = `https://example.org/${'x'.repeat(110)}` // 130 chars
    expect(cwUrl.length).toBe(130)
    const counts = countMastodonChars(body, cwUrl)
    expect(counts.cw).toBe(130)
    expect(counts.total).toBe(590)

    const defaults = defaultPlatformSettings()
    const analysis = analyzePlatformPost('mastodon', body, {
      ...defaults.mastodon,
      mastodonCw: cwUrl,
    })
    expect(analysis.blocking).toBe(true)
    expect(analysis.count).toBe(590)
  })

  it('preserves URLs intact during auto-split and blocks approval when a URL cannot fit', () => {
    const defaults = defaultPlatformSettings()
    const longCw = 'w'.repeat(480) // leaves only 20 chars, less than 23-char URL
    const body = 'Read https://example.org/important now'
    const analysis = analyzePlatformPost('mastodon', body, {
      ...defaults.mastodon,
      mastodonCw: longCw,
      autoSplit: true,
    })
    expect(analysis.blocking).toBe(true)
    expect(analysis.status).toBe('over-limit')
    expect(analysis.threadParts.some(p => p.includes('https://example.org/important'))).toBe(true)
  })

  it('does not detach a combining mark from a preceding space during thread splitting', () => {
    const combiningSpaceWord = `alpha \u0301beta`
    const text = `${'word '.repeat(60)}${combiningSpaceWord} ${'tail '.repeat(30)}`
    const parts = splitIntoThread(text, { limit: 300, countFn: countGraphemes })
    expect(parts.length).toBeGreaterThanOrEqual(2)
    expect(parts.some(p => p.includes(' \u0301'))).toBe(true)
  })

  it('protects parenthesized long URLs from being chopped across Bluesky thread chunks', () => {
    const defaults = defaultPlatformSettings()
    const wrappedUrl = `(https://example.org/${'a'.repeat(305)})`
    const analysis = analyzePlatformPost('bluesky', `See ${wrappedUrl}`, {
      ...defaults.bluesky,
      autoSplit: true,
    })
    expect(analysis.blocking).toBe(true)
    expect(analysis.status).toBe('over-limit')
    expect(analysis.threadParts.some(p => p.includes(wrappedUrl))).toBe(true)
  })

  it('splits Mastodon posts accounting for Content Warning and 23-char URLs', () => {
    const cw = 'Announcement: PureBuzz Social Studio release notes'
    const cwLen = countMastodonChars('', cw).cw
    const body =
      'PureBuzz now includes a multi-network outward Social Studio with strict human approval gates. Read https://pure.science/releases/very-long-announcement-url-that-mastodon-counts-as-23-chars ' +
      'Detailed architectural breakdown covering local-first signing, thread splitting, and verifiable audit trails. '.repeat(8)

    const parts = splitIntoThread(body, {
      limit: 500,
      reservedPerPost: cwLen,
      countFn: s => countMastodonChars(s, '').body,
    })

    expect(parts.length).toBeGreaterThanOrEqual(2)
    parts.forEach((part, idx) => {
      expect(part.endsWith(` ${idx + 1}/${parts.length}`)).toBe(true)
      expect(countMastodonChars(part, cw).total).toBeLessThanOrEqual(500)
    })
  })

  it('trims cleanly within limit with ellipsis', () => {
    const long = 'Local-first scientific collaboration '.repeat(15)
    const trimmed = trimToLimit(long, 300, countGraphemes)
    expect(countGraphemes(trimmed)).toBeLessThanOrEqual(300)
    expect(trimmed.endsWith('…')).toBe(true)
  })
})

describe('LinkedIn fold analysis and per-platform preflight', () => {
  it('flags opening paragraphs running past LinkedIn ~210-char fold and inserts clean hook break', () => {
    const longIntro =
      'We built PureBuzz Social Studio so teams can draft outward research updates once, verify exact per-network thread splits and character limits, and enforce a strict human approval gate before anything is signed or exported externally.'
    const fold = analyzeLinkedInFold(longIntro)
    expect(fold.hasFold).toBe(true)
    expect(fold.needsHookBreak).toBe(true)

    const improved = insertLinkedInHookBreak(longIntro)
    expect(improved).toContain('\n\n')
    const afterFold = analyzeLinkedInFold(improved)
    expect(afterFold.needsHookBreak).toBe(false)
  })

  it('surfaces blocking error on Bluesky overflow and resolves it when autoSplit is enabled', () => {
    const base = 'Open science update across networks. '.repeat(15)
    const defaults = defaultPlatformSettings()

    const unsplit = analyzePlatformPost('bluesky', base, defaults.bluesky)
    expect(unsplit.status).toBe('over-limit')
    expect(unsplit.blocking).toBe(true)
    expect(unsplit.issues.some(i => i.fixAction === 'auto-split')).toBe(true)

    const split = analyzePlatformPost('bluesky', base, {
      ...defaults.bluesky,
      autoSplit: true,
    })
    expect(split.blocking).toBe(false)
    expect(split.status).toBe('ok')
    expect(split.threadParts.length).toBeGreaterThanOrEqual(2)
  })

  it('supports per-network copy overrides independently of base draft', () => {
    const base = 'Long announcement text '.repeat(20)
    const defaults = defaultPlatformSettings()
    const customBsky = analyzePlatformPost('bluesky', base, {
      ...defaults.bluesky,
      overrideText: 'Short tailored Bluesky announcement 🚀',
    })
    expect(customBsky.isCustomized).toBe(true)
    expect(customBsky.blocking).toBe(false)
    expect(customBsky.effectiveText).toBe('Short tailored Bluesky announcement 🚀')
  })

  it('flags Mastodon CW overflow when CW leaves no room for body', () => {
    const defaults = defaultPlatformSettings()
    const analysis = analyzePlatformPost('mastodon', 'Hello world', {
      ...defaults.mastodon,
      mastodonCw: 'x'.repeat(492),
    })
    expect(analysis.blocking).toBe(true)
    expect(analysis.issues.some(i => i.fixAction === 'shorten-cw')).toBe(true)
  })

  it('treats Nostr 2000-char threshold as a soft warning rather than hard blocker', () => {
    const defaults = defaultPlatformSettings()
    const longNostr = 'Nostr note content. '.repeat(120)
    const analysis = analyzePlatformPost('nostr', longNostr, defaults.nostr)
    expect(analysis.status).toBe('warning')
    expect(analysis.blocking).toBe(false)
    expect(analysis.issues.some(i => i.fixAction === 'auto-split')).toBe(true)
  })
})
