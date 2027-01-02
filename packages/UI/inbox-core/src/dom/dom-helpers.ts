/**
 * Shared L1 Vanilla DOM helpers: safe element creation, tracked listener cleanup,
 * relative time formatting, initials, friendly end-user display formatters,
 * and sandboxed HTML iframe builder.
 */

import { MountSemanticEmailFrame, type SemanticEmailMentions } from './semantic-email-frame-bridge.js';
import {
  IsChatConversationModel,
  ResolveThreadCapabilities,
} from '../engines/channel-capabilities.engine.js';
import { IsUuidIdentifier } from '../engines/compose-reply.engine.js';
import { LiftDarkModeHtmlColors } from '../engines/email-dark-mode.engine.js';
import {
  AddNoReferrerToEmailImages,
  BlockExternalEmailImages,
  ReplaceCidImagesWithDataUrls,
  TrimTrailingEmptyHtmlSpacers,
} from '../engines/email-html.engine.js';
import { InboxIdsEqual } from '../engines/inbox-ids.js';
import {
  StripDisallowedHtmlLinear,
  StripTeamsAttachmentPlaceholders,
  StripTeamsHostedContentImages,
} from '../engines/message-format.engine.js';
import {
  IsFallbackSenderName,
  ResolveFallbackThreadSender,
  ResolveThreadDisplaySenderName,
  type InboxFallbackSenderKind,
} from '../engines/stream-state.engine.js';
import {
  INBOX_NOTIFICATIONS_DRIVER_CLASS,
  IsNotificationThread,
  type InboxAccountModel,
  type InboxChannelTypeModel,
  type InboxMessageModel,
  type InboxParticipantModel,
  type InboxPromotionSinkModel,
  type InboxProviderActionDescriptorModel,
  type InboxSourceChannelKind,
  type InboxThreadModel,
} from '../types/inbox-models.js';

/** Minimal tracked DOM listener entry for deterministic `Destroy()` cleanup. */
interface TrackedListener {
  Target: EventTarget;
  Type: string;
  Handler: EventListenerOrEventListenerObject;
  Options?: AddEventListenerOptions;
}

/** Deterministic DOM event listener registry cleaned up on `Clear()`. */
export class InboxDomListenerBag {
  private readonly listeners: TrackedListener[] = [];

  public Add(
    target: EventTarget,
    type: string,
    handler: EventListenerOrEventListenerObject,
    options?: AddEventListenerOptions,
  ): void {
    target.addEventListener(type, handler, options);
    this.listeners.push({ Target: target, Type: type, Handler: handler, Options: options });
  }

  public Clear(): void {
    for (const item of this.listeners) {
      item.Target.removeEventListener(item.Type, item.Handler, item.Options);
    }
    this.listeners.length = 0;
  }
}

/** Create an HTML element with optional class name and text content. */
export function CreateEl<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
  textContent?: string,
): HTMLElementTagNameMap[K] {
  const el = doc.createElement(tag);
  if (className) {
    el.className = className;
  }
  if (textContent !== undefined) {
    el.textContent = textContent;
  }
  return el;
}

/** Create a `<button type="button">` with optional class name and label. */
export function CreateBtn(
  doc: Document,
  className: string,
  label: string,
  testId?: string,
): HTMLButtonElement {
  const btn = doc.createElement('button');
  btn.type = 'button';
  btn.className = className;
  btn.textContent = label;
  if (testId) {
    btn.dataset['testid'] = testId;
  }
  return btn;
}

/** Remove all child nodes safely. */
export function ClearEl(el: HTMLElement): void {
  while (el.firstChild) {
    el.removeChild(el.firstChild);
  }
}

/** Format an ISO timestamp into a calm short relative/date label. */
export function FormatShortTime(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) {
    return iso;
  }
  const diffMs = Date.now() - ms;
  const minuteMs = 60_000; // milliseconds per minute
  const hourMs = 3_600_000; // milliseconds per hour
  const dayMs = 86_400_000; // milliseconds per day

  if (diffMs >= 0 && diffMs < hourMs) {
    const mins = Math.max(1, Math.floor(diffMs / minuteMs));
    return `${mins}m`;
  }
  if (diffMs >= 0 && diffMs < dayMs) {
    const hrs = Math.floor(diffMs / hourMs);
    return `${hrs}h`;
  }
  const date = new Date(ms);
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** Extract two-letter uppercase avatar initials from a display name, ignoring leading/trailing punctuation. */
export function ExtractInitials(name: string): string {
  const cleanedParts = name
    .trim()
    .split(/\s+/)
    .map((part) => part.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''))
    .filter(Boolean);
  if (cleanedParts.length === 0) return '?';
  if (cleanedParts.length === 1) return (cleanedParts[0] ?? '?').slice(0, 2).toUpperCase();
  const first = cleanedParts[0]?.[0] ?? '';
  const last = cleanedParts[cleanedParts.length - 1]?.[0] ?? '';
  return `${first}${last}`.toUpperCase();
}

const MIN_SANDBOX_FRAME_HEIGHT_PX = 44; // tight floor for a 1-line 14px HTML email with 1.55 line-height + vertical padding so descenders never trigger scrollbars
const MAX_SANDBOX_FRAME_HEIGHT_PX = 1600; // generous ceiling for HTML newsletters & rich cards while keeping page scroll usable
const SANDBOX_LINE_HEIGHT_PX = 21.7; // matches 14px * 1.55 line-height inside sandboxed email body
const SANDBOX_FRAME_VERTICAL_PADDING_PX = 20; // matches 8px top/bottom body padding + 4px subpixel safety inside iframe
const SANDBOX_CHARS_PER_LINE = 84; // matches readable 730px email column width at 14px sans-serif without bloating height
const SANDBOX_IMAGE_HEIGHT_ESTIMATE_PX = 120; // approximate vertical space contributed by unsized visible embedded images
const SANDBOX_MAX_ESTIMATED_IMAGE_HEIGHT_PX = 360; // caps a single explicit image attribute height estimate
const SANDBOX_PARAGRAPH_MARGIN_PX = 8; // matches 8px bottom margin between adjacent HTML paragraphs/blocks
const SANDBOX_HEADING_EXTRA_HEIGHT_PX = 14; // accounts for larger heading font-size and margins on h1-h6
const SANDBOX_HR_HEIGHT_PX = 24; // accounts for horizontal rule border + top/bottom margin
const SANDBOX_MAX_VISIBLE_IMAGES = 5; // bounds aggregate vertical image height estimate
const SANDBOX_TRACKING_PIXEL_MAX_PX = 2; // 1x1 or 2x2 tracking pixels contribute zero visible vertical height
const SANDBOX_TABLE_DATA_ROW_HEIGHT_PX = 28; // height per visible multi-column data table row

/** Strip HTML comments in linear `O(n)` time so unclosed `<!--` sequences can never backtrack quadratically. */
function stripHtmlCommentsLinear(html: string): string {
  let out = '';
  let pos = 0;
  while (pos < html.length) {
    const start = html.indexOf('<!--', pos);
    if (start < 0) {
      out += html.slice(pos);
      break;
    }
    out += html.slice(pos, start);
    const end = html.indexOf('-->', start + 4);
    if (end < 0) {
      break;
    }
    pos = end + 3;
  }
  return out;
}

/**
 * Strip a paired HTML tag subtree (`head`, `style`, `script`) in strictly linear `O(n)` time
 * so repeated unclosed opening tags (`<head><head>...`) can never trigger quadratic regex backtracking.
 */
function stripTagSubtreeLinear(html: string, tagName: string): string {
  const lower = html.toLowerCase();
  const openNeedle = `<${tagName}`;
  const closeNeedle = `</${tagName}`;
  let out = '';
  let pos = 0;
  while (pos < html.length) {
    const start = lower.indexOf(openNeedle, pos);
    if (start < 0) {
      out += html.slice(pos);
      break;
    }
    const afterName = lower[start + openNeedle.length] ?? '';
    // Ensure word boundary after tag name (`<head>`, `<head `, `<head\n`, `<head/`), not `<header>`.
    if (afterName && !/[\s/>]/.test(afterName)) {
      out += html.slice(pos, start + openNeedle.length);
      pos = start + openNeedle.length;
      continue;
    }
    const openEnd = html.indexOf('>', start + openNeedle.length);
    if (openEnd < 0) {
      out += html.slice(pos);
      break;
    }
    const closeStart = lower.indexOf(closeNeedle, openEnd + 1);
    if (closeStart < 0) {
      // No closing tag exists anywhere in the remainder of the string — stop in strictly O(n) time.
      out += html.slice(pos);
      break;
    }
    const closeEnd = html.indexOf('>', closeStart + closeNeedle.length);
    out += html.slice(pos, start);
    pos = closeEnd < 0 ? html.length : closeEnd + 1;
  }
  return out;
}

/**
 * Collapse source HTML indentation/newlines into single spaces while keeping `<pre>` blocks intact,
 * so pretty-printed HTML (e.g. multi-line formatted tables) does not inflate estimated visual line counts.
 */
function collapseSourceWhitespaceOutsidePre(html: string): string {
  const lower = html.toLowerCase();
  if (!lower.includes('<pre')) {
    return html.replace(/\s+/g, ' ');
  }
  let out = '';
  let pos = 0;
  while (pos < html.length) {
    const preStart = lower.indexOf('<pre', pos);
    if (preStart < 0) {
      out += html.slice(pos).replace(/\s+/g, ' ');
      break;
    }
    out += html.slice(pos, preStart).replace(/\s+/g, ' ');
    const preClose = lower.indexOf('</pre>', preStart);
    if (preClose < 0) {
      out += html.slice(preStart);
      break;
    }
    out += html.slice(preStart, preClose + 6);
    pos = preClose + 6;
  }
  return out;
}

