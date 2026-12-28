/**
 * Strict-allowlist native DOM sanitizer, Teams/Slack quoted-reply extractor,
 * and inline entity hyperlink overlay for Chat Stream messages (ZERO `<iframe>`).
 *
 * Security model:
 * 1. Parses untrusted HTML inside an inert document (`DOMParser` or `createHTMLDocument`)
 *    where scripts never execute and external resources never fetch.
 * 2. Reconstructs fresh DOM nodes strictly via `doc.createElement` / `doc.createTextNode`
 *    (never copies raw attributes, never writes live `.innerHTML`, preventing mXSS).
 * 3. Drops active/dangerous subtrees completely (`script`, `style`, `svg`, `math`, `iframe`,
 *    `object`, `embed`, `form`, `img`, `template`, `noscript`, etc.).
 * 4. Restricts `<a href>` strictly to validated `https:`, `http:`, and `mailto:` schemes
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
  'attachment',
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
const BARE_URL_RE = /https?:\/\/[^\s<>()]+/gi;
const SKYPE_REPLY_ITEMTYPE_RE = /schema\.skype\.com\/reply/i;
const SKYPE_EMOJI_ITEMTYPE_RE = /schema\.skype\.com\/emoji/i;
const MENTION_ITEMTYPE_RE = /mention/i;
const MAX_DOM_RECURSION_DEPTH = 48; // bounds deeply nested hostile HTML against stack overflow

/**
 * Strictly validate an anchor URL for native chat rendering.
 * Allows ONLY `https:`, `http:`, and `mailto:` schemes with no control characters,
 * no protocol-relative URLs, and a non-empty hostname for HTTP(S).
 */
export function IsSafeChatHref(rawUrl: string | null | undefined): boolean {
  if (!rawUrl) return false;
  const trimmed = rawUrl.trim();
  if (!trimmed || CONTROL_AND_WHITESPACE_RE.test(trimmed)) {
    return false;
  }
  if (trimmed.startsWith('//')) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    const protocol = parsed.protocol.toLowerCase();
    if (protocol === 'https:' || protocol === 'http:') {
      return Boolean(parsed.hostname && parsed.hostname.trim().length > 0);
    }
    if (protocol === 'mailto:') {
      return trimmed.slice('mailto:'.length).trim().length > 0;
    }
    return false;
  } catch {
    return false;
  }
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
function extractSafePlainText(node: Node): string {
  if (node.nodeType === 3) {
    return node.textContent ?? '';
  }
  if (node.nodeType !== 1) {
    return '';
  }
  const el = node as Element;
  const tag = el.tagName.toLowerCase();
  if (DROPPED_SUBTREE_TAGS.has(tag)) {
    return '';
  }
  if (tag === 'img' || tag === 'emoji') {
    const isEmoji = tag === 'emoji' || SKYPE_EMOJI_ITEMTYPE_RE.test(el.getAttribute('itemtype') ?? '');
    return isEmoji ? (el.getAttribute('alt') ?? '').trim() : '';
  }
  if (tag === 'br') {
    return ' ';
  }
  let out = '';
  for (let child = el.firstChild; child; child = child.nextSibling) {
    out += extractSafePlainText(child);
  }
  return out;
}

