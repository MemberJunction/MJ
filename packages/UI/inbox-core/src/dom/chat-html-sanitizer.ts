/**
 * Strict-allowlist native DOM sanitizer, Teams/Slack quoted-reply extractor,
 * and inline entity hyperlink overlay for Chat Stream messages (ZERO `<iframe>`).
 *
 * Security model:
 * 1. Parses untrusted HTML inside an inert document (`DOMParser` or `createHTMLDocument`)
 *    where scripts never execute and external resources never fetch.
 * 2. Inspects untrusted nodes strictly through `Node.prototype` / `Element.prototype`
 *    accessors so DOM clobbering (`<form><input name="tagName">...`) can never hijack or crash traversal.
 * 3. Reconstructs fresh DOM nodes strictly via `doc.createElement` / `doc.createTextNode`
 *    (never copies raw attributes, never writes live `.innerHTML`, preventing mXSS).
 * 4. Drops active/dangerous subtrees completely (`script`, `style`, `svg`, `math`, `iframe`,
 *    `object`, `embed`, `form`, `img`, `template`, `noscript`, etc.).
 * 5. Restricts `<a href>` strictly to normalized `https://`, `http://`, and `mailto:` URLs
 *    with `target="_blank" rel="noopener noreferrer"`.
 */

import {
  ParsePlainTextQuotedReply,
  type InboxChatQuotedReplyModel,
} from '../engines/chat-stream.engine.js';
import type { InboxEntityLinkModel, InboxMessageModel } from '../types/inbox-models.js';
import { CreateBtn, CreateEl } from './dom-helpers.js';

/** Result returned by {@link ParseAndSanitizeChatMessage}. */
export interface SanitizedChatMessageContent {
  Fragment: DocumentFragment;
  QuotedReply: InboxChatQuotedReplyModel | null;
  HasBodyContent: boolean;
  StrippedImageCount: number;
  StrippedAttachmentTagCount: number;
  PlainTextSummary: string;
}

const DROPPED_SUBTREE_TAGS: ReadonlySet<string> = new Set([
  'script',
  'style',
  'noscript',
  'iframe',
  'frame',
  'frameset',
  'object',
  'embed',
  'applet',
  'form',
  'input',
  'textarea',
  'select',
  'button',
  'option',
  'optgroup',
  'base',
  'meta',
  'link',
  'head',
  'title',
  'svg',
  'math',
  'template',
  'audio',
  'video',
  'source',
  'track',
  'canvas',
  'map',
  'area',
  'picture',
  'portal',
  'dialog',
  'colgroup',
  'col',
]);

const ALLOWED_PASSTHROUGH_TAGS: ReadonlySet<string> = new Set([
  'p',
  'br',
  'strong',
  'b',
  'em',
  'i',
  'u',
  's',
  'del',
  'code',
  'pre',
  'ul',
  'ol',
  'li',
  'blockquote',
]);

const BLOCK_UNWRAP_TAGS: ReadonlySet<string> = new Set([
  'div',
  'section',
  'article',
  'header',
  'footer',
  'main',
  'aside',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'tr',
]);

const SKIP_ENTITY_OVERLAY_ANCESTORS: ReadonlySet<string> = new Set([
  'A',
  'BUTTON',
  'CODE',
  'PRE',
]);

const CONTROL_AND_WHITESPACE_RE = /[\u0000-\u001f\u007f]/;
const HTTP_WITH_AUTHORITY_RE = /^https?:\/\//i;
const BARE_URL_RE = /https?:\/\/[^\s<>()]+/gi;
const SKYPE_REPLY_ITEMTYPE_RE = /schema\.skype\.com\/reply/i;
const SKYPE_EMOJI_ITEMTYPE_RE = /schema\.skype\.com\/emoji/i;
const MENTION_ITEMTYPE_RE = /mention/i;
const RAW_HTML_FALLBACK_RE = /<\s*(?:img|p|div|span|attachment|blockquote|br|table|figure|picture)\b[^>]*>/i;
const WORD_CHAR_RE = /[A-Za-z0-9_]/;
const MAX_DOM_RECURSION_DEPTH = 48; // bounds deeply nested hostile HTML against stack overflow

interface SafeDomAccessors {
  GetNodeType?: (this: Node) => number;
  GetNodeName?: (this: Node) => string;
  GetFirstChild?: (this: Node) => ChildNode | null;
  GetNextSibling?: (this: Node) => ChildNode | null;
  GetTextContent?: (this: Node) => string | null;
  GetAttribute?: (this: Element, name: string) => string | null;
  QuerySelectorAll?: (this: Element, selectors: string) => NodeListOf<Element>;
  QuerySelector?: (this: Element, selectors: string) => Element | null;
  Remove?: (this: Element) => void;
  Contains?: (this: Node, other: Node | null) => boolean;
}

