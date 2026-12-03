import {
  useEffect,
  useMemo,
  useState,
  type MouseEvent,
  type ReactElement,
} from 'react'
import { styled } from 'styled-components'
import { isPersonGesture } from '@purescience/platform-ui/release/gesture'
import { npubOf, shortPubkey, type SignedEvent } from '../lib/buzzProtocol'
import {
  approveQueueItem,
  canDispatchOrExport,
  createDraftQueueItem,
  dispatchOrExportQueueItem,
  loadSocialQueue,
  QUEUE_STATUS_LABELS,
  revokeApproval,
  submitForApproval,
  updateQueueItem,
  type MediaAttachmentNote,
  type PersistedQueueMutationResult,
  type QueueStatus,
  type SocialQueueItem,
} from '../lib/socialQueue'
import {
  analyzeSelectedPlatforms,
  countGraphemes,
  countMastodonChars,
  defaultPlatformSettings,
  insertLinkedInHookBreak,
  PLATFORM_SPECS,
  SOCIAL_PLATFORMS,
  trimToLimit,
  type MastodonVisibility,
  type PlatformAnalysis,
  type PlatformDraftSettings,
  type PlatformFixAction,
  type SocialPlatform,
} from '../lib/socialStudio'
import { primaryLook, quiet } from '../ui/look'
import { theme } from '../theme'
import {
  ExportBundleModal,
  SocialApprovalModal,
} from './SocialApprovalModal'

/*
 * Social Studio look — the same enterprise desk as Team Chat:
 * - UI chrome in the platform sans (PureSans / Geist via --platform-typography-font-family);
 *   the words that will be published in the content face (PureSerif / Source Sans 3 via
 *   --platform-typography-font-family-content), so the copy reads as content, not chrome.
 * - Scale: 16/700 title, 13/500 body, 12/400 meta, 11/700 uppercase section heads.
 * - Square (0px) highlights and status marks; outlines plus a small status square instead
 *   of edge stripes; surfaces from --n-* only, so Light, Dark and Sepia all stay in tune.
 * - Every row that can gain or lose a control reserves its height, so nothing jumps.
 */
const contentFont = `var(--platform-typography-font-family-content, ${theme.sans})`

type Tone = 'ok' | 'warn' | 'err' | 'info' | 'idle'

const toneLine = (tone: Tone): string =>
  tone === 'err'
    ? 'var(--p-failed-line)'
    : tone === 'warn'
      ? 'var(--p-needs-you-line)'
      : tone === 'ok'
        ? 'var(--p-done-line)'
        : tone === 'info'
          ? 'var(--p-working-line)'
          : 'var(--n-line)'

const tonePaper = (tone: Tone): string =>
  tone === 'err'
    ? 'var(--p-failed-paper)'
    : tone === 'warn'
      ? 'var(--p-needs-you-paper)'
      : tone === 'ok'
        ? 'var(--p-done-paper)'
        : tone === 'info'
          ? 'var(--p-working-paper)'
          : 'var(--n-panel)'

const toneText = (tone: Tone): string =>
  tone === 'err'
    ? 'var(--p-failed-text)'
    : tone === 'warn'
      ? 'var(--p-needs-you-text)'
      : tone === 'ok'
        ? 'var(--p-done-text)'
        : tone === 'info'
          ? 'var(--p-working-text)'
          : 'var(--n-soft)'

const StudioRoot = styled.div`
  flex: 1;
  min-height: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  background: var(--n-ground);
  color: var(--n-ink);
  font-family: ${theme.sans};
  font-size: 13px;
  font-weight: 500;
  overflow-y: auto;
  overflow-x: clip;
  scrollbar-gutter: stable;
  overscroll-behavior: contain;
  color-scheme: light;

  :root[data-platform-theme='dark'] & {
    color-scheme: dark;
  }

  &[hidden] {
    display: none;
  }

  ::selection {
    background: var(--n-text-selection);
  }
`

const StudioTopBar = styled.header`
  flex: 0 0 auto;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 16px;
  min-height: 56px;
  box-sizing: border-box;
  padding: 10px 18px;
  background: var(--n-sheet);
  border-bottom: 1px solid var(--n-line);

  @media (max-width: 768px) {
    padding: 10px 12px;
  }
`

const StudioHeading = styled.div`
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1 1 280px;
`

const StudioTitle = styled.h1`
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  line-height: 1.25;
  letter-spacing: -0.01em;
  color: var(--n-ink);
`

const StudioSubtitle = styled.p`
  margin: 0;
  font-size: 12px;
  font-weight: 400;
  line-height: 1.4;
  color: var(--n-soft);
  overflow-wrap: anywhere;
`

