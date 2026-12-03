import { useEffect, useState, type MouseEvent, type ReactElement } from 'react'
import { styled } from 'styled-components'
import { isPersonGesture } from '@purescience/platform-ui/release/gesture'
import { npubOf, shortPubkey } from '../lib/buzzProtocol'
import {
  buildExportBundleJson,
  buildExportBundleMarkdown,
  collectBlockingReasons,
  computePostSnapshotHash,
  QUEUE_STATUS_LABELS,
  type SocialQueueItem,
} from '../lib/socialQueue'
import { analyzeSelectedPlatforms, PLATFORM_SPECS } from '../lib/socialStudio'
import { primaryLook, quiet } from '../ui/look'
import { theme } from '../theme'

/*
 * The approval gate and export sheet share the Studio look: square edges, the platform sans
 * for chrome (PureSans) and the content face (PureSerif) for the words that will be published,
 * outlines with a small status square instead of edge stripes, and only --n-* / --p-* tokens so
 * Light, Dark and Sepia all render it. On a phone the dialog becomes a full-height sheet.
 */
const contentFont = `var(--platform-typography-font-family-content, ${theme.sans})`

const Backdrop = styled.div`
  position: fixed;
  inset: 0;
  z-index: 70;
  background: rgb(0 0 0 / 0.48);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  overscroll-behavior: contain;

  @media (max-width: 480px) {
    padding: 0;
    align-items: stretch;
  }
`

const Dialog = styled.div`
  width: min(740px, 100%);
  max-height: min(88vh, 860px);
  min-width: 0;
  display: flex;
  flex-direction: column;
  background: var(--n-sheet);
  color: var(--n-ink);
  border: 1px solid var(--n-line);
  border-radius: 0;
  box-shadow: ${theme.shadowMenu};
  font-family: ${theme.sans};
  font-size: 13px;
  font-weight: 500;
  overflow: hidden;

  &:focus {
    outline: none;
  }

  @media (max-width: 480px) {
    width: 100%;
    max-height: none;
    height: 100%;
    height: 100dvh;
    border: 0;
    box-shadow: none;
  }
`

const DialogHead = styled.div`
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 56px;
  box-sizing: border-box;
  padding: 10px 12px 10px 16px;
  background: var(--n-panel);
  border-bottom: 1px solid var(--n-line);
`

const DialogTitleWrap = styled.div`
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
`

const DialogKicker = styled.span`
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--p-needs-you-text);
  overflow-wrap: anywhere;
`

const DialogTitle = styled.h3`
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  line-height: 1.3;
  color: var(--n-ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
`

const DialogBody = styled.div`
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 14px;

  @media (max-width: 480px) {
    padding: 12px;
    gap: 12px;
  }
`

const DialogFoot = styled.div`
  flex: none;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding: 10px 16px;
  background: var(--n-panel);
  border-top: 1px solid var(--n-line);

  @media (max-width: 480px) {
    padding: 10px 12px calc(10px + env(safe-area-inset-bottom, 0px));

    > button {
      flex: 1 1 0;
    }
  }
`

const ActionBtn = styled.button<{ $primary?: boolean }>`
  ${quiet}
  font-family: inherit;
  max-width: 100%;
  ${({ $primary }) => ($primary ? primaryLook : '')}
`

const SummaryGrid = styled.div`
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 8px;

  @media (max-width: 380px) {
    grid-template-columns: minmax(0, 1fr);
  }
`

const SummaryCell = styled.div`
  padding: 8px 10px;
  border: 1px solid var(--n-fence);
  background: var(--n-panel);
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
`

const CellLabel = styled.span`
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--n-faint);
`

const CellValue = styled.span`
  font-size: 13px;
  font-weight: 600;
  color: var(--n-ink);
  overflow-wrap: anywhere;
`

const BlockerBanner = styled.div`
  padding: 10px 12px;
  border: 1px solid var(--p-failed-text);
  background: var(--p-failed-paper);
  color: var(--p-failed-on-paper);
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 13px;
  line-height: 1.45;

  > strong {
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--p-failed-text);

    &::before {
      content: '';
      flex: none;
      width: 8px;
      height: 8px;
      background: currentColor;
    }
  }

  ul {
    margin: 0;
    padding-left: 34px;
  }
`

