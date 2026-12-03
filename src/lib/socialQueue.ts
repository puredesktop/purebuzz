import type { SignedEvent } from './buzzProtocol'
import {
  SOCIAL_PLATFORMS,
  analyzeSelectedPlatforms,
  defaultPlatformSettings,
  type PlatformAnalysis,
  type PlatformDraftSettings,
  type SocialPlatform,
} from './socialStudio'

export type QueueStatus =
  | 'draft'
  | 'needs_approval'
  | 'approved_scheduled'
  | 'published_exported'

export const QUEUE_STATUS_LABELS: Record<QueueStatus, string> = {
  draft: 'Drafts',
  needs_approval: 'Needs Approval',
  approved_scheduled: 'Approved & Scheduled',
  published_exported: 'Published / Exported',
}

export interface MediaAttachmentNote {
  id: string
  label: string
  altText: string
  url?: string
}

export interface HumanApprovalRecord {
  approvedBy: string
  approvedAt: string
  snapshotHash: string
  /** Hex Nostr public key bound at approval time when Nostr is a target network. */
  approvedNostrPubkey?: string
  confirmedContent: true
  confirmedIrreversible: true
  targetPlatforms: SocialPlatform[]
  totalPostsAcrossNetworks: number
}

export interface PlatformDeliveryRecord {
  platform: SocialPlatform
  deliveryStatus: 'signed_local_nostr' | 'exported_local_only'
  honestNotice: string
  posts: string[]
  signedEvents?: SignedEvent[]
}

export interface ExportDispatchResult {
  exportedAt: string
  exportedBy: string
  deliveries: PlatformDeliveryRecord[]
}

export interface QueueAuditEntry {
  at: string
  actor: string
  action:
    | 'created'
    | 'updated'
    | 'submitted_for_approval'
    | 'approved'
    | 'approval_invalidated'
    | 'approval_revoked'
    | 'exported'
  detail: string
}

export interface SocialQueueItem {
  id: string
  title: string
  baseText: string
  selectedPlatforms: SocialPlatform[]
  platformSettings: Record<SocialPlatform, PlatformDraftSettings>
  mediaNotes: MediaAttachmentNote[]
  /** ISO-8601 local/UTC timestamp or null for immediate manual export after approval. */
  scheduledFor: string | null
  status: QueueStatus
  createdAt: string
  updatedAt: string
  approval: HumanApprovalRecord | null
  exportResult: ExportDispatchResult | null
  history: QueueAuditEntry[]
}

export interface QueueDraftInput {
  id?: string
  title: string
  baseText: string
  selectedPlatforms: SocialPlatform[]
  platformSettings: Record<SocialPlatform, PlatformDraftSettings>
  mediaNotes?: MediaAttachmentNote[]
  scheduledFor?: string | null
}

export type QueueTransitionResult =
  | { ok: true; item: SocialQueueItem }
  | { ok: false; error: string; reasons?: string[] }

function generateId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `post-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

/** Deterministic FNV-1a 64-bit-ish (two 32-bit lanes) hash for approval snapshot binding. */
function hashCanonicalString(input: string): string {
  let h1 = 0x811c9dc5
  let h2 = 0x9e3779b9
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i)
    h1 ^= code
    h1 = Math.imul(h1, 0x01000193)
    h2 ^= code + ((h1 >>> 16) & 0xff)
    h2 = Math.imul(h2, 0x85ebca6b)
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`
}

/**
 * Compute a deterministic fingerprint of everything the human reviewer signs off on.
 * Any subsequent edit to copy, targets, overrides, CW, visibility, media notes, or schedule
 * changes this hash and automatically invalidates prior approval.
 */
export function computePostSnapshotHash(
  item: Pick<
    SocialQueueItem,
    'baseText' | 'selectedPlatforms' | 'platformSettings' | 'mediaNotes' | 'scheduledFor'
  >,
): string {
  const sortedPlatforms = [...item.selectedPlatforms].sort()
  const canonicalPlatforms = sortedPlatforms.map(platform => {
    const s = item.platformSettings[platform] ?? defaultPlatformSettings()[platform]
    return {
      platform,
      overrideText: s.overrideText,
      autoSplit: Boolean(s.autoSplit),
      mastodonCw: platform === 'mastodon' ? (s.mastodonCw ?? '') : undefined,
      mastodonVisibility:
        platform === 'mastodon' ? (s.mastodonVisibility ?? 'public') : undefined,
    }
  })

  const canonical = JSON.stringify({
    baseText: item.baseText,
    platforms: canonicalPlatforms,
    mediaNotes: item.mediaNotes.map(m => ({
      label: m.label,
      altText: m.altText,
      url: m.url ?? '',
    })),
    scheduledFor: item.scheduledFor ?? null,
  })
  return hashCanonicalString(canonical)
}