let cachedAccessors: SafeDomAccessors | null = null;

/**
 * Lazily resolve prototype-bound DOM accessors immune to DOM clobbering
 * (`<form><input name="tagName">`, etc.) without touching `Node`/`Element` at module load time
 * (keeps `@memberjunction/inbox-core/dom` and `@memberjunction/inbox-react` safe in Node/SSR ESM imports).
 */
function getSafeDomAccessors(node?: Node): SafeDomAccessors {
  if (cachedAccessors) {
    return cachedAccessors;
  }
  const win = node?.ownerDocument?.defaultView as
    | (Window & { Node?: typeof Node; Element?: typeof Element })
    | null
    | undefined;
  const nodeCtor = win?.Node ?? (typeof Node !== 'undefined' ? Node : undefined);
  const elCtor = win?.Element ?? (typeof Element !== 'undefined' ? Element : undefined);
  const resolved: SafeDomAccessors = {
    GetNodeType: nodeCtor
      ? (Object.getOwnPropertyDescriptor(nodeCtor.prototype, 'nodeType')?.get as SafeDomAccessors['GetNodeType'])
      : undefined,
    GetNodeName: nodeCtor
      ? (Object.getOwnPropertyDescriptor(nodeCtor.prototype, 'nodeName')?.get as SafeDomAccessors['GetNodeName'])
      : undefined,
    GetFirstChild: nodeCtor
      ? (Object.getOwnPropertyDescriptor(nodeCtor.prototype, 'firstChild')?.get as SafeDomAccessors['GetFirstChild'])
      : undefined,
    GetNextSibling: nodeCtor
      ? (Object.getOwnPropertyDescriptor(nodeCtor.prototype, 'nextSibling')?.get as SafeDomAccessors['GetNextSibling'])
      : undefined,
    GetTextContent: nodeCtor
      ? (Object.getOwnPropertyDescriptor(nodeCtor.prototype, 'textContent')?.get as SafeDomAccessors['GetTextContent'])
      : undefined,
    GetAttribute: elCtor?.prototype.getAttribute,
    QuerySelectorAll: elCtor?.prototype.querySelectorAll,
    QuerySelector: elCtor?.prototype.querySelector,
    Remove: elCtor?.prototype.remove,
    Contains: nodeCtor?.prototype.contains,
  };
  if (nodeCtor && elCtor) {
    cachedAccessors = resolved;
  }
  return resolved;
}

function safeNodeType(node: Node): number {
  const fn = getSafeDomAccessors(node).GetNodeType;
  const val = fn ? fn.call(node) : node.nodeType;
  return typeof val === 'number' ? val : 0;
}

function safeTagName(el: Element): string {
  const fn = getSafeDomAccessors(el).GetNodeName;
  const val = fn ? fn.call(el) : el.nodeName;
  return typeof val === 'string' ? val.toLowerCase() : '';
}

function safeFirstChild(node: Node): ChildNode | null {
  const fn = getSafeDomAccessors(node).GetFirstChild;
  return (fn ? fn.call(node) : node.firstChild) as ChildNode | null;
}

function safeNextSibling(node: Node): ChildNode | null {
  const fn = getSafeDomAccessors(node).GetNextSibling;
  return (fn ? fn.call(node) : node.nextSibling) as ChildNode | null;
}

function safeTextContent(node: Node): string {
  const fn = getSafeDomAccessors(node).GetTextContent;
  const val = fn ? fn.call(node) : node.textContent;
  return typeof val === 'string' ? val : '';
}

function safeGetAttr(el: Element, attr: string): string | null {
  try {
    const fn = getSafeDomAccessors(el).GetAttribute;
    return fn ? fn.call(el, attr) : el.getAttribute(attr);
  } catch {
    return null;
  }
}

function safeQuerySelectorAll(el: Element, selector: string): Element[] {
  try {
    const fn = getSafeDomAccessors(el).QuerySelectorAll;
    return Array.from(fn ? fn.call(el, selector) : el.querySelectorAll(selector));
  } catch {
    return [];
  }
}

function safeQuerySelector(el: Element, selector: string): Element | null {
  try {
    const fn = getSafeDomAccessors(el).QuerySelector;
    return fn ? fn.call(el, selector) : el.querySelector(selector);
  } catch {
    return null;
  }
}

