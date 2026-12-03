export type SocialPlatform = 'nostr' | 'bluesky' | 'mastodon' | 'linkedin'

export type MastodonVisibility = 'public' | 'unlisted' | 'followers' | 'direct'

export interface PlatformSpec {
  id: SocialPlatform
  label: string
  shortLabel: string
  limit: number
  limitKind: 'hard' | 'soft'
  unit: 'graphemes' | 'chars'
  supportsThreadSplit: boolean
  supportsCw: boolean
  supportsVisibility: boolean
  foldAt?: number
  description: string
}

export const SOCIAL_PLATFORMS: readonly SocialPlatform[] = [
  'nostr',
  'bluesky',
  'mastodon',
  'linkedin',
] as const

export const PLATFORM_SPECS: Record<SocialPlatform, PlatformSpec> = {
  nostr: {
    id: 'nostr',
    label: 'Nostr',
    shortLabel: 'Nostr',
    limit: 2000,
    limitKind: 'soft',
    unit: 'graphemes',
    supportsThreadSplit: true,
    supportsCw: false,
    supportsVisibility: false,
    description: 'NIP-01 kind:1 public note signed locally with your PureBuzz Nostr identity.',
  },
  bluesky: {
    id: 'bluesky',
    label: 'Bluesky',
    shortLabel: 'Bluesky',
    limit: 300,
    limitKind: 'hard',
    unit: 'graphemes',
    supportsThreadSplit: true,
    supportsCw: false,
    supportsVisibility: false,
    description: 'AT Protocol post with strict 300-grapheme limit and automatic 1/N threading.',
  },
  mastodon: {
    id: 'mastodon',
    label: 'Mastodon',
    shortLabel: 'Mastodon',
    limit: 500,
    limitKind: 'hard',
    unit: 'chars',
    supportsThreadSplit: true,
    supportsCw: true,
    supportsVisibility: true,
    description: 'ActivityPub status with 500-char limit (including CW), 23-char URL counting, and visibility control.',
  },
  linkedin: {
    id: 'linkedin',
    label: 'LinkedIn',
    shortLabel: 'LinkedIn',
    limit: 3000,
    limitKind: 'hard',
    unit: 'graphemes',
    supportsThreadSplit: false,
    supportsCw: false,
    supportsVisibility: false,
    foldAt: 210,
    description: 'Long-form update (3,000 chars) with ~210-char "…see more" fold hook preview.',
  },
}

export const MASTODON_URL_LENGTH = 23
export const LINKEDIN_FOLD_LIMIT = 210
export const BLUESKY_MAX_BYTES = 3000

const utf8Encoder = new TextEncoder()

/** Exact UTF-8 byte length (required by Bluesky / AT Protocol's 3,000-byte post limit). */
export function countUtf8Bytes(text: string): number {
  if (!text) return 0
  return utf8Encoder.encode(text).length
}

const URL_PATTERN = /https?:\/\/[^\s<>"'`]+/gi
const TRAILING_URL_PUNCTUATION = /[.,!?;:)\]}]+$/
const HASHTAG_PATTERN = /(^|[^\p{L}\p{N}_/])#([\p{L}\p{N}_][\p{L}\p{N}_-]{0,63})/gu

function isRegionalIndicator(cp: number): boolean {
  return cp >= 0x1f1e6 && cp <= 0x1f1ff
}

function isSkinToneModifier(cp: number): boolean {
  return cp >= 0x1f3fb && cp <= 0x1f3ff
}

function isTagChar(cp: number): boolean {
  return cp >= 0xe0020 && cp <= 0xe007f
}

function isExtendChar(ch: string, cp: number): boolean {
  if (cp === 0xfe0e || cp === 0xfe0f || cp === 0x20e3) return true
  if (isSkinToneModifier(cp) || isTagChar(cp)) return true
  return /\p{M}/u.test(ch)
}

/**
 * Fallback grapheme cluster splitter for runtimes without Intl.Segmenter.
 * Handles UTF-16 surrogate pairs, combining marks, variation selectors,
 * keycap sequences, skin-tone modifiers, regional indicator flags, and ZWJ emoji.
 */