const HonestBanner = styled.div`
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 9px 12px;
  border: 1px solid var(--p-working-line);
  background: var(--n-panel);
  color: var(--n-soft);
  font-size: 12px;
  font-weight: 400;
  line-height: 1.5;
  overflow-wrap: anywhere;

  &::before {
    content: '';
    flex: none;
    width: 8px;
    height: 8px;
    background: var(--p-working-text);
    transform: translateY(1px);
  }

  strong {
    color: var(--n-ink);
  }

  code {
    font-family: ${theme.mono};
    font-size: 11px;
  }
`

const PlatformReviewCard = styled.div`
  min-width: 0;
  border: 1px solid var(--n-line);
  background: var(--n-sheet);
`

const PlatformReviewHead = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 8px;
  min-height: 40px;
  box-sizing: border-box;
  padding: 6px 10px 6px 12px;
  background: var(--n-panel);
  border-bottom: 1px solid var(--n-fence);
  font-size: 13px;
  font-weight: 700;

  > span:first-child {
    min-width: 0;
    overflow-wrap: anywhere;
  }
`

const MetricTag = styled.span<{ $tone: 'ok' | 'warn' | 'err' }>`
  flex: none;
  display: inline-flex;
  align-items: center;
  box-sizing: border-box;
  height: 20px;
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  padding: 0 6px;
  border: 1px solid
    ${({ $tone }) =>
      $tone === 'err'
        ? 'var(--p-failed-line)'
        : $tone === 'warn'
          ? 'var(--p-needs-you-line)'
          : 'var(--p-done-line)'};
  background: ${({ $tone }) =>
    $tone === 'err'
      ? 'var(--p-failed-paper)'
      : $tone === 'warn'
        ? 'var(--p-needs-you-paper)'
        : 'var(--p-done-paper)'};
  color: ${({ $tone }) =>
    $tone === 'err'
      ? 'var(--p-failed-text)'
      : $tone === 'warn'
        ? 'var(--p-needs-you-text)'
        : 'var(--p-done-text)'};
`

const ThreadPreviewList = styled.div`
  display: flex;
  flex-direction: column;
`

const ThreadPreviewItem = styled.div`
  padding: 10px 12px;
  border-top: 1px solid var(--n-fence);
  font-family: ${contentFont};
  font-size: 14px;
  font-weight: 400;
  line-height: 1.55;
  white-space: pre-wrap;
  overflow-wrap: anywhere;

  &:first-child {
    border-top: 0;
  }
`

const ThreadPartLabel = styled.span`
  display: block;
  margin-bottom: 4px;
  font-family: ${theme.sans};
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--n-faint);
  white-space: normal;
`

const MetaLine = styled.div`
  padding: 6px 12px;
  border-top: 1px solid var(--n-fence);
  background: var(--n-panel);
  font-size: 12px;
  font-weight: 400;
  line-height: 1.45;
  color: var(--n-soft);
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
  min-width: 0;
  overflow-wrap: anywhere;
`

const CheckList = styled.fieldset`
  margin: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 12px;
  border: 1px solid var(--p-needs-you-line);
  background: var(--p-needs-you-paper);
  color: var(--p-needs-you-on-paper);
`

const CheckLabel = styled.label`
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 4px 0;
  font-size: 13px;
  font-weight: 500;
  line-height: 1.45;
  cursor: pointer;

  input {
    margin: 2px 0 0;
    width: 16px;
    height: 16px;
    flex: none;
  }

  @media (pointer: coarse), (max-width: 768px) {
    min-height: 44px;
    align-items: center;
  }
`

const CodeBlock = styled.pre`
  margin: 0;
  padding: 10px 12px;
  border: 1px solid var(--n-fence);
  background: var(--n-panel);
  color: var(--n-ink);
  font-family: ${theme.mono};
  font-size: 11.5px;
  line-height: 1.45;
  overflow-x: auto;
  overscroll-behavior: contain;
  max-height: 280px;
  max-width: 100%;
  white-space: pre-wrap;
  word-break: break-word;
`

const ExportTabBar = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
`