function safeRemoveElement(el: Element): void {
  try {
    const fn = getSafeDomAccessors(el).Remove;
    if (fn) {
      fn.call(el);
    } else {
      el.remove();
    }
  } catch {
    // Ignore detached or hostile nodes
  }
}

function safeContains(parent: Node, child: Node | null): boolean {
  if (!child) return false;
  try {
    const fn = getSafeDomAccessors(parent).Contains;
    return fn ? fn.call(parent, child) : parent.contains(child);
  } catch {
    return false;
  }
}

/**
 * Validate and normalize an anchor URL for native chat rendering.
 * Allows ONLY explicit `https://`, `http://`, and `mailto:` URLs (rejecting scheme-relative
 * `http:evil.example/x`, protocol-relative `//evil.example`, `javascript:`, `data:`, `vbscript:`,
 * and control characters) and returns the canonical `URL.href` string or `null` when unsafe.
 */
export function NormalizeSafeChatHref(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || CONTROL_AND_WHITESPACE_RE.test(trimmed)) {
    return null;
  }
  if (trimmed.startsWith('//')) {
    return null;
  }
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('http:') || lower.startsWith('https:')) {
    if (!HTTP_WITH_AUTHORITY_RE.test(trimmed)) {
      return null;
    }
    try {
      const parsed = new URL(trimmed);
      if (
        (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
        parsed.hostname &&
        parsed.hostname.trim().length > 0
      ) {
        return parsed.href;
      }
      return null;
    } catch {
      return null;
    }
  }
  if (lower.startsWith('mailto:')) {
    const rest = trimmed.slice('mailto:'.length).trim();
    if (!rest) return null;
    try {
      const parsed = new URL(trimmed);
      return parsed.protocol === 'mailto:' ? parsed.href : null;
    } catch {
      return null;
    }
  }
  return null;
}

/** Return `true` when `rawUrl` passes strict chat link allowlist validation. */
export function IsSafeChatHref(rawUrl: string | null | undefined): boolean {
  return NormalizeSafeChatHref(rawUrl) !== null;
}

/** Parse untrusted HTML inside an inert document where scripts and resources cannot execute. */
function parseInertHtmlDocument(doc: Document, rawHtml: string): Document {
  const win = doc.defaultView;
  if (win && typeof win.DOMParser === 'function') {
    return new win.DOMParser().parseFromString(rawHtml, 'text/html');
  }
  if (typeof DOMParser === 'function') {
    return new DOMParser().parseFromString(rawHtml, 'text/html');
  }
  const inert = doc.implementation.createHTMLDocument('');
  inert.body.innerHTML = rawHtml;
  return inert;
}

/** Extract clean plain text from an inert element, preserving Teams emoji `alt` characters. */
function extractSafePlainText(node: Node, depth = 0): string {
  if (depth > MAX_DOM_RECURSION_DEPTH) {
    return '';
  }
  const nType = safeNodeType(node);
  if (nType === 3) {
    return safeTextContent(node);
  }
  if (nType !== 1) {
    return '';
  }
  const el = node as Element;
  const tag = safeTagName(el);
  if (DROPPED_SUBTREE_TAGS.has(tag) || tag === 'attachment') {
    return '';
  }
  if (tag === 'img' || tag === 'emoji') {
    const isEmoji = tag === 'emoji' || SKYPE_EMOJI_ITEMTYPE_RE.test(safeGetAttr(el, 'itemtype') ?? '');
    return isEmoji ? (safeGetAttr(el, 'alt') ?? '').trim() : '';
  }
  if (tag === 'br') {
    return ' ';
  }
  let out = '';
  for (let child = safeFirstChild(el); child; child = safeNextSibling(child)) {
    out += extractSafePlainText(child, depth + 1);
  }
  return out;
}