const StudioTopActions = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;

  @media (max-width: 480px) {
    width: 100%;
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
`

const StudioBtn = styled.button<{ $primary?: boolean; $danger?: boolean }>`
  ${quiet}
  font-family: inherit;
  max-width: 100%;
  ${({ $primary }) => ($primary ? primaryLook : '')}
  ${({ $danger }) =>
    $danger
      ? `
    border-color: var(--p-failed-line);
    border-bottom-color: var(--p-failed-line);
    color: var(--p-failed-text);
    &:hover:not(:disabled) {
      border-color: var(--p-failed-text);
      background: var(--p-failed-paper);
    }
  `
      : ''}
`

const StudioGrid = styled.div`
  flex: 1 0 auto;
  min-width: 0;
  display: grid;
  grid-template-columns: minmax(0, 1.08fr) minmax(0, 1fr);
  gap: 14px;
  padding: 14px 18px 24px;
  align-items: start;

  @media (max-width: 1040px) {
    grid-template-columns: minmax(0, 1fr);
  }

  @media (max-width: 768px) {
    padding: 10px 12px 20px;
    gap: 12px;
  }

  @media (max-width: 480px) {
    padding: 8px 0 16px;
    gap: 8px;
  }
`

const Column = styled.div`
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 14px;

  @media (max-width: 768px) {
    gap: 12px;
  }

  @media (max-width: 480px) {
    gap: 8px;
  }
`

const Panel = styled.section`
  min-width: 0;
  background: var(--n-sheet);
  border: 1px solid var(--n-line);
  border-radius: 0;
  display: flex;
  flex-direction: column;

  /* Edge to edge on a phone: the sheet is the screen, only the hairlines stay. */
  @media (max-width: 480px) {
    border-left: 0;
    border-right: 0;
  }
`

const PanelHead = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 8px;
  min-height: 38px;
  box-sizing: border-box;
  padding: 7px 14px;
  background: var(--n-panel);
  border-bottom: 1px solid var(--n-line);

  @media (max-width: 768px) {
    padding: 7px 12px;
  }
`

const PanelKicker = styled.h2`
  margin: 0;
  min-width: 0;
  font-size: 11px;
  font-weight: 700;
  line-height: 1.3;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--n-soft);
`

const PanelBody = styled.div`
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;

  @media (max-width: 768px) {
    padding: 12px;
  }
`

const NetworkStrip = styled.div`
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 6px;

  @media (max-width: 560px) {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
`

const NetworkToggle = styled.button<{ $selected: boolean }>`
  display: flex;
  flex-direction: column;
  align-items: stretch;
  justify-content: center;
  gap: 4px;
  box-sizing: border-box;
  min-width: 0;
  min-height: 52px;
  padding: 8px 10px;
  border: 1px solid ${({ $selected }) => ($selected ? 'transparent' : 'var(--n-line)')};
  border-radius: 0;
  background: ${({ $selected }) => ($selected ? 'var(--p-chosen)' : 'var(--n-sheet)')};
  box-shadow: ${({ $selected }) => ($selected ? 'var(--p-chosen-edge)' : 'none')};
  color: var(--n-ink);
  font-family: inherit;
  cursor: pointer;
  text-align: left;

  &:hover {
    background: ${({ $selected }) => ($selected ? 'var(--p-chosen)' : 'var(--n-hover)')};
  }

  &:focus-visible {
    outline: 2px solid var(--p-text);
    outline-offset: 1px;
  }
`

const NetworkToggleName = styled.span`
  font-size: 13px;
  font-weight: 600;
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  min-height: 18px;
  justify-content: space-between;

  > span:first-child {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
`

const NetworkToggleMeta = styled.span`
  font-size: 12px;
  font-weight: 400;
  font-variant-numeric: tabular-nums;
  color: var(--n-soft);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 100%;
`

const StatusPill = styled.span<{ $tone: Tone }>`
  flex: none;
  display: inline-flex;
  align-items: center;
  box-sizing: border-box;
  height: 18px;
  max-width: 100%;
  padding: 0 6px;
  font-size: 11px;
  font-weight: 600;
  line-height: 1;
  font-variant-numeric: tabular-nums;
  border-radius: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  border: 1px solid ${({ $tone }) => toneLine($tone)};
  background: ${({ $tone }) => ($tone === 'idle' ? 'var(--n-sheet)' : tonePaper($tone))};
  color: ${({ $tone }) => toneText($tone)};
`

const FieldRow = styled.div`
  display: grid;
  grid-template-columns: minmax(0, 1.3fr) minmax(0, 1fr);
  gap: 10px;

  @media (max-width: 600px) {
    grid-template-columns: minmax(0, 1fr);
  }
`

const FieldGroup = styled.div`
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
`

/* Reserves a button's height, so the Re-sync button appearing never moves the editor. */
const FieldLabel = styled.label`
  font-size: 12px;
  font-weight: 600;
  line-height: 1.3;
  color: var(--n-soft);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 8px;
  min-height: 28px;
  min-width: 0;
`

const fieldBase = `
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
  border: 1px solid var(--n-line);
  border-radius: 0;
  background: var(--n-sheet);
  color: var(--n-ink);
  font-family: inherit;
  font-size: 13px;
  font-weight: 500;

  &::placeholder {
    color: var(--n-faint);
    font-weight: 400;
  }

  &:hover:not(:focus) {
    border-color: var(--n-strong);
  }

  &:focus {
    outline: 2px solid var(--p-text);
    outline-offset: -1px;
    border-color: transparent;
  }
`

const FieldInput = styled.input`
  ${fieldBase}
  height: 32px;
  padding: 0 10px;
`

/* A custom segmented choice instead of a native <select>: every option visible, square selection. */
const SegmentGroup = styled.div`
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  border: 1px solid var(--n-line);
  background: var(--n-sheet);

  @media (max-width: 1240px) {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
`

const SegmentOption = styled.button<{ $active: boolean }>`
  box-sizing: border-box;
  min-width: 0;
  min-height: 32px;
  padding: 4px 8px;
  border: 0;
  border-radius: 0;
  background: ${({ $active }) => ($active ? 'var(--p-chosen)' : 'transparent')};
  box-shadow: ${({ $active }) => ($active ? 'var(--p-chosen-edge)' : 'none')};
  color: ${({ $active }) => ($active ? 'var(--n-ink)' : 'var(--n-soft)')};
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  line-height: 1.2;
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

const SegmentHint = styled.span`
  font-size: 12px;
  font-weight: 400;
  color: var(--n-faint);
`

const tabStrip = `
  display: flex;
  flex-wrap: nowrap;
  min-width: 0;
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: none;
  border: 1px solid var(--n-line);
  border-bottom: 0;
  background: var(--n-panel);

  &::-webkit-scrollbar {
    display: none;
  }
`

const tabButton = (active: boolean): string => `
  flex: 0 0 auto;
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 34px;
  padding: 0 12px;
  border: 0;
  border-radius: 0;
  background: ${active ? 'var(--n-sheet)' : 'transparent'};
  box-shadow: ${active ? 'inset 0 -2px 0 var(--p-text)' : 'none'};
  color: ${active ? 'var(--n-ink)' : 'var(--n-soft)'};
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;

  &:hover {
    color: var(--n-ink);
    background: ${active ? 'var(--n-sheet)' : 'var(--n-hover)'};
  }

  &:focus-visible {
    outline: 2px solid var(--p-text);
    outline-offset: -2px;
  }
`

const OverrideTabStrip = styled.div`
  ${tabStrip}
`

const OverrideTab = styled.button<{ $active: boolean }>`
  ${({ $active }) => tabButton($active)}
`

const VisuallyHidden = styled.span`
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  border: 0;
`

const CustomMark = styled.span`
  display: inline-block;
  width: 6px;
  height: 6px;
  background: var(--p-working-mark);
`

const DraftTextarea = styled.textarea`
  ${fieldBase}
  display: block;
  min-height: 168px;
  padding: 12px 14px;
  font-family: ${contentFont};
  font-size: 15px;
  font-weight: 400;
  line-height: 1.55;
  resize: vertical;
`

const MastodonOptionsBox = styled.div`
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 12px;
  padding: 12px;
  border: 1px solid var(--n-fence);
  background: var(--n-panel);

  @media (max-width: 760px) {
    grid-template-columns: minmax(0, 1fr);
  }
`

const MediaAddRow = styled.div`
  display: flex;
  gap: 6px;
  min-width: 0;

  > input {
    flex: 1 1 auto;
  }

  > button {
    flex: none;
  }
`

const MediaRow = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 6px 6px 10px;
  border: 1px solid var(--n-fence);
  background: var(--n-panel);
  font-size: 12px;
  font-weight: 400;

  > span {
    min-width: 0;
    flex: 1 1 200px;
    overflow-wrap: anywhere;
  }
`

const MissingAlt = styled.span`
  color: var(--p-needs-you-text);
  font-weight: 600;
`

const ComposerFooter = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 10px;
  padding: 10px 14px;
  background: var(--n-panel);
  border-top: 1px solid var(--n-line);

  @media (max-width: 768px) {
    padding: 10px 12px;
  }
`

const FooterActions = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;

  @media (max-width: 560px) {
    width: 100%;
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));

    > :last-child {
      grid-column: 1 / -1;
    }
  }
`

/* Floats over the bottom of the studio, so a message arriving never pushes the work down. */
const FeedbackDock = styled.div`
  position: fixed;
  left: 50%;
  bottom: 16px;
  z-index: 60;
  width: min(640px, calc(100% - 24px));
  transform: translateX(-50%);
  pointer-events: none;

  > * {
    pointer-events: auto;
  }

  @media (max-width: 480px) {
    bottom: 8px;
    width: calc(100% - 16px);
  }
`

const statusSquare = (tone: Tone): string => `
  &::before {
    content: '';
    flex: none;
    width: 8px;
    height: 8px;
    background: ${toneText(tone)};
  }
`

const FeedbackBanner = styled.div<{ $tone: 'info' | 'err' | 'ok' }>`
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 6px 6px 12px;
  border: 1px solid ${({ $tone }) => toneText($tone)};
  background: var(--n-sheet);
  box-shadow: ${theme.shadowPopover};
  color: var(--n-ink);
  font-size: 13px;
  font-weight: 500;
  line-height: 1.4;
  ${({ $tone }) => statusSquare($tone)}

  > span {
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
  }
`

const PreviewStack = styled.div`
  display: flex;
  flex-direction: column;
  gap: 12px;
`

const PreviewCard = styled.article<{ $tone: 'ok' | 'warn' | 'err' | 'empty' }>`
  min-width: 0;
  border: 1px solid
    ${({ $tone }) =>
      $tone === 'err'
        ? 'var(--p-failed-line)'
        : $tone === 'warn'
          ? 'var(--p-needs-you-line)'
          : 'var(--n-line)'};
  background: var(--n-sheet);
  border-radius: 0;
  overflow: hidden;
`

const PreviewHead = styled.div`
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
`

const PreviewTitleRow = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 8px;
  min-width: 0;
  font-size: 13px;
  font-weight: 700;
`

const CounterMeterWrap = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
`

const ProgressTrack = styled.div`
  height: 3px;
  width: 100%;
  background: var(--n-fence);
  overflow: hidden;
`

const ProgressBar = styled.div<{ $pct: number; $tone: 'ok' | 'warn' | 'err' }>`
  height: 100%;
  width: 100%;
  transform-origin: left center;
  transform: ${({ $pct }) => `scaleX(${Math.min(100, Math.max(0, $pct)) / 100})`};
  transition: transform 0.12s ease-out;
  background: ${({ $tone }) =>
    $tone === 'err'
      ? 'var(--p-failed-text)'
      : $tone === 'warn'
        ? 'var(--p-needs-you-text)'
        : 'var(--p-done-text)'};

  @media (prefers-reduced-motion: reduce) {
    transition: none;
  }
`

/* A flagged issue: what it is in words, what it means, and the fix one press away. */
const IssueStrip = styled.div<{ $severity: 'error' | 'warning' | 'info' }>`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  padding: 8px 10px 8px 12px;
  font-size: 12px;
  font-weight: 400;
  line-height: 1.45;
  border-bottom: 1px solid
    ${({ $severity }) =>
      $severity === 'error'
        ? 'var(--p-failed-line)'
        : $severity === 'warning'
          ? 'var(--p-needs-you-line)'
          : 'var(--p-working-line)'};
  background: ${({ $severity }) =>
    $severity === 'error'
      ? 'var(--p-failed-paper)'
      : $severity === 'warning'
        ? 'var(--p-needs-you-paper)'
        : 'var(--p-working-paper)'};
  color: ${({ $severity }) =>
    $severity === 'error'
      ? 'var(--p-failed-on-paper)'
      : $severity === 'warning'
        ? 'var(--p-needs-you-on-paper)'
        : 'var(--p-working-on-paper)'};
`

const IssueMessage = styled.div`
  flex: 1 1 220px;
  min-width: 0;
  display: flex;
  align-items: baseline;
  gap: 8px;
  overflow-wrap: anywhere;
`

const IssueTag = styled.span<{ $severity: 'error' | 'warning' | 'info' }>`
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: ${({ $severity }) =>
    $severity === 'error'
      ? 'var(--p-failed-text)'
      : $severity === 'warning'
        ? 'var(--p-needs-you-text)'
        : 'var(--p-working-text)'};

  &::before {
    content: '';
    width: 7px;
    height: 7px;
    background: currentColor;
  }
`

const IssueActions = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-left: auto;
`

const PreviewBody = styled.div`
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
`

const ThreadBubble = styled.div`
  min-width: 0;
  border: 1px solid var(--n-fence);
  background: var(--n-sheet);
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
`

const ThreadBubbleHead = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 2px 8px;
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--n-faint);
`

const PreviewText = styled.div`
  font-family: ${contentFont};
  font-size: 14px;
  font-weight: 400;
  line-height: 1.55;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  color: var(--n-ink);
`

const FoldDivider = styled.div`
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 11px;
  font-weight: 600;
  color: var(--p-needs-you-text);

  &::before,
  &::after {
    content: '';
    flex: 1;
    min-width: 12px;
    border-top: 1px dashed var(--p-needs-you-line);
  }
`

const BelowFoldText = styled.div`
  font-family: ${contentFont};
  font-size: 13px;
  font-weight: 400;
  line-height: 1.5;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  color: var(--n-soft);
`

const PreviewHint = styled.div`
  font-size: 12px;
  font-weight: 400;
  color: var(--n-faint);
`

const ChipRow = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
`

const MetaChip = styled.span`
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  height: 20px;
  min-width: 0;
  padding: 0 7px;
  border: 1px solid var(--n-fence);
  background: var(--n-panel);
  font-size: 12px;
  font-weight: 400;
  color: var(--n-soft);
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
`

const QueueTabBar = styled.div`
  display: grid;
  grid-template-columns: repeat(4, minmax(0, auto)) 1fr;
  border-bottom: 1px solid var(--n-line);
  background: var(--n-panel);

  @media (max-width: 600px) {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
`

const QueueTabBtn = styled.button<{ $active: boolean }>`
  ${({ $active }) => tabButton($active)}
  min-width: 0;
  min-height: 38px;
  justify-content: space-between;

  > span:first-child {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }
`

const QueueList = styled.div`
  display: flex;
  flex-direction: column;
`

const QueueRow = styled.div`
  padding: 12px 14px;
  border-bottom: 1px solid var(--n-fence);
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;

  &:last-child {
    border-bottom: 0;
  }

  @media (max-width: 768px) {
    padding: 12px;
  }
`

const QueueRowTop = styled.div`
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
`

const QueueRowTitle = styled.strong`
  min-width: 0;
  font-size: 13px;
  font-weight: 700;
  line-height: 1.35;
  color: var(--n-ink);
  overflow-wrap: anywhere;
`

const QueueRowSnippet = styled.div`
  font-family: ${contentFont};
  font-size: 13px;
  font-weight: 400;
  color: var(--n-soft);
  line-height: 1.45;
  overflow-wrap: anywhere;
`

const QueueRowActions = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
`

const EmptyQueue = styled.div`
  padding: 28px 16px;
  text-align: center;
  font-size: 13px;
  font-weight: 400;
  line-height: 1.5;
  color: var(--n-faint);

  strong {
    display: block;
    margin-bottom: 2px;
    color: var(--n-soft);
    font-weight: 600;
  }
`

const SAMPLE_ANNOUNCEMENT = `We just shipped local-first open science publishing tools in PureBuzz — draft once, tailor per network, and keep every outward post behind an explicit human approval gate before anything leaves your workspace.

Read the full release notes and architecture walkthrough: https://pure.science/releases/social-studio-first-cut

Highlights:
• Accurate Unicode grapheme counting & automatic 1/N thread splitting for Bluesky (300) and Mastodon (500 + CW)
• Real local NIP-01 kind:1 Nostr signing with your PureBuzz device identity
• Zero silent remote sends — every queued post requires explicit human sign-off

#OpenScience #Nostr #PureScience #LocalFirst`

const MASTODON_VISIBILITY_OPTIONS: ReadonlyArray<{
  value: MastodonVisibility
  label: string
  hint: string
}> = [
  { value: 'public', label: 'Public', hint: 'Shown on public timelines' },
  { value: 'unlisted', label: 'Unlisted', hint: 'Public, kept off timelines' },
  { value: 'followers', label: 'Followers', hint: 'Followers only' },
  { value: 'direct', label: 'Mentioned', hint: 'Only people mentioned' },
]

const ISSUE_SEVERITY_WORD: Record<'error' | 'warning' | 'info', string> = {
  error: 'Blocks approval',
  warning: 'Check',
  info: 'Note',
}

export interface SocialStudioProps {
  /** Kept mounted but out of view while another workspace is open. */
  hidden?: boolean
  queue: SocialQueueItem[]
  onChangeQueue: (
    updater: (current: SocialQueueItem[]) => SocialQueueItem[],
  ) => PersistedQueueMutationResult
  displayName: string
  publicKey: string
  signPublicNote: (
    content: string,
    hashtags?: string[],
    extraTags?: string[][],
  ) => SignedEvent | null
}

function toDatetimeLocalValue(iso: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function formatHost(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return url
  }
}

export function SocialStudio({
  hidden = false,
  queue,
  onChangeQueue,
  displayName,
  publicKey,
  signPublicNote,
}: SocialStudioProps): ReactElement {
  const actorName = displayName.trim() || (publicKey ? shortPubkey(publicKey) : 'You')

  const [editingId, setEditingId] = useState<string | null>(null)
  const [title, setTitle] = useState('')
  const [baseText, setBaseText] = useState('')
  const [selectedPlatforms, setSelectedPlatforms] = useState<SocialPlatform[]>([
    'nostr',
    'bluesky',
    'mastodon',
    'linkedin',
  ])
  const [platformSettings, setPlatformSettings] = useState<
    Record<SocialPlatform, PlatformDraftSettings>
  >(() => defaultPlatformSettings())
  const [editorTab, setEditorTab] = useState<'base' | SocialPlatform>('base')
  const [scheduledLocal, setScheduledLocal] = useState('')
  const [mediaNotes, setMediaNotes] = useState<MediaAttachmentNote[]>([])
  const [mediaLabel, setMediaLabel] = useState('')
  const [mediaAlt, setMediaAlt] = useState('')

  const [activeBucket, setActiveBucket] = useState<QueueStatus>('needs_approval')
  const [feedback, setFeedback] = useState<{ tone: 'info' | 'err' | 'ok'; text: string } | null>(
    null,
  )
  const [reviewingItemId, setReviewingItemId] = useState<string | null>(null)
  const [exportingItemId, setExportingItemId] = useState<string | null>(null)

  const analyses = useMemo(
    () => analyzeSelectedPlatforms(selectedPlatforms, baseText, platformSettings),
    [selectedPlatforms, baseText, platformSettings],
  )

  const analysisMap = useMemo(() => {
    const map = new Map<SocialPlatform, PlatformAnalysis>()
    for (const a of analyses) map.set(a.platform, a)
    return map
  }, [analyses])

  const countsByBucket = useMemo(() => {
    const counts: Record<QueueStatus, number> = {
      draft: 0,
      needs_approval: 0,
      approved_scheduled: 0,
      published_exported: 0,
    }
    for (const item of queue) counts[item.status] += 1
    return counts
  }, [queue])

  const bucketItems = useMemo(
    () =>
      queue
        .filter(item => item.status === activeBucket)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    [queue, activeBucket],
  )

  const reviewingItem = useMemo(
    () => (reviewingItemId ? queue.find(i => i.id === reviewingItemId) ?? null : null),
    [queue, reviewingItemId],
  )

  const exportingItem = useMemo(
    () => (exportingItemId ? queue.find(i => i.id === exportingItemId) ?? null : null),
    [queue, exportingItemId],
  )

  // Confirmations fade on their own; errors stay until dismissed.
  useEffect(() => {
    if (!feedback || feedback.tone === 'err') return
    const timer = window.setTimeout(() => {
      setFeedback(current => (current === feedback ? null : current))
    }, 7000)
    return () => window.clearTimeout(timer)
  }, [feedback])

  // Keep editorTab valid if a platform is deselected.
  useEffect(() => {
    if (editorTab !== 'base' && !selectedPlatforms.includes(editorTab)) {
      setEditorTab('base')
    }
  }, [editorTab, selectedPlatforms])

  const resetComposer = (): void => {
    setEditingId(null)
    setTitle('')
    setBaseText('')
    setSelectedPlatforms(['nostr', 'bluesky', 'mastodon', 'linkedin'])
    setPlatformSettings(defaultPlatformSettings())
    setEditorTab('base')
    setScheduledLocal('')
    setMediaNotes([])
    setMediaLabel('')
    setMediaAlt('')
    setFeedback(null)
  }

  const loadItemIntoComposer = (item: SocialQueueItem): void => {
    setEditingId(item.id)
    setTitle(item.title)
    setBaseText(item.baseText)
    setSelectedPlatforms([...item.selectedPlatforms])
    setPlatformSettings({
      nostr: { ...item.platformSettings.nostr },
      bluesky: { ...item.platformSettings.bluesky },
      mastodon: { ...item.platformSettings.mastodon },
      linkedin: { ...item.platformSettings.linkedin },
    })
    setEditorTab('base')
    setScheduledLocal(toDatetimeLocalValue(item.scheduledFor))
    setMediaNotes([...item.mediaNotes])
    setFeedback({
      tone: 'info',
      text:
        item.status === 'approved_scheduled'
          ? `Editing "${item.title}". Saving changes will invalidate prior approval and require re-approval.`
          : `Loaded "${item.title}" into composer.`,
    })
  }

  const togglePlatform = (platform: SocialPlatform): void => {
    setSelectedPlatforms(current =>
      current.includes(platform)
        ? current.filter(p => p !== platform)
        : [...current, platform],
    )
  }

  const updatePlatformSetting = (
    platform: SocialPlatform,
    patch: Partial<PlatformDraftSettings>,
  ): void => {
    setPlatformSettings(current => ({
      ...current,
      [platform]: { ...current[platform], ...patch },
    }))
  }

  const applyFixAction = (platform: SocialPlatform, action: PlatformFixAction): void => {
    const analysis = analysisMap.get(platform)
    if (!analysis) return

    if (action === 'auto-split') {
      updatePlatformSetting(platform, { autoSplit: true })
      setFeedback({
        tone: 'ok',
        text: `Enabled automatic 1/N thread splitting for ${analysis.spec.label}.`,
      })
      return
    }

    if (action === 'shorten-cw') {
      updatePlatformSetting('mastodon', { mastodonCw: '' })
      setFeedback({
        tone: 'ok',
        text: 'Cleared Mastodon Content Warning to restore body space.',
      })
      return
    }

    if (action === 'trim') {
      const limit =
        platform === 'mastodon'
          ? Math.max(0, analysis.limit - (analysis.mastodonMeta?.cwLength ?? 0))
          : analysis.limit
      const countFn =
        platform === 'mastodon'
          ? (s: string) => countMastodonChars(s, '').body
          : countGraphemes
      const trimmed = trimToLimit(
        analysis.effectiveText,
        limit,
        countFn,
        analysis.maxBytes,
      )
      updatePlatformSetting(platform, { overrideText: trimmed, autoSplit: false })
      setEditorTab(platform)
      setFeedback({
        tone: 'ok',
        text: `Trimmed ${analysis.spec.label} copy to fit within ${analysis.limit} ${analysis.unit} (saved as ${analysis.spec.label} override).`,
      })
      return
    }

    if (action === 'insert-fold-break') {
      const broken = insertLinkedInHookBreak(analysis.effectiveText)
      updatePlatformSetting('linkedin', { overrideText: broken })
      setEditorTab('linkedin')
      setFeedback({
        tone: 'ok',
        text: 'Inserted a hook break above LinkedIn’s ~210-char "…see more" fold.',
      })
    }
  }

  const persistCurrentDraft = (mode: 'draft' | 'submit' | 'review'): void => {
    if (selectedPlatforms.length === 0) {
      setFeedback({
        tone: 'err',
        text: 'Select at least one target network (Nostr, Bluesky, Mastodon, or LinkedIn).',
      })
      return
    }

    const scheduledIso = scheduledLocal ? new Date(scheduledLocal).toISOString() : null
    // Read authoritative latest revision from storage so a stale tab's save can never
    // restore a cross-tab revoked approval back to approved_scheduled.
    const latestQueue =
      typeof window !== 'undefined' ? loadSocialQueue(window.localStorage) : queue
    const existing = editingId ? latestQueue.find(i => i.id === editingId) : undefined

    let workingItem: SocialQueueItem
    if (existing && existing.status !== 'published_exported') {
      const updated = updateQueueItem(
        existing,
        {
          title,
          baseText,
          selectedPlatforms,
          platformSettings,
          mediaNotes,
          scheduledFor: scheduledIso,
        },
        actorName,
      )
      if (!updated.ok) {
        setFeedback({ tone: 'err', text: updated.error })
        return
      }
      workingItem = updated.item
    } else {
      workingItem = createDraftQueueItem(
        {
          title,
          baseText,
          selectedPlatforms,
          platformSettings,
          mediaNotes,
          scheduledFor: scheduledIso,
        },
        actorName,
      )
    }

    if (mode === 'submit' || mode === 'review') {
      const submitted = submitForApproval(workingItem, actorName)
      if (!submitted.ok) {
        setFeedback({ tone: 'err', text: submitted.error })
        return
      }
      workingItem = submitted.item
    }

    const saved = onChangeQueue(current => {
      const exists = current.some(i => i.id === workingItem.id)
      return exists
        ? current.map(i => (i.id === workingItem.id ? workingItem : i))
        : [workingItem, ...current]
    })
    if (!saved.ok) {
      setFeedback({ tone: 'err', text: saved.error })
      return
    }
    setEditingId(workingItem.id)
    setActiveBucket(workingItem.status)

    if (mode === 'review') {
      setReviewingItemId(workingItem.id)
      setFeedback({
        tone: 'info',
        text: `Moved "${workingItem.title}" to Needs Approval — complete the human approval gate to queue.`,
      })
    } else if (mode === 'submit') {
      setFeedback({
        tone: 'ok',
        text: `Submitted "${workingItem.title}" to Needs Approval. Explicit human sign-off is required before export.`,
      })
    } else {
      setFeedback({
        tone: 'ok',
        text:
          existing?.status === 'approved_scheduled' && workingItem.status === 'needs_approval'
            ? `Saved changes to "${workingItem.title}". Prior approval was invalidated; re-approval required.`
            : `Saved draft "${workingItem.title}".`,
      })
    }
  }

  const handleApproveConfirm = (
    item: SocialQueueItem,
    opts: {
      confirmedContent: boolean
      confirmedIrreversible: boolean
      isHumanGesture: boolean
      expectedSnapshotHash: string
      expectedNostrPubkey: string
    },
  ): string | null => {
    if (opts.expectedNostrPubkey !== publicKey) {
      return 'Nostr signing identity changed while the approval dialog was open. Please review and confirm again.'
    }
    const result = approveQueueItem(item, {
      reviewerName: actorName,
      confirmedContent: opts.confirmedContent,
      confirmedIrreversible: opts.confirmedIrreversible,
      isHumanGesture: opts.isHumanGesture,
      nostrPubkey: publicKey,
      expectedSnapshotHash: opts.expectedSnapshotHash,
      storage: typeof window !== 'undefined' ? window.localStorage : undefined,
    })
    if (!result.ok) {
      if (typeof window !== 'undefined') {
        onChangeQueue(latest => latest)
      }
      return result.reasons?.length
        ? `${result.error} ${result.reasons.join(' ')}`
        : result.error
    }
    const saved = onChangeQueue(current =>
      current.map(entry => (entry.id === result.item.id ? result.item : entry)),
    )
    if (!saved.ok) {
      return saved.error
    }
    setActiveBucket('approved_scheduled')
    setFeedback({
      tone: 'ok',
      text: `Human approval recorded for "${result.item.title}". Ready for local Nostr signing & export bundle.`,
    })
    return null
  }

  const handleDispatchExport = (
    item: SocialQueueItem,
    event: MouseEvent<HTMLButtonElement>,
  ): void => {
    const result = dispatchOrExportQueueItem(item, {
      actor: actorName,
      isHumanGesture: isPersonGesture(event),
      currentNostrPubkey: publicKey,
      storage: typeof window !== 'undefined' ? window.localStorage : undefined,
      signNostrNote: signPublicNote,
    })
    if (!result.ok) {
      // Refresh from latest storage without overwriting in case another tab revoked or edited this item.
      if (typeof window !== 'undefined') {
        onChangeQueue(latest => latest)
      }
      setFeedback({ tone: 'err', text: result.error })
      return
    }
    const saved = onChangeQueue(current =>
      current.map(entry => (entry.id === result.item.id ? result.item : entry)),
    )
    if (!saved.ok) {
      setFeedback({ tone: 'err', text: saved.error })
      return
    }
    setActiveBucket('published_exported')
    setExportingItemId(result.item.id)
    setFeedback({
      tone: 'ok',
      text: `Export & local signing bundle prepared for "${result.item.title}". No remote HTTP APIs were called.`,
    })
  }

  const handleRevokeApproval = (item: SocialQueueItem): void => {
    const result = revokeApproval(item, actorName)
    if (!result.ok) {
      setFeedback({ tone: 'err', text: result.error })
      return
    }
    const saved = onChangeQueue(current =>
      current.map(entry => (entry.id === result.item.id ? result.item : entry)),
    )
    if (!saved.ok) {
      setFeedback({ tone: 'err', text: saved.error })
      return
    }
    setActiveBucket('needs_approval')
    setFeedback({
      tone: 'info',
      text: `Approval revoked for "${result.item.title}". Returned to Needs Approval.`,
    })
  }

  const handleDeleteItem = (item: SocialQueueItem): void => {
    const saved = onChangeQueue(current =>
      current.filter(entry => entry.id !== item.id),
    )
    if (!saved.ok) {
      setFeedback({ tone: 'err', text: saved.error })
      return
    }
    if (editingId === item.id) resetComposer()
    setFeedback({ tone: 'info', text: `Deleted "${item.title}".` })
  }

  const handleDuplicateAsDraft = (item: SocialQueueItem): void => {
    const copy = createDraftQueueItem(
      {
        title: `${item.title} (copy)`,
        baseText: item.baseText,
        selectedPlatforms: item.selectedPlatforms,
        platformSettings: item.platformSettings,
        mediaNotes: item.mediaNotes,
        scheduledFor: null,
      },
      actorName,
    )
    const saved = onChangeQueue(current => [copy, ...current])
    if (!saved.ok) {
      setFeedback({ tone: 'err', text: saved.error })
      return
    }
    loadItemIntoComposer(copy)
    setActiveBucket('draft')
    setFeedback({ tone: 'ok', text: `Duplicated "${item.title}" as a new draft.` })
  }

  const activeEditorValue =
    editorTab === 'base'
      ? baseText
      : platformSettings[editorTab].overrideText ?? baseText

  const isEditorCustomized =
    editorTab !== 'base' && platformSettings[editorTab].overrideText !== null

  const blockingCount = analyses.filter(a => a.blocking).length

  return (
    <StudioRoot
      data-social-studio=""
      hidden={hidden}
      role="tabpanel"
      aria-labelledby="purebuzz-workspace-tab-social-studio"
    >
      <StudioTopBar>
        <StudioHeading>
          <StudioTitle>Social Studio</StudioTitle>
          <StudioSubtitle>
            Write once for Nostr, Bluesky, Mastodon and LinkedIn. Nothing leaves until a
            person approves it.
          </StudioSubtitle>
        </StudioHeading>
        <StudioTopActions>
          {/* Always present (disabled once there is copy) so the bar never reflows. */}
          <StudioBtn
            type="button"
            disabled={Boolean(baseText.trim())}
            title={
              baseText.trim()
                ? 'Clear the draft (New Post) to load the sample'
                : 'Fill the composer with a sample announcement'
            }
            onClick={() => {
              setTitle('PureBuzz Social Studio First Cut')
              setBaseText(SAMPLE_ANNOUNCEMENT)
              setPlatformSettings(current => ({
                ...current,
                mastodon: {
                  ...current.mastodon,
                  mastodonCw: 'Release notes: PureBuzz Social Studio',
                },
              }))
              setFeedback({
                tone: 'info',
                text: 'Loaded sample multi-network announcement. Inspect platform previews to test 1-click Auto-Split and LinkedIn hook break.',
              })
            }}
            data-studio-action="load-sample"
          >
            Load Sample Post
          </StudioBtn>
          <StudioBtn type="button" onClick={resetComposer}>
            New Post
          </StudioBtn>
        </StudioTopActions>
      </StudioTopBar>

      {feedback && !hidden && (
        <FeedbackDock>
          <FeedbackBanner
            $tone={feedback.tone}
            role={feedback.tone === 'err' ? 'alert' : 'status'}
          >
            <span>{feedback.text}</span>
            <StudioBtn type="button" onClick={() => setFeedback(null)}>
              Dismiss
            </StudioBtn>
          </FeedbackBanner>
        </FeedbackDock>
      )}

      <StudioGrid>
        <Column>
          <Panel>
            <PanelHead>
              <PanelKicker>
                {editingId ? 'Editing Queued Post' : 'Multi-Network Composer'}
              </PanelKicker>
              <StatusPill
                $tone={
                  selectedPlatforms.length === 0
                    ? 'err'
                    : blockingCount > 0
                      ? 'err'
                      : 'ok'
                }
              >
                {selectedPlatforms.length === 0
                  ? 'No networks selected'
                  : blockingCount > 0
                    ? `${blockingCount} network${blockingCount === 1 ? '' : 's'} need fixes`
                    : `${selectedPlatforms.length} network${selectedPlatforms.length === 1 ? '' : 's'} ready`}
              </StatusPill>
            </PanelHead>

            <PanelBody>
              <FieldGroup>
                <FieldLabel>Target Networks</FieldLabel>
                <NetworkStrip>
                  {SOCIAL_PLATFORMS.map(platform => {
                    const spec = PLATFORM_SPECS[platform]
                    const selected = selectedPlatforms.includes(platform)
                    const analysis = analysisMap.get(platform)
                    return (
                      <NetworkToggle
                        key={platform}
                        type="button"
                        $selected={selected}
                        aria-pressed={selected}
                        data-network-toggle={platform}
                        onClick={() => togglePlatform(platform)}
                      >
                        <NetworkToggleName>
                          <span>{spec.label}</span>
                          {selected && analysis && (
                            <StatusPill
                              $tone={
                                analysis.blocking
                                  ? 'err'
                                  : analysis.status === 'warning'
                                    ? 'warn'
                                    : 'ok'
                              }
                            >
                              {analysis.blocking
                                ? analysis.status === 'empty'
                                  ? 'Empty'
                                  : 'Over'
                                : analysis.threadParts.length > 1
                                  ? `${analysis.threadParts.length}x`
                                  : 'OK'}
                            </StatusPill>
                          )}
                        </NetworkToggleName>
                        <NetworkToggleMeta>
                          {selected && analysis
                            ? `${analysis.count}/${analysis.limit} ${analysis.unit}`
                            : `${spec.limit} ${spec.unit}`}
                        </NetworkToggleMeta>
                      </NetworkToggle>
                    )
                  })}
                </NetworkStrip>
              </FieldGroup>

              <FieldRow>
                <FieldGroup>
                  <FieldLabel htmlFor="studio-post-title">Campaign / Label</FieldLabel>
                  <FieldInput
                    id="studio-post-title"
                    value={title}
                    onChange={event => setTitle(event.target.value)}
                    placeholder="e.g. Phase 12 Launch Thread"
                  />
                </FieldGroup>
                <FieldGroup>
                  <FieldLabel htmlFor="studio-schedule">
                    Schedule (optional)
                  </FieldLabel>
                  <FieldInput
                    id="studio-schedule"
                    type="datetime-local"
                    value={scheduledLocal}
                    onChange={event => setScheduledLocal(event.target.value)}
                  />
                </FieldGroup>
              </FieldRow>

              <FieldGroup>
                {/* A div, not a label: a label wrapping the Re-sync button would fire it on any click. */}
                <FieldLabel as="div">
                  <span>Copy Editor (Per-Network Overrides)</span>
                  {isEditorCustomized && (
                    <StudioBtn
                      type="button"
                      onClick={() =>
                        updatePlatformSetting(editorTab, { overrideText: null })
                      }
                    >
                      Re-sync {PLATFORM_SPECS[editorTab].label} from Base
                    </StudioBtn>
                  )}
                </FieldLabel>
                <OverrideTabStrip role="tablist" aria-label="Copy variant tabs">
                  <OverrideTab
                    type="button"
                    role="tab"
                    aria-selected={editorTab === 'base'}
                    $active={editorTab === 'base'}
                    onClick={() => setEditorTab('base')}
                  >
                    Base Draft
                  </OverrideTab>
                  {selectedPlatforms.map(platform => {
                    const custom = platformSettings[platform].overrideText !== null
                    return (
                      <OverrideTab
                        key={platform}
                        type="button"
                        role="tab"
                        aria-selected={editorTab === platform}
                        $active={editorTab === platform}
                        onClick={() => setEditorTab(platform)}
                      >
                        <span>{PLATFORM_SPECS[platform].label}</span>
                        {custom && (
                          <>
                            <CustomMark aria-hidden="true" />
                            <VisuallyHidden> (custom copy)</VisuallyHidden>
                          </>
                        )}
                      </OverrideTab>
                    )
                  })}
                </OverrideTabStrip>
                <DraftTextarea
                  value={activeEditorValue}
                  onChange={event => {
                    const value = event.target.value
                    if (editorTab === 'base') {
                      setBaseText(value)
                    } else {
                      updatePlatformSetting(editorTab, { overrideText: value })
                    }
                  }}
                  placeholder={
                    editorTab === 'base'
                      ? 'Write your outward post once — customize per network or auto-split into 1/N threads…'
                      : `Customizing ${PLATFORM_SPECS[editorTab].label} copy independently of Base Draft…`
                  }
                  aria-label={
                    editorTab === 'base'
                      ? 'Base post draft'
                      : `${PLATFORM_SPECS[editorTab].label} custom copy`
                  }
                  data-studio-composer="textarea"
                />
              </FieldGroup>

              {selectedPlatforms.includes('mastodon') && (
                <MastodonOptionsBox>
                  <FieldGroup>
                    <FieldLabel htmlFor="studio-mastodon-cw">
                      Mastodon Content Warning (CW)
                    </FieldLabel>
                    <FieldInput
                      id="studio-mastodon-cw"
                      value={platformSettings.mastodon.mastodonCw ?? ''}
                      onChange={event =>
                        updatePlatformSetting('mastodon', {
                          mastodonCw: event.target.value,
                        })
                      }
                      placeholder="Optional spoiler / topic label (counts toward 500 chars)"
                    />
                  </FieldGroup>
                  <FieldGroup>
                    {(() => {
                      const current =
                        platformSettings.mastodon.mastodonVisibility ?? 'public'
                      const currentOption =
                        MASTODON_VISIBILITY_OPTIONS.find(o => o.value === current) ??
                        MASTODON_VISIBILITY_OPTIONS[0]
                      return (
                        <>
                          <FieldLabel as="span" id="studio-mastodon-vis-label">
                            <span>Mastodon Visibility</span>
                            <SegmentHint>{currentOption.hint}</SegmentHint>
                          </FieldLabel>
                          <SegmentGroup
                            id="studio-mastodon-vis"
                            role="radiogroup"
                            aria-labelledby="studio-mastodon-vis-label"
                            onKeyDown={event => {
                              const keys = ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp']
                              if (!keys.includes(event.key)) return
                              event.preventDefault()
                              const index = MASTODON_VISIBILITY_OPTIONS.findIndex(
                                o => o.value === current,
                              )
                              const step =
                                event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : -1
                              const total = MASTODON_VISIBILITY_OPTIONS.length
                              const next =
                                MASTODON_VISIBILITY_OPTIONS[(index + step + total) % total]
                              updatePlatformSetting('mastodon', {
                                mastodonVisibility: next.value,
                              })
                              event.currentTarget
                                .querySelector<HTMLButtonElement>(
                                  `[data-mastodon-visibility="${next.value}"]`,
                                )
                                ?.focus()
                            }}
                          >
                            {MASTODON_VISIBILITY_OPTIONS.map(option => (
                              <SegmentOption
                                key={option.value}
                                type="button"
                                role="radio"
                                aria-checked={current === option.value}
                                tabIndex={current === option.value ? 0 : -1}
                                title={option.hint}
                                $active={current === option.value}
                                data-mastodon-visibility={option.value}
                                onClick={() =>
                                  updatePlatformSetting('mastodon', {
                                    mastodonVisibility: option.value,
                                  })
                                }
                              >
                                {option.label}
                              </SegmentOption>
                            ))}
                          </SegmentGroup>
                        </>
                      )
                    })()}
                  </FieldGroup>
                </MastodonOptionsBox>
              )}

              <FieldGroup>
                <FieldLabel>Media &amp; Alt-Text Preflight Notes (optional)</FieldLabel>
                <FieldRow>
                  <FieldInput
                    value={mediaLabel}
                    onChange={event => setMediaLabel(event.target.value)}
                    placeholder="Filename or asset label (e.g. architecture.png)"
                    aria-label="Media asset label"
                  />
                  <MediaAddRow>
                    <FieldInput
                      value={mediaAlt}
                      onChange={event => setMediaAlt(event.target.value)}
                      placeholder="Accessible alt text…"
                      aria-label="Media alt text"
                    />
                    <StudioBtn
                      type="button"
                      disabled={!mediaLabel.trim()}
                      title={mediaLabel.trim() ? undefined : 'Name the asset first'}
                      onClick={() => {
                        if (!mediaLabel.trim()) return
                        setMediaNotes(current => [
                          ...current,
                          {
                            id: `media-${Date.now().toString(36)}`,
                            label: mediaLabel.trim(),
                            altText: mediaAlt.trim(),
                          },
                        ])
                        setMediaLabel('')
                        setMediaAlt('')
                      }}
                    >
                      Add
                    </StudioBtn>
                  </MediaAddRow>
                </FieldRow>
                {mediaNotes.map(note => (
                  <MediaRow key={note.id}>
                    <span>
                      <strong>{note.label}</strong> · Alt:{' '}
                      {note.altText || (
                        <MissingAlt>Missing alt text (recommended before publish)</MissingAlt>
                      )}
                    </span>
                    <StudioBtn
                      type="button"
                      onClick={() =>
                        setMediaNotes(curr => curr.filter(m => m.id !== note.id))
                      }
                    >
                      Remove
                    </StudioBtn>
                  </MediaRow>
                ))}
              </FieldGroup>
            </PanelBody>

            <ComposerFooter>
              <StatusPill $tone="info" title="Every outward post needs a person's approval">
                Human approval required
              </StatusPill>
              <FooterActions>
                <StudioBtn
                  type="button"
                  onClick={() => persistCurrentDraft('draft')}
                  data-studio-action="save-draft"
                >
                  Save Draft
                </StudioBtn>
                <StudioBtn
                  type="button"
                  onClick={() => persistCurrentDraft('submit')}
                  data-studio-action="submit-approval"
                >
                  Submit for Approval
                </StudioBtn>
                <StudioBtn
                  type="button"
                  $primary
                  onClick={() => persistCurrentDraft('review')}
                  data-studio-action="review-approve"
                >
                  Review &amp; Approve…
                </StudioBtn>
              </FooterActions>
            </ComposerFooter>
          </Panel>

          <Panel>
            <PanelHead>
              <PanelKicker>Publish Queue &amp; Approval Pipeline</PanelKicker>
              <StatusPill
                $tone={countsByBucket.needs_approval > 0 ? 'warn' : 'idle'}
              >
                {countsByBucket.needs_approval} awaiting sign-off
              </StatusPill>
            </PanelHead>
            <QueueTabBar role="tablist" aria-label="Social Studio queue buckets">
              {(
                [
                  'draft',
                  'needs_approval',
                  'approved_scheduled',
                  'published_exported',
                ] as QueueStatus[]
              ).map(bucket => (
                <QueueTabBtn
                  key={bucket}
                  type="button"
                  role="tab"
                  aria-selected={activeBucket === bucket}
                  $active={activeBucket === bucket}
                  data-queue-bucket={bucket}
                  onClick={() => setActiveBucket(bucket)}
                >
                  <span>{QUEUE_STATUS_LABELS[bucket]}</span>
                  <StatusPill
                    $tone={
                      bucket === 'needs_approval' && countsByBucket[bucket] > 0
                        ? 'warn'
                        : bucket === 'approved_scheduled' && countsByBucket[bucket] > 0
                          ? 'ok'
                          : 'idle'
                    }
                  >
                    {countsByBucket[bucket]}
                  </StatusPill>
                </QueueTabBtn>
              ))}
            </QueueTabBar>

            <QueueList>
              {bucketItems.length === 0 ? (
                <EmptyQueue>
                  <strong>No posts in {QUEUE_STATUS_LABELS[activeBucket]}</strong>
                  {activeBucket === 'draft'
                    ? 'Save Draft in the composer to keep work in progress here.'
                    : activeBucket === 'published_exported'
                      ? 'Signed and exported bundles appear here after approval.'
                      : null}
                  {activeBucket === 'needs_approval'
                    ? 'Submit a draft from the composer to queue it for human review.'
                    : activeBucket === 'approved_scheduled'
                      ? 'Approve a post in Needs Approval to unlock signing & export.'
                      : ''}
                </EmptyQueue>
              ) : (
                bucketItems.map(item => {
                  const gate = canDispatchOrExport(item, {
                    currentNostrPubkey: publicKey,
                  })
                  const itemAnalyses = analyzeSelectedPlatforms(
                    item.selectedPlatforms,
                    item.baseText,
                    item.platformSettings,
                  )
                  const totalPosts = itemAnalyses.reduce(
                    (sum, a) => sum + a.threadParts.length,
                    0,
                  )
                  const hasBlockers = itemAnalyses.some(a => a.blocking)

                  return (
                    <QueueRow key={item.id} data-queue-item={item.id}>
                      <QueueRowTop>
                        <QueueRowTitle>{item.title}</QueueRowTitle>
                        <StatusPill
                          $tone={
                            item.status === 'approved_scheduled'
                              ? 'ok'
                              : item.status === 'needs_approval'
                                ? 'warn'
                                : item.status === 'published_exported'
                                  ? 'info'
                                  : 'idle'
                          }
                        >
                          {QUEUE_STATUS_LABELS[item.status]}
                        </StatusPill>
                      </QueueRowTop>

                      <ChipRow>
                        {item.selectedPlatforms.map(p => (
                          <MetaChip key={p}>{PLATFORM_SPECS[p].label}</MetaChip>
                        ))}
                        <MetaChip>
                          {totalPosts} post{totalPosts === 1 ? '' : 's'}
                        </MetaChip>
                        {item.scheduledFor && (
                          <MetaChip>
                            Scheduled: {new Date(item.scheduledFor).toLocaleString()}
                          </MetaChip>
                        )}
                        {item.approval && (
                          <MetaChip>
                            Approved by {item.approval.approvedBy} · #
                            {item.approval.snapshotHash.slice(0, 8)}
                          </MetaChip>
                        )}
                        {hasBlockers && item.status !== 'published_exported' && (
                          <StatusPill $tone="err">
                            Preflight fixes needed
                          </StatusPill>
                        )}
                        {item.status === 'approved_scheduled' && !gate.allowed && !hasBlockers && (
                          <StatusPill $tone="err">
                            {gate.reasons[0] ?? 'Re-approval required'}
                          </StatusPill>
                        )}
                      </ChipRow>

                      <QueueRowSnippet>
                        {item.baseText.slice(0, 180)}
                        {item.baseText.length > 180 ? '…' : ''}
                      </QueueRowSnippet>

                      <QueueRowActions>
                        {item.status === 'draft' && (
                          <>
                            <StudioBtn
                              type="button"
                              onClick={() => loadItemIntoComposer(item)}
                            >
                              Edit
                            </StudioBtn>
                            <StudioBtn
                              type="button"
                              $primary
                              onClick={() => {
                                const res = submitForApproval(item, actorName)
                                if (!res.ok) {
                                  setFeedback({ tone: 'err', text: res.error })
                                  return
                                }
                                const saved = onChangeQueue(curr =>
                                  curr.map(e => (e.id === item.id ? res.item : e)),
                                )
                                if (!saved.ok) {
                                  setFeedback({ tone: 'err', text: saved.error })
                                  return
                                }
                                setActiveBucket('needs_approval')
                                setFeedback({
                                  tone: 'ok',
                                  text: `Moved "${item.title}" to Needs Approval.`,
                                })
                              }}
                            >
                              Submit for Approval
                            </StudioBtn>
                            <StudioBtn
                              type="button"
                              $danger
                              onClick={() => handleDeleteItem(item)}
                            >
                              Delete
                            </StudioBtn>
                          </>
                        )}

                        {item.status === 'needs_approval' && (
                          <>
                            <StudioBtn
                              type="button"
                              $primary
                              onClick={() => setReviewingItemId(item.id)}
                              data-queue-action="open-approval"
                            >
                              Review &amp; Approve
                            </StudioBtn>
                            <StudioBtn
                              type="button"
                              onClick={() => loadItemIntoComposer(item)}
                            >
                              Edit
                            </StudioBtn>
                            <StudioBtn
                              type="button"
                              $danger
                              onClick={() => handleDeleteItem(item)}
                            >
                              Delete
                            </StudioBtn>
                          </>
                        )}

                        {item.status === 'approved_scheduled' && (
                          <>
                            <StudioBtn
                              type="button"
                              $primary
                              disabled={!gate.allowed}
                              title={
                                gate.allowed
                                  ? 'Sign Nostr kind:1 locally and generate JSON/Markdown export bundle'
                                  : gate.reasons.join(' ')
                              }
                              onClick={event => handleDispatchExport(item, event)}
                              data-queue-action="export-bundle"
                              data-release="exportSocialPost"
                            >
                              Sign &amp; Export Bundle
                            </StudioBtn>
                            <StudioBtn
                              type="button"
                              onClick={() => loadItemIntoComposer(item)}
                            >
                              Edit (Resets Approval)
                            </StudioBtn>
                            <StudioBtn
                              type="button"
                              onClick={() => handleRevokeApproval(item)}
                            >
                              Revoke Approval
                            </StudioBtn>
                          </>
                        )}

                        {item.status === 'published_exported' && (
                          <>
                            <StudioBtn
                              type="button"
                              $primary
                              onClick={() => setExportingItemId(item.id)}
                            >
                              Inspect Signed &amp; Export Bundle
                            </StudioBtn>
                            <StudioBtn
                              type="button"
                              onClick={() => handleDuplicateAsDraft(item)}
                            >
                              Duplicate as Draft
                            </StudioBtn>
                          </>
                        )}
                      </QueueRowActions>
                    </QueueRow>
                  )
                })
              )}
            </QueueList>
          </Panel>
        </Column>

        <Column>
          <Panel>
            <PanelHead>
              <PanelKicker>Live Platform Previews &amp; Preflight</PanelKicker>
              <StatusPill $tone="idle">
                {publicKey
                  ? `Nostr key: ${npubOf(publicKey).slice(0, 14)}…`
                  : 'Nostr key loading…'}
              </StatusPill>
            </PanelHead>
            <PanelBody>
              {analyses.length === 0 ? (
                <EmptyQueue>
                  <strong>No networks selected</strong>
                  Pick a network under Target Networks to preview character counts, thread
                  splits and the LinkedIn fold.
                </EmptyQueue>
              ) : (
                <PreviewStack>
                  {analyses.map(analysis => {
                    const pct =
                      analysis.limit > 0
                        ? Math.round((analysis.count / analysis.limit) * 100)
                        : 0
                    const cardTone =
                      analysis.status === 'over-limit'
                        ? 'err'
                        : analysis.status === 'warning'
                          ? 'warn'
                          : analysis.status === 'empty'
                            ? 'empty'
                            : 'ok'

                    return (
                      <PreviewCard
                        key={analysis.platform}
                        $tone={cardTone}
                        data-platform-preview={analysis.platform}
                      >
                        <PreviewHead>
                          <PreviewTitleRow>
                            <span>{analysis.spec.label}</span>
                            {analysis.isCustomized && (
                              <StatusPill $tone="info">Custom copy</StatusPill>
                            )}
                            {analysis.threadParts.length > 1 && (
                              <StatusPill $tone="info">
                                Thread ({analysis.threadParts.length} posts)
                              </StatusPill>
                            )}
                          </PreviewTitleRow>

                          <CounterMeterWrap>
                            <StatusPill
                              $tone={
                                analysis.blocking
                                  ? 'err'
                                  : analysis.status === 'warning'
                                    ? 'warn'
                                    : 'ok'
                              }
                            >
                              {analysis.count} / {analysis.limit} {analysis.unit}
                            </StatusPill>
                            {analysis.spec.supportsThreadSplit && analysis.autoSplit && (
                              <StudioBtn
                                type="button"
                                onClick={() =>
                                  updatePlatformSetting(analysis.platform, {
                                    autoSplit: false,
                                  })
                                }
                              >
                                Single Post
                              </StudioBtn>
                            )}
                          </CounterMeterWrap>
                        </PreviewHead>

                        <ProgressTrack>
                          <ProgressBar
                            $pct={pct}
                            $tone={
                              analysis.blocking
                                ? 'err'
                                : analysis.status === 'warning'
                                  ? 'warn'
                                  : 'ok'
                            }
                          />
                        </ProgressTrack>

                        {analysis.issues.map(issue => (
                          <IssueStrip
                            key={issue.id}
                            $severity={issue.severity}
                            data-issue-severity={issue.severity}
                          >
                            <IssueMessage>
                              <IssueTag $severity={issue.severity}>
                                {ISSUE_SEVERITY_WORD[issue.severity]}
                              </IssueTag>
                              <span>{issue.message}</span>
                            </IssueMessage>
                            <IssueActions>
                              {issue.fixAction && (
                                <StudioBtn
                                  type="button"
                                  $primary={issue.severity === 'error'}
                                  onClick={() =>
                                    applyFixAction(
                                      analysis.platform,
                                      issue.fixAction as PlatformFixAction,
                                    )
                                  }
                                  data-fix-action={`${analysis.platform}:${issue.fixAction}`}
                                >
                                  {issue.fixLabel ?? 'Fix'}
                                </StudioBtn>
                              )}
                              {analysis.status === 'over-limit' &&
                                issue.fixAction === 'auto-split' && (
                                  <StudioBtn
                                    type="button"
                                    onClick={() =>
                                      applyFixAction(analysis.platform, 'trim')
                                    }
                                    data-fix-action={`${analysis.platform}:trim`}
                                  >
                                    Trim to {analysis.limit}
                                  </StudioBtn>
                                )}
                            </IssueActions>
                          </IssueStrip>
                        ))}

                        <PreviewBody>
                          {analysis.mastodonMeta && (
                            <ChipRow>
                              <MetaChip>
                                Visibility: {analysis.mastodonMeta.visibility}
                              </MetaChip>
                              <MetaChip>
                                CW:{' '}
                                {analysis.mastodonMeta.cw
                                  ? `${analysis.mastodonMeta.cw} (${analysis.mastodonMeta.cwLength} chars)`
                                  : 'None'}
                              </MetaChip>
                              {analysis.mastodonMeta.urlAdjusted && (
                                <MetaChip>URLs counted as 23 chars</MetaChip>
                              )}
                            </ChipRow>
                          )}

                          {analysis.threadParts.length === 0 ? (
                            <PreviewHint>
                              Start typing in the composer to preview {analysis.spec.label}.
                            </PreviewHint>
                          ) : analysis.platform === 'linkedin' &&
                            analysis.linkedinFold?.hasFold ? (
                            <ThreadBubble>
                              <ThreadBubbleHead>
                                <span>LinkedIn Feed Preview</span>
                                <span>
                                  Hook: {analysis.linkedinFold.hookGraphemes} /{' '}
                                  {analysis.linkedinFold.foldAt} chars above fold
                                </span>
                              </ThreadBubbleHead>
                              <PreviewText>{analysis.linkedinFold.aboveFold}</PreviewText>
                              <FoldDivider>…see more (LinkedIn feed fold)</FoldDivider>
                              <BelowFoldText>
                                {analysis.linkedinFold.belowFold}
                              </BelowFoldText>
                            </ThreadBubble>
                          ) : (
                            analysis.threadParts.map((part, idx) => (
                              <ThreadBubble key={`${analysis.platform}-part-${idx}`}>
                                <ThreadBubbleHead>
                                  <span>
                                    {analysis.threadParts.length > 1
                                      ? `Post ${idx + 1} of ${analysis.threadParts.length}`
                                      : analysis.platform === 'nostr'
                                        ? 'NIP-01 kind:1 Note'
                                        : `${analysis.spec.label} Post`}
                                  </span>
                                  <span>
                                    {analysis.threadPartCounts[idx]} / {analysis.limit}{' '}
                                    {analysis.unit}
                                  </span>
                                </ThreadBubbleHead>
                                <PreviewText>{part}</PreviewText>
                              </ThreadBubble>
                            ))
                          )}

                          {(analysis.hashtags.length > 0 ||
                            analysis.urls.length > 0) && (
                            <ChipRow>
                              {analysis.hashtags.map(tag => (
                                <MetaChip key={tag}>#{tag}</MetaChip>
                              ))}
                              {analysis.urls.map(url => (
                                <MetaChip key={url} title={url}>
                                  Link: {formatHost(url)}
                                </MetaChip>
                              ))}
                            </ChipRow>
                          )}
                        </PreviewBody>
                      </PreviewCard>
                    )
                  })}
                </PreviewStack>
              )}
            </PanelBody>
          </Panel>
        </Column>
      </StudioGrid>

      {reviewingItem && (
        <SocialApprovalModal
          item={reviewingItem}
          reviewerName={actorName}
          publicKey={publicKey}
          onClose={() => setReviewingItemId(null)}
          onEditItem={loadItemIntoComposer}
          onConfirmApprove={handleApproveConfirm}
        />
      )}

      {exportingItem && (
        <ExportBundleModal
          item={exportingItem}
          onClose={() => setExportingItemId(null)}
        />
      )}
    </StudioRoot>
  )
}
