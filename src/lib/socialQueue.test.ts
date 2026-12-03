import { describe, expect, it } from 'vitest'
import {
  buildPublicNoteEvent,
  generateKeypair,
  KIND_PUBLIC_NOTE,
  verify,
} from './buzzProtocol'
import {
  approveQueueItem,
  buildExportBundleJson,
  buildExportBundleMarkdown,
  canDispatchOrExport,
  computePostSnapshotHash,
  createDraftQueueItem,
  dispatchOrExportQueueItem,
  loadSocialQueue,
  mutatePersistedSocialQueue,
  revokeApproval,
  saveSocialQueue,
  SOCIAL_QUEUE_STORAGE_KEY,
  submitForApproval,
  updateQueueItem,
} from './socialQueue'
import { defaultPlatformSettings } from './socialStudio'

function makeMemoryStorage(): Storage {
  const store = new Map<string, string>()
  return {
    get length() {
      return store.size
    },
    clear: () => store.clear(),
    getItem: key => store.get(key) ?? null,
    key: index => Array.from(store.keys())[index] ?? null,
    removeItem: key => {
      store.delete(key)
    },
    setItem: (key, value) => {
      store.set(key, value)
    },
  }
}

describe('Social Queue strict human approval gate', () => {
  it('blocks dispatch/export for drafts and unapproved items', () => {
    const draft = createDraftQueueItem({
      title: 'Launch update',
      baseText: 'Hello decentralized world #OpenScience',
      selectedPlatforms: ['nostr', 'bluesky'],
      platformSettings: defaultPlatformSettings(),
    })

    expect(canDispatchOrExport(draft).allowed).toBe(false)
    const directAttempt = dispatchOrExportQueueItem(draft, {
      actor: 'Alice',
      isHumanGesture: true,
    })
    expect(directAttempt.ok).toBe(false)

    const submitted = submitForApproval(draft, 'Alice')
    expect(submitted.ok).toBe(true)
    if (!submitted.ok) return
    expect(submitted.item.status).toBe('needs_approval')
    expect(canDispatchOrExport(submitted.item).allowed).toBe(false)

    const unapprovedAttempt = dispatchOrExportQueueItem(submitted.item, {
      actor: 'Alice',
      isHumanGesture: true,
    })
    expect(unapprovedAttempt.ok).toBe(false)
  })

  it('rejects automated approval gestures and missing confirmation checkboxes', () => {
    const draft = createDraftQueueItem({
      title: 'Gate test',
      baseText: 'Testing human approval enforcement.',
      selectedPlatforms: ['bluesky'],
      platformSettings: defaultPlatformSettings(),
    })
    const submitted = submitForApproval(draft, 'Alice')
    expect(submitted.ok).toBe(true)
    if (!submitted.ok) return

    const scripted = approveQueueItem(submitted.item, {
      reviewerName: 'Bot',
      confirmedContent: true,
      confirmedIrreversible: true,
      isHumanGesture: false,
    })
    expect(scripted.ok).toBe(false)

    const missingCheck = approveQueueItem(submitted.item, {
      reviewerName: 'Alice',
      confirmedContent: true,
      confirmedIrreversible: false,
      isHumanGesture: true,
    })
    expect(missingCheck.ok).toBe(false)
  })

  it('blocks approval when a selected platform has unsplit over-limit errors', () => {
    const draft = createDraftQueueItem({
      title: 'Too long for Bluesky',
      baseText: 'A very long announcement sentence for testing limits. '.repeat(12),
      selectedPlatforms: ['bluesky'],
      platformSettings: defaultPlatformSettings(),
    })
    const submitted = submitForApproval(draft, 'Alice')
    expect(submitted.ok).toBe(true)
    if (!submitted.ok) return

    const rejected = approveQueueItem(submitted.item, {
      reviewerName: 'Alice',
      confirmedContent: true,
      confirmedIrreversible: true,
      isHumanGesture: true,
    })
    expect(rejected.ok).toBe(false)
    if (!rejected.ok) {
      expect(rejected.reasons?.some(r => r.includes('Bluesky'))).toBe(true)
    }
  })

  it('invalidates prior approval automatically if post content, targets, or schedule change', () => {
    const draft = createDraftQueueItem({
      title: 'Release note',
      baseText: 'Original approved copy.',
      selectedPlatforms: ['nostr', 'bluesky'],
      platformSettings: defaultPlatformSettings(),
      scheduledFor: '2026-12-10T15:00:00.000Z',
    })
    const submitted = submitForApproval(draft, 'Alice')
    expect(submitted.ok).toBe(true)
    if (!submitted.ok) return

    const approved = approveQueueItem(submitted.item, {
      reviewerName: 'Alice',
      confirmedContent: true,
      confirmedIrreversible: true,
      isHumanGesture: true,
    })
    expect(approved.ok).toBe(true)
    if (!approved.ok) return
    expect(approved.item.status).toBe('approved_scheduled')
    expect(canDispatchOrExport(approved.item).allowed).toBe(true)

    // Editing copy must invalidate approval and return to needs_approval.
    const edited = updateQueueItem(
      approved.item,
      { baseText: 'Sneaky post-approval edit!' },
      'Alice',
    )
    expect(edited.ok).toBe(true)
    if (!edited.ok) return
    expect(edited.item.status).toBe('needs_approval')
    expect(edited.item.approval).toBeNull()
    expect(canDispatchOrExport(edited.item).allowed).toBe(false)

    // Even direct object tampering is caught by snapshotHash verification.
    const tampered = { ...approved.item, baseText: 'Tampered copy' }
    expect(computePostSnapshotHash(tampered)).not.toBe(
      approved.item.approval?.snapshotHash,
    )
    expect(canDispatchOrExport(tampered).allowed).toBe(false)
    const tamperedExport = dispatchOrExportQueueItem(tampered, {
      actor: 'Alice',
      isHumanGesture: true,
    })
    expect(tamperedExport.ok).toBe(false)
  })

  it('signs real verifiable NIP-01 kind:1 Nostr events and produces honest local export bundles for other networks', () => {
    const keypair = generateKeypair()
    const settings = defaultPlatformSettings()
    settings.mastodon.mastodonCw = 'Launch notes'
    settings.mastodon.mastodonVisibility = 'unlisted'

    const draft = createDraftQueueItem({
      title: 'Multi-network release',
      baseText: 'PureBuzz Social Studio is live! #OpenScience #Nostr https://pure.science',
      selectedPlatforms: ['nostr', 'bluesky', 'mastodon', 'linkedin'],
      platformSettings: settings,
      scheduledFor: '2026-12-12T10:30:00.000Z',
    })

    const submitted = submitForApproval(draft, 'Alice')
    expect(submitted.ok).toBe(true)
    if (!submitted.ok) return

    const approved = approveQueueItem(submitted.item, {
      reviewerName: 'Alice',
      confirmedContent: true,
      confirmedIrreversible: true,
      isHumanGesture: true,
      nostrPubkey: keypair.publicKey,
    })
    expect(approved.ok).toBe(true)
    if (!approved.ok) return

    const exported = dispatchOrExportQueueItem(approved.item, {
      actor: 'Alice',
      isHumanGesture: true,
      currentNostrPubkey: keypair.publicKey,
      signNostrNote: (content, hashtags, extraTags) =>
        buildPublicNoteEvent(keypair, content, hashtags, extraTags),
    })
    expect(exported.ok).toBe(true)
    if (!exported.ok) return

    expect(exported.item.status).toBe('published_exported')
    const nostrDelivery = exported.item.exportResult?.deliveries.find(
      d => d.platform === 'nostr',
    )
    expect(nostrDelivery?.deliveryStatus).toBe('signed_local_nostr')
    expect(nostrDelivery?.signedEvents).toHaveLength(1)
    const event = nostrDelivery!.signedEvents![0]
    expect(event.kind).toBe(KIND_PUBLIC_NOTE)
    expect(event.pubkey).toBe(keypair.publicKey)
    expect(event.tags).toContainEqual(['t', 'openscience'])
    expect(event.tags).toContainEqual(['t', 'nostr'])
    expect(verify(event)).toBe(true)

    for (const remote of ['bluesky', 'mastodon', 'linkedin'] as const) {
      const delivery = exported.item.exportResult?.deliveries.find(
        d => d.platform === remote,
      )
      expect(delivery?.deliveryStatus).toBe('exported_local_only')
      expect(delivery?.honestNotice).toContain('no remote HTTP request')
    }

    const json = JSON.parse(buildExportBundleJson(exported.item)) as {
      schema: string
      networks: Array<{ platform: string }>
    }
    expect(json.schema).toBe('purebuzz.social-studio.export.v1')
    expect(json.networks).toHaveLength(4)

    const markdown = buildExportBundleMarkdown(exported.item)
    expect(markdown).toContain('# Multi-network release')
    expect(markdown).toContain('## Nostr')
    expect(markdown).toContain('## Mastodon')
    expect(markdown).toContain('Launch notes')
  })

  it('supports revoking approval and persists/reloads queue items safely', () => {
    const storage = makeMemoryStorage()
    const draft = createDraftQueueItem({
      title: 'Scheduled post',
      baseText: 'Scheduled for tomorrow morning.',
      selectedPlatforms: ['linkedin'],
      platformSettings: defaultPlatformSettings(),
      scheduledFor: '2026-12-15T09:00:00.000Z',
    })
    const submitted = submitForApproval(draft, 'Alice')
    expect(submitted.ok).toBe(true)
    if (!submitted.ok) return

    const approved = approveQueueItem(submitted.item, {
      reviewerName: 'Alice',
      confirmedContent: true,
      confirmedIrreversible: true,
      isHumanGesture: true,
    })
    expect(approved.ok).toBe(true)
    if (!approved.ok) return

    saveSocialQueue([approved.item], storage)
    const reloaded = loadSocialQueue(storage)
    expect(reloaded).toHaveLength(1)
    expect(reloaded[0].scheduledFor).toBe('2026-12-15T09:00:00.000Z')
    expect(reloaded[0].approval?.approvedBy).toBe('Alice')
    expect(canDispatchOrExport(reloaded[0]).allowed).toBe(true)

    const revoked = revokeApproval(reloaded[0], 'Alice')
    expect(revoked.ok).toBe(true)
    if (!revoked.ok) return
    expect(revoked.item.status).toBe('needs_approval')
    expect(revoked.item.approval).toBeNull()

    // Corrupt storage falls back cleanly.
    storage.setItem(SOCIAL_QUEUE_STORAGE_KEY, '{invalid-json')
    expect(loadSocialQueue(storage)).toEqual([])
  })

  it('blocks signing/export if the Nostr signing identity changed after approval', () => {
    const keypairA = generateKeypair()
    const keypairB = generateKeypair()

    const draft = createDraftQueueItem({
      title: 'Identity bound note',
      baseText: 'Signed by keypair A only #Nostr',
      selectedPlatforms: ['nostr'],
      platformSettings: defaultPlatformSettings(),
    })
    const submitted = submitForApproval(draft, 'Alice')
    expect(submitted.ok).toBe(true)
    if (!submitted.ok) return

    const approved = approveQueueItem(submitted.item, {
      reviewerName: 'Alice',
      confirmedContent: true,
      confirmedIrreversible: true,
      isHumanGesture: true,
      nostrPubkey: keypairA.publicKey,
    })
    expect(approved.ok).toBe(true)
    if (!approved.ok) return
    expect(approved.item.approval?.approvedNostrPubkey).toBe(keypairA.publicKey)

    expect(
      canDispatchOrExport(approved.item, { currentNostrPubkey: keypairA.publicKey }).allowed,
    ).toBe(true)
    expect(
      canDispatchOrExport(approved.item, { currentNostrPubkey: keypairB.publicKey }).allowed,
    ).toBe(false)

    // Even if caller omits currentNostrPubkey, the signed-event pubkey mismatch is caught.
    const blockedWithoutPrecheck = dispatchOrExportQueueItem(approved.item, {
      actor: 'Alice',
      isHumanGesture: true,
      signNostrNote: (content, hashtags, extraTags) =>
        buildPublicNoteEvent(keypairB, content, hashtags, extraTags),
    })
    expect(blockedWithoutPrecheck.ok).toBe(false)
  })

  it('rejects approval when persisted content changed after the review modal opened', () => {
    const storage = makeMemoryStorage()
    const draft = createDraftQueueItem({
      title: 'Pinned review',
      baseText: 'Original text reviewed in modal.',
      selectedPlatforms: ['bluesky'],
      platformSettings: defaultPlatformSettings(),
    })
    const submitted = submitForApproval(draft, 'Alice')
    expect(submitted.ok).toBe(true)
    if (!submitted.ok) return
    saveSocialQueue([submitted.item], storage)

    const reviewedHash = computePostSnapshotHash(submitted.item)

    // Another tab edits the item before the reviewer clicks Approve.
    const edited = updateQueueItem(
      submitted.item,
      { baseText: 'Changed by another tab while modal was open!' },
      'Bob',
    )
    expect(edited.ok).toBe(true)
    if (!edited.ok) return
    saveSocialQueue([edited.item], storage)

    const staleApprove = approveQueueItem(submitted.item, {
      reviewerName: 'Alice',
      confirmedContent: true,
      confirmedIrreversible: true,
      isHumanGesture: true,
      expectedSnapshotHash: reviewedHash,
      storage,
    })
    expect(staleApprove.ok).toBe(false)
  })

  it('surfaces storage write failures instead of reporting a successful revocation', () => {
    const base = makeMemoryStorage()
    const draft = createDraftQueueItem({
      title: 'Quota failure test',
      baseText: 'Testing persistence failure handling.',
      selectedPlatforms: ['bluesky'],
      platformSettings: defaultPlatformSettings(),
    })
    saveSocialQueue([draft], base)

    const failingStorage: Pick<Storage, 'getItem' | 'setItem'> = {
      getItem: key => base.getItem(key),
      setItem: () => {
        throw new Error('QuotaExceededError')
      },
    }

    const res = mutatePersistedSocialQueue(() => [], failingStorage)
    expect(res.ok).toBe(false)
    expect(res.items).toHaveLength(1)
  })

  it('blocks stale-tab signing when another tab revoked approval in shared storage', () => {
    const storage = makeMemoryStorage()
    const keypair = generateKeypair()

    const draft = createDraftQueueItem({
      title: 'Cross-tab revocation test',
      baseText: 'Testing cross-tab safety.',
      selectedPlatforms: ['nostr', 'bluesky'],
      platformSettings: defaultPlatformSettings(),
    })
    const submitted = submitForApproval(draft, 'Alice')
    expect(submitted.ok).toBe(true)
    if (!submitted.ok) return

    const approved = approveQueueItem(submitted.item, {
      reviewerName: 'Alice',
      confirmedContent: true,
      confirmedIrreversible: true,
      isHumanGesture: true,
      nostrPubkey: keypair.publicKey,
    })
    expect(approved.ok).toBe(true)
    if (!approved.ok) return

    // Both tabs start with the approved item persisted in shared storage.
    saveSocialQueue([approved.item], storage)
    const staleTabItem = { ...approved.item }

    // Tab B revokes approval and commits via mutatePersistedSocialQueue.
    const revoked = revokeApproval(approved.item, 'Bob', 'Revoked in Tab B')
    expect(revoked.ok).toBe(true)
    if (!revoked.ok) return
    mutatePersistedSocialQueue(
      latest => latest.map(e => (e.id === revoked.item.id ? revoked.item : e)),
      storage,
    )

    // Tab A tries to sign/export using its stale in-memory copy -> MUST be blocked!
    const staleExport = dispatchOrExportQueueItem(staleTabItem, {
      actor: 'Alice',
      isHumanGesture: true,
      currentNostrPubkey: keypair.publicKey,
      storage,
      signNostrNote: (content, hashtags, extraTags) =>
        buildPublicNoteEvent(keypair, content, hashtags, extraTags),
    })
    expect(staleExport.ok).toBe(false)

    // Storage still preserves Tab B's revocation (never overwritten).
    const persisted = loadSocialQueue(storage)
    expect(persisted[0].status).toBe('needs_approval')
    expect(persisted[0].approval).toBeNull()
  })
})