/** Extract a Microsoft Teams `<blockquote itemscope itemtype="http://schema.skype.com/Reply">` block. */
function extractTeamsReplyQuote(body: HTMLElement): InboxChatQuotedReplyModel | null {
  const candidates = safeQuerySelectorAll(body, 'blockquote[itemtype]');
  let replyBlock: Element | null = null;
  for (const el of candidates) {
    if (SKYPE_REPLY_ITEMTYPE_RE.test(safeGetAttr(el, 'itemtype') ?? '')) {
      replyBlock = el;
      break;
    }
  }
  if (!replyBlock) {
    return null;
  }

  const senderEl =
    safeQuerySelector(replyBlock, '[itemprop="mri"]') ??
    safeQuerySelector(replyBlock, '[itemprop="copyPaste"]') ??
    safeQuerySelector(replyBlock, 'strong, b');
  const timeEl = safeQuerySelector(replyBlock, '[itemprop="time"], time');
  const previewEl = safeQuerySelector(replyBlock, '[itemprop="preview"]');

  const senderName = senderEl ? extractSafePlainText(senderEl).replace(/\s+/g, ' ').trim() || null : null;
  const timestampLabel = timeEl ? extractSafePlainText(timeEl).replace(/\s+/g, ' ').trim() || null : null;

  let previewText = '';
  if (previewEl) {
    previewText = extractSafePlainText(previewEl).replace(/\s+/g, ' ').trim();
  } else {
    const parts: string[] = [];
    for (let child = safeFirstChild(replyBlock); child; child = safeNextSibling(child)) {
      if (child === senderEl || child === timeEl) continue;
      if (safeNodeType(child) === 1) {
        if (safeContains(child, senderEl) || safeContains(child, timeEl)) {
          continue;
        }
      }
      const txt = extractSafePlainText(child).replace(/\s+/g, ' ').trim();
      if (txt) parts.push(txt);
    }
    previewText = parts.join(' ').trim();
  }

  safeRemoveElement(replyBlock);
  if (!previewText && !senderName) {
    return null;
  }
  return {
    SenderName: senderName,
    TimestampLabel: timestampLabel,
    PreviewText: previewText || '(Quoted message)',
  };
}

/**
 * Find a leading non-Teams `<blockquote>` at the very start of the message when followed by
 * substantive reply text (common in Slack/chat quoted replies), and extract it cleanly.
 */
function extractLeadingBlockquoteReply(body: HTMLElement): InboxChatQuotedReplyModel | null {
  let firstMeaningful: Element | null = null;
  for (let child = safeFirstChild(body); child; child = safeNextSibling(child)) {
    const nType = safeNodeType(child);
    if (nType === 3 && !safeTextContent(child).trim()) continue;
    if (nType === 1) {
      firstMeaningful = child as Element;
    }
    break;
  }
  if (!firstMeaningful || safeTagName(firstMeaningful) !== 'blockquote') {
    return null;
  }

  // Only promote a leading blockquote to a reply header card if non-empty reply prose follows it.
  let hasFollowingContent = false;
  for (let sib = safeNextSibling(firstMeaningful); sib; sib = safeNextSibling(sib)) {
    if (extractSafePlainText(sib).replace(/\u00a0/g, ' ').trim().length > 0) {
      hasFollowingContent = true;
      break;
    }
  }
  if (!hasFollowingContent) {
    return null;
  }

  const rawText = extractSafePlainText(firstMeaningful).replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
  safeRemoveElement(firstMeaningful);
  if (!rawText) {
    return null;
  }
  return ParsePlainTextQuotedReply(rawText) ?? {
    SenderName: null,
    TimestampLabel: null,
    PreviewText: rawText,
  };
}

function isMentionElement(el: Element, tag: string): boolean {
  if (tag === 'at') return true;
  if (tag !== 'span') return false;
  const itemType = safeGetAttr(el, 'itemtype') ?? '';
  const className = safeGetAttr(el, 'class') ?? '';
  return MENTION_ITEMTYPE_RE.test(itemType) || /\b(?:at-)?mention\b/i.test(className);
}

interface SanitizeCounters {
  StrippedImages: number;
  StrippedAttachmentTags: number;
}