export function segmentGraphemesFallback(text: string): string[] {
  if (!text) return []
  const chars = Array.from(text)
  const clusters: string[] = []
  let i = 0

  while (i < chars.length) {
    const ch = chars[i]
    const cp = ch.codePointAt(0) ?? 0

    // CRLF is one grapheme cluster in UAX #29.
    if (ch === '\r' && chars[i + 1] === '\n') {
      clusters.push('\r\n')
      i += 2
      continue
    }

    let cluster = ch
    i += 1

    // Regional indicators pair up (two indicators = one flag).
    if (isRegionalIndicator(cp) && i < chars.length) {
      const nextCp = chars[i].codePointAt(0) ?? 0
      if (isRegionalIndicator(nextCp)) {
        cluster += chars[i]
        i += 1
      }
    }

    // Consume trailing extend characters and ZWJ chains.
    while (i < chars.length) {
      const next = chars[i]
      const nextCp = next.codePointAt(0) ?? 0
      if (nextCp === 0x200d) {
        cluster += next
        i += 1
        if (i < chars.length) {
          cluster += chars[i]
          i += 1
        }
        continue
      }
      if (isExtendChar(next, nextCp)) {
        cluster += next
        i += 1
        continue
      }
      break
    }

    clusters.push(cluster)
  }

  return clusters
}

let cachedSegmenter: Intl.Segmenter | null | undefined

function getSegmenter(): Intl.Segmenter | null {
  if (cachedSegmenter !== undefined) return cachedSegmenter
  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    try {
      cachedSegmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
      return cachedSegmenter
    } catch {
      cachedSegmenter = null
      return null
    }
  }
  cachedSegmenter = null
  return null
}

/** Split a string into accurate Unicode grapheme clusters. */
export function segmentGraphemes(text: string): string[] {
  if (!text) return []
  const segmenter = getSegmenter()
  if (segmenter) {
    const result: string[] = []
    for (const seg of segmenter.segment(text)) {
      result.push(seg.segment)
    }
    return result
  }
  return segmentGraphemesFallback(text)
}

/** Accurate Unicode grapheme count (Bluesky & display-safe length). */
export function countGraphemes(text: string): number {
  if (!text) return 0
  const segmenter = getSegmenter()
  if (segmenter) {
    let count = 0
    for (const _ of segmenter.segment(text)) {
      count += 1
    }
    return count
  }
  return segmentGraphemesFallback(text).length
}

/** Exported fallback counter for deterministic unit testing. */
export function countGraphemesFallback(text: string): number {
  return segmentGraphemesFallback(text).length
}

/** Safely slice a string to at most `maxGraphemes` without splitting any emoji or combining mark. */
export function sliceByGraphemes(text: string, maxGraphemes: number): string {
  if (maxGraphemes <= 0 || !text) return ''
  const clusters = segmentGraphemes(text)
  if (clusters.length <= maxGraphemes) return text
  return clusters.slice(0, maxGraphemes).join('')
}

/** Normalize URLs in text to Mastodon's fixed 23-character reservation for counting. */
function replaceUrlsForMastodonCount(text: string): { normalized: string; urlCount: number } {
  let urlCount = 0
  const placeholder = 'x'.repeat(MASTODON_URL_LENGTH)
  const normalized = text.replace(URL_PATTERN, match => {
    const cleaned = match.replace(TRAILING_URL_PUNCTUATION, '')
    const trailing = match.slice(cleaned.length)
    try {
      const parsed = new URL(cleaned)
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        urlCount += 1
        return `${placeholder}${trailing}`
      }
    } catch {
      // Not a valid URL; leave unadjusted.
    }
    return match
  })
  return { normalized, urlCount }
}

export interface MastodonCountResult {
  total: number
  body: number
  cw: number
  urlAdjusted: boolean
}

/**
 * Count Mastodon characters: body + content warning (spoiler text).
 * Per Mastodon's StatusLengthValidator, valid HTTP(S) URLs are normalized to 23
 * characters in the status body ONLY — Content Warning text is counted raw.
 */
export function countMastodonChars(
  text: string,
  contentWarning = '',
): MastodonCountResult {
  const { normalized: normBody, urlCount: bodyUrls } = replaceUrlsForMastodonCount(text)
  const body = countGraphemes(normBody)
  const cw = countGraphemes(contentWarning)
  return {
    total: body + cw,
    body,
    cw,
    urlAdjusted: bodyUrls > 0,
  }
}