/** Extract a Microsoft Teams `<blockquote itemscope itemtype="http://schema.skype.com/Reply">` block. */
function extractTeamsReplyQuote(body: HTMLElement): InboxChatQuotedReplyModel | null {
  const candidates = body.querySelectorAll('blockquote[itemtype]');
  let replyBlock: Element | null = null;
  for (const el of Array.from(candidates)) {
    if (SKYPE_REPLY_ITEMTYPE_RE.test(el.getAttribute('itemtype') ?? '')) {
      replyBlock = el;
      break;
    }
  }
  if (!replyBlock) {
    return null;
  }

  const senderEl =
    replyBlock.querySelector('[itemprop="mri"]') ??
    replyBlock.querySelector('[itemprop="copyPaste"]') ??
    replyBlock.querySelector('strong, b');
  const timeEl = replyBlock.querySelector('[itemprop="time"], time');
  const previewEl = replyBlock.querySelector('[itemprop="preview"]');

  const senderName = senderEl ? extractSafePlainText(senderEl).replace(/\s+/g, ' ').trim() || null : null;
  const timestampLabel = timeEl ? extractSafePlainText(timeEl).replace(/\s+/g, ' ').trim() || null : null;

  let previewText = '';
  if (previewEl) {
    previewText = extractSafePlainText(previewEl).replace(/\s+/g, ' ').trim();
  } else {
    const parts: string[] = [];
    for (let child = replyBlock.firstChild; child; child = child.nextSibling) {
      if (child === senderEl || child === timeEl) continue;
      if (child.nodeType === 1) {
        const childEl = child as Element;
        if ((senderEl && childEl.contains(senderEl)) || (timeEl && childEl.contains(timeEl))) {
          continue;
        }
      }
      const txt = extractSafePlainText(child).replace(/\s+/g, ' ').trim();
      if (txt) parts.push(txt);
    }
    previewText = parts.join(' ').trim();
  }

  replyBlock.remove();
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
  for (let child = body.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === 3 && !(child.textContent ?? '').trim()) continue;
    if (child.nodeType === 1) {
      firstMeaningful = child as Element;
    }
    break;
  }
  if (!firstMeaningful || firstMeaningful.tagName.toLowerCase() !== 'blockquote') {
    return null;
  }

  // Only promote a leading blockquote to a reply header card if non-empty reply prose follows it.
  let hasFollowingContent = false;
  for (let sib = firstMeaningful.nextSibling; sib; sib = sib.nextSibling) {
    if (extractSafePlainText(sib).replace(/\u00a0/g, ' ').trim().length > 0) {
      hasFollowingContent = true;
      break;
    }
  }
  if (!hasFollowingContent) {
    return null;
  }

  const rawText = extractSafePlainText(firstMeaningful).replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
  firstMeaningful.remove();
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
  const itemType = el.getAttribute('itemtype') ?? '';
  const className = el.getAttribute('class') ?? '';
  return MENTION_ITEMTYPE_RE.test(itemType) || /\b(?:at-)?mention\b/i.test(className);
}

