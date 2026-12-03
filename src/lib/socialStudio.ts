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
 * Count Mastodon characters: body + content warning (spoiler text),
 * with every valid HTTP(S) URL counted as 23 characters per Mastodon's rules.
 */
export function countMastodonChars(
  text: string,
  contentWarning = '',
): MastodonCountResult {
  const { normalized: normBody, urlCount: bodyUrls } = replaceUrlsForMastodonCount(text)
  const { normalized: normCw, urlCount: cwUrls } = replaceUrlsForMastodonCount(contentWarning)
  const body = countGraphemes(normBody)
  const cw = countGraphemes(normCw)
  return {
    total: body + cw,
    body,
    cw,
    urlAdjusted: bodyUrls > 0 || cwUrls > 0,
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
  suffixStyle?: 'fraction' | 'none'
}

/**
 * Split a long token (e.g., CJK paragraph without spaces or a long uninterrupted word)
 * along grapheme boundaries so each slice satisfies `countFn(slice) <= budget`.
 */
function hardSliceToken(
  token: string,
  budget: number,
  countFn: (text: string) => number,
): string[] {
  if (budget <= 0) return [token]
  const clusters = segmentGraphemes(token)
  const out: string[] = []
  let current = ''
  for (const cluster of clusters) {
    const candidate = current + cluster
    if (current && countFn(candidate) > budget) {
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
  budget: number,
  countFn: (text: string) => number,
): string[] {
  const trimmed = paragraph.trim()
  if (!trimmed) return []
  if (countFn(trimmed) <= budget) return [trimmed]

  const words = trimmed.split(/(\s+)/).filter(part => part.length > 0)
  const chunks: string[] = []
  let current = ''

  for (const piece of words) {
    if (/^\s+$/.test(piece)) {
      if (current) current += ' '
      continue
    }

    const trimmedCurrent = current.trimEnd()
    const candidate = trimmedCurrent ? `${trimmedCurrent} ${piece}` : piece

    if (countFn(candidate) <= budget) {
      current = candidate
      continue
    }

    if (trimmedCurrent) {
      chunks.push(trimmedCurrent)
      current = ''
    }

    if (countFn(piece) <= budget) {
      current = piece
    } else {
      const sliced = hardSliceToken(piece, budget, countFn)
      for (let i = 0; i < sliced.length - 1; i += 1) {
        chunks.push(sliced[i])
      }
      current = sliced[sliced.length - 1] ?? ''
    }
  }

  const finalChunk = current.trimEnd()
  if (finalChunk) chunks.push(finalChunk)
  return chunks
}

function chunkBodyWithBudget(
  text: string,
  budget: number,
  countFn: (text: string) => number,
): string[] {
  const normalized = text.replace(/\r\n/g, '\n').trim()
  if (!normalized) return []
  if (countFn(normalized) <= budget) return [normalized]

  const paragraphs = normalized
    .split(/\n{2,}/)
    .map(p => p.trim())
    .filter(Boolean)

  const chunks: string[] = []
  let current = ''

  for (const para of paragraphs) {
    const candidate = current ? `${current}\n\n${para}` : para
    if (countFn(candidate) <= budget) {
      current = candidate
      continue
    }

    if (current) {
      chunks.push(current)
      current = ''
    }

    if (countFn(para) <= budget) {
      current = para
    } else {
      const parts = splitParagraphToBudget(para, budget, countFn)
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
 * any chunk over `limit - reservedPerPost`.
 */
export function splitIntoThread(
  text: string,
  options: ThreadSplitOptions,
): string[] {
  const countFn = options.countFn ?? countGraphemes
  const reserved = Math.max(0, options.reservedPerPost ?? 0)
  const suffixStyle = options.suffixStyle ?? 'fraction'
  const effectiveLimit = options.limit - reserved
  const cleaned = text.replace(/\r\n/g, '\n').trim()

  if (!cleaned) return []
  if (effectiveLimit <= 0) return [cleaned]
  if (countFn(cleaned) <= effectiveLimit) return [cleaned]

  if (suffixStyle === 'none') {
    return chunkBodyWithBudget(cleaned, effectiveLimit, countFn)
  }

  // Estimate suffix length (" 9/9" = 4) and converge until every formatted part fits.
  let estimatedTotal = 9
  let rawChunks: string[] = []

  for (let pass = 0; pass < 6; pass += 1) {
    const maxSuffix = ` ${estimatedTotal}/${estimatedTotal}`
    const suffixWidth = countFn(maxSuffix)
    const bodyBudget = effectiveLimit - suffixWidth
    if (bodyBudget <= 0) {
      return chunkBodyWithBudget(cleaned, effectiveLimit, countFn)
    }

    rawChunks = chunkBodyWithBudget(cleaned, bodyBudget, countFn)
    if (rawChunks.length <= 1) {
      return [cleaned]
    }

    const actualTotal = rawChunks.length
    const allFit = rawChunks.every(
      (chunk, idx) =>
        countFn(`${chunk} ${idx + 1}/${actualTotal}`) <= effectiveLimit,
    )
    if (allFit) {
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

/** Cleanly trim text to fit strictly within `limit` (preserving whole words when possible). */
export function trimToLimit(
  text: string,
  limit: number,
  countFn: (s: string) => number = countGraphemes,
): string {
  const trimmed = text.trim()
  if (limit <= 0) return ''
  if (countFn(trimmed) <= limit) return trimmed
  if (limit === 1) return '…'

  const clusters = segmentGraphemes(trimmed)
  let lo = 0
  let hi = clusters.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    const candidate = `${clusters.slice(0, mid).join('').trimEnd()}…`
    if (countFn(candidate) <= limit) {
      lo = mid
    } else {
      hi = mid - 1
    }
  }

  let cut = clusters.slice(0, lo).join('').trimEnd()
  const lastSpace = cut.lastIndexOf(' ')
  if (lastSpace > Math.floor(cut.length * 0.6)) {
    cut = cut.slice(0, lastSpace).trimEnd()
  }
  const result = `${cut}…`
  return countFn(result) <= limit ? result : `${clusters.slice(0, Math.max(0, lo - 1)).join('')}…`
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
        status = 'ok'
        issues.push({
          id: 'mastodon-thread-active',
          severity: 'info',
          message: `Auto-split into ${threadParts.length} Mastodon posts (each <= ${spec.limit} chars including CW).`,
        })
      } else {
        const overBy = counts.total - spec.limit
        status = 'over-limit'
        blocking = true
        const projectedParts = splitIntoThread(trimmed, {
          limit: spec.limit,
          reservedPerPost: counts.cw,
          countFn: s => countMastodonChars(s, '').body,
        }).length
        issues.push({
          id: 'mastodon-over-limit',
          severity: 'error',
          message: `Exceeds Mastodon's 500-char limit by ${overBy} char${overBy === 1 ? '' : 's'}${counts.cw > 0 ? ` (includes ${counts.cw}-char CW)` : ''}.`,
          fixAction: 'auto-split',
          fixLabel: `Auto-Split (${projectedParts} posts)`,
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
  const remaining = spec.limit - count
  let threadParts: string[] = trimmed ? [trimmed] : []
  let blocking = false
  let status: PlatformAnalysis['status'] = 'ok'

  if (!trimmed) {
    status = 'empty'
    blocking = true
    issues.push({
      id: `${platform}-empty`,
      severity: 'error',
      message: `${spec.label} post text is empty.`,
    })
  } else if (count > spec.limit) {
    const overBy = count - spec.limit
    if (spec.supportsThreadSplit && settings.autoSplit) {
      threadParts = splitIntoThread(trimmed, {
        limit: spec.limit,
        countFn: countGraphemes,
      })
      status = 'ok'
      issues.push({
        id: `${platform}-thread-active`,
        severity: 'info',
        message: `Auto-split into ${threadParts.length} ${spec.label} posts (${spec.limit} ${spec.unit} max each).`,
      })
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
      if (spec.supportsThreadSplit) {
        const projectedParts = splitIntoThread(trimmed, {
          limit: spec.limit,
          countFn: countGraphemes,
        }).length
        issues.push({
          id: `${platform}-over-limit`,
          severity: 'error',
          message: `Exceeds ${spec.label}'s ${spec.limit}-${spec.unit.slice(0, -1)} limit by ${overBy}.`,
          fixAction: 'auto-split',
          fixLabel: `Auto-Split (${projectedParts} posts)`,
        })
      } else {
        issues.push({
          id: `${platform}-over-limit`,
          severity: 'error',
          message: `Exceeds ${spec.label}'s ${spec.limit}-character limit by ${overBy}.`,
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