export function createDraftQueueItem(
  input: QueueDraftInput,
  actor = 'You',
  nowIso = new Date().toISOString(),
): SocialQueueItem {
  const defaults = defaultPlatformSettings()
  const mergedSettings: Record<SocialPlatform, PlatformDraftSettings> = {
    nostr: { ...defaults.nostr, ...input.platformSettings.nostr },
    bluesky: { ...defaults.bluesky, ...input.platformSettings.bluesky },
    mastodon: { ...defaults.mastodon, ...input.platformSettings.mastodon },
    linkedin: { ...defaults.linkedin, ...input.platformSettings.linkedin },
  }

  return {
    id: input.id ?? generateId(),
    title: input.title.trim() || deriveTitle(input.baseText),
    baseText: input.baseText,
    selectedPlatforms: dedupePlatforms(input.selectedPlatforms),
    platformSettings: mergedSettings,
    mediaNotes: input.mediaNotes ? [...input.mediaNotes] : [],
    scheduledFor: normalizeScheduledFor(input.scheduledFor),
    status: 'draft',
    createdAt: nowIso,
    updatedAt: nowIso,
    approval: null,
    exportResult: null,
    history: [
      {
        at: nowIso,
        actor,
        action: 'created',
        detail: `Draft created for ${dedupePlatforms(input.selectedPlatforms).join(', ') || 'no networks yet'}.`,
      },
    ],
  }
}

function dedupePlatforms(platforms: SocialPlatform[]): SocialPlatform[] {
  const allowed = new Set<SocialPlatform>(SOCIAL_PLATFORMS)
  const seen = new Set<SocialPlatform>()
  const out: SocialPlatform[] = []
  for (const p of platforms) {
    if (allowed.has(p) && !seen.has(p)) {
      seen.add(p)
      out.push(p)
    }
  }
  return out
}

function normalizeScheduledFor(value?: string | null): string | null {
  if (!value || !value.trim()) return null
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return null
  return parsed.toISOString()
}

function deriveTitle(baseText: string): string {
  const firstLine = baseText.replace(/\r\n/g, '\n').split('\n')[0]?.trim() ?? ''
  if (!firstLine) return 'Untitled post'
  return firstLine.length > 56 ? `${firstLine.slice(0, 55).trimEnd()}…` : firstLine
}

/**
 * Update a queued post's draft fields.
 * SECURITY INVARIANT: Editing an already-approved item automatically invalidates its
 * approval and returns it to `needs_approval` so stale sign-off cannot carry over.
 */
export function updateQueueItem(
  item: SocialQueueItem,
  patch: Partial<QueueDraftInput>,
  actor = 'You',
  nowIso = new Date().toISOString(),
): QueueTransitionResult {
  if (item.status === 'published_exported') {
    return {
      ok: false,
      error: 'Exported items are immutable. Duplicate this post to create a new draft.',
    }
  }

  const nextPlatforms = patch.selectedPlatforms
    ? dedupePlatforms(patch.selectedPlatforms)
    : item.selectedPlatforms
  const nextSettings = patch.platformSettings
    ? {
        nostr: { ...item.platformSettings.nostr, ...patch.platformSettings.nostr },
        bluesky: { ...item.platformSettings.bluesky, ...patch.platformSettings.bluesky },
        mastodon: { ...item.platformSettings.mastodon, ...patch.platformSettings.mastodon },
        linkedin: { ...item.platformSettings.linkedin, ...patch.platformSettings.linkedin },
      }
    : item.platformSettings

  const candidate: SocialQueueItem = {
    ...item,
    title:
      patch.title !== undefined
        ? patch.title.trim() || deriveTitle(patch.baseText ?? item.baseText)
        : item.title,
    baseText: patch.baseText !== undefined ? patch.baseText : item.baseText,
    selectedPlatforms: nextPlatforms,
    platformSettings: nextSettings,
    mediaNotes: patch.mediaNotes !== undefined ? [...patch.mediaNotes] : item.mediaNotes,
    scheduledFor:
      patch.scheduledFor !== undefined
        ? normalizeScheduledFor(patch.scheduledFor)
        : item.scheduledFor,
    updatedAt: nowIso,
  }

  const nextHash = computePostSnapshotHash(candidate)
  if (
    item.status === 'approved_scheduled' &&
    item.approval &&
    nextHash !== item.approval.snapshotHash
  ) {
    return {
      ok: true,
      item: {
        ...candidate,
        status: 'needs_approval',
        approval: null,
        history: [
          ...item.history,
          {
            at: nowIso,
            actor,
            action: 'approval_invalidated',
            detail: 'Approval invalidated because post content, targets, or schedule changed.',
          },
        ],
      },
    }
  }

  return {
    ok: true,
    item: {
      ...candidate,
      history: [
        ...item.history,
        {
          at: nowIso,
          actor,
          action: 'updated',
          detail: 'Draft updated.',
        },
      ],
    },
  }
}