function sanitizeNodeInto(
  doc: Document,
  sourceNode: Node,
  targetParent: Node,
  depth: number,
): void {
  if (depth > MAX_DOM_RECURSION_DEPTH) {
    return;
  }
  if (sourceNode.nodeType === 3) {
    const text = sourceNode.textContent ?? '';
    if (text.length > 0) {
      targetParent.appendChild(doc.createTextNode(text));
    }
    return;
  }
  if (sourceNode.nodeType !== 1) {
    return;
  }

  const el = sourceNode as Element;
  const tag = el.tagName.toLowerCase();

  if (DROPPED_SUBTREE_TAGS.has(tag)) {
    return;
  }

  // Teams emoji `<emoji alt="👍">` or `<img itemtype="http://schema.skype.com/Emoji" alt="👍">`:
  // render strictly as a plain text node (NEVER create an `<img>` element!).
  if (tag === 'img' || tag === 'emoji') {
    const isEmoji = tag === 'emoji' || SKYPE_EMOJI_ITEMTYPE_RE.test(el.getAttribute('itemtype') ?? '');
    if (isEmoji) {
      const alt = (el.getAttribute('alt') ?? '').trim();
      if (alt) {
        targetParent.appendChild(doc.createTextNode(alt));
      }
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
    const rawHref = el.getAttribute('href');
    if (IsSafeChatHref(rawHref)) {
      const anchor = doc.createElement('a');
      anchor.className = 'mj-inbox-chat-link';
      anchor.setAttribute('href', rawHref!.trim());
      anchor.setAttribute('target', '_blank');
      anchor.setAttribute('rel', 'noopener noreferrer');
      sanitizeChildrenInto(doc, el, anchor, depth + 1);
      if (anchor.childNodes.length > 0) {
        targetParent.appendChild(anchor);
      }
    } else {
      // Unsafe href (`javascript:`, `data:`, `vbscript:`): strip link entirely, keep safe text only.
      sanitizeChildrenInto(doc, el, targetParent, depth + 1);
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
    sanitizeChildrenInto(doc, el, cleanEl, depth + 1);
    if (normalizedTag === 'p' && isVisuallyEmptyElement(cleanEl)) {
      return;
    }
    targetParent.appendChild(cleanEl);
    return;
  }

  if (BLOCK_UNWRAP_TAGS.has(tag)) {
    const blockFrag = doc.createDocumentFragment();
    sanitizeChildrenInto(doc, el, blockFrag, depth + 1);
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
  sanitizeChildrenInto(doc, el, targetParent, depth + 1);
  if (tag === 'td' || tag === 'th') {
    targetParent.appendChild(doc.createTextNode(' '));
  }
}

function sanitizeChildrenInto(
  doc: Document,
  sourceEl: Element,
  targetParent: Node,
  depth: number,
): void {
  for (let child = sourceEl.firstChild; child; child = child.nextSibling) {
    sanitizeNodeInto(doc, child, targetParent, depth);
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
  let quotedReply: InboxChatQuotedReplyModel | null =
    message.ReplyTo && message.ReplyTo.PreviewText.trim()
      ? {
          SenderName: message.ReplyTo.SenderName?.trim() || null,
          TimestampLabel: message.ReplyTo.Timestamp?.trim() || null,
          PreviewText: message.ReplyTo.PreviewText.trim(),
        }
      : null;

  const rawHtml = (message.BodyHTML ?? '').trim();
  if (rawHtml) {
    const inertDoc = parseInertHtmlDocument(doc, rawHtml);
    const body = inertDoc.body;
    const teamsQuote = extractTeamsReplyQuote(body);
    const leadingQuote = !teamsQuote ? extractLeadingBlockquoteReply(body) : null;
    if (!quotedReply) {
      quotedReply = teamsQuote ?? leadingQuote ?? ParsePlainTextQuotedReply(message.QuotedText);
    }

    const frag = doc.createDocumentFragment();
    sanitizeChildrenInto(doc, body, frag, 0);
    trimFragmentEdges(frag);
    const hasHtmlContent = !isVisuallyEmptyFragment(frag);
    if (hasHtmlContent) {
      return { Fragment: frag, QuotedReply: quotedReply, HasBodyContent: true };
    }
    // Fallback to plain text if HTML only contained dropped tags (e.g. `<attachment>`).
  }

  const rawPlain = (message.BodyPlainText ?? '').trim();
  if (rawPlain) {
    const split = splitLeadingPlainTextQuote(rawPlain);
    if (!quotedReply) {
      quotedReply = split.Quote ?? ParsePlainTextQuotedReply(message.QuotedText);
    }
    const frag = buildPlainTextChatFragment(doc, split.Body);
    return {
      Fragment: frag,
      QuotedReply: quotedReply,
      HasBodyContent: !isVisuallyEmptyFragment(frag),
    };
  }

  if (!quotedReply) {
    quotedReply = ParsePlainTextQuotedReply(message.QuotedText);
  }
  return {
    Fragment: doc.createDocumentFragment(),
    QuotedReply: quotedReply,
    HasBodyContent: false,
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
    if (rawUrl && IsSafeChatHref(rawUrl)) {
      const anchor = doc.createElement('a');
      anchor.className = 'mj-inbox-chat-link';
      anchor.setAttribute('href', rawUrl);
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
    const lowerText = text.toLowerCase();
    for (const link of activeLinks) {
      const idKey = link.ID.toLowerCase();
      if (matchedLinkIds.has(idKey)) continue;
      const needle = link.MatchedText;
      let idx = text.indexOf(needle);
      if (idx < 0) {
        idx = lowerText.indexOf(needle.toLowerCase());
      }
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