/** Extract validated HTTP(S) URLs from post text (rejects unsafe protocols). */
export function extractUrls(text: string): string[] {
  if (!text) return []
  const matches = text.match(URL_PATTERN) ?? []
  const seen = new Set<string>()
  const urls: string[] = []
  for (const raw of matches) {
    const cleaned = raw.replace(TRAILING_URL_PUNCTUATION, '')
    try {
      const parsed = new URL(cleaned)
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue
      const href = parsed.href
      if (!seen.has(href)) {
        seen.add(href)
        urls.push(href)
      }
    } catch {
      // Ignore malformed URLs.
    }
  }
  return urls
}

/** Extract unique hashtags (without leading `#`), ignoring fragments inside URLs. */
export function extractHashtags(text: string): string[] {
  if (!text) return []
  const withoutUrls = text.replace(URL_PATTERN, ' ')
  const seen = new Set<string>()
  const tags: string[] = []
  let match: RegExpExecArray | null
  HASHTAG_PATTERN.lastIndex = 0
  while ((match = HASHTAG_PATTERN.exec(withoutUrls)) !== null) {
    const tag = match[2]
    const key = tag.toLowerCase()
    if (!seen.has(key)) {
      seen.add(key)
      tags.push(tag)
    }
  }
  return tags
}

export interface ThreadSplitOptions {
  limit: number
  countFn?: (text: string) => number
  reservedPerPost?: number
  /** Optional UTF-8 byte ceiling per final post (e.g. Bluesky's 3,000-byte lexicon limit). */
  maxBytes?: number
  suffixStyle?: 'fraction' | 'none'
}

interface ParagraphToken {
  text: string
  atomicUrl: boolean
}

function isPureWhitespaceCluster(cluster: string): boolean {
  return /^\s+$/u.test(cluster)
}