function sanitizeNodeInto(
  doc: Document,
  sourceNode: Node,
  targetParent: Node,
  depth: number,
  counters: SanitizeCounters,
): void {
  if (depth > MAX_DOM_RECURSION_DEPTH) {
    return;
  }
  const nType = safeNodeType(sourceNode);
  if (nType === 3) {
    const text = safeTextContent(sourceNode);
    if (text.length > 0) {
      targetParent.appendChild(doc.createTextNode(text));
    }
    return;
  }
  if (nType !== 1) {
    return;
  }

  const el = sourceNode as Element;
  const tag = safeTagName(el);

  if (tag === 'attachment') {
    counters.StrippedAttachmentTags++;
    return;
  }

  if (DROPPED_SUBTREE_TAGS.has(tag)) {
    if (tag === 'picture') {
      counters.StrippedImages++;
    }
    return;
  }

  // Teams emoji `<emoji alt="👍">` or `<img itemtype="http://schema.skype.com/Emoji" alt="👍">`:
  // render strictly as a plain text node (NEVER create an `<img>` element!).
  if (tag === 'img' || tag === 'emoji') {
    const isEmoji = tag === 'emoji' || SKYPE_EMOJI_ITEMTYPE_RE.test(safeGetAttr(el, 'itemtype') ?? '');
    if (isEmoji) {
      const alt = (safeGetAttr(el, 'alt') ?? '').trim();
      if (alt) {
        targetParent.appendChild(doc.createTextNode(alt));
      }
    } else {
      counters.StrippedImages++;
    }
    return;
  }

  if (isMentionElement(el, tag)) {
    const mentionText = extractSafePlainText(el).replace(/\s+/g, ' ').trim();
    if (mentionText) {
      const normalized = mentionText.startsWith('@') ? mentionText : `@${mentionText}`;
      targetParent.appendChild(CreateEl(doc, 'span', 'mj-inbox-chat-mention', normalized));
    }
    return;
  }

  if (tag === 'a') {
    const safeHref = NormalizeSafeChatHref(safeGetAttr(el, 'href'));
    if (safeHref) {
      const anchor = doc.createElement('a');
      anchor.className = 'mj-inbox-chat-link';
      anchor.setAttribute('href', safeHref);
      anchor.setAttribute('target', '_blank');
      anchor.setAttribute('rel', 'noopener noreferrer');
      sanitizeChildrenInto(doc, el, anchor, depth + 1, counters);
      if (anchor.childNodes.length > 0) {
        targetParent.appendChild(anchor);
      }
    } else {
      // Unsafe href (`javascript:`, `data:`, `vbscript:`, `http:relative`): strip link, keep safe text only.
      sanitizeChildrenInto(doc, el, targetParent, depth + 1, counters);
    }
    return;
  }

  const normalizedTag = tag === 'strike' ? 's' : tag;
  if (ALLOWED_PASSTHROUGH_TAGS.has(normalizedTag)) {
    if (normalizedTag === 'br') {
      targetParent.appendChild(doc.createElement('br'));
      return;
    }
    const cleanEl = doc.createElement(normalizedTag);
    sanitizeChildrenInto(doc, el, cleanEl, depth + 1, counters);
    if (normalizedTag === 'p' && isVisuallyEmptyElement(cleanEl)) {
      return;
    }
    targetParent.appendChild(cleanEl);
    return;
  }

  if (BLOCK_UNWRAP_TAGS.has(tag)) {
    const blockFrag = doc.createDocumentFragment();
    sanitizeChildrenInto(doc, el, blockFrag, depth + 1, counters);
    if (isVisuallyEmptyFragment(blockFrag)) {
      return;
    }
    if (hasOnlyInlineContent(blockFrag)) {
      const p = doc.createElement('p');
      p.appendChild(blockFrag);
      targetParent.appendChild(p);
    } else {
      targetParent.appendChild(blockFrag);
    }
    return;
  }

  // Unlisted inline/table wrapper tags (`span`, `font`, `td`, `tbody`, etc.): unwrap safe children only.
  sanitizeChildrenInto(doc, el, targetParent, depth + 1, counters);
  if (tag === 'td' || tag === 'th') {
    targetParent.appendChild(doc.createTextNode(' '));
  }
}

function sanitizeChildrenInto(
  doc: Document,
  sourceEl: Element,
  targetParent: Node,
  depth: number,
  counters: SanitizeCounters,
): void {
  for (let child = safeFirstChild(sourceEl); child; child = safeNextSibling(child)) {
    sanitizeNodeInto(doc, child, targetParent, depth, counters);
  }
}

const BLOCK_TAG_NAMES: ReadonlySet<string> = new Set(['P', 'UL', 'OL', 'PRE', 'BLOCKQUOTE']);

function hasOnlyInlineContent(frag: DocumentFragment): boolean {
  for (let child = frag.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === 1 && BLOCK_TAG_NAMES.has((child as Element).tagName.toUpperCase())) {
      return false;
    }
  }
  return true;
}

function isVisuallyEmptyElement(el: Element): boolean {
  const txt = (el.textContent ?? '').replace(/\u00a0/g, ' ').trim();
  return txt.length === 0;
}

function isVisuallyEmptyFragment(frag: DocumentFragment): boolean {
  for (let child = frag.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === 3) {
      if ((child.textContent ?? '').replace(/\u00a0/g, ' ').trim().length > 0) {
        return false;
      }
    } else if (child.nodeType === 1) {
      const el = child as Element;
      if (el.tagName.toUpperCase() === 'BR') continue;
      if (!isVisuallyEmptyElement(el)) return false;
    }
  }
  return true;
}