/** Move a draft into the Needs Approval queue for explicit human review. */
export function submitForApproval(
  item: SocialQueueItem,
  actor = 'You',
  nowIso = new Date().toISOString(),
): QueueTransitionResult {
  if (item.status === 'published_exported') {
    return { ok: false, error: 'This item has already been exported.' }
  }
  if (item.selectedPlatforms.length === 0) {
    return { ok: false, error: 'Select at least one target network before submitting for approval.' }
  }

  const analyses = analyzeSelectedPlatforms(
    item.selectedPlatforms,
    item.baseText,
    item.platformSettings,
  )
  const emptyTargets = analyses.filter(a => a.status === 'empty')
  if (emptyTargets.length > 0) {
    return {
      ok: false,
      error: `Add post copy before submitting (${emptyTargets.map(a => a.spec.label).join(', ')} is empty).`,
    }
  }

  return {
    ok: true,
    item: {
      ...item,
      status: 'needs_approval',
      approval: null,
      updatedAt: nowIso,
      history: [
        ...item.history,
        {
          at: nowIso,
          actor,
          action: 'submitted_for_approval',
          detail: `Submitted for human approval (${item.selectedPlatforms.join(', ')}).`,
        },
      ],
    },
  }
}

export interface HumanApprovalRequest {
  reviewerName: string
  confirmedContent: boolean
  confirmedIrreversible: boolean
  isHumanGesture: boolean
  /** Current PureBuzz Nostr hex pubkey; bound into approval when Nostr is targeted. */
  nostrPubkey?: string
  /** Optional pinned snapshot hash that the reviewer actually saw in the approval modal. */
  expectedSnapshotHash?: string
  /** Optional storage to re-verify latest cross-tab item before committing approval. */
  storage?: Pick<Storage, 'getItem'>
  scheduledFor?: string | null
  nowIso?: string
}

/**
 * STRICT HUMAN APPROVAL GATE.
 * Blocks scripted/non-human calls, missing checkboxes, wrong queue status,
 * or unresolved blocking platform preflight issues (such as unsplit overflow).
 */