function isAtomicHttpUrl(token: string): boolean {
  if (!/^https?:\/\//i.test(token)) return false
  const cleaned = token.replace(TRAILING_URL_PUNCTUATION, '')
  try {
    const parsed = new URL(cleaned)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * Segment a paragraph into grapheme clusters BEFORE finding whitespace boundaries,
 * so combining marks attached to whitespace (e.g. space + combining acute) are never
 * detached, and HTTP(S) URLs stay intact as atomic tokens.
 */
function tokenizeParagraphGraphemeSafe(paragraph: string): ParagraphToken[] {
  const clusters = segmentGraphemes(paragraph)
  const tokens: ParagraphToken[] = []
  let current = ''

  for (const cluster of clusters) {
    if (isPureWhitespaceCluster(cluster)) {
      if (current) {
        tokens.push({ text: current, atomicUrl: isAtomicHttpUrl(current) })
        current = ''
      }
      continue
    }
    current += cluster
  }
  if (current) {
    tokens.push({ text: current, atomicUrl: isAtomicHttpUrl(current) })
  }
  return tokens
}

/**
 * Split a long non-URL token (e.g., CJK text without spaces or an emoji run)
 * along grapheme boundaries so each slice satisfies `fits(slice)`.
 */
function hardSliceToken(
  token: string,
  fits: (text: string) => boolean,
): string[] {
  const clusters = segmentGraphemes(token)
  const out: string[] = []
  let current = ''
  for (const cluster of clusters) {
    const candidate = current + cluster
    if (current && !fits(candidate)) {
      out.push(current)
      current = cluster
    } else {
      current = candidate
    }
  }
  if (current) out.push(current)
  return out
}

function splitParagraphToBudget(
  paragraph: string,
  fits: (text: string) => boolean,
): string[] {
  const trimmed = paragraph.trim()
  if (!trimmed) return []
  if (fits(trimmed)) return [trimmed]

  const tokens = tokenizeParagraphGraphemeSafe(trimmed)
  const chunks: string[] = []
  let current = ''

  for (const token of tokens) {
    const candidate = current ? `${current} ${token.text}` : token.text

    if (fits(candidate)) {
      current = candidate
      continue
    }

    if (current) {
      chunks.push(current)
      current = ''
    }

    if (fits(token.text) || token.atomicUrl) {
      // Never chop an HTTP(S) URL into broken fragments; if it overflows on its own,
      // keep it intact so post-split validation blocks approval honestly.
      current = token.text
    } else {
      const sliced = hardSliceToken(token.text, fits)
      for (let i = 0; i < sliced.length - 1; i += 1) {
        chunks.push(sliced[i])
      }
      current = sliced[sliced.length - 1] ?? ''
    }
  }

  if (current) chunks.push(current)
  return chunks
}

function chunkBodyWithBudget(
  text: string,
  fits: (text: string) => boolean,
): string[] {
  const normalized = text.replace(/\r\n/g, '\n').trim()
  if (!normalized) return []
  if (fits(normalized)) return [normalized]

  const paragraphs = normalized
    .split(/\n{2,}/)
    .map(p => p.trim())
    .filter(Boolean)

  const chunks: string[] = []
  let current = ''

  for (const para of paragraphs) {
    const candidate = current ? `${current}\n\n${para}` : para
    if (fits(candidate)) {
      current = candidate
      continue
    }

    if (current) {
      chunks.push(current)
      current = ''
    }

    if (fits(para)) {
      current = para
    } else {
      const parts = splitParagraphToBudget(para, fits)
      for (let i = 0; i < parts.length - 1; i += 1) {
        chunks.push(parts[i])
      }
      current = parts[parts.length - 1] ?? ''
    }
  }

  if (current) chunks.push(current)
  return chunks
}

/**
 * Automatically split long text into numbered thread posts (`1/N`, `2/N`, …).
 * Uses fixed-point convergence so suffix widths (e.g. `1/9` -> `10/10`) never push
 * any chunk over `limit - reservedPerPost` or `maxBytes`.
 */
export function splitIntoThread(
  text: string,
  options: ThreadSplitOptions,
): string[] {
  const countFn = options.countFn ?? countGraphemes
  const reserved = Math.max(0, options.reservedPerPost ?? 0)
  const maxBytes = options.maxBytes
  const suffixStyle = options.suffixStyle ?? 'fraction'
  const effectiveLimit = options.limit - reserved
  const cleaned = text.replace(/\r\n/g, '\n').trim()

  const fitsFull = (candidate: string): boolean =>
    countFn(candidate) <= effectiveLimit &&
    (maxBytes === undefined || countUtf8Bytes(candidate) <= maxBytes)

  if (!cleaned) return []
  if (effectiveLimit <= 0) return [cleaned]
  if (fitsFull(cleaned)) return [cleaned]

  if (suffixStyle === 'none') {
    return chunkBodyWithBudget(cleaned, fitsFull)
  }

  // Estimate suffix length (" 9/9" = 4) and converge until every formatted part fits.
  let estimatedTotal = 9
  let rawChunks: string[] = []

  for (let pass = 0; pass < 6; pass += 1) {
    const maxSuffix = ` ${estimatedTotal}/${estimatedTotal}`
    const suffixWidth = countFn(maxSuffix)
    const suffixBytes = countUtf8Bytes(maxSuffix)
    const bodyBudget = effectiveLimit - suffixWidth
    const byteBudget = maxBytes !== undefined ? maxBytes - suffixBytes : undefined
    if (bodyBudget <= 0 || (byteBudget !== undefined && byteBudget <= 0)) {
      return chunkBodyWithBudget(cleaned, fitsFull)
    }

    const fitsBody = (candidate: string): boolean =>
      countFn(candidate) <= bodyBudget &&
      (byteBudget === undefined || countUtf8Bytes(candidate) <= byteBudget)

    rawChunks = chunkBodyWithBudget(cleaned, fitsBody)
    if (rawChunks.length <= 1) {
      return [cleaned]
    }

    const actualTotal = rawChunks.length
    const allFit = rawChunks.every((chunk, idx) =>
      fitsFull(`${chunk} ${idx + 1}/${actualTotal}`),
    )
    if (allFit) {
      return rawChunks.map(
        (chunk, idx) => `${chunk} ${idx + 1}/${actualTotal}`,
      )
    }

    // If an atomic token (e.g. an unbreakable URL) cannot fit even alone, stop looping.
    const hasUnbreakableOverflow = rawChunks.some(chunk => !fitsBody(chunk))
    if (hasUnbreakableOverflow && actualTotal <= estimatedTotal) {
      return rawChunks.map(
        (chunk, idx) => `${chunk} ${idx + 1}/${actualTotal}`,
      )
    }

    // Widen estimated total for next pass (e.g. 9 -> 99 -> 999)
    estimatedTotal = Math.max(actualTotal, estimatedTotal * 10 + 9)
  }

  const finalTotal = rawChunks.length
  return rawChunks.map((chunk, idx) => `${chunk} ${idx + 1}/${finalTotal}`)
}

/** Cleanly trim text to fit strictly within `limit` (and optional `maxBytes`), preserving grapheme clusters. */
export function trimToLimit(
  text: string,
  limit: number,
  countFn: (s: string) => number = countGraphemes,
  maxBytes?: number,
): string {
  const trimmed = text.trim()
  const fits = (candidate: string): boolean =>
    countFn(candidate) <= limit &&
    (maxBytes === undefined || countUtf8Bytes(candidate) <= maxBytes)

  if (limit <= 0) return ''
  if (fits(trimmed)) return trimmed
  if (limit === 1) return fits('…') ? '…' : ''

  const clusters = segmentGraphemes(trimmed)
  let lo = 0
  let hi = clusters.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    const candidate = `${clusters.slice(0, mid).join('').trimEnd()}…`
    if (fits(candidate)) {
      lo = mid
    } else {
      hi = mid - 1
    }
  }

  let cut = clusters.slice(0, lo).join('').trimEnd()
  const cutClusters = segmentGraphemes(cut)
  let lastWsIdx = -1
  for (let i = cutClusters.length - 1; i >= 0; i -= 1) {
    if (isPureWhitespaceCluster(cutClusters[i])) {
      lastWsIdx = i
      break
    }
  }
  if (lastWsIdx > Math.floor(cutClusters.length * 0.6)) {
    cut = cutClusters.slice(0, lastWsIdx).join('').trimEnd()
  }
  const result = `${cut}…`
  return fits(result)
    ? result
    : `${clusters.slice(0, Math.max(0, lo - 1)).join('')}…`
}

export interface LinkedInFoldAnalysis {
  aboveFold: string
  belowFold: string
  hasFold: boolean
  foldAt: number
  hookGraphemes: number
  needsHookBreak: boolean
}

/**
 * Analyze LinkedIn's ~210-character / 3-line "…see more" fold hook.
 */
export function analyzeLinkedInFold(text: string): LinkedInFoldAnalysis {
  const normalized = text.replace(/\r\n/g, '\n')
  const totalGraphemes = countGraphemes(normalized)
  const lines = normalized.split('\n')

  // LinkedIn folds after ~210 chars OR after 3 visible lines, whichever comes first.
  const firstThreeLines = lines.slice(0, 3).join('\n')
  const foldedByLines = lines.length > 3 && countGraphemes(firstThreeLines) <= LINKEDIN_FOLD_LIMIT

  let aboveFold: string
  let belowFold: string
  let hasFold: boolean

  if (foldedByLines) {
    aboveFold = firstThreeLines
    belowFold = lines.slice(3).join('\n')
    hasFold = belowFold.trim().length > 0
  } else if (totalGraphemes > LINKEDIN_FOLD_LIMIT) {
    aboveFold = sliceByGraphemes(normalized, LINKEDIN_FOLD_LIMIT).trimEnd()
    belowFold = normalized.slice(aboveFold.length).trimStart()
    hasFold = belowFold.length > 0
  } else {
    aboveFold = normalized
    belowFold = ''
    hasFold = false
  }

  const firstParagraph = lines[0] ?? ''
  const needsHookBreak =
    hasFold && countGraphemes(firstParagraph) > LINKEDIN_FOLD_LIMIT

  return {
    aboveFold,
    belowFold,
    hasFold,
    foldAt: LINKEDIN_FOLD_LIMIT,
    hookGraphemes: countGraphemes(aboveFold),
    needsHookBreak,
  }
}

/**
 * Insert a clean double line break inside the first 210 graphemes so the LinkedIn
 * opening hook reads cleanly above the "…see more" fold.
 */
export function insertLinkedInHookBreak(text: string): string {
  const normalized = text.replace(/\r\n/g, '\n').trim()
  const fold = analyzeLinkedInFold(normalized)
  if (!fold.needsHookBreak) return normalized

  const windowText = sliceByGraphemes(normalized, LINKEDIN_FOLD_LIMIT - 10)
  // Prefer sentence boundary (. ! ?) in the opening hook.
  const sentenceMatches = Array.from(windowText.matchAll(/[.!?](?:\s+|$)/g))
  const lastSentence = sentenceMatches[sentenceMatches.length - 1]
  if (lastSentence && lastSentence.index !== undefined && lastSentence.index >= 40) {
    const breakPos = lastSentence.index + 1
    return `${normalized.slice(0, breakPos).trimEnd()}\n\n${normalized.slice(breakPos).trimStart()}`
  }

  // Otherwise break on last word boundary within 180 graphemes.
  const fallbackWindow = sliceByGraphemes(normalized, 180)
  const lastSpace = fallbackWindow.lastIndexOf(' ')
  if (lastSpace > 40) {
    return `${normalized.slice(0, lastSpace).trimEnd()}\n\n${normalized.slice(lastSpace).trimStart()}`
  }

  return normalized
}

export type PlatformFixAction =
  | 'auto-split'
  | 'trim'
  | 'insert-fold-break'
  | 'shorten-cw'

export interface PlatformIssue {
  id: string
  severity: 'error' | 'warning' | 'info'
  message: string
  fixAction?: PlatformFixAction
  fixLabel?: string
}

export interface PlatformDraftSettings {
  /** Per-platform copy override. When null/undefined, syncs with base draft. */
  overrideText: string | null
  /** Auto-split into numbered 1/N thread when over limit. */
  autoSplit: boolean
  /** Mastodon Content Warning (spoiler text). */
  mastodonCw?: string
  /** Mastodon post visibility. */
  mastodonVisibility?: MastodonVisibility
}

export interface PlatformAnalysis {
  platform: SocialPlatform
  spec: PlatformSpec
  effectiveText: string
  isCustomized: boolean
  autoSplit: boolean
  count: number
  limit: number
  remaining: number
  unit: 'graphemes' | 'chars'
  status: 'empty' | 'ok' | 'warning' | 'over-limit'
  blocking: boolean
  threadParts: string[]
  threadPartCounts: number[]
  hashtags: string[]
  urls: string[]
  issues: PlatformIssue[]
  /** Exact UTF-8 byte count (enforced against maxBytes on Bluesky). */
  utf8Bytes?: number
  maxBytes?: number
  linkedinFold?: LinkedInFoldAnalysis
  mastodonMeta?: {
    cw: string
    cwLength: number
    visibility: MastodonVisibility
    urlAdjusted: boolean
  }
}

export function defaultPlatformSettings(): Record<SocialPlatform, PlatformDraftSettings> {
  return {
    nostr: { overrideText: null, autoSplit: false },
    bluesky: { overrideText: null, autoSplit: false },
    mastodon: {
      overrideText: null,
      autoSplit: false,
      mastodonCw: '',
      mastodonVisibility: 'public',
    },
    linkedin: { overrideText: null, autoSplit: false },
  }
}

export function analyzePlatformPost(
  platform: SocialPlatform,
  baseText: string,
  settings: PlatformDraftSettings,
): PlatformAnalysis {
  const spec = PLATFORM_SPECS[platform]
  const isCustomized = settings.overrideText !== null
  const effectiveText = isCustomized ? (settings.overrideText ?? '') : baseText
  const trimmed = effectiveText.trim()
  const hashtags = extractHashtags(effectiveText)
  const urls = extractUrls(effectiveText)
  const issues: PlatformIssue[] = []

  if (platform === 'mastodon') {
    const cw = settings.mastodonCw ?? ''
    const visibility: MastodonVisibility = settings.mastodonVisibility ?? 'public'
    const counts = countMastodonChars(effectiveText, cw)
    const remaining = spec.limit - counts.total
    const cwTooLong = counts.cw >= spec.limit - 12

    let threadParts: string[] = trimmed ? [trimmed] : []
    let blocking = false
    let status: PlatformAnalysis['status'] = 'ok'

    if (!trimmed) {
      status = 'empty'
      blocking = true
      issues.push({
        id: 'mastodon-empty',
        severity: 'error',
        message: 'Mastodon post text is empty.',
      })
    } else if (cwTooLong) {
      status = 'over-limit'
      blocking = true
      issues.push({
        id: 'mastodon-cw-overflow',
        severity: 'error',
        message: `Content Warning alone uses ${counts.cw}/${spec.limit} chars, leaving no room for the post body.`,
        fixAction: 'shorten-cw',
        fixLabel: 'Clear CW',
      })
    } else if (counts.total > spec.limit) {
      if (settings.autoSplit) {
        threadParts = splitIntoThread(trimmed, {
          limit: spec.limit,
          reservedPerPost: counts.cw,
          countFn: s => countMastodonChars(s, '').body,
        })
        const overflowingParts = threadParts.filter(
          p => countMastodonChars(p, cw).total > spec.limit,
        )
        if (overflowingParts.length > 0) {
          status = 'over-limit'
          blocking = true
          issues.push({
            id: 'mastodon-unbreakable-overflow',
            severity: 'error',
            message: `Cannot auto-split cleanly: a link or token cannot fit intact within Mastodon's ${spec.limit}-char limit${counts.cw > 0 ? ` (${counts.cw}-char CW leaves ${Math.max(0, spec.limit - counts.cw)} chars)` : ''}.`,
            ...(counts.cw > 0
              ? { fixAction: 'shorten-cw' as const, fixLabel: 'Clear CW' }
              : {}),
          })
        } else {
          status = 'ok'
          issues.push({
            id: 'mastodon-thread-active',
            severity: 'info',
            message: `Auto-split into ${threadParts.length} Mastodon posts (each <= ${spec.limit} chars including CW).`,
          })
        }
      } else {
        const overBy = counts.total - spec.limit
        status = 'over-limit'
        blocking = true
        const projected = splitIntoThread(trimmed, {
          limit: spec.limit,
          reservedPerPost: counts.cw,
          countFn: s => countMastodonChars(s, '').body,
        })
        const canSplitCleanly = projected.every(
          p => countMastodonChars(p, cw).total <= spec.limit,
        )
        issues.push({
          id: 'mastodon-over-limit',
          severity: 'error',
          message: `Exceeds Mastodon's 500-char limit by ${overBy} char${overBy === 1 ? '' : 's'}${counts.cw > 0 ? ` (includes ${counts.cw}-char CW)` : ''}.`,
          ...(canSplitCleanly
            ? {
                fixAction: 'auto-split' as const,
                fixLabel: `Auto-Split (${projected.length} posts)`,
              }
            : counts.cw > 0
              ? { fixAction: 'shorten-cw' as const, fixLabel: 'Clear CW' }
              : {}),
        })
      }
    } else if (remaining <= 40) {
      status = 'warning'
      issues.push({
        id: 'mastodon-near-limit',
        severity: 'warning',
        message: `Only ${remaining} char${remaining === 1 ? '' : 's'} remaining on Mastodon.`,
      })
    }

    return {
      platform,
      spec,
      effectiveText,
      isCustomized,
      autoSplit: settings.autoSplit,
      count: counts.total,
      limit: spec.limit,
      remaining,
      unit: spec.unit,
      status,
      blocking,
      threadParts,
      threadPartCounts: threadParts.map(p => countMastodonChars(p, cw).total),
      hashtags,
      urls,
      issues,
      mastodonMeta: {
        cw,
        cwLength: counts.cw,
        visibility,
        urlAdjusted: counts.urlAdjusted,
      },
    }
  }

  const count = countGraphemes(effectiveText)
  const utf8Bytes = countUtf8Bytes(effectiveText)
  const maxBytes = platform === 'bluesky' ? BLUESKY_MAX_BYTES : undefined
  const bytesExceeded = maxBytes !== undefined && utf8Bytes > maxBytes
  const remaining = spec.limit - count
  let threadParts: string[] = trimmed ? [trimmed] : []
  let blocking = false
  let status: PlatformAnalysis['status'] = 'ok'

  const partFits = (part: string): boolean =>
    countGraphemes(part) <= spec.limit &&
    (maxBytes === undefined || countUtf8Bytes(part) <= maxBytes)

  if (!trimmed) {
    status = 'empty'
    blocking = true
    issues.push({
      id: `${platform}-empty`,
      severity: 'error',
      message: `${spec.label} post text is empty.`,
    })
  } else if (count > spec.limit || bytesExceeded) {
    const overBy = count - spec.limit
    if (spec.supportsThreadSplit && settings.autoSplit) {
      threadParts = splitIntoThread(trimmed, {
        limit: spec.limit,
        countFn: countGraphemes,
        maxBytes,
      })
      const invalidPart = threadParts.find(part => !partFits(part))
      if (invalidPart) {
        status = 'over-limit'
        blocking = true
        issues.push({
          id: `${platform}-unbreakable-overflow`,
          severity: 'error',
          message: `Cannot auto-split cleanly: a link or token exceeds ${spec.label}'s ${spec.limit}-${spec.unit.slice(0, -1)}${maxBytes ? ` / ${maxBytes}-byte` : ''} limit.`,
        })
      } else {
        status = 'ok'
        issues.push({
          id: `${platform}-thread-active`,
          severity: 'info',
          message: `Auto-split into ${threadParts.length} ${spec.label} posts (${spec.limit} ${spec.unit}${maxBytes ? ` / ${maxBytes} bytes` : ''} max each).`,
        })
      }
    } else if (spec.limitKind === 'soft') {
      // Nostr soft limit: warns and offers optional thread split, does not hard-block.
      status = 'warning'
      const projectedParts = splitIntoThread(trimmed, {
        limit: spec.limit,
        countFn: countGraphemes,
      }).length
      issues.push({
        id: `${platform}-soft-limit`,
        severity: 'warning',
        message: `Long Nostr note (${count} / ${spec.limit} soft limit). Many clients collapse long kind:1 notes.`,
        fixAction: 'auto-split',
        fixLabel: `Split into ${projectedParts} notes`,
      })
    } else {
      status = 'over-limit'
      blocking = true
      const reasonMsg =
        bytesExceeded && count <= spec.limit
          ? `Exceeds ${spec.label}'s ${maxBytes}-byte UTF-8 limit (${utf8Bytes} / ${maxBytes} bytes).`
          : bytesExceeded
            ? `Exceeds ${spec.label}'s ${spec.limit}-${spec.unit.slice(0, -1)} limit by ${overBy} and ${maxBytes}-byte UTF-8 limit (${utf8Bytes} bytes).`
            : `Exceeds ${spec.label}'s ${spec.limit}-${spec.unit.slice(0, -1)} limit by ${overBy}.`

      if (spec.supportsThreadSplit) {
        const projected = splitIntoThread(trimmed, {
          limit: spec.limit,
          countFn: countGraphemes,
          maxBytes,
        })
        const canSplitCleanly = projected.every(partFits)
        issues.push({
          id: `${platform}-over-limit`,
          severity: 'error',
          message: reasonMsg,
          ...(canSplitCleanly
            ? {
                fixAction: 'auto-split' as const,
                fixLabel: `Auto-Split (${projected.length} posts)`,
              }
            : {
                fixAction: 'trim' as const,
                fixLabel: `Trim to ${spec.limit}`,
              }),
        })
      } else {
        issues.push({
          id: `${platform}-over-limit`,
          severity: 'error',
          message: reasonMsg,
          fixAction: 'trim',
          fixLabel: `Trim to ${spec.limit}`,
        })
      }
    }
  } else if (remaining <= Math.min(40, Math.floor(spec.limit * 0.1))) {
    status = 'warning'
    issues.push({
      id: `${platform}-near-limit`,
      severity: 'warning',
      message: `${remaining} ${spec.unit} left before ${spec.label}'s limit.`,
    })
  }

  let linkedinFold: LinkedInFoldAnalysis | undefined
  if (platform === 'linkedin' && trimmed) {
    linkedinFold = analyzeLinkedInFold(trimmed)
    if (linkedinFold.needsHookBreak) {
      if (status === 'ok') status = 'warning'
      issues.push({
        id: 'linkedin-fold-hook',
        severity: 'warning',
        message: `Opening paragraph runs past LinkedIn's ~${LINKEDIN_FOLD_LIMIT}-char "…see more" fold.`,
        fixAction: 'insert-fold-break',
        fixLabel: 'Insert Hook Break',
      })
    }
  }

  return {
    platform,
    spec,
    effectiveText,
    isCustomized,
    autoSplit: settings.autoSplit,
    count,
    limit: spec.limit,
    remaining,
    unit: spec.unit,
    status,
    blocking,
    threadParts,
    threadPartCounts: threadParts.map(p => countGraphemes(p)),
    hashtags,
    urls,
    issues,
    ...(maxBytes !== undefined ? { utf8Bytes, maxBytes } : {}),
    linkedinFold,
  }
}

export function analyzeSelectedPlatforms(
  selectedPlatforms: SocialPlatform[],
  baseText: string,
  platformSettings: Record<SocialPlatform, PlatformDraftSettings>,
): PlatformAnalysis[] {
  return selectedPlatforms.map(platform =>
    analyzePlatformPost(
      platform,
      baseText,
      platformSettings[platform] ?? defaultPlatformSettings()[platform],
    ),
  )
}