/* The three bundle formats: one square segmented switch, the chosen one in the shared selection look. */
const FormatSwitch = styled.div`
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  border: 1px solid var(--n-line);
  background: var(--n-sheet);

  @media (max-width: 480px) {
    grid-template-columns: minmax(0, 1fr);
  }
`

const FormatOption = styled.button<{ $active: boolean }>`
  box-sizing: border-box;
  min-width: 0;
  min-height: 32px;
  padding: 4px 10px;
  border: 0;
  border-radius: 0;
  background: ${({ $active }) => ($active ? 'var(--p-chosen)' : 'transparent')};
  box-shadow: ${({ $active }) => ($active ? 'var(--p-chosen-edge)' : 'none')};
  color: ${({ $active }) => ($active ? 'var(--n-ink)' : 'var(--n-soft)')};
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;

  &:hover {
    color: var(--n-ink);
    background: ${({ $active }) => ($active ? 'var(--p-chosen)' : 'var(--n-hover)')};
  }

  &:focus-visible {
    outline: 2px solid var(--p-text);
    outline-offset: -2px;
  }
`

const SignedHead = styled.div`
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
`

/** Moves focus into a dialog when it opens and hands it back to where it came from on close. */
function useDialogFocus(): (node: HTMLDivElement | null) => void {
  const [node, setNode] = useState<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!node) return
    const previous = document.activeElement as HTMLElement | null
    node.focus({ preventScroll: true })
    return () => {
      previous?.focus?.({ preventScroll: true })
    }
  }, [node])
  return setNode
}

export interface ApprovalModalProps {
  item: SocialQueueItem
  reviewerName: string
  publicKey: string
  onClose: () => void
  onEditItem: (item: SocialQueueItem) => void
  onConfirmApprove: (
    item: SocialQueueItem,
    opts: {
      confirmedContent: boolean
      confirmedIrreversible: boolean
      isHumanGesture: boolean
      expectedSnapshotHash: string
      expectedNostrPubkey: string
    },
  ) => string | null
}