export function approveQueueItem(
  item: SocialQueueItem,
  request: HumanApprovalRequest,
): QueueTransitionResult {
  const nowIso = request.nowIso ?? new Date().toISOString()

  if (!request.isHumanGesture) {
    return {
      ok: false,
      error: 'Approval requires a direct human click gesture (automated approval is blocked).',
    }
  }

  let authoritativeItem = item
  if (request.storage) {
    const persisted = loadSocialQueue(request.storage).find(entry => entry.id === item.id)
    if (!persisted) {
      return {
        ok: false,
        error: 'This post was deleted in another tab and can no longer be approved.',
      }
    }
    authoritativeItem = persisted
  }

  if (authoritativeItem.status !== 'needs_approval') {
    return {
      ok: false,
      error: `Item must be in "Needs Approval" before it can be approved (current status: ${QUEUE_STATUS_LABELS[authoritativeItem.status]}).`,
    }
  }
  if (!request.reviewerName.trim()) {
    return { ok: false, error: 'Reviewer identity is required to sign off approval.' }
  }
  if (!request.confirmedContent || !request.confirmedIrreversible) {
    return {
      ok: false,
      error: 'Both human review and irreversible-publish confirmations must be checked.',
    }
  }
  if (authoritativeItem.selectedPlatforms.length === 0) {
    return { ok: false, error: 'At least one target network must be selected.' }
  }

  const nextSchedule =
    request.scheduledFor !== undefined
      ? normalizeScheduledFor(request.scheduledFor)
      : authoritativeItem.scheduledFor

  const candidate: SocialQueueItem = {
    ...authoritativeItem,
    scheduledFor: nextSchedule,
    updatedAt: nowIso,
  }

  const snapshotHash = computePostSnapshotHash(candidate)
  if (
    request.expectedSnapshotHash !== undefined &&
    request.expectedSnapshotHash !== snapshotHash
  ) {
    return {
      ok: false,
      error:
        'Post content, targets, or schedule changed while the approval dialog was open. Please review the updated post and confirm again.',
    }
  }

  const analyses = analyzeSelectedPlatforms(
    candidate.selectedPlatforms,
    candidate.baseText,
    candidate.platformSettings,
  )
  const blockingReasons = collectBlockingReasons(analyses)
  if (blockingReasons.length > 0) {
    return {
      ok: false,
      error: 'Cannot approve while blocking platform issues remain.',
      reasons: blockingReasons,
    }
  }

  const totalPostsAcrossNetworks = analyses.reduce(
    (sum, a) => sum + a.threadParts.length,
    0,
  )

  const approval: HumanApprovalRecord = {
    approvedBy: request.reviewerName.trim(),
    approvedAt: nowIso,
    snapshotHash,
    ...(candidate.selectedPlatforms.includes('nostr')
      ? { approvedNostrPubkey: request.nostrPubkey ?? '' }
      : {}),
    confirmedContent: true,
    confirmedIrreversible: true,
    targetPlatforms: [...candidate.selectedPlatforms],
    totalPostsAcrossNetworks,
  }

  return {
    ok: true,
    item: {
      ...candidate,
      status: 'approved_scheduled',
      approval,
      history: [
        ...authoritativeItem.history,
        {
          at: nowIso,
          actor: approval.approvedBy,
          action: 'approved',
          detail: `Approved for ${approval.targetPlatforms.join(', ')} (${totalPostsAcrossNetworks} post${totalPostsAcrossNetworks === 1 ? '' : 's'})${nextSchedule ? ` · scheduled ${nextSchedule}` : ''}.`,
        },
      ],
    },
  }
}

export function revokeApproval(
  item: SocialQueueItem,
  actor = 'You',
  reason = 'Approval revoked by human reviewer.',
  nowIso = new Date().toISOString(),
): QueueTransitionResult {
  if (item.status !== 'approved_scheduled') {
    return { ok: false, error: 'Only approved items can have approval revoked.' }
  }
  return {
    ok: true,
    item: {
      ...item,
      status: 'needs_approval',
      approval: null,
      updatedAt: nowIso,
      history: [
        ...item.history,
        {
          at: nowIso,
          actor,
          action: 'approval_revoked',
          detail: reason,
        },
      ],
    },
  }
}

export function collectBlockingReasons(analyses: PlatformAnalysis[]): string[] {
  const reasons: string[] = []
  for (const analysis of analyses) {
    if (!analysis.blocking) continue
    for (const issue of analysis.issues) {
      if (issue.severity === 'error') {
        reasons.push(`${analysis.spec.label}: ${issue.message}`)
      }
    }
  }
  return reasons
}

export interface PublishGateCheck {
  allowed: boolean
  reasons: string[]
}

export interface PublishGateOptions {
  /** Current PureBuzz Nostr hex pubkey to verify against the approved signing key. */
  currentNostrPubkey?: string
}

/** Verify whether an item is strictly cleared to export/sign/dispatch. */
export function canDispatchOrExport(
  item: SocialQueueItem,
  options: PublishGateOptions = {},
): PublishGateCheck {
  const reasons: string[] = []

  if (item.status !== 'approved_scheduled') {
    reasons.push(
      `Post status is "${QUEUE_STATUS_LABELS[item.status]}". Explicit human approval is required first.`,
    )
  }

  if (!item.approval) {
    reasons.push('Missing human approval record.')
  } else {
    if (!item.approval.confirmedContent || !item.approval.confirmedIrreversible) {
      reasons.push('Approval record is missing required human confirmations.')
    }
    const currentHash = computePostSnapshotHash(item)
    if (item.approval.snapshotHash !== currentHash) {
      reasons.push(
        'Post content, targets, or schedule changed after approval. Re-approval is required.',
      )
    }
    if (
      item.selectedPlatforms.includes('nostr') &&
      item.approval.approvedNostrPubkey !== undefined &&
      options.currentNostrPubkey !== undefined &&
      item.approval.approvedNostrPubkey !== options.currentNostrPubkey
    ) {
      reasons.push(
        'Nostr signing identity changed after approval. Re-approval is required before signing.',
      )
    }
  }

  if (item.selectedPlatforms.length === 0) {
    reasons.push('No target networks selected.')
  } else {
    const analyses = analyzeSelectedPlatforms(
      item.selectedPlatforms,
      item.baseText,
      item.platformSettings,
    )
    reasons.push(...collectBlockingReasons(analyses))
  }

  return {
    allowed: reasons.length === 0,
    reasons,
  }
}