/** Trim leading and trailing `<br>` and empty text nodes so 1-line bubbles stay pixel-tight. */
function trimFragmentEdges(frag: DocumentFragment): void {
  while (frag.firstChild) {
    const first = frag.firstChild;
    if (first.nodeType === 3 && !(first.textContent ?? '').replace(/\u00a0/g, ' ').trim()) {
      frag.removeChild(first);
      continue;
    }
    if (first.nodeType === 1) {
      const el = first as Element;
      if (el.tagName.toUpperCase() === 'BR' || isVisuallyEmptyElement(el)) {
        frag.removeChild(first);
        continue;
      }
    }
    break;
  }
  while (frag.lastChild) {
    const last = frag.lastChild;
    if (last.nodeType === 3 && !(last.textContent ?? '').replace(/\u00a0/g, ' ').trim()) {
      frag.removeChild(last);
      continue;
    }
    if (last.nodeType === 1) {
      const el = last as Element;
      if (el.tagName.toUpperCase() === 'BR' || isVisuallyEmptyElement(el)) {
        frag.removeChild(last);
        continue;
      }
    }
    break;
  }
}

/** Extract clean plain text from an already-sanitized fragment for Copy/Quote actions. */
function extractFragmentTextSummary(frag: DocumentFragment): string {
  const parts: string[] = [];
  for (let child = frag.firstChild; child; child = child.nextSibling) {
    const text = (child.textContent ?? '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
    if (text) parts.push(text);
  }
  return parts.join('\n').trim();
}

/** Split leading `> ...` quote lines from a plain-text chat message when reply lines follow. */
function splitLeadingPlainTextQuote(rawText: string): {
  Quote: InboxChatQuotedReplyModel | null;
  Body: string;
} {
  const normalized = rawText.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  let quoteEnd = 0;
  while (quoteEnd < lines.length && /^\s*>/.test(lines[quoteEnd] ?? '')) {
    quoteEnd++;
  }
  if (quoteEnd === 0) {
    return { Quote: null, Body: normalized.trim() };
  }
  const remainder = lines.slice(quoteEnd).join('\n').trim();
  if (!remainder) {
    return { Quote: null, Body: normalized.trim() };
  }
  const quoteRaw = lines.slice(0, quoteEnd).join('\n');
  return {
    Quote: ParsePlainTextQuotedReply(quoteRaw),
    Body: remainder,
  };
}

/** Render plain-text paragraphs into clean native `<p>` / `<br>` DOM nodes. */
function buildPlainTextChatFragment(doc: Document, plainText: string): DocumentFragment {
  const frag = doc.createDocumentFragment();
  const paragraphs = plainText.replace(/\r\n?/g, '\n').split(/\n{2,}/);
  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) continue;
    const p = doc.createElement('p');
    const lines = trimmed.split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (i > 0) p.appendChild(doc.createElement('br'));
      p.appendChild(doc.createTextNode(lines[i] ?? ''));
    }
    frag.appendChild(p);
  }
  return frag;
}

/**
 * Parse and sanitize a chat message (`BodyHTML` or `BodyPlainText`) into a strictly allowlisted
 * native DOM `DocumentFragment` plus an optional structured {@link InboxChatQuotedReplyModel}.
 */
