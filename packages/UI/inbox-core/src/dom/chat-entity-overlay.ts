/**
 * Inline entity hyperlink overlay and bare-URL auto-linker for sanitized native chat DOM nodes.
 * Keeps `chat-html-sanitizer.ts` focused on HTML parsing/sanitization and within line budgets.
 */

import type { InboxEntityLinkModel } from '../types/inbox-models.js';
import { NormalizeSafeChatHref } from './chat-html-sanitizer.js';
import { CreateBtn, CreateEl } from './dom-helpers.js';

const SKIP_ENTITY_OVERLAY_ANCESTORS: ReadonlySet<string> = new Set([
  'A',
  'BUTTON',
  'CODE',
  'PRE',
]);

const BARE_URL_RE = /https?:\/\/[^\s<>()]+/gi;
const WORD_CHAR_RE = /[A-Za-z0-9_]/;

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