export interface DispatchExportRequest {
  actor: string
  isHumanGesture: boolean
  /** Current PureBuzz Nostr hex pubkey; verified against approval before signing. */
  currentNostrPubkey?: string
  /** Optional storage to re-check latest cross-tab persisted state before signing/exporting. */
  storage?: Pick<Storage, 'getItem'>
  signNostrNote?: (
    content: string,
    hashtags?: string[],
    extraTags?: string[][],
  ) => SignedEvent | null
  nowIso?: string
}

/**
 * Execute safe local signing & export bundle generation for an approved post.
 * NEVER bypasses the human approval gate, checks cross-tab persisted revocation when
 * storage is supplied, verifies Nostr identity binding, and NEVER fakes remote HTTP sends.
 */
export function dispatchOrExportQueueItem(
  item: SocialQueueItem,
  request: DispatchExportRequest,
): QueueTransitionResult {
  if (!request.isHumanGesture) {
    return {
      ok: false,
      error: 'Export/dispatch requires a direct human gesture.',
    }
  }

  // Re-check latest persisted revision when storage is provided so another tab's
  // revocation, edit, or deletion cannot be bypassed by a stale in-memory item.
  let authoritativeItem = item
  if (request.storage) {
    const persistedList = loadSocialQueue(request.storage)
    const persisted = persistedList.find(entry => entry.id === item.id)
    if (!persisted) {
      return {
        ok: false,
        error: 'This post was deleted in another tab and can no longer be exported.',
      }
    }
    if (
      persisted.status !== item.status ||
      persisted.updatedAt !== item.updatedAt ||
      persisted.approval?.snapshotHash !== item.approval?.snapshotHash ||
      persisted.approval?.approvedNostrPubkey !== item.approval?.approvedNostrPubkey
    ) {
      return {
        ok: false,
        error:
          'Queue state changed in another tab (approval was revoked or post was modified). Reloaded latest status — re-verify before exporting.',
      }
    }
    authoritativeItem = persisted
  }

  const gate = canDispatchOrExport(authoritativeItem, {
    currentNostrPubkey: request.currentNostrPubkey,
  })
  if (!gate.allowed) {
    return {
      ok: false,
      error: gate.reasons[0] ?? 'Human approval gate blocked dispatch.',
      reasons: gate.reasons,
    }
  }

  const nowIso = request.nowIso ?? new Date().toISOString()
  const analyses = analyzeSelectedPlatforms(
    authoritativeItem.selectedPlatforms,
    authoritativeItem.baseText,
    authoritativeItem.platformSettings,
  )

  const expectedNostrPubkey = authoritativeItem.approval?.approvedNostrPubkey
  const deliveries: PlatformDeliveryRecord[] = []

  for (const analysis of analyses) {
    if (analysis.platform === 'nostr') {
      if (request.signNostrNote) {
        const signedEvents: SignedEvent[] = []
        let rootId: string | null = null
        let prevId: string | null = null
        for (const part of analysis.threadParts) {
          const extraTags: string[][] = []
          if (rootId && prevId) {
            if (rootId === prevId) {
              extraTags.push(['e', rootId, '', 'root'])
            } else {
              extraTags.push(['e', rootId, '', 'root'])
              extraTags.push(['e', prevId, '', 'reply'])
            }
          }
          const signed = request.signNostrNote(part, analysis.hashtags, extraTags)
          if (signed) {
            if (expectedNostrPubkey !== undefined && signed.pubkey !== expectedNostrPubkey) {
              return {
                ok: false,
                error:
                  'Nostr signing identity changed after approval. Re-approval is required before signing.',
              }
            }
            signedEvents.push(signed)
            if (!rootId) rootId = signed.id
            prevId = signed.id
          }
        }
        if (signedEvents.length === analysis.threadParts.length && signedEvents.length > 0) {
          deliveries.push({
            platform: 'nostr',
            deliveryStatus: 'signed_local_nostr',
            honestNotice: `Signed ${signedEvents.length} NIP-01 kind:1 event${signedEvents.length === 1 ? '' : 's'} locally with your PureBuzz Nostr identity. Export or copy JSON to broadcast via your public Nostr relay (not auto-sent externally).`,
            posts: analysis.threadParts,
            signedEvents,
          })
          continue
        }
      }
      deliveries.push({
        platform: 'nostr',
        deliveryStatus: 'exported_local_only',
        honestNotice:
          'PureBuzz Nostr signing key was not ready — exported unsigned copy locally (not broadcast externally).',
        posts: analysis.threadParts,
      })
      continue
    }

    deliveries.push({
      platform: analysis.platform,
      deliveryStatus: 'exported_local_only',
      honestNotice: `Exported copy-ready & JSON/Markdown bundle locally — ${analysis.spec.label} remote API credentials are not configured (no remote HTTP request was sent).`,
      posts: analysis.threadParts,
    })
  }

  const exportResult: ExportDispatchResult = {
    exportedAt: nowIso,
    exportedBy: request.actor.trim() || 'You',
    deliveries,
  }

  return {
    ok: true,
    item: {
      ...authoritativeItem,
      status: 'published_exported',
      updatedAt: nowIso,
      exportResult,
      history: [
        ...authoritativeItem.history,
        {
          at: nowIso,
          actor: exportResult.exportedBy,
          action: 'exported',
          detail: `Prepared local publish/export bundle for ${authoritativeItem.selectedPlatforms.join(', ')}.`,
        },
      ],
    },
  }
}