export function ParseAndSanitizeChatMessage(
  doc: Document,
  message: Pick<InboxMessageModel, 'BodyHTML' | 'BodyPlainText' | 'QuotedText' | 'ReplyTo'>,
): SanitizedChatMessageContent {
  const structuredReplyTo: InboxChatQuotedReplyModel | null =
    message.ReplyTo && message.ReplyTo.PreviewText.trim()
      ? {
          SenderName: message.ReplyTo.SenderName?.trim() || null,
          TimestampLabel: message.ReplyTo.Timestamp?.trim() || null,
          PreviewText: message.ReplyTo.PreviewText.trim(),
        }
      : null;
  let quotedReply: InboxChatQuotedReplyModel | null = structuredReplyTo;
  const counters: SanitizeCounters = { StrippedImages: 0, StrippedAttachmentTags: 0 };

  const rawHtml = (message.BodyHTML ?? '').trim();
  if (rawHtml) {
    const inertDoc = parseInertHtmlDocument(doc, rawHtml);
    const body = inertDoc.body;
    // Always extract Teams `schema.skype.com/Reply` envelope; only promote a plain leading `<blockquote>`
    // when structured `ReplyTo` has NOT already supplied the quoted card (preserves distinct inline quotes).
    const teamsQuote = extractTeamsReplyQuote(body);
    const leadingQuote =
      !teamsQuote && !structuredReplyTo ? extractLeadingBlockquoteReply(body) : null;
    if (!quotedReply) {
      quotedReply = teamsQuote ?? leadingQuote ?? ParsePlainTextQuotedReply(message.QuotedText);
    }

    const frag = doc.createDocumentFragment();
    sanitizeChildrenInto(doc, body, frag, 0, counters);
    trimFragmentEdges(frag);
    const hasHtmlContent = !isVisuallyEmptyFragment(frag);
    if (hasHtmlContent) {
      const summary = extractFragmentTextSummary(frag);
      return {
        Fragment: frag,
        QuotedReply: quotedReply,
        HasBodyContent: true,
        StrippedImageCount: counters.StrippedImages,
        StrippedAttachmentTagCount: counters.StrippedAttachmentTags,
        PlainTextSummary: summary,
      };
    }

    // If HTML was image/attachment-only and BodyPlainText only echoes raw HTML markup, never leak raw tags!
    const rawPlainFallback = (message.BodyPlainText ?? '').trim();
    if (!rawPlainFallback || RAW_HTML_FALLBACK_RE.test(rawPlainFallback)) {
      return {
        Fragment: doc.createDocumentFragment(),
        QuotedReply: quotedReply,
        HasBodyContent: false,
        StrippedImageCount: counters.StrippedImages,
        StrippedAttachmentTagCount: counters.StrippedAttachmentTags,
        PlainTextSummary: '',
      };
    }
  }

  const rawPlain = (message.BodyPlainText ?? '').trim();
  if (rawPlain && !RAW_HTML_FALLBACK_RE.test(rawPlain)) {
    const split = structuredReplyTo
      ? { Quote: null, Body: rawPlain }
      : splitLeadingPlainTextQuote(rawPlain);
    if (!quotedReply) {
      quotedReply = split.Quote ?? ParsePlainTextQuotedReply(message.QuotedText);
    }
    const frag = buildPlainTextChatFragment(doc, split.Body);
    const hasContent = !isVisuallyEmptyFragment(frag);
    return {
      Fragment: frag,
      QuotedReply: quotedReply,
      HasBodyContent: hasContent,
      StrippedImageCount: counters.StrippedImages,
      StrippedAttachmentTagCount: counters.StrippedAttachmentTags,
      PlainTextSummary: hasContent ? split.Body : '',
    };
  }

  if (!quotedReply) {
    quotedReply = ParsePlainTextQuotedReply(message.QuotedText);
  }
  return {
    Fragment: doc.createDocumentFragment(),
    QuotedReply: quotedReply,
    HasBodyContent: false,
    StrippedImageCount: counters.StrippedImages,
    StrippedAttachmentTagCount: counters.StrippedAttachmentTags,
    PlainTextSummary: '',
  };
}

function hasDisallowedEntityAncestor(node: Node, root: HTMLElement): boolean {
  let curr: Node | null = node.parentNode;
  while (curr && curr !== root) {
    if (curr.nodeType === 1) {
      const el = curr as Element;
      if (
        SKIP_ENTITY_OVERLAY_ANCESTORS.has(el.tagName.toUpperCase()) ||
        el.classList.contains('mj-inbox-chat-mention')
      ) {
        return true;
      }
    }
    curr = curr.parentNode;
  }
  return false;
}

/** Find a word-boundary-safe occurrence of `needle` inside `text` so `"Ann"` never matches `"Annual"`. */
function findWordBoundaryMatchIndex(text: string, needle: string): number {
  if (!needle) return -1;
  const startsWithWord = WORD_CHAR_RE.test(needle[0]!);
  const endsWithWord = WORD_CHAR_RE.test(needle[needle.length - 1]!);

  const searchIn = (haystack: string, target: string): number => {
    let from = 0;
    while (from <= haystack.length - target.length) {
      const idx = haystack.indexOf(target, from);
      if (idx < 0) return -1;
      const beforeChar = idx > 0 ? haystack[idx - 1]! : '';
      const afterChar = idx + target.length < haystack.length ? haystack[idx + target.length]! : '';
      const leftOk = !startsWithWord || !beforeChar || !WORD_CHAR_RE.test(beforeChar);
      const rightOk = !endsWithWord || !afterChar || !WORD_CHAR_RE.test(afterChar);
      if (leftOk && rightOk) {
        return idx;
      }
      from = idx + 1;
    }
    return -1;
  };

  const exact = searchIn(text, needle);
  if (exact >= 0) return exact;
  return searchIn(text.toLowerCase(), needle.toLowerCase());
}

