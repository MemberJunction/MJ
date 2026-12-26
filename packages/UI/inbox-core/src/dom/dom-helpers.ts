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

const SAFE_CSS_COLOR_RE = /^[#a-zA-Z0-9(),.\s%-]+$/;
const MIN_SANDBOX_FRAME_HEIGHT_PX = 240; // ensures short emails and signatures remain visible without inner clipping
const MAX_SANDBOX_FRAME_HEIGHT_PX = 560; // bounds tall HTML newsletters while keeping reader scroll usable
const SANDBOX_LINE_HEIGHT_PX = 22; // matches 13.5px * 1.55 line-height inside sandboxed email body
const SANDBOX_FRAME_VERTICAL_PADDING_PX = 56; // accounts for body margins and paragraph spacing inside iframe
const SANDBOX_CHARS_PER_LINE = 74; // approximate readable line width inside reader pane

function estimateSandboxedHtmlHeightPx(rawHtml: string): number {
  const withBreaks = rawHtml
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\/\s*(p|div|li|tr|h[1-6]|blockquote)\s*>/gi, '\n\n')
    .replace(/<[^>]+>/g, ' ');
  const lines = withBreaks.split(/\r?\n/);
  let visualLines = 0;
  for (const line of lines) {
    const trimmed = line.replace(/\s+/g, ' ').trim();
    visualLines += trimmed.length === 0 ? 1 : Math.ceil(trimmed.length / SANDBOX_CHARS_PER_LINE);
  }
  const estimated = visualLines * SANDBOX_LINE_HEIGHT_PX + SANDBOX_FRAME_VERTICAL_PADDING_PX;
  return Math.max(MIN_SANDBOX_FRAME_HEIGHT_PX, Math.min(MAX_SANDBOX_FRAME_HEIGHT_PX, estimated));
}

function readSafeThemeCssVar(doc: Document, varName: string, fallback: string): string {
  const win = doc.defaultView;
  if (!win || typeof win.getComputedStyle !== 'function') {
    return fallback;
  }
  const target = doc.querySelector<HTMLElement>('[data-testid="inbox-workspace-root"]') ?? doc.documentElement;
  const raw = win.getComputedStyle(target).getPropertyValue(varName).trim();
  if (raw && SAFE_CSS_COLOR_RE.test(raw)) {
    return raw;
  }
  return fallback;
}

/** Build a strict sandboxed `<iframe sandbox="allow-popups allow-popups-to-escape-sandbox">` for rich HTML email bodies. */
export function CreateSandboxedHtmlFrame(doc: Document, rawHtml: string, title: string): HTMLIFrameElement {
  const frame = doc.createElement('iframe');
  frame.className = 'mj-inbox-sandbox-frame';
  frame.setAttribute('sandbox', 'allow-popups allow-popups-to-escape-sandbox');
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.title = title;
  frame.style.height = `${estimateSandboxedHtmlHeightPx(rawHtml)}px`;
  const isDark = doc.documentElement.getAttribute('data-theme') === 'dark';
  const textColor = readSafeThemeCssVar(doc, '--mj-inbox-text-primary', 'CanvasText');
  const bgColor = readSafeThemeCssVar(doc, '--mj-inbox-bg-surface', 'transparent');
  const linkColor = readSafeThemeCssVar(doc, '--mj-inbox-accent', 'LinkText');
  const cspMeta = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:;">`;
  const colorSchemeMeta = `<meta name="color-scheme" content="${isDark ? 'dark' : 'light'}">`;
  frame.srcdoc = `<!DOCTYPE html><html><head><meta charset="utf-8">${colorSchemeMeta}${cspMeta}<style>body{margin:12px;font-family:-apple-system,BlinkMacSystemFont,sans-serif;font-size:13.5px;line-height:1.55;color:${textColor};background:${bgColor};}a{color:${linkColor};}</style></head><body>${rawHtml}</body></html>`;
  return frame;
}

/** Case-insensitive ID equality helper for L0/L1 (zero MJ runtime dependency). */
export function InboxIdsEqual(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  if (!a || !b) return false;
  return a.trim().toLowerCase() === b.trim().toLowerCase();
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