export function buildExportBundleJson(item: SocialQueueItem): string {
  const analyses = analyzeSelectedPlatforms(
    item.selectedPlatforms,
    item.baseText,
    item.platformSettings,
  )
  const payload = {
    schema: 'purebuzz.social-studio.export.v1',
    id: item.id,
    title: item.title,
    status: item.status,
    scheduledFor: item.scheduledFor,
    approval: item.approval,
    exportSummary: item.exportResult
      ? {
          exportedAt: item.exportResult.exportedAt,
          exportedBy: item.exportResult.exportedBy,
        }
      : null,
    networks: analyses.map(a => {
      const delivery = item.exportResult?.deliveries.find(d => d.platform === a.platform)
      return {
        platform: a.platform,
        deliveryStatus: delivery?.deliveryStatus ?? 'pending_export',
        honestNotice:
          delivery?.honestNotice ??
          'Local draft preview — requires human approval and manual export.',
        count: a.count,
        limit: a.limit,
        unit: a.unit,
        autoSplit: a.autoSplit,
        posts: a.threadParts,
        hashtags: a.hashtags,
        urls: a.urls,
        mastodon: a.mastodonMeta ?? undefined,
        linkedinFold: a.linkedinFold
          ? {
              foldAt: a.linkedinFold.foldAt,
              hasFold: a.linkedinFold.hasFold,
            }
          : undefined,
        signedNostrEvents: delivery?.signedEvents ?? undefined,
      }
    }),
    mediaNotes: item.mediaNotes,
  }
  return JSON.stringify(payload, null, 2)
}

export function buildExportBundleMarkdown(item: SocialQueueItem): string {
  const analyses = analyzeSelectedPlatforms(
    item.selectedPlatforms,
    item.baseText,
    item.platformSettings,
  )
  const lines: string[] = [
    `# ${item.title}`,
    '',
    `- **Status:** ${QUEUE_STATUS_LABELS[item.status]}`,
    `- **Networks:** ${item.selectedPlatforms.join(', ')}`,
    `- **Scheduled:** ${item.scheduledFor ?? 'Manual / immediate after approval'}`,
  ]
  if (item.approval) {
    lines.push(
      `- **Human Approval:** ${item.approval.approvedBy} at ${item.approval.approvedAt} (snapshot \`${item.approval.snapshotHash}\`)`,
    )
  }
  lines.push('')

  for (const analysis of analyses) {
    const delivery = item.exportResult?.deliveries.find(
      d => d.platform === analysis.platform,
    )
    lines.push(`## ${analysis.spec.label} (${analysis.count}/${analysis.limit} ${analysis.unit})`)
    if (delivery) {
      lines.push(`> ${delivery.honestNotice}`)
    }
    if (analysis.mastodonMeta) {
      lines.push(
        `- **Visibility:** ${analysis.mastodonMeta.visibility}${analysis.mastodonMeta.cw ? ` | **CW:** ${analysis.mastodonMeta.cw}` : ''}`,
      )
    }
    lines.push('')
    analysis.threadParts.forEach((part, idx) => {
      if (analysis.threadParts.length > 1) {
        lines.push(`### Post ${idx + 1} of ${analysis.threadParts.length}`)
      }
      lines.push(part)
      lines.push('')
    })
    if (delivery?.signedEvents?.length) {
      lines.push('```json')
      lines.push(JSON.stringify(delivery.signedEvents, null, 2))
      lines.push('```')
      lines.push('')
    }
  }

  return lines.join('\n')
}