function estimateVisibleEmailImagesHeightPx(htmlWithoutMetadata: string): number {
  const imgTagRe = /<\s*img\b([^<>]*)>/gi;
  let totalHeight = 0;
  let visibleCount = 0;
  let match: RegExpExecArray | null = imgTagRe.exec(htmlWithoutMetadata);

  while (match !== null && visibleCount < SANDBOX_MAX_VISIBLE_IMAGES) {
    const attrs = match[1] ?? '';
    // Blocked external images and pending inline CIDs render with `display: none !important;` -> 0px height.
    if (/\bdata-mj-(?:blocked-img|pending-cid)\b/i.test(attrs)) {
      match = imgTagRe.exec(htmlWithoutMetadata);
      continue;
    }
    const heightAttr = /\bheight\s*=\s*(?:"(\d+)(?:px)?"|'(\d+)(?:px)?'|(\d+))/i.exec(attrs);
    const widthAttr = /\bwidth\s*=\s*(?:"(\d+)(?:px)?"|'(\d+)(?:px)?'|(\d+))/i.exec(attrs);
    const explicitH = heightAttr ? Number(heightAttr[1] ?? heightAttr[2] ?? heightAttr[3]) : null;
    const explicitW = widthAttr ? Number(widthAttr[1] ?? widthAttr[2] ?? widthAttr[3]) : null;

    if (
      (explicitH !== null && explicitH <= SANDBOX_TRACKING_PIXEL_MAX_PX) ||
      (explicitW !== null && explicitW <= SANDBOX_TRACKING_PIXEL_MAX_PX)
    ) {
      match = imgTagRe.exec(htmlWithoutMetadata);
      continue;
    }

    visibleCount++;
    if (explicitH !== null && Number.isFinite(explicitH) && explicitH > 0) {
      totalHeight += Math.min(explicitH, SANDBOX_MAX_ESTIMATED_IMAGE_HEIGHT_PX);
    } else {
      totalHeight += SANDBOX_IMAGE_HEIGHT_ESTIMATE_PX;
    }
    match = imgTagRe.exec(htmlWithoutMetadata);
  }
  return totalHeight;
}

function countNonEmptyDataTableRows(htmlWithoutMetadata: string): number {
  // Strictly linear O(n) forward scan — caches the next `</tr` position so even adversarial
  // `'<tr>'.repeat(N) + '</tr>'` input scans the string at most once (zero O(n^2) rescans).
  const lower = htmlWithoutMetadata.toLowerCase();
  const maxDataRows = 24; // bounds height contribution of large tabular emails
  let dataRows = 0;
  let pos = 0;
  let nextCloseTr = -2; // -2 = uncomputed, -1 = none remaining

  while (pos < lower.length && dataRows < maxDataRows) {
    const trStart = lower.indexOf('<tr', pos);
    if (trStart < 0) break;
    const afterName = lower[trStart + 3] ?? '';
    if (afterName && !/[\s/>]/.test(afterName)) {
      pos = trStart + 3;
      continue;
    }
    const openEnd = lower.indexOf('>', trStart + 3);
    if (openEnd < 0) break;

    if (nextCloseTr < openEnd + 1 && nextCloseTr !== -1) {
      nextCloseTr = lower.indexOf('</tr', openEnd + 1);
    }
    if (nextCloseTr < 0) {
      // No closing </tr> anywhere in remainder -> stop immediately in O(n) time.
      break;
    }
    const nextOpen = lower.indexOf('<tr', openEnd + 1);
    if (nextOpen >= 0 && nextOpen < nextCloseTr) {
      // Nested or unclosed inner <tr>: advance cleanly to the inner row while reusing nextCloseTr!
      pos = nextOpen;
      continue;
    }
    const inner = htmlWithoutMetadata.slice(openEnd + 1, nextCloseTr);
    const cellCount = (inner.match(/<\s*t[dh]\b/gi) ?? []).length;
    if (cellCount >= 2) {
      const visibleText = inner
        .replace(/<[^<>]+>/g, ' ')
        .replace(/&nbsp;/gi, ' ')
        .trim();
      if (visibleText.length > 0) {
        dataRows++;
      }
    }
    const closeEnd = lower.indexOf('>', nextCloseTr + 4);
    pos = closeEnd < 0 ? lower.length : closeEnd + 1;
  }
  return dataRows;
}

/**
 * Estimate a tight, non-clipping pixel height for a sandboxed HTML email iframe.
 * Strips `<head>`, `<style>`, `<script>`, HTML comments, and trailing empty Outlook spacers
 * in linear `O(n)` time, ignores blocked/pending/1x1-tracking images and empty wrapper tables,
 * and preserves intentional internal blank lines, headings (`h1`-`h6`), and `<hr>` dividers.
 */