export function SocialApprovalModal({
  item,
  reviewerName,
  publicKey,
  onClose,
  onEditItem,
  onConfirmApprove,
}: ApprovalModalProps): ReactElement {
  const [confirmedContent, setConfirmedContent] = useState(false)
  const [confirmedIrreversible, setConfirmedIrreversible] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const dialogRef = useDialogFocus()

  const reviewedSnapshotHash = computePostSnapshotHash(item)
  const reviewPin = `${item.id}:${reviewedSnapshotHash}:${publicKey}`

  // Reset confirmations immediately if content, targets, schedule, or Nostr identity
  // changes while the approval dialog is open (e.g. from another tab or key import).
  useEffect(() => {
    setConfirmedContent(false)
    setConfirmedIrreversible(false)
    setError(null)
  }, [reviewPin])

  const analyses = analyzeSelectedPlatforms(
    item.selectedPlatforms,
    item.baseText,
    item.platformSettings,
  )
  const blockingReasons = collectBlockingReasons(analyses)
  const totalPosts = analyses.reduce((sum, a) => sum + a.threadParts.length, 0)
  const allUrls = [...new Set(analyses.flatMap(a => a.urls))]
  const allTags = [...new Set(analyses.flatMap(a => a.hashtags))]

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const handleApproveClick = (event: MouseEvent<HTMLButtonElement>): void => {
    const err = onConfirmApprove(item, {
      confirmedContent,
      confirmedIrreversible,
      isHumanGesture: isPersonGesture(event),
      expectedSnapshotHash: reviewedSnapshotHash,
      expectedNostrPubkey: publicKey,
    })
    if (err) {
      setError(err)
      return
    }
    onClose()
  }

  return (
    <Backdrop onClick={onClose}>
      <Dialog
        role="dialog"
        aria-modal="true"
        aria-labelledby="social-approval-title"
        ref={dialogRef}
        tabIndex={-1}
        onClick={event => event.stopPropagation()}
      >
        <DialogHead>
          <DialogTitleWrap>
            <DialogKicker>Human Approval Gate · Required Before Publish</DialogKicker>
            <DialogTitle id="social-approval-title">
              Review &amp; Approve: {item.title}
            </DialogTitle>
          </DialogTitleWrap>
          <ActionBtn type="button" onClick={onClose} aria-label="Close approval modal">
            Close
          </ActionBtn>
        </DialogHead>

        <DialogBody>
          <SummaryGrid>
            <SummaryCell>
              <CellLabel>Target Networks</CellLabel>
              <CellValue>
                {analyses.map(a => a.spec.label).join(', ') || 'None'}
              </CellValue>
            </SummaryCell>
            <SummaryCell>
              <CellLabel>Total Posts / Threads</CellLabel>
              <CellValue>
                {totalPosts} post{totalPosts === 1 ? '' : 's'} across {analyses.length}{' '}
                network{analyses.length === 1 ? '' : 's'}
              </CellValue>
            </SummaryCell>
            <SummaryCell>
              <CellLabel>Schedule</CellLabel>
              <CellValue>
                {item.scheduledFor
                  ? new Date(item.scheduledFor).toLocaleString()
                  : 'Manual export after approval'}
              </CellValue>
            </SummaryCell>
            <SummaryCell>
              <CellLabel>Reviewer &amp; Nostr Key</CellLabel>
              <CellValue>
                {reviewerName || 'You'}
                {publicKey ? ` · ${shortPubkey(publicKey)}` : ''}
              </CellValue>
            </SummaryCell>
          </SummaryGrid>

          {blockingReasons.length > 0 && (
            <BlockerBanner role="alert">
              <strong>Blocking preflight issues must be resolved before approval:</strong>
              <ul>
                {blockingReasons.map(reason => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
              <div>
                <ActionBtn
                  type="button"
                  onClick={() => {
                    onClose()
                    onEditItem(item)
                  }}
                >
                  Open in Composer to Fix
                </ActionBtn>
              </div>
            </BlockerBanner>
          )}

          {error && (
            <BlockerBanner role="alert">
              <strong>Approval blocked:</strong> {error}
            </BlockerBanner>
          )}

          <HonestBanner>
            <strong>Honest Local-First Delivery:</strong> Approving unlocks local Nostr{' '}
            <code>kind:1</code> cryptographic signing{' '}
            {publicKey ? `(${npubOf(publicKey).slice(0, 18)}…)` : '(key loading)'} and
            copy-ready / JSON / Markdown export bundles for Bluesky, Mastodon, and LinkedIn.
            PureBuzz never silently transmits to remote social APIs without configured
            credentials.
          </HonestBanner>

          {analyses.map(analysis => (
            <PlatformReviewCard key={analysis.platform}>
              <PlatformReviewHead>
                <span>
                  {analysis.spec.label}
                  {analysis.isCustomized ? ' · custom copy' : ''}
                  {analysis.threadParts.length > 1
                    ? ` · ${analysis.threadParts.length}-post thread`
                    : ''}
                </span>
                <MetricTag
                  $tone={
                    analysis.blocking
                      ? 'err'
                      : analysis.status === 'warning'
                        ? 'warn'
                        : 'ok'
                  }
                >
                  {analysis.count} / {analysis.limit} {analysis.unit}
                </MetricTag>
              </PlatformReviewHead>

              {analysis.mastodonMeta && (
                <MetaLine>
                  <span>Visibility: {analysis.mastodonMeta.visibility}</span>
                  <span>
                    Content Warning:{' '}
                    {analysis.mastodonMeta.cw ? analysis.mastodonMeta.cw : 'None'}
                  </span>
                </MetaLine>
              )}

              <ThreadPreviewList>
                {analysis.threadParts.map((part, idx) => (
                  <ThreadPreviewItem key={`${analysis.platform}-${idx}`}>
                    {analysis.threadParts.length > 1 && (
                      <ThreadPartLabel>
                        Post {idx + 1} of {analysis.threadParts.length}
                      </ThreadPartLabel>
                    )}
                    {part}
                  </ThreadPreviewItem>
                ))}
              </ThreadPreviewList>
            </PlatformReviewCard>
          ))}

          {(allUrls.length > 0 || allTags.length > 0 || item.mediaNotes.length > 0) && (
            <PlatformReviewCard>
              <PlatformReviewHead>
                <span>Links, Hashtags &amp; Media Preflight</span>
                <span>
                  {allUrls.length} link{allUrls.length === 1 ? '' : 's'} · {allTags.length}{' '}
                  hashtag{allTags.length === 1 ? '' : 's'} · {item.mediaNotes.length} media
                </span>
              </PlatformReviewHead>
              <MetaLine>
                {allTags.length > 0 && (
                  <span>Hashtags: {allTags.map(t => `#${t}`).join(' ')}</span>
                )}
                {allUrls.length > 0 && <span>Links: {allUrls.join(', ')}</span>}
                {item.mediaNotes.length > 0 && (
                  <span>
                    Media:{' '}
                    {item.mediaNotes
                      .map(m => `${m.label} (alt: ${m.altText || 'missing alt text'})`)
                      .join('; ')}
                  </span>
                )}
              </MetaLine>
            </PlatformReviewCard>
          )}

          <CheckList>
            <CheckLabel>
              <input
                type="checkbox"
                checked={confirmedContent}
                onChange={event => {
                  setConfirmedContent(event.target.checked)
                  setError(null)
                }}
                data-approval-check="content"
              />
              <span>
                I have reviewed the exact copy, thread splits, Mastodon CW/visibility,
                links, and target networks listed above.
              </span>
            </CheckLabel>
            <CheckLabel>
              <input
                type="checkbox"
                checked={confirmedIrreversible}
                onChange={event => {
                  setConfirmedIrreversible(event.target.checked)
                  setError(null)
                }}
                data-approval-check="irreversible"
              />
              <span>
                I understand outward publishing cannot be recalled once broadcast externally,
                and I explicitly approve this post for export/dispatch.
              </span>
            </CheckLabel>
          </CheckList>
        </DialogBody>

        <DialogFoot>
          <ActionBtn type="button" onClick={onClose}>
            Cancel
          </ActionBtn>
          <ActionBtn
            type="button"
            $primary
            disabled={
              blockingReasons.length > 0 || !confirmedContent || !confirmedIrreversible
            }
            onClick={handleApproveClick}
            data-approval-action="confirm"
            data-release="approveSocialPost"
          >
            Approve &amp; Queue Post
          </ActionBtn>
        </DialogFoot>
      </Dialog>
    </Backdrop>
  )
}

export interface ExportBundleModalProps {
  item: SocialQueueItem
  onClose: () => void
}

export function ExportBundleModal({
  item,
  onClose,
}: ExportBundleModalProps): ReactElement {
  const [format, setFormat] = useState<'copy' | 'json' | 'markdown'>('copy')
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const dialogRef = useDialogFocus()

  const jsonBundle = buildExportBundleJson(item)
  const mdBundle = buildExportBundleMarkdown(item)

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const copyText = (id: string, text: string): void => {
    void navigator.clipboard?.writeText(text)
    setCopiedId(id)
    window.setTimeout(() => {
      setCopiedId(curr => (curr === id ? null : curr))
    }, 1500)
  }

  const downloadFile = (filename: string, content: string, mime: string): void => {
    const blob = new Blob([content], { type: mime })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = filename
    document.body.appendChild(link)
    link.click()
    link.remove()
    URL.revokeObjectURL(url)
  }

  return (
    <Backdrop onClick={onClose}>
      <Dialog
        role="dialog"
        aria-modal="true"
        aria-labelledby="social-export-title"
        ref={dialogRef}
        tabIndex={-1}
        onClick={event => event.stopPropagation()}
      >
        <DialogHead>
          <DialogTitleWrap>
            <DialogKicker>
              {QUEUE_STATUS_LABELS[item.status]} · Export &amp; Signing Bundle
            </DialogKicker>
            <DialogTitle id="social-export-title">{item.title}</DialogTitle>
          </DialogTitleWrap>
          <ActionBtn type="button" onClick={onClose}>
            Close
          </ActionBtn>
        </DialogHead>

        <DialogBody>
          <FormatSwitch role="group" aria-label="Bundle format">
            <FormatOption
              type="button"
              aria-pressed={format === 'copy'}
              $active={format === 'copy'}
              onClick={() => setFormat('copy')}
            >
              Copy-Ready &amp; Nostr Signed
            </FormatOption>
            <FormatOption
              type="button"
              aria-pressed={format === 'json'}
              $active={format === 'json'}
              onClick={() => setFormat('json')}
            >
              JSON Bundle
            </FormatOption>
            <FormatOption
              type="button"
              aria-pressed={format === 'markdown'}
              $active={format === 'markdown'}
              onClick={() => setFormat('markdown')}
            >
              Markdown Bundle
            </FormatOption>
          </FormatSwitch>

          {format === 'copy' && (
            <>
              {(item.exportResult?.deliveries ?? []).map(delivery => (
                <PlatformReviewCard key={delivery.platform}>
                  <PlatformReviewHead>
                    <span>
                      {PLATFORM_SPECS[delivery.platform]?.label ??
                        delivery.platform.toUpperCase()}{' '}
                      ·{' '}
                      {delivery.deliveryStatus === 'signed_local_nostr'
                        ? 'Signed Locally (NIP-01 kind:1)'
                        : 'Local Export Only'}
                    </span>
                    <ActionBtn
                      type="button"
                      onClick={() =>
                        copyText(
                          `copy-${delivery.platform}`,
                          delivery.posts.join('\n\n---\n\n'),
                        )
                      }
                    >
                      {copiedId === `copy-${delivery.platform}` ? 'Copied' : 'Copy Text'}
                    </ActionBtn>
                  </PlatformReviewHead>
                  <MetaLine>{delivery.honestNotice}</MetaLine>
                  <ThreadPreviewList>
                    {delivery.posts.map((post, idx) => (
                      <ThreadPreviewItem key={`${delivery.platform}-p-${idx}`}>
                        {post}
                      </ThreadPreviewItem>
                    ))}
                  </ThreadPreviewList>
                  {delivery.signedEvents && delivery.signedEvents.length > 0 && (
                    <MetaLine style={{ flexDirection: 'column', alignItems: 'stretch' }}>
                      <SignedHead>
                        <strong>
                          Signed Nostr Event JSON ({delivery.signedEvents.length})
                        </strong>
                        <ActionBtn
                          type="button"
                          onClick={() =>
                            copyText(
                              `nostr-json-${delivery.platform}`,
                              JSON.stringify(delivery.signedEvents, null, 2),
                            )
                          }
                        >
                          {copiedId === `nostr-json-${delivery.platform}`
                            ? 'Copied JSON'
                            : 'Copy Signed JSON'}
                        </ActionBtn>
                      </SignedHead>
                      <CodeBlock>
                        {JSON.stringify(delivery.signedEvents, null, 2)}
                      </CodeBlock>
                    </MetaLine>
                  )}
                </PlatformReviewCard>
              ))}
            </>
          )}

          {format === 'json' && (
            <>
              <ExportTabBar>
                <ActionBtn
                  type="button"
                  onClick={() => copyText('bundle-json', jsonBundle)}
                >
                  {copiedId === 'bundle-json' ? 'Copied JSON' : 'Copy JSON'}
                </ActionBtn>
                <ActionBtn
                  type="button"
                  onClick={() =>
                    downloadFile(
                      `purebuzz-social-${item.id.slice(0, 8)}.json`,
                      jsonBundle,
                      'application/json',
                    )
                  }
                >
                  Download .json
                </ActionBtn>
              </ExportTabBar>
              <CodeBlock>{jsonBundle}</CodeBlock>
            </>
          )}

          {format === 'markdown' && (
            <>
              <ExportTabBar>
                <ActionBtn
                  type="button"
                  onClick={() => copyText('bundle-md', mdBundle)}
                >
                  {copiedId === 'bundle-md' ? 'Copied Markdown' : 'Copy Markdown'}
                </ActionBtn>
                <ActionBtn
                  type="button"
                  onClick={() =>
                    downloadFile(
                      `purebuzz-social-${item.id.slice(0, 8)}.md`,
                      mdBundle,
                      'text/markdown',
                    )
                  }
                >
                  Download .md
                </ActionBtn>
              </ExportTabBar>
              <CodeBlock>{mdBundle}</CodeBlock>
            </>
          )}
        </DialogBody>

        <DialogFoot>
          <ActionBtn type="button" $primary onClick={onClose}>
            Done
          </ActionBtn>
        </DialogFoot>
      </Dialog>
    </Backdrop>
  )
}