export const SOCIAL_QUEUE_STORAGE_KEY = 'purescience:purebuzz:social-studio:queue:v1'

const VALID_STATUSES = new Set<QueueStatus>([
  'draft',
  'needs_approval',
  'approved_scheduled',
  'published_exported',
])

function isValidQueueItem(raw: unknown): raw is SocialQueueItem {
  if (!raw || typeof raw !== 'object') return false
  const obj = raw as Record<string, unknown>
  if (typeof obj.id !== 'string' || !obj.id) return false
  if (typeof obj.title !== 'string') return false
  if (typeof obj.baseText !== 'string') return false
  if (!Array.isArray(obj.selectedPlatforms)) return false
  if (typeof obj.status !== 'string' || !VALID_STATUSES.has(obj.status as QueueStatus)) {
    return false
  }
  if (!obj.platformSettings || typeof obj.platformSettings !== 'object') return false
  return true
}

export function loadSocialQueue(
  storage: Pick<Storage, 'getItem'> | undefined = typeof window !== 'undefined'
    ? window.localStorage
    : undefined,
): SocialQueueItem[] {
  if (!storage) return []
  try {
    const raw = storage.getItem(SOCIAL_QUEUE_STORAGE_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const defaults = defaultPlatformSettings()
    return parsed.filter(isValidQueueItem).map(item => ({
      ...item,
      selectedPlatforms: dedupePlatforms(item.selectedPlatforms),
      platformSettings: {
        nostr: { ...defaults.nostr, ...item.platformSettings.nostr },
        bluesky: { ...defaults.bluesky, ...item.platformSettings.bluesky },
        mastodon: { ...defaults.mastodon, ...item.platformSettings.mastodon },
        linkedin: { ...defaults.linkedin, ...item.platformSettings.linkedin },
      },
      mediaNotes: Array.isArray(item.mediaNotes) ? item.mediaNotes : [],
      history: Array.isArray(item.history) ? item.history : [],
      approval: item.approval ?? null,
      exportResult: item.exportResult ?? null,
      scheduledFor: item.scheduledFor ?? null,
    }))
  } catch {
    return []
  }
}

export function saveSocialQueue(
  items: SocialQueueItem[],
  storage: Pick<Storage, 'setItem'> | undefined = typeof window !== 'undefined'
    ? window.localStorage
    : undefined,
): boolean {
  if (!storage) return true
  try {
    storage.setItem(SOCIAL_QUEUE_STORAGE_KEY, JSON.stringify(items))
    return true
  } catch {
    return false
  }
}

export type PersistedQueueMutationResult =
  | { ok: true; items: SocialQueueItem[] }
  | { ok: false; items: SocialQueueItem[]; error: string }

/**
 * Reconcile a queue mutation against the latest persisted snapshot in storage
 * so concurrent tabs cannot clobber each other's revocations or edits.
 * Surfaces write failures honestly instead of reporting false success.
 */
export function mutatePersistedSocialQueue(
  updater: (latest: SocialQueueItem[]) => SocialQueueItem[],
  storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = typeof window !== 'undefined'
    ? window.localStorage
    : undefined,
): PersistedQueueMutationResult {
  const latest = loadSocialQueue(storage)
  const next = updater(latest)
  if (next !== latest) {
    const saved = saveSocialQueue(next, storage)
    if (!saved) {
      return {
        ok: false,
        items: latest,
        error:
          'Could not save queue change to browser storage (quota exceeded or storage blocked).',
      }
    }
  }
  return { ok: true, items: next }
}