export function EstimateSandboxedHtmlHeightPx(
  rawHtml: string,
  containerWidthPx?: number,
  options?: { AlreadyTrimmed?: boolean },
): number {
  const trimmedSource = options?.AlreadyTrimmed ? rawHtml : TrimTrailingEmptyHtmlSpacers(rawHtml);
  let withoutMetadata = stripHtmlCommentsLinear(trimmedSource);
  withoutMetadata = stripTagSubtreeLinear(withoutMetadata, 'head');
  withoutMetadata = stripTagSubtreeLinear(withoutMetadata, 'style');
  withoutMetadata = stripTagSubtreeLinear(withoutMetadata, 'script');

  const visibleImagesHeight = estimateVisibleEmailImagesHeightPx(withoutMetadata);
  const dataTableRowCount = countNonEmptyDataTableRows(withoutMetadata);
  const headingCount = (withoutMetadata.match(/<\s*h[1-6]\b/gi) ?? []).length;
  const hrCount = (withoutMetadata.match(/<\s*hr\b/gi) ?? []).length;
  const normalizedSource = collapseSourceWhitespaceOutsidePre(withoutMetadata);
  const withBreaks = normalizedSource
    .replace(/<\s*br\b[^<>]*\/?>/gi, '\n')
    .replace(/<\/\s*(?:p|div|li|tr|h[1-6]|blockquote|section|article|pre)\s*>/gi, '\n')
    .replace(/<\s*hr\b[^<>]*\/?>/gi, '\n')
    .replace(/<[^<>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ');
  const rawLines = withBreaks.split(/\r?\n/);

  // Trim only leading and trailing empty lines; keep internal blank lines so intentional spacers don't clip!
  let firstNonEmpty = 0;
  while (firstNonEmpty < rawLines.length && !(rawLines[firstNonEmpty] ?? '').replace(/\s+/g, ' ').trim()) {
    firstNonEmpty++;
  }
  let lastNonEmpty = rawLines.length - 1;
  while (lastNonEmpty >= firstNonEmpty && !(rawLines[lastNonEmpty] ?? '').replace(/\s+/g, ' ').trim()) {
    lastNonEmpty--;
  }

  const charsPerLine =
    typeof containerWidthPx === 'number' && Number.isFinite(containerWidthPx) && containerWidthPx >= 240
      ? Math.max(36, Math.floor((containerWidthPx - 28) / 7.8))
      : SANDBOX_CHARS_PER_LINE;

  let visualLines = 0;
  let nonEmptyBlocks = 0;
  for (let i = firstNonEmpty; i <= lastNonEmpty; i++) {
    const trimmed = (rawLines[i] ?? '').replace(/\s+/g, ' ').trim();
    if (trimmed.length > 0) {
      nonEmptyBlocks++;
      visualLines += Math.ceil(trimmed.length / charsPerLine);
    } else {
      // Preserve intentional internal blank line height (e.g. `<br><br>` or `<p>&nbsp;</p>`).
      visualLines += 1;
    }
  }
  const blockGaps = Math.max(0, Math.min(nonEmptyBlocks - 1, 32));
  const textHeight =
    Math.ceil(visualLines * SANDBOX_LINE_HEIGHT_PX) +
    blockGaps * SANDBOX_PARAGRAPH_MARGIN_PX +
    Math.min(headingCount, 12) * SANDBOX_HEADING_EXTRA_HEIGHT_PX +
    Math.min(hrCount, 8) * SANDBOX_HR_HEIGHT_PX +
    visibleImagesHeight;
  const tableHeight = dataTableRowCount * SANDBOX_TABLE_DATA_ROW_HEIGHT_PX + visibleImagesHeight;
  const estimated = Math.max(textHeight, tableHeight) + SANDBOX_FRAME_VERTICAL_PADDING_PX;
  return Math.max(MIN_SANDBOX_FRAME_HEIGHT_PX, Math.min(MAX_SANDBOX_FRAME_HEIGHT_PX, estimated));
}

function parseColorLuminance(raw: string): number | null {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;
  const rgbMatch = /^rgba?\(\s*(\d+)\s*[,\s]\s*(\d+)\s*[,\s]\s*(\d+)/.exec(trimmed);
  if (rgbMatch) {
    const r = Number(rgbMatch[1]) / 255;
    const g = Number(rgbMatch[2]) / 255;
    const b = Number(rgbMatch[3]) / 255;
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  const hexMatch = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(trimmed);
  if (hexMatch) {
    const hex = hexMatch[1]!;
    const full = hex.length === 3 ? hex.split('').map((c) => c + c).join('') : hex;
    const r = parseInt(full.slice(0, 2), 16) / 255;
    const g = parseInt(full.slice(2, 4), 16) / 255;
    const b = parseInt(full.slice(4, 6), 16) / 255;
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  return null;
}

/** Detect whether the host document is currently rendering in Dark Mode. */
export function IsDocumentDarkTheme(doc: Document): boolean {
  const rootTheme = doc.documentElement?.getAttribute('data-theme')?.trim().toLowerCase();
  const bodyTheme = doc.body?.getAttribute('data-theme')?.trim().toLowerCase();
  if (rootTheme === 'dark' || bodyTheme === 'dark') return true;
  if (rootTheme === 'light' || bodyTheme === 'light') return false;
  if (
    doc.documentElement?.classList.contains('dark-theme') ||
    doc.body?.classList.contains('dark-theme')
  ) {
    return true;
  }
  const win = doc.defaultView;
  if (win && typeof win.getComputedStyle === 'function' && doc.documentElement) {
    try {
      const surface = win.getComputedStyle(doc.documentElement).getPropertyValue('--mj-bg-surface');
      const lum = parseColorLuminance(surface);
      if (lum !== null) {
        return lum < 0.45;
      }
    } catch {
      // Ignore environments without full computed style support.
    }
  }
  return false;
}

function readHostThemeToken(doc: Document, tokenName: string, fallback: string): string {
  const win = doc.defaultView;
  if (!win || typeof win.getComputedStyle !== 'function' || !doc.documentElement) {
    return fallback;
  }
  try {
    const val = win.getComputedStyle(doc.documentElement).getPropertyValue(tokenName).trim();
    return val || fallback;
  } catch {
    return fallback;
  }
}

/** Options controlling theme-aware & privacy-aware rendering of {@link CreateSandboxedHtmlFrame}. */
export interface SandboxedHtmlFrameOptions {
  /** Only primary mail with verified, position-mapped ranges gets an interactive frame. */
  Mentions?: SemanticEmailMentions;
  IsDarkTheme?: boolean;
  ForceLightCanvas?: boolean;
  /** When true, permit external `https:` remote images in this iframe's CSP and keep their `src`. Default false. */
  AllowExternalImages?: boolean;
  /** Optional map of normalized `cid:` Content-ID -> safe raster `data:` URL for inline embedded attachments. */
  CidDataUrlMap?: ReadonlyMap<string, string>;
}

/** Result of preparing sanitized HTML email markup for sandboxed iframe rendering. */
export interface PreparedSandboxedEmailHtml {
  Html: string;
  BlockedExternalImageCount: number;
  ResolvedCidCount: number;
  UnresolvedCids: string[];
}

const EMPTY_CID_MAP: ReadonlyMap<string, string> = new Map();

/** Format an attachment size in bytes into a concise human-readable label (e.g. `15.5 KB`, `248 KB`, `1.4 MB`). */
export function FormatAttachmentSize(sizeBytes: number): string {
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) return '0 KB';
  const kb = sizeBytes / 1024;
  if (kb < 1) return '< 1 KB';
  if (kb < 100) return `${kb.toFixed(1).replace(/\.0$/, '')} KB`;
  if (kb < 1024) return `${Math.round(kb)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(1)} MB`;
}

const EMAIL_DISALLOWED_BLOCK_TAGS = new Set<string>([
  'script',
  'noscript',
  'iframe',
  'object',
  'embed',
  'applet',
  'form',
  'base',
]);
const EMAIL_DISALLOWED_VOID_TAGS = new Set<string>();

/**
 * Belt-and-suspenders HTML sanitizer applied before loading email HTML into a strict
 * sandboxed iframe. Strips scripts, active embeds, inline event handlers, and `javascript:` URLs,
 * and enforces `target="_blank" rel="noopener noreferrer"` on anchor tags.
 */
export function SanitizeEmailHtml(rawHtml: string): string {
  let cleaned = StripDisallowedHtmlLinear(
    StripTeamsHostedContentImages(StripTeamsAttachmentPlaceholders(rawHtml)),
    {
      BlockTags: EMAIL_DISALLOWED_BLOCK_TAGS,
      VoidOrSingleTags: EMAIL_DISALLOWED_VOID_TAGS,
      StripMetaRefresh: true,
    },
  );

  cleaned = cleaned.replace(
    /\b(href|src)\s*=\s*(["'])\s*(?:javascript|vbscript):[^"']*\2/gi,
    '$1=$2#$2',
  );

  // Ensure every anchor opens safely in a new tab with noopener noreferrer.
  cleaned = cleaned.replace(/<a\b([^<>]*)>/gi, (_match, attrs: string) => {
    const withoutTargetRel = attrs
      .replace(/\s+target\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
      .replace(/\s+rel\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
    return `<a${withoutTargetRel} target="_blank" rel="noopener noreferrer">`;
  });
  return cleaned;
}

/**
 * Sanitize email HTML, substitute resolved inline `cid:` attachments with safe raster `data:` URLs,
 * and either block external remote images (default) or stamp `referrerpolicy="no-referrer"` when allowed.
 */
export function PrepareSandboxedEmailHtml(
  rawHtml: string,
  options?: Pick<SandboxedHtmlFrameOptions, 'AllowExternalImages' | 'CidDataUrlMap'>,
): PreparedSandboxedEmailHtml {
  const sanitized = TrimTrailingEmptyHtmlSpacers(SanitizeEmailHtml(rawHtml));
  const cidResult = ReplaceCidImagesWithDataUrls(sanitized, options?.CidDataUrlMap ?? EMPTY_CID_MAP);

  if (options?.AllowExternalImages) {
    return {
      Html: AddNoReferrerToEmailImages(cidResult.Html),
      BlockedExternalImageCount: 0,
      ResolvedCidCount: cidResult.ResolvedCount,
      UnresolvedCids: cidResult.UnresolvedCids,
    };
  }

  const blockResult = BlockExternalEmailImages(cidResult.Html);
  return {
    Html: blockResult.Html,
    BlockedExternalImageCount: blockResult.BlockedCount,
    ResolvedCidCount: cidResult.ResolvedCount,
    UnresolvedCids: cidResult.UnresolvedCids,
  };
}

/** Build a strict sandboxed `<iframe sandbox="allow-popups allow-popups-to-escape-sandbox">` for rich HTML email bodies. */
export function CreateSandboxedHtmlFrame(
  doc: Document,
  rawHtml: string,
  title: string,
  options?: SandboxedHtmlFrameOptions,
): HTMLIFrameElement {
  const frame = doc.createElement('iframe');
  frame.className = 'mj-inbox-sandbox-frame';
  frame.setAttribute('sandbox', 'allow-popups allow-popups-to-escape-sandbox');
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.title = title;
  const allowExternalImages = options?.AllowExternalImages === true;
  const prepared = PrepareSandboxedEmailHtml(rawHtml, {
    AllowExternalImages: allowExternalImages,
    CidDataUrlMap: options?.CidDataUrlMap,
  });
  frame.dataset['allowExternalImages'] = String(allowExternalImages);
  frame.dataset['blockedExternalImages'] = String(prepared.BlockedExternalImageCount);
  frame.style.height = `${EstimateSandboxedHtmlHeightPx(prepared.Html, undefined, { AlreadyTrimmed: true })}px`;

  const isDarkHost = options?.IsDarkTheme ?? IsDocumentDarkTheme(doc);
  const useDarkSurface = isDarkHost && !options?.ForceLightCanvas;
  frame.dataset['themeSurface'] = useDarkSurface ? 'dark' : 'light';
  frame.style.colorScheme = useDarkSurface ? 'dark' : 'light';

  if (options?.Mentions && MountSemanticEmailFrame(frame, prepared.Html, options.Mentions, useDarkSurface, allowExternalImages)) {
    return frame;
  }

  const imgSrcDirective = allowExternalImages ? 'img-src data: blob: https:' : 'img-src data: blob:';
  const cspMeta = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; ${imgSrcDirective}; font-src data:;">`;
  const referrerMeta = `<meta name="referrer" content="no-referrer">`;
  const baseTag = `<base target="_blank">`;
  const hiddenImageCss = `img[data-mj-blocked-img='true'],img[data-mj-pending-cid]{display:none !important;}`;

  if (useDarkSurface) {
    const bg = readHostThemeToken(doc, '--mj-bg-surface', '#111827');
    const codeBg = readHostThemeToken(doc, '--mj-bg-surface-sunken', '#1e293b');
    const text = readHostThemeToken(doc, '--mj-text-primary', '#e5e7eb');
    const muted = readHostThemeToken(doc, '--mj-text-muted', '#9ca3af');
    const link = readHostThemeToken(doc, '--mj-text-link', '#7cb3ff');
    const border = readHostThemeToken(doc, '--mj-border-default', '#334155');
    const liftedHtml = LiftDarkModeHtmlColors(prepared.Html, text, bg);
    const darkStyle = `<style>
    html,body{margin:0;padding:0;background:${bg};color:${text};color-scheme:dark;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:14px;line-height:1.55;-webkit-font-smoothing:antialiased;}
    body{padding:8px 12px;overflow-wrap:anywhere;word-break:break-word;}
    body>:first-child{margin-top:0;}
    body>:last-child{margin-bottom:0;}
    p{margin:0 0 8px;}
    p:last-child{margin-bottom:0;}
    a,a:visited,a *{color:${link} !important;text-decoration:underline;text-underline-offset:2px;}
    img{max-width:100%;height:auto;}
    ${hiddenImageCss}
    table{max-width:100%;border-collapse:collapse;}
    code{white-space:pre-wrap;word-break:break-word;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12.5px;background:${codeBg};border:1px solid ${border};border-radius:4px;padding:1px 5px;}
    pre{white-space:pre-wrap;word-break:break-word;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12.5px;background:${codeBg};border:1px solid ${border};border-radius:6px;padding:8px 10px;margin:6px 0;overflow-x:auto;}
    pre code{background:transparent;border:none;padding:0;border-radius:0;}
    blockquote{margin:8px 0;padding:4px 0 4px 12px;border-left:3px solid ${border};color:${muted};}
    hr{border:none;border-top:1px solid ${border};margin:12px 0;}
  </style>`;
    frame.srcdoc = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="color-scheme" content="dark">${referrerMeta}${baseTag}${cspMeta}${darkStyle}</head><body>${liftedHtml}</body></html>`;
    return frame;
  }

  const lightCodeBg = readHostThemeToken(doc, '--mj-bg-surface-sunken', '#f1f5f9');
  const lightBorder = readHostThemeToken(doc, '--mj-border-default', '#e2e8f0');
  const resetStyle = `<style>
    html,body{margin:0;padding:0;background:#ffffff;color:#1e293b;color-scheme:light;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:14px;line-height:1.55;-webkit-font-smoothing:antialiased;}
    body{padding:8px 12px;overflow-wrap:anywhere;word-break:break-word;}
    body>:first-child{margin-top:0;}
    body>:last-child{margin-bottom:0;}
    p{margin:0 0 8px;}
    p:last-child{margin-bottom:0;}
    a{color:#2563eb;text-decoration:underline;text-underline-offset:2px;}
    img{max-width:100%;height:auto;}
    ${hiddenImageCss}
    table{max-width:100%;border-collapse:collapse;}
    code{white-space:pre-wrap;word-break:break-word;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12.5px;background:${lightCodeBg};border:1px solid ${lightBorder};border-radius:4px;padding:1px 5px;}
    pre{white-space:pre-wrap;word-break:break-word;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12.5px;background:${lightCodeBg};border:1px solid ${lightBorder};border-radius:6px;padding:8px 10px;margin:6px 0;overflow-x:auto;}
    pre code{background:transparent;border:none;padding:0;border-radius:0;}
    blockquote{margin:8px 0;padding:4px 0 4px 12px;border-left:3px solid #cbd5e1;color:#475569;}
    hr{border:none;border-top:1px solid #e2e8f0;margin:12px 0;}
  </style>`;
  frame.srcdoc = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="color-scheme" content="light">${referrerMeta}${baseTag}${cspMeta}${resetStyle}</head><body>${prepared.Html}</body></html>`;
  return frame;
}

/** Deterministic avatar tone bucket (0..5) derived from a sender name or address. */
export function ResolveAvatarToneIndex(seed: string): number {
  const normalized = seed.trim().toLowerCase();
  if (!normalized) return 0;
  let hash = 0;
  for (let i = 0; i < normalized.length; i++) {
    hash = (hash * 31 + normalized.charCodeAt(i)) | 0;
  }
  return Math.abs(hash) % 6;
}

/** Parsed segments of a plain-text message body separating main prose, email signature, and quoted reply history. */
export interface ParsedPlainTextSegments {
  MainBody: string;
  Signature: string | null;
  SignatureStartOffset: number;
  QuotedText: string | null;
}

const QUOTE_HEADER_RE = /^(?:On\s+.+wrote:\s*|-{3,}\s*Original Message\s*-{3,}|_{5,}|From:\s+.+@.+)$/i;
const SIGNATURE_LINE_RE = /^(?:--\s*$|Best(?: regards| wishes)?,|Kind regards,|Warm regards,|Regards,|Thanks(?: again)?,|Thank you,|Cheers,|Sincerely,|Amiti[ée]s,|Cordialement,|Warmly,|Respectfully,|All the best,)/i;
const MAX_SIGNATURE_LINES = 6; // prevents misclassifying a long main paragraph as an email signature

/**
 * Split a plain-text email/chat body into primary prose, optional trailing email signature,
 * and optional quoted reply history (`> ...`, `On ... wrote:`, `-----Original Message-----`),
 * preserving exact character offsets for `MainBody` and `Signature` so inline entity anchors remain valid.
 */
export function SplitPlainTextBodySegments(text: string): ParsedPlainTextSegments {
  if (!text) {
    return { MainBody: '', Signature: null, SignatureStartOffset: 0, QuotedText: null };
  }
  const lines = text.split('\n');
  let quoteStartLine = -1;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = (lines[i] ?? '').trim();
    if (trimmed.startsWith('>')) {
      // Include an immediately preceding "On ... wrote:" header line if present.
      const prevTrimmed = i > 0 ? (lines[i - 1] ?? '').trim() : '';
      quoteStartLine = i > 0 && /wrote:\s*$/i.test(prevTrimmed) ? i - 1 : i;
      break;
    }
    if (QUOTE_HEADER_RE.test(trimmed)) {
      // Only treat `From: ...` as a quote boundary if it isn't the very first line of the message.
      if (i > 0 || !/^From:/i.test(trimmed)) {
        quoteStartLine = i;
        break;
      }
    }
  }

  let bodyLines = quoteStartLine >= 0 ? lines.slice(0, quoteStartLine) : [...lines];
  let quotedText: string | null = null;
  if (quoteStartLine >= 0) {
    const rawQuoted = lines.slice(quoteStartLine).join('\n').trim();
    if (rawQuoted.length > 0) {
      quotedText = rawQuoted;
    }
    while (bodyLines.length > 0 && (bodyLines[bodyLines.length - 1] ?? '').trim() === '') {
      bodyLines.pop();
    }
  }

  // Detect optional short trailing signature (only when there is substantive body content above it).
  let sigStartLine = -1;
  if (bodyLines.length >= 2) {
    const searchFrom = Math.max(1, bodyLines.length - MAX_SIGNATURE_LINES);
    for (let i = searchFrom; i < bodyLines.length; i++) {
      const trimmed = (bodyLines[i] ?? '').trim();
      if (SIGNATURE_LINE_RE.test(trimmed)) {
        sigStartLine = i;
        break;
      }
    }
  }

  if (sigStartLine > 0) {
    const mainText = bodyLines.slice(0, sigStartLine).join('\n').replace(/\s+$/, '');
    const sigText = bodyLines.slice(sigStartLine).join('\n');
    const sigOffset = text.indexOf(sigText, mainText.length);
    return {
      MainBody: mainText,
      Signature: sigText,
      SignatureStartOffset: sigOffset >= 0 ? sigOffset : mainText.length,
      QuotedText: quotedText,
    };
  }

  return {
    MainBody: bodyLines.join('\n').replace(/\s+$/, ''),
    Signature: null,
    SignatureStartOffset: 0,
    QuotedText: quotedText,
  };
}

/** Clean raw `> ` quote prefixes when displaying expanded quoted reply text. */
export function FormatCleanQuotedText(rawQuoted: string): string {
  return rawQuoted
    .split('\n')
    .map((line) => line.replace(/^\s*(?:>\s*)+/, ''))
    .join('\n')
    .trim();
}

export { InboxIdsEqual } from '../engines/inbox-ids.js';

/** Compact accessible action with an icon from the host's existing icon set. */
export function CreateInboxIconButton(
  doc: Document, icon: string, label: string, testId: string,
): HTMLButtonElement {
  const btn = CreateBtn(doc, 'mj-inbox-icon-btn', '', testId);
  btn.title = label;
  btn.setAttribute('aria-label', label);
  const glyph = CreateEl(doc, 'i', icon);
  glyph.setAttribute('aria-hidden', 'true');
  btn.appendChild(glyph);
  return btn;
}

/** Determine whether the active DOM target is an editable form element or rich text surface. */
export function IsEditableDomTarget(target: EventTarget | null): boolean {
  if (!target || !(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName.toUpperCase();
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable ||
    target.getAttribute('contenteditable') === 'true' ||
    Boolean(target.closest('[contenteditable="true"]'))
  );
}

/**
 * Format an entity metadata name for calm end-user chrome by stripping internal
 * schema prefixes such as `MJ: ` or `MJ_BizApps_*: `.
 */
export function FormatFriendlyEntityName(entityName: string): string {
  const cleaned = entityName.trim();
  if (!cleaned) return 'Record';
  const stripped = cleaned
    .replace(/^MJ\s*:\s*/i, '')
    .replace(/^MJ_[A-Za-z0-9_]+\s*:\s*/i, '')
    .trim();
  return stripped || cleaned;
}

/**
 * Format a channel type display name for end-user sidebar navigation, honoring any optional
 * instance-configured `GroupLabel` on the channel's accounts and hiding raw fixture suffixes.
 */
export function FormatFriendlySidebarChannelName(
  channel: Pick<InboxChannelTypeModel, 'DisplayName' | 'DriverClass'> & { ID?: string },
  accounts?: ReadonlyArray<Pick<InboxAccountModel, 'ChannelTypeID' | 'GroupLabel'>>,
): string {
  if (channel.ID && accounts && accounts.length > 0) {
    const customLabel = accounts.find(
      (a) =>
        InboxIdsEqual(a.ChannelTypeID, channel.ID) &&
        Boolean(a.GroupLabel && a.GroupLabel.trim()),
    )?.GroupLabel?.trim();
    if (customLabel) {
      return customLabel;
    }
  }
  const raw = channel.DisplayName.trim();
  if (
    channel.DriverClass === 'LocalJsonMultiSource' &&
    (!raw || /fixture/i.test(raw) || raw === 'LocalJsonMultiSource')
  ) {
    return 'Email, Slack & Teams';
  }
  if (channel.DriverClass === 'TeamsDelegatedChat') {
    return 'Teams Chats';
  }
  return NormalizeVendorChannelDisplayName(raw, channel.DriverClass);
}

const MULTI_SOURCE_BADGE_KINDS: ReadonlySet<InboxSourceChannelKind> = new Set([
  'Email',
  'Calendar',
  'Slack',
  'Teams',
]);

/**
 * Resolve the friendly individual channel/source badge shown on thread list rows
 * and thread detail headers. Multi-source JSON items always display their individual
 * channel source (`Email`, `Calendar`, `Slack`, `Teams`) rather than the raw fixture driver name.
 */
export function FormatFriendlyThreadSourceLabel(
  thread: Pick<InboxThreadModel, 'ChannelDisplayName' | 'ChannelDriverClass' | 'SourceChannelKind'>,
): string {
  const isMultiSource =
    thread.ChannelDriverClass === 'LocalJsonMultiSource' ||
    /local\s+multi-source\s+fixture/i.test(thread.ChannelDisplayName);
  if (isMultiSource) {
    if (thread.SourceChannelKind && MULTI_SOURCE_BADGE_KINDS.has(thread.SourceChannelKind)) {
      return thread.SourceChannelKind;
    }
    return 'Email';
  }
  const cleaned = NormalizeVendorChannelDisplayName(
    thread.ChannelDisplayName,
    thread.ChannelDriverClass,
    thread.SourceChannelKind,
  );
  return cleaned || thread.SourceChannelKind || 'Inbox';
}

/**
 * Derive a semantic `data-source` key for subtle channel badge dot coloring.
 */
export function ResolveThreadSourceDotKind(
  thread: Pick<InboxThreadModel, 'ChannelDisplayName' | 'ChannelDriverClass' | 'SourceChannelKind'>,
): 'email' | 'calendar' | 'slack' | 'teams' | 'collab' | 'community' | 'default' {
  const label = FormatFriendlyThreadSourceLabel(thread).toLowerCase();
  if (thread.SourceChannelKind === 'Slack' || label.includes('slack')) return 'slack';
  if (thread.SourceChannelKind === 'Teams' || label.includes('teams')) return 'teams';
  if (thread.SourceChannelKind === 'Calendar' || label.includes('calendar')) return 'calendar';
  if (
    thread.SourceChannelKind === 'Collaboration' ||
    thread.ChannelDriverClass === 'MJCollaboration' ||
    label.includes('collaboration')
  ) {
    return 'collab';
  }
  if (
    thread.ChannelDriverClass === 'BizAppsCommunityForum' ||
    label.includes('community') ||
    label.includes('forum')
  ) {
    return 'community';
  }
  if (
    thread.SourceChannelKind === 'Email' ||
    label.includes('email') ||
    label.includes('outlook') ||
    label.includes('mail')
  ) {
    return 'email';
  }
  return 'default';
}

/**
 * Format a promotion sink option in calm end-user language without exposing
 * internal `@RegisterClass` driver names.
 */
export function FormatFriendlyPromotionSinkLabel(
  sink: Pick<InboxPromotionSinkModel, 'DisplayName' | 'DriverClass'>,
): string {
  if (
    sink.DriverClass === 'CoreInboxSnapshot' ||
    sink.DisplayName.trim().toLowerCase() === 'core inbox snapshot'
  ) {
    return 'Shared Snapshot';
  }
  return sink.DisplayName.trim() || 'Shared Snapshot';
}

/** Clean vendor channel display names (Outlook, Teams, Slack, Calendar, MJ Collaboration, etc.). */
export function NormalizeVendorChannelDisplayName(
  displayName: string | null | undefined,
  driverClass?: string | null,
  sourceChannelKind?: InboxSourceChannelKind | null,
): string {
  const withoutOpenAppTag = (displayName ?? '').trim().replace(/\s*\(\s*OpenApp\s*\)\s*$/i, '').trim();
  const lower = withoutOpenAppTag.toLowerCase();
  if (driverClass === INBOX_NOTIFICATIONS_DRIVER_CLASS || sourceChannelKind === 'Notifications' || lower === 'notifications') {
    return 'Notifications';
  }
  if (driverClass === 'OutlookGraph' || lower === 'microsoft outlook' || lower === 'outlook mail') {
    return 'Outlook';
  }
  if (driverClass === 'GmailOAuth' || driverClass === 'Gmail' || lower === 'google gmail' || lower === 'gmail') {
    return 'Gmail';
  }
  if (driverClass === 'TeamsDelegatedChannels' || lower === 'teams channels' || lower === 'microsoft teams channels') {
    return 'Teams Channels';
  }
  if (
    driverClass === 'TeamsDelegatedChat' ||
    lower === 'microsoft teams' ||
    lower === 'microsoft teams chat' ||
    lower === 'teams chat'
  ) {
    return 'Teams';
  }
  if (driverClass === 'MJCollaboration' || lower === 'mj collaboration') {
    return 'MJ Collaboration';
  }
  if (driverClass === 'GoogleChat' || lower === 'google chat') {
    return 'Google Chat';
  }
  if (lower === 'slack' || sourceChannelKind === 'Slack') {
    return withoutOpenAppTag && lower !== 'local multi-source fixture' ? withoutOpenAppTag : 'Slack';
  }
  if (lower === 'calendar' || sourceChannelKind === 'Calendar') {
    return 'Calendar';
  }
  return withoutOpenAppTag || sourceChannelKind || 'Channel';
}

/**
 * Format a connected account clearly for Settings & Capabilities lists as
 * `Provider — address` (e.g. `Outlook — claire@cheese-federation.org`), falling back
 * to `DisplayLabel` when no address/handle is present.
 */
export function FormatAccountProviderAddressLabel(
  account: Pick<InboxAccountModel, 'ChannelTypeID' | 'ChannelTypeName' | 'DriverClass' | 'DisplayLabel' | 'AddressOrHandle'>,
  channelTypes?: ReadonlyArray<Pick<InboxChannelTypeModel, 'ID' | 'DisplayName' | 'DriverClass'>>,
): string {
  const ch = channelTypes?.find((c) => InboxIdsEqual(c.ID, account.ChannelTypeID));
  const providerLabel = NormalizeVendorChannelDisplayName(
    ch?.DisplayName || account.ChannelTypeName,
    ch?.DriverClass || account.DriverClass,
  );
  const address = (account.AddressOrHandle ?? '').trim();
  const displayLabel = (account.DisplayLabel ?? '').trim();
  const identity = address || displayLabel;
  if (!identity) {
    return providerLabel;
  }
  if (identity.toLowerCase() === providerLabel.toLowerCase()) {
    return providerLabel;
  }
  return `${providerLabel} — ${identity}`;
}

/**
 * Resolve declarative provider action descriptors for a channel type, using
 * server-published `DeclaredActions` when available and clean first-party defaults otherwise.
 */
export function GetChannelDeclaredActions(
  channel: Pick<InboxChannelTypeModel, 'DriverClass' | 'DeclaredActions'> | null | undefined,
  driverClassFallback?: string | null,
): ReadonlyArray<InboxProviderActionDescriptorModel> {
  if (channel?.DeclaredActions && channel.DeclaredActions.length > 0) {
    return channel.DeclaredActions;
  }
  const dc = (channel?.DriverClass ?? driverClassFallback ?? '').trim();
  if (dc === 'OutlookGraph' || dc === 'SharedMailbox') {
    return [
      {
        ActionKey: 'outlook.moveToFolder',
        DisplayName: 'Move to Folder',
        Description: 'Move messages into a mailbox folder.',
        SemanticAlias: 'MoveBucket',
        RiskLevel: 'LocalMutation',
        SupportsUndo: true,
        Params: [],
      },
      {
        ActionKey: 'outlook.setFlag',
        DisplayName: 'Flag for Follow-Up',
        Description: 'Set or clear the Outlook follow-up flag.',
        SemanticAlias: 'FlagForFollowUp',
        RiskLevel: 'LocalMutation',
        SupportsUndo: true,
        Params: [],
      },
      {
        ActionKey: 'outlook.setCategories',
        DisplayName: 'Sync Categories',
        Description: 'Mirror tags to Outlook categories.',
        SemanticAlias: 'SyncCategory',
        RiskLevel: 'LocalMutation',
        SupportsUndo: true,
        Params: [],
      },
    ];
  }
  if (dc === 'TeamsDelegatedChat' || dc === 'TeamsDelegatedChannels') {
    return [
      {
        ActionKey: 'teams.addReaction',
        DisplayName: 'Emoji Reactions',
        Description: 'Add or remove emoji reactions on Teams messages.',
        SemanticAlias: 'React',
        RiskLevel: 'LocalMutation',
        SupportsUndo: true,
        Params: [],
      },
    ];
  }
  if (dc === 'GoogleChat') {
    return [
      {
        ActionKey: 'googlechat.addReaction',
        DisplayName: 'Emoji Reactions',
        Description: 'Add or remove Unicode emoji reactions on Google Chat messages.',
        SemanticAlias: 'React',
        RiskLevel: 'LocalMutation',
        SupportsUndo: true,
        Params: [],
      },
    ];
  }
  if (dc === 'LocalJsonMultiSource') {
    return [
      {
        ActionKey: 'local.moveToFolder',
        DisplayName: 'Move to Folder',
        Description: 'Move thread to a local folder.',
        SemanticAlias: 'MoveBucket',
        RiskLevel: 'LocalMutation',
        SupportsUndo: true,
        Params: [],
      },
      {
        ActionKey: 'local.setFlag',
        DisplayName: 'Flag for Follow-Up',
        Description: 'Flag thread for follow-up.',
        SemanticAlias: 'FlagForFollowUp',
        RiskLevel: 'LocalMutation',
        SupportsUndo: true,
        Params: [],
      },
      {
        ActionKey: 'local.setCategories',
        DisplayName: 'Sync Categories',
        Description: 'Sync categories to local overlay.',
        SemanticAlias: 'SyncCategory',
        RiskLevel: 'LocalMutation',
        SupportsUndo: true,
        Params: [],
      },
      {
        ActionKey: 'local.addReaction',
        DisplayName: 'Emoji Reactions',
        Description: 'Toggle emoji reactions.',
        SemanticAlias: 'React',
        RiskLevel: 'LocalMutation',
        SupportsUndo: true,
        Params: [],
      },
    ];
  }
  return [];
}

/** Recognized vendor icon keys for crisp inline SVG channel badges. */
export type InboxVendorIconKind =
  | 'notifications'
  | 'outlook'
  | 'gmail'
  | 'teams'
  | 'slack'
  | 'google-chat'
  | 'calendar'
  | 'collab'
  | 'shared'
  | 'community'
  | 'default';

/** Resolve the crisp SVG vendor icon key for a channel or thread. */
export function ResolveVendorIconKind(input: {
  ChannelDriverClass?: string | null;
  DriverClass?: string | null;
  ChannelDisplayName?: string | null;
  DisplayName?: string | null;
  SourceChannelKind?: InboxSourceChannelKind | null;
}): InboxVendorIconKind {
  const dc = (input.ChannelDriverClass ?? input.DriverClass ?? '').trim();
  const label = (input.ChannelDisplayName ?? input.DisplayName ?? '').trim().toLowerCase();
  const kind = input.SourceChannelKind;
  if (kind === 'Notifications' || dc === INBOX_NOTIFICATIONS_DRIVER_CLASS || label === 'notifications') return 'notifications';
  if (kind === 'Teams' || dc === 'TeamsDelegatedChat' || dc === 'TeamsDelegatedChannels' || label.includes('teams')) return 'teams';
  if (dc === 'GoogleChat' || label.includes('google chat')) return 'google-chat';
  if (dc === 'GmailOAuth' || dc === 'Gmail' || label.includes('gmail')) return 'gmail';
  if (kind === 'Slack' || label.includes('slack')) return 'slack';
  if (kind === 'Calendar' || label.includes('calendar')) return 'calendar';
  if (kind === 'Collaboration' || dc === 'MJCollaboration' || label.includes('collaboration')) return 'collab';
  if (dc === 'SharedMailbox' || kind === 'Shared Mailbox' || label.includes('shared mailbox')) return 'shared';
  if (dc === 'BizAppsCommunityForum' || kind === 'Community' || label.includes('community') || label.includes('forum')) return 'community';
  if (dc === 'OutlookGraph' || kind === 'Email' || label.includes('outlook') || label.includes('email') || label.includes('mail')) return 'outlook';
  return 'default';
}

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgNode<K extends keyof SVGElementTagNameMap>(
  doc: Document,
  tag: K,
  attrs: Record<string, string>,
): SVGElementTagNameMap[K] {
  const el = doc.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, v);
  }
  return el;
}

/**
 * Create a crisp 14–16px inline SVG vendor icon using DOM SVG APIs (zero innerHTML) and
 * semantic CSS token classes so icons adapt cleanly across light & dark themes.
 */
export function CreateVendorChannelIcon(
  doc: Document,
  kind: InboxVendorIconKind,
  sizePx = 15,
): SVGSVGElement {
  const svg = svgNode(doc, 'svg', {
    width: String(sizePx),
    height: String(sizePx),
    viewBox: '0 0 16 16',
    fill: 'none',
    'aria-hidden': 'true',
    focusable: 'false',
  });
  svg.setAttribute('class', 'mj-inbox-vendor-icon mj-inbox-vendor-icon--' + kind);
  svg.dataset['vendor'] = kind;

  switch (kind) {
    case 'notifications': {
      svg.append(
        svgNode(doc, 'path', {
          d: 'M8 2.1C5.7 2.1 4.1 3.8 4.1 6.1V8.8L2.8 10.7C2.6 11 2.8 11.4 3.2 11.4H12.8C13.2 11.4 13.4 11 13.2 10.7L11.9 8.8V6.1C11.9 3.8 10.3 2.1 8 2.1Z',
          stroke: 'currentColor',
          'stroke-width': '1.35',
          'stroke-linejoin': 'round',
          fill: 'currentColor',
          'fill-opacity': '0.16',
        }),
        svgNode(doc, 'path', {
          d: 'M6.4 12.6C6.7 13.5 7.3 14 8 14C8.7 14 9.3 13.5 9.6 12.6',
          stroke: 'currentColor',
          'stroke-width': '1.35',
          'stroke-linecap': 'round',
        }),
      );
      break;
    }
    case 'outlook': {
      svg.append(
        svgNode(doc, 'rect', { x: '4.5', y: '3', width: '10', height: '10', rx: '2', stroke: 'currentColor', 'stroke-width': '1.35', opacity: '0.78' }),
        svgNode(doc, 'path', { d: 'M5 4.8L9.5 8.2L14 4.8', stroke: 'currentColor', 'stroke-width': '1.3', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', opacity: '0.78' }),
        svgNode(doc, 'rect', { x: '1.2', y: '4.2', width: '7.6', height: '7.6', rx: '1.8', fill: 'currentColor' }),
        svgNode(doc, 'circle', { cx: '5', cy: '8', r: '2.05', stroke: 'var(--mj-inbox-bg-surface)', 'stroke-width': '1.35' }),
      );
      break;
    }
    case 'gmail': {
      svg.append(
        svgNode(doc, 'rect', { x: '1.8', y: '3.2', width: '12.4', height: '9.6', rx: '1.8', fill: 'currentColor', 'fill-opacity': '0.14', stroke: 'currentColor', 'stroke-width': '1.35' }),
        svgNode(doc, 'path', { d: 'M2.6 4.6L8 8.8L13.4 4.6', stroke: 'currentColor', 'stroke-width': '1.45', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }),
      );
      break;
    }
    case 'teams': {
      svg.append(
        svgNode(doc, 'circle', { cx: '11.8', cy: '5.2', r: '1.6', fill: 'currentColor', opacity: '0.75' }),
        svgNode(doc, 'path', { d: 'M9.5 12.6V9.3C9.5 8.4 10.2 7.7 11.1 7.7H12.9C13.8 7.7 14.5 8.4 14.5 9.3V11.3C14.5 12.1 13.8 12.6 13 12.6H9.5Z', fill: 'currentColor', opacity: '0.68' }),
        svgNode(doc, 'rect', { x: '1.2', y: '3.6', width: '8.6', height: '8.8', rx: '2', fill: 'currentColor' }),
        svgNode(doc, 'path', { d: 'M3.6 6.2H7.4M5.5 6.2V10.2', stroke: 'var(--mj-inbox-bg-surface)', 'stroke-width': '1.5', 'stroke-linecap': 'round' }),
      );
      break;
    }
    case 'slack': {
      svg.append(
        svgNode(doc, 'path', { d: 'M6 2.5L4.8 13.5M11.2 2.5L10 13.5M2.6 6H13.4M2.2 10H13', stroke: 'currentColor', 'stroke-width': '1.6', 'stroke-linecap': 'round' }),
      );
      break;
    }
    case 'google-chat': {
      svg.append(
        svgNode(doc, 'path', {
          d: 'M3.2 2.6H12.8C13.6 2.6 14.2 3.2 14.2 4V10C14.2 10.8 13.6 11.4 12.8 11.4H6.1L3.3 13.8C2.9 14.1 2.4 13.8 2.4 13.3V4C2.4 3.2 2.8 2.6 3.2 2.6Z',
          fill: 'currentColor',
          'fill-opacity': '0.18',
          stroke: 'currentColor',
          'stroke-width': '1.35',
          'stroke-linejoin': 'round',
        }),
        svgNode(doc, 'path', {
          d: 'M5.3 6.2H10.9M5.3 8.5H8.8',
          stroke: 'currentColor',
          'stroke-width': '1.35',
          'stroke-linecap': 'round',
        }),
      );
      break;
    }
    case 'calendar': {
      svg.append(
        svgNode(doc, 'rect', { x: '2', y: '3.2', width: '12', height: '10.8', rx: '2', stroke: 'currentColor', 'stroke-width': '1.4' }),
        svgNode(doc, 'path', { d: 'M5.2 1.8V4.2M10.8 1.8V4.2M2.3 6.6H13.7', stroke: 'currentColor', 'stroke-width': '1.4', 'stroke-linecap': 'round' }),
        svgNode(doc, 'rect', { x: '5', y: '8.6', width: '2.2', height: '2.2', rx: '0.5', fill: 'currentColor' }),
        svgNode(doc, 'rect', { x: '8.8', y: '8.6', width: '2.2', height: '2.2', rx: '0.5', fill: 'currentColor', opacity: '0.65' }),
      );
      break;
    }
    case 'collab': {
      svg.append(
        svgNode(doc, 'rect', { x: '1.8', y: '2.2', width: '12.4', height: '11.6', rx: '3', fill: 'currentColor' }),
        svgNode(doc, 'path', { d: 'M4.4 10.6V5.6L7.1 8.6L9.8 5.6V10.6M11.6 5.6V9.2C11.6 10.1 11 10.7 10.2 10.7', stroke: 'var(--mj-inbox-bg-surface)', 'stroke-width': '1.35', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }),
      );
      break;
    }
    case 'shared': {
      svg.append(
        svgNode(doc, 'rect', { x: '2', y: '3', width: '12', height: '10', rx: '2', stroke: 'currentColor', 'stroke-width': '1.4' }),
        svgNode(doc, 'path', { d: 'M2.3 8.8H5.6L6.7 10.4H9.3L10.4 8.8H13.7', stroke: 'currentColor', 'stroke-width': '1.35', 'stroke-linejoin': 'round' }),
      );
      break;
    }
    case 'community': {
      svg.append(
        svgNode(doc, 'path', { d: 'M2.5 3.5H13.5V10.5H7.2L4.2 13V10.5H2.5V3.5Z', stroke: 'currentColor', 'stroke-width': '1.4', 'stroke-linejoin': 'round' }),
      );
      break;
    }
    default: {
      svg.append(
        svgNode(doc, 'rect', { x: '2', y: '3.2', width: '12', height: '9.6', rx: '2', stroke: 'currentColor', 'stroke-width': '1.4' }),
        svgNode(doc, 'path', { d: 'M2.6 4.4L8 8.4L13.4 4.4', stroke: 'currentColor', 'stroke-width': '1.35', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }),
      );
      break;
    }
  }
  return svg;
}

/**
 * Lazily hydrate an avatar element with a resolved external profile photo <img>,
 * keeping the deterministic colored initials as seamless fallback on miss or load error.
 */
export function AttachLazyAvatarPhoto(
  avatarEl: HTMLElement,
  accountID: string | null | undefined,
  userIdentifier: string | null | undefined,
  resolver?: (accountID: string, userIdentifier: string) => Promise<string | null>,
  altText = '',
): void {
  if (!resolver) return;
  const acct = (accountID ?? '').trim();
  const ident = (userIdentifier ?? '').trim();
  if (!acct || !ident) return;

  const fallbackText = avatarEl.textContent ?? '';
  void resolver(acct, ident)
    .then((dataUrl) => {
      if (!dataUrl || !avatarEl.isConnected) return;
      const trimmed = dataUrl.trim();
      if (!/^data:image\/(jpeg|jpg|png|gif|webp|avif);base64,/i.test(trimmed) && !/^https?:\/\//i.test(trimmed)) {
        return;
      }
      const doc = avatarEl.ownerDocument;
      const img = doc.createElement('img');
      img.className = 'mj-inbox-avatar-img';
      img.src = trimmed;
      img.alt = altText;
      img.decoding = 'async';
      img.referrerPolicy = 'no-referrer';
      img.addEventListener('error', () => {
        if (!avatarEl.isConnected) return;
        avatarEl.dataset['hasPhoto'] = 'false';
        avatarEl.textContent = fallbackText;
      }, { once: true });
      avatarEl.dataset['hasPhoto'] = 'true';
      avatarEl.replaceChildren(img);
    })
    .catch(() => {
      // Keep deterministic initials fallback silently.
    });
}

/**
 * Extract deduplicated non-self participants from a thread (using `Participants`, `AudienceRecipients`,
 * and committed messages) for 1:1 DM avatar photos and 2/3/4-quadrant composite group avatars.
 */
export function ResolveThreadNonSelfParticipants(
  thread: Pick<
    InboxThreadModel,
    'Participants' | 'AudienceRecipients' | 'Messages' | 'SenderName' | 'SenderAddress'
  >,
  currentUserAddresses?: ReadonlyArray<string>,
): InboxParticipantModel[] {
  const selfSet = new Set<string>();
  for (const addr of currentUserAddresses ?? []) {
    const cleaned = addr.trim().toLowerCase();
    if (cleaned) selfSet.add(cleaned);
  }
  for (const p of thread.Participants ?? []) {
    if (p.IsSelf && p.Address?.trim()) selfSet.add(p.Address.trim().toLowerCase());
  }

  const out: InboxParticipantModel[] = [];
  const seenKeys = new Set<string>();
  const addCandidate = (p: InboxParticipantModel): void => {
    if (p.IsSelf || p.Role === 'BCC') return;
    const rawAddr = (p.Address ?? '').trim();
    const isUuidAddr = IsUuidIdentifier(rawAddr);
    const cleanAddr = rawAddr && !isUuidAddr ? rawAddr : '';
    const cleanUid = (p.ExternalUserID ?? '').trim() || (isUuidAddr ? rawAddr : '');
    const cleanName = (p.Name && !IsUuidIdentifier(p.Name) ? p.Name.trim() : '') || cleanAddr;
    if (!cleanName && !cleanAddr && !cleanUid) return;
    if (cleanAddr && selfSet.has(cleanAddr.toLowerCase())) return;
    const key = (cleanAddr || cleanUid || cleanName).toLowerCase();
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    out.push({
      Name: cleanName || cleanAddr || 'Participant',
      Address: cleanAddr,
      ExternalUserID: cleanUid || null,
      IsExternal: Boolean(p.IsExternal),
    });
  };

  for (const p of thread.Participants ?? []) addCandidate(p);
  for (const p of thread.AudienceRecipients ?? []) addCandidate(p);
  for (const msg of thread.Messages ?? []) {
    if (msg.Direction === 'Outbound' || msg.IsDraft) continue;
    addCandidate({
      Name: msg.SenderName,
      Address: msg.SenderAddress,
      ExternalUserID: msg.SenderExternalUserID ?? null,
      IsExternal: Boolean(msg.IsExternalAudience),
    });
  }
  return out;
}

/** Resolve the best lookup identifier (`email` or `ExternalUserID`) for fetching a participant's profile photo. */
export function ResolveParticipantAvatarLookupId(
  participant: Pick<InboxParticipantModel, 'Address' | 'ExternalUserID'>,
): string | null {
  const addr = (participant.Address ?? '').trim();
  if (addr && !IsUuidIdentifier(addr) && addr.includes('@')) {
    return addr;
  }
  const uid = (participant.ExternalUserID ?? '').trim();
  if (uid) return uid;
  return addr && IsUuidIdentifier(addr) ? addr : null;
}

function findMatchingParticipantAvatarLookupId(
  participants: ReadonlyArray<InboxParticipantModel> | null | undefined,
  normalizedAddr: string,
  normalizedNames: ReadonlyArray<string>,
): string | null {
  if (!participants || participants.length === 0) return null;
  if (normalizedAddr) {
    for (const pt of participants) {
      if ((pt.Address ?? '').trim().toLowerCase() === normalizedAddr) {
        const id = ResolveParticipantAvatarLookupId(pt);
        if (id) return id;
      }
    }
  }
  if (normalizedNames.length > 0) {
    let matchedId: string | null = null;
    let matchedIdLower = '';
    for (const pt of participants) {
      const ptName = (pt.Name ?? '').trim().toLowerCase();
      if (!ptName || !normalizedNames.includes(ptName)) continue;
      const id = ResolveParticipantAvatarLookupId(pt);
      // Ambiguous duplicate display name (either conflicting lookup IDs or an unidentifiable namesake):
      // fail closed to initials rather than risking the wrong person's photo.
      if (!id) {
        return null;
      }
      const idLower = id.toLowerCase();
      if (matchedIdLower && matchedIdLower !== idLower) {
        return null;
      }
      matchedId = id;
      matchedIdLower = idLower;
    }
    if (matchedId) return matchedId;
  }
  return null;
}

/**
 * Resolve the best profile-photo lookup identifier (`email` or `ExternalUserID` / AAD user ID)
 * for a single message's sender, with optional fallback to the parent thread's participant roster.
 */
export function ResolveMessageSenderAvatarLookupId(
  message: Pick<InboxMessageModel, 'SenderName' | 'SenderAddress' | 'SenderExternalUserID'>,
  thread?: Pick<InboxThreadModel, 'Participants' | 'AudienceRecipients'> | null,
): string | null {
  const rawAddr = (message.SenderAddress ?? '').trim();
  if (rawAddr && !IsUuidIdentifier(rawAddr) && rawAddr.includes('@')) {
    return rawAddr;
  }
  const extId = (message.SenderExternalUserID ?? '').trim();
  if (extId) return extId;
  if (rawAddr && IsUuidIdentifier(rawAddr)) {
    return rawAddr;
  }
  if (thread) {
    const normalizedName = (message.SenderName ?? '').trim().toLowerCase();
    const names = normalizedName ? [normalizedName] : [];
    const combinedParticipants = [
      ...(thread.Participants ?? []),
      ...(thread.AudienceRecipients ?? []),
    ];
    const fromParticipants = findMatchingParticipantAvatarLookupId(
      combinedParticipants,
      rawAddr.toLowerCase(),
      names,
    );
    if (fromParticipants) return fromParticipants;
  }
  return null;
}

/**
 * Resolve the best external profile-photo lookup identifier (`email` or `ExternalUserID` / AAD user ID)
 * for a thread's primary sender using the exact same lookup pipeline as the right-pane message cards:
 * 1. Non-UUID email `thread.SenderAddress` (contains `@`)
 * 2. Explicit `thread.SenderExternalUserID` (or UUID `thread.SenderAddress`)
 * 3. Unambiguous matching participant in `thread.Participants` / `thread.AudienceRecipients` via {@link ResolveParticipantAvatarLookupId}
 * 4. Unambiguous matching hydrated message in `thread.Messages` via {@link ResolveMessageSenderAvatarLookupId}
 */
export function ResolveThreadSenderAvatarLookupId(
  thread: Pick<
    InboxThreadModel,
    'SenderName' | 'SenderAddress' | 'SenderExternalUserID' | 'Participants' | 'AudienceRecipients' | 'Messages'
  >,
  displaySenderName?: string | null,
): string | null {
  const rawAddr = (thread.SenderAddress ?? '').trim();
  if (rawAddr && !IsUuidIdentifier(rawAddr) && rawAddr.includes('@')) {
    return rawAddr;
  }
  const extId = (thread.SenderExternalUserID ?? '').trim();
  if (extId) return extId;
  if (rawAddr && IsUuidIdentifier(rawAddr)) {
    return rawAddr;
  }

  const normalizedAddr = rawAddr.toLowerCase();
  const normalizedNames: string[] = [];
  for (const candidate of [displaySenderName, thread.SenderName]) {
    const cleaned = (candidate ?? '').trim().toLowerCase();
    if (cleaned && !normalizedNames.includes(cleaned)) {
      normalizedNames.push(cleaned);
    }
  }

  const combinedParticipants = [
    ...(thread.Participants ?? []),
    ...(thread.AudienceRecipients ?? []),
  ];
  const fromParticipants = findMatchingParticipantAvatarLookupId(
    combinedParticipants,
    normalizedAddr,
    normalizedNames,
  );
  if (fromParticipants) {
    return fromParticipants;
  }

  const messages = thread.Messages ?? [];
  let matchedByNameId: string | null = null;
  let matchedByNameIdLower = '';
  let nameMatchAmbiguous = false;
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (!msg || msg.IsDraft || msg.OutboxState === 'Cancelled') continue;
    const msgAddr = (msg.SenderAddress ?? '').trim().toLowerCase();
    const msgName = (msg.SenderName ?? '').trim().toLowerCase();
    const matchesAddr = Boolean(normalizedAddr && msgAddr === normalizedAddr);
    if (matchesAddr) {
      const msgLookupId = ResolveMessageSenderAvatarLookupId(msg);
      if (msgLookupId) return msgLookupId;
      continue;
    }
    const matchesName = Boolean(msgName && normalizedNames.includes(msgName));
    if (!matchesName) continue;
    const msgLookupId = ResolveMessageSenderAvatarLookupId(msg);
    if (!msgLookupId) {
      nameMatchAmbiguous = true;
      continue;
    }
    const idLower = msgLookupId.toLowerCase();
    if (matchedByNameIdLower && matchedByNameIdLower !== idLower) {
      nameMatchAmbiguous = true;
      continue;
    }
    matchedByNameId = msgLookupId;
    matchedByNameIdLower = idLower;
  }

  return !nameMatchAmbiguous ? matchedByNameId : null;
}

const SAFE_THREAD_ICON_DATA_RE = /^data:image\/(jpeg|jpg|png|gif|webp|avif);base64,/i;

/**
 * Validate and resolve a thread's custom channel/chat icon URL (`ChannelIconUrl` or `ThreadAvatarUrl`).
 * Inspects each candidate independently so an empty or unsafe `ChannelIconUrl` still falls back
 * cleanly to a valid `ThreadAvatarUrl`. Permits only `https://` URLs and safe raster base64 data URLs.
 */
export function ResolveSafeThreadIconUrl(
  thread: Pick<InboxThreadModel, 'ChannelIconUrl' | 'ThreadAvatarUrl'>,
): string | null {
  for (const candidate of [thread.ChannelIconUrl, thread.ThreadAvatarUrl]) {
    const trimmed = (candidate ?? '').trim();
    if (!trimmed) continue;
    if (/^https:\/\//i.test(trimmed) || SAFE_THREAD_ICON_DATA_RE.test(trimmed)) {
      return trimmed;
    }
  }
  return null;
}

/**
 * Render a crisp Teams-style rounded-square channel/team logo thumbnail with automatic
 * `onerror` fallback to a caller-supplied fallback node (e.g. vendor icon).
 */
export function CreateChannelIconThumbnail(
  doc: Document,
  iconUrl: string,
  altText: string,
  sizePx: number,
  fallbackFactory: () => Element,
  testId = 'inbox-channel-eyebrow-icon',
): HTMLElement {
  const wrap = CreateEl(doc, 'span', 'mj-inbox-channel-eyebrow-icon');
  wrap.dataset['testid'] = testId;
  wrap.dataset['hasPhoto'] = 'true';
  wrap.setAttribute('aria-hidden', 'true');
  wrap.style.width = `${sizePx}px`;
  wrap.style.height = `${sizePx}px`;
  const img = doc.createElement('img');
  img.className = 'mj-inbox-avatar-img';
  img.src = iconUrl;
  img.alt = altText;
  img.decoding = 'async';
  img.referrerPolicy = 'no-referrer';
  img.addEventListener(
    'error',
    () => {
      if (!wrap.isConnected) return;
      wrap.replaceWith(fallbackFactory());
    },
    { once: true },
  );
  wrap.appendChild(img);
  return wrap;
}

/**
 * Build a rich thread avatar element for the thread list and chat header:
 * - Explicit `ChannelIconUrl` / `ThreadAvatarUrl` when provided by the channel (Teams rounded-square framing + fallback)
 * - 1:1 chat DMs: the other participant's actual avatar photo (with crisp initials fallback)
 * - Multi-person chat groups (2, 3, or 4+ non-self peers): Teams-style 2-, 3-, or 4-quadrant composite avatar
 * - Standard email threads: sender's avatar photo (with initials fallback)
 */
export function BuildThreadAvatarElement(
  doc: Document,
  thread: InboxThreadModel,
  resolver?: (accountID: string, userIdentifier: string) => Promise<string | null>,
  options?: {
    CurrentUserAddresses?: ReadonlyArray<string>;
    ChannelTypes?: ReadonlyArray<InboxChannelTypeModel>;
    Size?: 'list' | 'header';
  },
): HTMLElement {
  const size = options?.Size ?? 'list';
  if (IsNotificationThread(thread)) {
    const notifAvatar = CreateEl(doc, 'span', 'mj-inbox-avatar mj-inbox-notification-avatar');
    notifAvatar.dataset['size'] = size;
    notifAvatar.dataset['priority'] = (thread.NotificationPriority ?? 'Normal').toLowerCase();
    notifAvatar.dataset['testid'] = 'inbox-notification-avatar';
    notifAvatar.setAttribute('aria-hidden', 'true');
    const rawColor = (thread.NotificationColor ?? '').trim();
    if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(rawColor)) {
      notifAvatar.style.setProperty('--mj-notif-type-color', rawColor);
      notifAvatar.dataset['hasTypeColor'] = 'true';
    }
    // Mirrors NormalizeNotificationIconClass from @memberjunction/notifications-core
    // (kept inline so inbox-core remains decoupled with zero dependency on notifications-core).
    const rawIcon = (thread.NotificationIconClass ?? '').trim();
    const rawTokens = rawIcon ? rawIcon.split(/\s+/).filter(Boolean) : [];
    const safeTokens =
      rawTokens.length > 0 && rawTokens.every((token) => /^[a-z0-9-]+$/i.test(token)) ? rawTokens : [];
    const freeStylePrefixes = new Set(['fa-solid', 'fa-regular', 'fa-brands', 'fas', 'far', 'fab']);
    const proStylePrefixes = new Set(['fa-light', 'fa-thin', 'fa-duotone', 'fa-sharp', 'fal', 'fat', 'fad']);
    const compoundProStylePattern = /^fa-(?:sharp|duotone|light|thin)(?:-(?:solid|regular|light|thin|duotone))+$/i;
    let styleToken: string | null = null;
    const glyphTokens: string[] = [];
    for (const token of safeTokens) {
      const lower = token.toLowerCase();
      if (freeStylePrefixes.has(lower)) {
        styleToken = lower;
      } else if (proStylePrefixes.has(lower) || compoundProStylePattern.test(lower) || lower === 'fa') {
        styleToken = styleToken ?? 'fa-solid';
      } else if (lower.startsWith('fa-')) {
        glyphTokens.push(lower);
      }
    }
    const iconClass = glyphTokens.length > 0 ? `${styleToken ?? 'fa-solid'} ${glyphTokens.join(' ')}` : 'fa-solid fa-bell';
    const iconEl = CreateEl(doc, 'i', iconClass);
    iconEl.setAttribute('aria-hidden', 'true');
    notifAvatar.appendChild(iconEl);
    return notifAvatar;
  }
  const rawIconUrl = ResolveSafeThreadIconUrl(thread);
  if (rawIconUrl) {
    const iconAvatar = CreateEl(doc, 'span', 'mj-inbox-avatar mj-inbox-channel-icon-avatar');
    iconAvatar.dataset['hasPhoto'] = 'true';
    iconAvatar.dataset['size'] = size;
    iconAvatar.dataset['testid'] = 'inbox-thread-channel-icon-avatar';
    iconAvatar.setAttribute('aria-hidden', 'true');
    const img = doc.createElement('img');
    img.className = 'mj-inbox-avatar-img';
    img.src = rawIconUrl;
    img.alt = thread.Subject || thread.SenderName;
    img.decoding = 'async';
    img.referrerPolicy = 'no-referrer';
    img.addEventListener(
      'error',
      () => {
        if (!iconAvatar.isConnected) return;
        const fallback = BuildThreadAvatarElement(
          doc,
          { ...thread, ChannelIconUrl: null, ThreadAvatarUrl: null },
          resolver,
          options,
        );
        iconAvatar.replaceWith(fallback);
      },
      { once: true },
    );
    iconAvatar.appendChild(img);
    return iconAvatar;
  }

  const caps = ResolveThreadCapabilities(thread, options?.ChannelTypes);
  const isChatLike = IsChatConversationModel(caps);

  if (isChatLike) {
    const peers = ResolveThreadNonSelfParticipants(thread, options?.CurrentUserAddresses);
    if (peers.length >= 2) {
      const shown = peers.slice(0, 4);
      const count = shown.length;
      const composite = CreateEl(doc, 'span', 'mj-inbox-composite-avatar');
      composite.dataset['count'] = String(count);
      composite.dataset['size'] = size;
      composite.dataset['testid'] = 'inbox-composite-avatar';
      composite.setAttribute('aria-hidden', 'true');
      for (const peer of shown) {
        const cell = CreateEl(
          doc,
          'span',
          'mj-inbox-composite-avatar-cell',
          ExtractInitials(peer.Name || peer.Address),
        );
        cell.dataset['tone'] = String(ResolveAvatarToneIndex(peer.Address || peer.ExternalUserID || peer.Name));
        const lookupId = ResolveParticipantAvatarLookupId(peer);
        AttachLazyAvatarPhoto(cell, thread.AccountID, lookupId, resolver, peer.Name);
        composite.appendChild(cell);
      }
      return composite;
    }

    if (peers.length === 1) {
      const peer = peers[0]!;
      const dmAvatar = CreateEl(doc, 'span', 'mj-inbox-avatar', ExtractInitials(peer.Name || peer.Address));
      dmAvatar.dataset['tone'] = String(ResolveAvatarToneIndex(peer.Address || peer.ExternalUserID || peer.Name));
      dmAvatar.dataset['avatarMode'] = 'dm-photo';
      dmAvatar.dataset['size'] = size;
      dmAvatar.dataset['testid'] = 'inbox-dm-avatar';
      dmAvatar.setAttribute('aria-hidden', 'true');
      const lookupId = ResolveParticipantAvatarLookupId(peer);
      AttachLazyAvatarPhoto(dmAvatar, thread.AccountID, lookupId, resolver, peer.Name);
      return dmAvatar;
    }
  }

  // Standard email or single-sender fallback
  const resolvedDisplaySender = ResolveThreadDisplaySenderName(
    thread.SenderName,
    thread.SenderAddress,
    thread.Subject,
  );
  const hasRealSenderAddress = Boolean(
    thread.SenderAddress && !IsUuidIdentifier(thread.SenderAddress) && thread.SenderAddress.includes('@'),
  );
  if (!hasRealSenderAddress && IsFallbackSenderName(resolvedDisplaySender)) {
    const fallbackKind: InboxFallbackSenderKind = ResolveFallbackThreadSender(thread.Subject).Kind;
    const iconClass =
      fallbackKind === 'auto-reply'
        ? 'fa-solid fa-reply'
        : fallbackKind === 'system'
          ? 'fa-solid fa-envelope'
          : 'fa-solid fa-user';
    const fallbackAvatar = CreateEl(doc, 'span', 'mj-inbox-avatar mj-inbox-fallback-sender-avatar');
    fallbackAvatar.dataset['tone'] = String(ResolveAvatarToneIndex(resolvedDisplaySender));
    fallbackAvatar.dataset['size'] = size;
    fallbackAvatar.dataset['fallbackSender'] = fallbackKind;
    fallbackAvatar.setAttribute('aria-hidden', 'true');
    const iconEl = CreateEl(doc, 'i', iconClass);
    iconEl.setAttribute('aria-hidden', 'true');
    fallbackAvatar.appendChild(iconEl);
    return fallbackAvatar;
  }

  const fallbackSenderLabel = resolvedDisplaySender || thread.SenderAddress || thread.Subject || '';
  const avatar = CreateEl(doc, 'span', 'mj-inbox-avatar', ExtractInitials(fallbackSenderLabel));
  avatar.dataset['tone'] = String(
    ResolveAvatarToneIndex(thread.SenderAddress || thread.SenderExternalUserID || fallbackSenderLabel),
  );
  avatar.dataset['size'] = size;
  avatar.setAttribute('aria-hidden', 'true');
  const senderLookupId = ResolveThreadSenderAvatarLookupId(thread, resolvedDisplaySender);
  AttachLazyAvatarPhoto(avatar, thread.AccountID, senderLookupId, resolver, fallbackSenderLabel);
  return avatar;
}

/** Format a compact singular/plural label for cross-system discrepancy counts in the thread header pill. */
export function FormatDiscrepancyConflictCountLabel(count: number): string {
  const safeCount = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
  return `${safeCount} cross-system ${safeCount === 1 ? 'conflict' : 'conflicts'}`;
}

/** Format a compact singular/plural label for the collapsible discrepancy disclosure in the Connected Records rail. */
export function FormatDiscrepancyFieldNoteLabel(count: number): string {
  const safeCount = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
  return `${safeCount} field ${safeCount === 1 ? 'note' : 'notes'}`;
}