function appendLinkifiedTextSegment(doc: Document, target: DocumentFragment, segment: string): void {
  BARE_URL_RE.lastIndex = 0;
  let lastIndex = 0;
  let match: RegExpExecArray | null = BARE_URL_RE.exec(segment);
  while (match !== null) {
    const start = match.index;
    let rawUrl = match[0];
    let trailing = '';
    while (/[.,;:!?)]$/.test(rawUrl)) {
      trailing = rawUrl.slice(-1) + trailing;
      rawUrl = rawUrl.slice(0, -1);
    }
    if (start > lastIndex) {
      target.appendChild(doc.createTextNode(segment.slice(lastIndex, start)));
    }
    const safeHref = rawUrl ? NormalizeSafeChatHref(rawUrl) : null;
    if (safeHref) {
      const anchor = doc.createElement('a');
      anchor.className = 'mj-inbox-chat-link';
      anchor.setAttribute('href', safeHref);
      anchor.setAttribute('target', '_blank');
      anchor.setAttribute('rel', 'noopener noreferrer');
      anchor.textContent = rawUrl;
      target.appendChild(anchor);
    } else if (rawUrl) {
      target.appendChild(doc.createTextNode(rawUrl));
    }
    if (trailing) {
      target.appendChild(doc.createTextNode(trailing));
    }
    lastIndex = start + match[0].length;
    match = BARE_URL_RE.exec(segment);
  }
  if (lastIndex < segment.length) {
    target.appendChild(doc.createTextNode(segment.slice(lastIndex)));
  }
}

/**
 * Overlay interactive inline entity hyperlink buttons (and auto-linkified bare URLs)
 * directly inside sanitized native chat DOM nodes, skipping `<a>`, `<button>`, `<code>`, `<pre>`,
 * and `@mention` spans so HTML structure stays clean and valid.
 */
export function OverlayInlineEntityLinksOnDom(
  doc: Document,
  container: HTMLElement,
  links: ReadonlyArray<InboxEntityLinkModel>,
  bindTrigger: (btn: HTMLButtonElement, link: InboxEntityLinkModel) => void,
): void {
  const activeLinks = links.filter(
    (l) => l.State !== 'Dismissed' && l.State !== 'Retracted' && l.MatchedText.trim().length > 0,
  );

  // Collect eligible text nodes first so mutations never corrupt tree iteration.
  const textNodes: Text[] = [];
  const walker = doc.createTreeWalker(container, 4 /* NodeFilter.SHOW_TEXT */);
  let current = walker.nextNode();
  while (current) {
    if (!hasDisallowedEntityAncestor(current, container)) {
      textNodes.push(current as Text);
    }
    current = walker.nextNode();
  }

  const matchedLinkIds = new Set<string>();

  for (const textNode of textNodes) {
    const text = textNode.nodeValue ?? '';
    if (!text) continue;

    const hits: Array<{ Start: number; End: number; Link: InboxEntityLinkModel }> = [];
    for (const link of activeLinks) {
      const idKey = link.ID.toLowerCase();
      if (matchedLinkIds.has(idKey)) continue;
      const needle = link.MatchedText;
      const idx = findWordBoundaryMatchIndex(text, needle);
      if (idx >= 0) {
        hits.push({ Start: idx, End: idx + needle.length, Link: link });
      }
    }

    hits.sort((a, b) => a.Start - b.Start || b.End - a.End);
    const nonOverlapping: Array<{ Start: number; End: number; Link: InboxEntityLinkModel }> = [];
    let cursor = 0;
    for (const hit of hits) {
      if (hit.Start < cursor || hit.End <= hit.Start) continue;
      nonOverlapping.push(hit);
      matchedLinkIds.add(hit.Link.ID.toLowerCase());
      cursor = hit.End;
    }

    BARE_URL_RE.lastIndex = 0;
    const hasBareUrl = BARE_URL_RE.test(text);
    if (nonOverlapping.length === 0 && !hasBareUrl) {
      continue;
    }

    const replacement = doc.createDocumentFragment();
    let pos = 0;
    for (const hit of nonOverlapping) {
      if (hit.Start > pos) {
        appendLinkifiedTextSegment(doc, replacement, text.slice(pos, hit.Start));
      }
      const snippet = text.slice(hit.Start, hit.End);
      const btn = CreateBtn(
        doc,
        'mj-inbox-inline-entity-btn',
        snippet,
        `inbox-inline-link-${hit.Link.ID}`,
      );
      const icon = CreateEl(doc, 'i', 'fa-solid fa-link');
      icon.setAttribute('aria-hidden', 'true');
      btn.prepend(icon);
      bindTrigger(btn, hit.Link);
      replacement.appendChild(btn);
      pos = hit.End;
    }
    if (pos < text.length) {
      appendLinkifiedTextSegment(doc, replacement, text.slice(pos));
    }

    textNode.parentNode?.replaceChild(replacement, textNode);
  }
}
