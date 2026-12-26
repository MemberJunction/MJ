/**
 * Shared L1 Vanilla DOM helpers: safe element creation, tracked listener cleanup,
 * relative time formatting, initials, friendly end-user display formatters,
 * and sandboxed HTML iframe builder.
 */

import type {
  InboxChannelTypeModel,
  InboxPromotionSinkModel,
  InboxSourceChannelKind,
  InboxThreadModel,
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

/** Extract two-letter uppercase avatar initials from a display name. */
export function ExtractInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return (parts[0] ?? '?').slice(0, 2).toUpperCase();
  const first = parts[0]?.[0] ?? '';
  const last = parts[parts.length - 1]?.[0] ?? '';
  return `${first}${last}`.toUpperCase();
}

const MIN_SANDBOX_FRAME_HEIGHT_PX = 220; // ensures short emails and signatures remain visible without inner clipping
const MAX_SANDBOX_FRAME_HEIGHT_PX = 1200; // generous ceiling for HTML newsletters & GitHub/Stripe cards while keeping page scroll usable
const SANDBOX_LINE_HEIGHT_PX = 22; // matches 14px * 1.55 line-height inside sandboxed email body
const SANDBOX_FRAME_VERTICAL_PADDING_PX = 64; // accounts for body margins and card padding inside iframe
const SANDBOX_CHARS_PER_LINE = 78; // approximate readable line width inside reader pane
const SANDBOX_IMAGE_HEIGHT_ESTIMATE_PX = 140; // approximate vertical space contributed by embedded inline images
const SANDBOX_TABLE_ROW_HEIGHT_PX = 28; // approximate vertical space per HTML email layout table row

function estimateSandboxedHtmlHeightPx(rawHtml: string): number {
  const imgCount = (rawHtml.match(/<\s*img\b/gi) ?? []).length;
  const trCount = (rawHtml.match(/<\s*tr\b/gi) ?? []).length;
  const withBreaks = rawHtml
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\/\s*(p|div|li|tr|h[1-6]|blockquote|section|article|hr)\s*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  const lines = withBreaks.split(/\r?\n/);
  let visualLines = 0;
  for (const line of lines) {
    const trimmed = line.replace(/\s+/g, ' ').trim();
    if (trimmed.length > 0) {
      visualLines += Math.ceil(trimmed.length / SANDBOX_CHARS_PER_LINE);
    }
  }
  const textHeight = visualLines * SANDBOX_LINE_HEIGHT_PX;
  const layoutHeight = Math.min(trCount, 24) * SANDBOX_TABLE_ROW_HEIGHT_PX + Math.min(imgCount, 4) * SANDBOX_IMAGE_HEIGHT_ESTIMATE_PX;
  const estimated = Math.max(textHeight, layoutHeight) + SANDBOX_FRAME_VERTICAL_PADDING_PX;
  return Math.max(MIN_SANDBOX_FRAME_HEIGHT_PX, Math.min(MAX_SANDBOX_FRAME_HEIGHT_PX, estimated));
}

/**
 * Belt-and-suspenders HTML sanitizer applied before loading email HTML into a strict
 * sandboxed iframe. Strips scripts, active embeds, inline event handlers, and `javascript:` URLs,
 * and enforces `target="_blank" rel="noopener noreferrer"` on anchor tags.
 */
export function SanitizeEmailHtml(rawHtml: string): string {
  let cleaned = rawHtml
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, '')
    .replace(/<\s*(?:iframe|object|embed|applet|form|base)\b[^>]*>[\s\S]*?<\/\s*(?:iframe|object|embed|applet|form|base)\s*>/gi, '')
    .replace(/<\s*(?:iframe|object|embed|applet|base)\b[^>]*\/?>/gi, '')
    .replace(/<\s*meta\b[^>]*http-equiv\s*=\s*["']?refresh["']?[^>]*>/gi, '')
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\b(href|src)\s*=\s*(["'])\s*(?:javascript|vbscript):[^"']*\2/gi, '$1=$2#$2');

  // Ensure every anchor opens safely in a new tab with noopener noreferrer.
  cleaned = cleaned.replace(/<a\b([^>]*)>/gi, (_match, attrs: string) => {
    const withoutTargetRel = attrs
      .replace(/\s+target\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
      .replace(/\s+rel\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
    return `<a${withoutTargetRel} target="_blank" rel="noopener noreferrer">`;
  });
  return cleaned;
}

/** Build a strict sandboxed `<iframe sandbox="allow-popups allow-popups-to-escape-sandbox">` for rich HTML email bodies. */
export function CreateSandboxedHtmlFrame(doc: Document, rawHtml: string, title: string): HTMLIFrameElement {
  const frame = doc.createElement('iframe');
  frame.className = 'mj-inbox-sandbox-frame';
  frame.setAttribute('sandbox', 'allow-popups allow-popups-to-escape-sandbox');
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.title = title;
  const sanitized = SanitizeEmailHtml(rawHtml);
  frame.style.height = `${estimateSandboxedHtmlHeightPx(sanitized)}px`;
  // Render HTML emails on a crisp, light reading surface (like Apple Mail / Superhuman) so
  // real-world HTML emails (GitHub, Stripe, Outlook, newsletters) with hardcoded dark text
  // stay high-contrast and legible in both light and dark workspace themes.
  const cspMeta = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:;">`;
  const baseTag = `<base target="_blank">`;
  const resetStyle = `<style>
    html,body{margin:0;padding:0;background:#ffffff;color:#1e293b;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:14px;line-height:1.6;-webkit-font-smoothing:antialiased;}
    body{padding:16px 20px;overflow-wrap:anywhere;word-break:break-word;}
    a{color:#2563eb;text-decoration:underline;text-underline-offset:2px;}
    img{max-width:100%;height:auto;}
    table{max-width:100%;border-collapse:collapse;}
    pre,code{white-space:pre-wrap;word-break:break-word;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12.5px;}
    blockquote{margin:10px 0;padding:4px 0 4px 12px;border-left:3px solid #cbd5e1;color:#475569;}
    hr{border:none;border-top:1px solid #e2e8f0;margin:14px 0;}
  </style>`;
  frame.srcdoc = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="color-scheme" content="light">${baseTag}${cspMeta}${resetStyle}</head><body>${sanitized}</body></html>`;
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

/** Determine whether the active DOM target is an editable form element. */
export function IsEditableDomTarget(target: EventTarget | null): boolean {
  if (!target || !(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName.toUpperCase();
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    target.isContentEditable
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
 * Format a channel type display name for end-user sidebar navigation, hiding raw
 * developer/fixture suffixes while preserving developer metadata inside the Plugins modal.
 */
export function FormatFriendlySidebarChannelName(
  channel: Pick<InboxChannelTypeModel, 'DisplayName' | 'DriverClass'>,
): string {
  const raw = channel.DisplayName.trim();
  if (
    channel.DriverClass === 'LocalJsonMultiSource' &&
    (!raw || /fixture/i.test(raw) || raw === 'LocalJsonMultiSource')
  ) {
    return 'Email, Slack & Teams';
  }
  const withoutOpenAppTag = raw.replace(/\s*\(\s*OpenApp\s*\)\s*$/i, '').trim();
  return withoutOpenAppTag || raw || 'Channel';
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
  const cleaned = thread.ChannelDisplayName.trim().replace(/\s*\(\s*OpenApp\s*\)\s*$/i, '').trim();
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
