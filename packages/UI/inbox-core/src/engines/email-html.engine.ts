/**
 * Pure L0 Email HTML Privacy, Inline `cid:` Resolution, and Snooze Preset Calculation Engine.
 * Zero DOM, Angular, React, or MemberJunction runtime dependencies.
 * Dark-mode color lifting lives in `./email-dark-mode.engine.js`; visible-text extraction and
 * embedded quoted-history splitting live in `./email-quote.engine.js`.
 */

import { BuildEffectiveInternalDomains } from './compose-reply.engine.js';
import { DecodeBasicHtmlEntities, ExtractVisibleTextFromHtml } from './email-quote.engine.js';

/** Strictly safe raster image MIME types permitted in inline `cid:` data URLs (never SVG/HTML). */
const SAFE_INLINE_RASTER_IMAGE_MIMES: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/bmp',
  'image/x-icon',
  'image/vnd.microsoft.icon',
]);

const BASE64_STRICT_RE = /^[A-Za-z0-9+/]*={0,2}$/;

/** Input parameters for evaluating whether an email's external remote images should auto-load. */
export interface EmailImagePolicyInput {
  SenderAddress?: string | null;
  AccountAddress?: string | null;
  InternalDomains?: ReadonlyArray<string>;
  TrustedImageSenders?: ReadonlyArray<string>;
  Subject?: string | null;
  BodyHTML?: string | null;
  BodyPlainText?: string | null;
  UserExplicitlyLoaded?: boolean;
}

/** Result of evaluating remote-image privacy policy for a single email message. */
export interface EmailImagePolicyDecision {
  AllowExternalImages: boolean;
  Reason: 'user-loaded' | 'forwarded-blocked' | 'internal-sender' | 'trusted-sender' | 'external-blocked';
  IsForwarded: boolean;
  IsInternalSender: boolean;
  IsTrustedSender: boolean;
  CanAlwaysTrustSender: boolean;
  NormalizedSender: string | null;
}

/** Result of rewriting `cid:` references inside HTML email markup. */
export interface CidReplacementResult {
  Html: string;
  ResolvedCount: number;
  UnresolvedCids: string[];
}

/** Result of blocking external remote image URLs inside HTML email markup. */
export interface ExternalImageBlockResult {
  Html: string;
  BlockedCount: number;
}

/** Quick snooze preset keys offered in right-click context menus. */
export type InboxSnoozePreset = 'laterToday' | 'tomorrowMorning' | 'nextWeek';

/**
 * Normalize a MIME `Content-ID` header or `cid:` URI value by stripping leading `cid:`,
 * surrounding `<...>` angle brackets, whitespace, and lowercasing.
 */
export function NormalizeContentId(raw: string | null | undefined): string {
  if (!raw) return '';
  let cleaned = raw.trim();
  if (/^cid:/i.test(cleaned)) {
    cleaned = cleaned.slice(4).trim();
  }
  if (cleaned.startsWith('<') && cleaned.endsWith('>')) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  return cleaned.toLowerCase();
}

interface CssCidUrlMatch {
  Start: number;
  End: number;
  RawCid: string;
}

/**
 * Strictly O(n) linear scanner finding CSS `url(cid:...)` occurrences (supporting double quotes,
 * single quotes, `&quot;`, and unquoted forms) without polynomial regex backtracking.
 */
function findCssCidUrlsLinear(html: string): CssCidUrlMatch[] {
  const matches: CssCidUrlMatch[] = [];
  const lower = html.toLowerCase();
  let pos = 0;

  while (pos < lower.length) {
    const start = lower.indexOf('url(', pos);
    if (start === -1) break;
    let i = start + 4;
    while (i < lower.length && lower.charCodeAt(i) <= 32) i++;

    let quoteType: '"' | "'" | '&quot;' | '' = '';
    if (lower[i] === '"') {
      quoteType = '"';
      i++;
    } else if (lower[i] === "'") {
      quoteType = "'";
      i++;
    } else if (lower.startsWith('&quot;', i)) {
      quoteType = '&quot;';
      i += 6;
    }

    if (!lower.startsWith('cid:', i)) {
      pos = start + 4;
      continue;
    }
    const cidStart = i + 4;
    let cidEnd = cidStart;
    let afterQuote = cidStart;

    if (quoteType === '"' || quoteType === "'") {
      const qClose = lower.indexOf(quoteType, cidStart);
      if (qClose === -1) {
        pos = cidStart;
        continue;
      }
      cidEnd = qClose;
      afterQuote = qClose + 1;
    } else if (quoteType === '&quot;') {
      const qClose = lower.indexOf('&quot;', cidStart);
      if (qClose === -1) {
        pos = cidStart;
        continue;
      }
      cidEnd = qClose;
      afterQuote = qClose + 6;
    } else {
      while (cidEnd < lower.length) {
        const ch = lower.charCodeAt(cidEnd);
        if (ch <= 32 || ch === 41 || ch === 34 || ch === 39 || ch === 38) break;
        cidEnd++;
      }
      afterQuote = cidEnd;
    }

    let closeParen = afterQuote;
    while (closeParen < lower.length && lower.charCodeAt(closeParen) <= 32) closeParen++;
    if (closeParen < lower.length && lower[closeParen] === ')') {
      matches.push({
        Start: start,
        End: closeParen + 1,
        RawCid: html.slice(cidStart, cidEnd),
      });
      pos = closeParen + 1;
    } else {
      pos = Math.max(afterQuote, start + 4);
    }
  }

  return matches;
}

/** Extract unique normalized `cid:` content IDs referenced by `<img src>` or CSS `url(...)` in HTML (strict O(n), ReDoS-free). */
export function ExtractCidReferences(html: string): string[] {
  if (!html || !/cid:/i.test(html)) {
    return [];
  }
  const seen = new Set<string>();
  const ordered: string[] = [];
  const add = (rawCid: string): void => {
    const norm = NormalizeContentId(DecodeBasicHtmlEntities(rawCid));
    if (norm && !seen.has(norm)) {
      seen.add(norm);
      ordered.push(norm);
    }
  };

  // 1. `<img ... src="cid:...">` (attribute-boundary safe)
  const imgTagRe = /<img\b([^>]*)>/gi;
  let tagMatch: RegExpExecArray | null = imgTagRe.exec(html);
  while (tagMatch !== null) {
    const attrs = tagMatch[1] ?? '';
    const srcRe = /(?:^|\s)src\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))/gi;
    let attrMatch: RegExpExecArray | null = srcRe.exec(attrs);
    while (attrMatch !== null) {
      const val = DecodeBasicHtmlEntities((attrMatch[1] ?? attrMatch[2] ?? attrMatch[3] ?? '').trim());
      if (/^cid:/i.test(val)) {
        add(val);
      }
      attrMatch = srcRe.exec(attrs);
    }
    tagMatch = imgTagRe.exec(html);
  }

  // 2. CSS `url(cid:...)` via strictly O(n) linear scanner (zero polynomial backtracking)
  for (const hit of findCssCidUrlsLinear(html)) {
    add(hit.RawCid);
  }

  return ordered;
}

/**
 * Validate and build a safe raster `data:image/...;base64,...` URL for inline `cid:` substitution.
 * Rejects `image/svg+xml`, HTML, and malformed base64 payloads so inline attachment resolution
 * never introduces active content.
 */
export function BuildSafeInlineImageDataUrl(
  base64: string | null | undefined,
  contentType: string | null | undefined,
): string | null {
  if (!base64 || !contentType) return null;
  let mime = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  if (mime === 'image/jpg') {
    mime = 'image/jpeg';
  }
  if (!SAFE_INLINE_RASTER_IMAGE_MIMES.has(mime)) {
    return null;
  }
  const cleaned = base64.replace(/\s+/g, '');
  if (!cleaned || !BASE64_STRICT_RE.test(cleaned)) {
    return null;
  }
  return `data:${mime};base64,${cleaned}`;
}

function isValidSafeInlineRasterDataUrl(dataUrl: string | undefined): dataUrl is string {
  if (!dataUrl) return false;
  const match = /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/i.exec(dataUrl);
  if (!match) return false;
  const mime = match[1]!.toLowerCase();
  return SAFE_INLINE_RASTER_IMAGE_MIMES.has(mime);
}

/**
 * Replace `cid:<contentId>` references in email HTML using a map of normalized Content-ID -> safe `data:` URL.
 * Unresolved `cid:` image tags receive `data-mj-pending-cid` (and have `src` removed) so broken-image boxes
 * never flash while inline bytes are loading.
 */
export function ReplaceCidImagesWithDataUrls(
  html: string,
  cidDataUrlMap: ReadonlyMap<string, string>,
): CidReplacementResult {
  if (!html || !/cid:/i.test(html)) {
    return { Html: html, ResolvedCount: 0, UnresolvedCids: [] };
  }

  let resolvedCount = 0;
  const unresolvedSet = new Set<string>();

  let out = html.replace(/<img\b([^>]*)>/gi, (fullTag, attrs: string) => {
    let changed = false;
    const updatedAttrs = attrs.replace(
      /(^|\s)src\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))/gi,
      (
        attrMatch,
        leadWs: string,
        dq: string | undefined,
        sq: string | undefined,
        bare: string | undefined,
      ) => {
        const rawVal = DecodeBasicHtmlEntities((dq ?? sq ?? bare ?? '').trim());
        if (!/^cid:/i.test(rawVal)) {
          return attrMatch;
        }
        changed = true;
        const normCid = NormalizeContentId(rawVal);
        const dataUrl = normCid ? cidDataUrlMap.get(normCid) : undefined;
        if (isValidSafeInlineRasterDataUrl(dataUrl)) {
          resolvedCount++;
          return `${leadWs}src="${dataUrl}" data-mj-inline-cid="${escapeAttrValue(normCid)}"`;
        }
        if (normCid) {
          unresolvedSet.add(normCid);
        }
        return `${leadWs}data-mj-pending-cid="${escapeAttrValue(normCid)}"`;
      },
    );
    return changed ? `<img${updatedAttrs}>` : fullTag;
  });

  // Emit unquoted `url(data:...)` via strictly O(n) linear scanner so double-quoted `style="..."` attributes are never broken.
  const cssMatches = findCssCidUrlsLinear(out);
  if (cssMatches.length > 0) {
    const parts: string[] = [];
    let cursor = 0;
    for (const hit of cssMatches) {
      parts.push(out.slice(cursor, hit.Start));
      const normCid = NormalizeContentId(DecodeBasicHtmlEntities(hit.RawCid));
      const dataUrl = normCid ? cidDataUrlMap.get(normCid) : undefined;
      if (isValidSafeInlineRasterDataUrl(dataUrl)) {
        resolvedCount++;
        parts.push(`url(${dataUrl})`);
      } else {
        if (normCid) {
          unresolvedSet.add(normCid);
        }
        parts.push('none');
      }
      cursor = hit.End;
    }
    parts.push(out.slice(cursor));
    out = parts.join('');
  }

  return {
    Html: out,
    ResolvedCount: resolvedCount,
    UnresolvedCids: [...unresolvedSet],
  };
}

const VALID_TRUSTED_EMAIL_RE = /^[^\s@<>",;]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;
const VALID_TRUSTED_DOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;

/**
 * Validate and normalize a single trusted-image sender entry (either a full email `user@domain.tld`
 * or a multi-label domain `domain.tld`, stripping an optional leading `@` on domain entries).
 * Returns `null` for bare TLDs, wildcards, whitespace, or malformed entries.
 */
export function ValidateAndNormalizeTrustedImageSender(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  let cleaned = raw.trim().toLowerCase();
  if (!cleaned || /\s/.test(cleaned)) return null;
  if (cleaned.startsWith('@')) {
    cleaned = cleaned.slice(1);
  }
  if (cleaned.includes('@')) {
    return VALID_TRUSTED_EMAIL_RE.test(cleaned) ? cleaned : null;
  }
  return VALID_TRUSTED_DOMAIN_RE.test(cleaned) ? cleaned : null;
}

/** Normalize, validate, and deduplicate a list of trusted email image senders / domains. */
export function NormalizeTrustedImageSenders(
  rawList: ReadonlyArray<string> | null | undefined,
): string[] {
  if (!Array.isArray(rawList) || rawList.length === 0) {
    return [];
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of rawList) {
    const normalized = ValidateAndNormalizeTrustedImageSender(raw);
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      out.push(normalized);
    }
  }
  return out;
}

/** Check whether `senderAddress` matches any exact email or domain entry in `trustedSenders`. */
export function DoesSenderMatchTrustedImages(
  senderAddress: string | null | undefined,
  trustedSenders: ReadonlyArray<string> | null | undefined,
): boolean {
  const sender = (senderAddress ?? '').trim().toLowerCase();
  if (!sender || !sender.includes('@') || !trustedSenders || trustedSenders.length === 0) {
    return false;
  }
  const senderDomain = sender.slice(sender.lastIndexOf('@') + 1);
  if (!senderDomain) return false;

  for (const entry of trustedSenders) {
    const norm = entry.trim().toLowerCase();
    if (!norm) continue;
    if (norm === sender) {
      return true;
    }
    if (norm.startsWith('@') && norm.length > 1) {
      if (senderDomain === norm.slice(1)) {
        return true;
      }
    } else if (!norm.includes('@') && norm.includes('.')) {
      if (senderDomain === norm) {
        return true;
      }
    }
  }
  return false;
}

const FORWARDED_SUBJECT_RE =
  /^(?:\[[^\]]{1,48}\]\s*)*(?:(?:re|aw|sv|antw|ref|r)\s*:\s*)*(?:fwd?|fw|wg|tr|rv|vb|vs|doorst|i)\s*[:\[]/i;

const FORWARDED_SUBSTRING_MARKERS: ReadonlyArray<string> = [
  '---------- forwarded message ----------',
  'begin forwarded message:',
  '--- forwarded message ---',
];

const LOCALIZED_SUBJECT_LABELS: ReadonlyArray<string> = ['subject:', 'betreff:', 'objet:', 'asunto:'];
const FORWARDED_VALUE_PREFIXES: ReadonlyArray<string> = ['fwd:', 'fw:', 'wg:', 'tr:', 'rv:'];

/**
 * Strictly O(n) linear detector for forwarded-message markers in HTML or plain text email bodies.
 * Replaces multi-branch polynomial regexes so untrusted email bodies never trigger ReDoS.
 */
function bodyContainsForwardedMarker(raw: string): boolean {
  if (!raw) return false;
  const lower = raw.toLowerCase();

  // 1. Standard plain/HTML forwarded headers (collapse runs of whitespace inside a short slice check)
  for (const marker of FORWARDED_SUBSTRING_MARKERS) {
    if (lower.includes(marker)) return true;
  }
  // Also tolerate irregular whitespace inside `--- forwarded message ---` markers linearly
  let fwdIdx = lower.indexOf('forwarded');
  while (fwdIdx !== -1) {
    const windowStart = Math.max(0, fwdIdx - 24);
    const windowEnd = Math.min(lower.length, fwdIdx + 36);
    const snippet = lower.slice(windowStart, windowEnd).replace(/\s+/g, ' ');
    if (
      snippet.includes('---------- forwarded message ----------') ||
      snippet.includes('begin forwarded message:') ||
      snippet.includes('--- forwarded message ---')
    ) {
      return true;
    }
    fwdIdx = lower.indexOf('forwarded', fwdIdx + 9);
  }

  // 2. Gmail forwarded attribute header (`class="...gmail_attr...">...forwarded message`)
  let gmailIdx = lower.indexOf('gmail_attr');
  while (gmailIdx !== -1) {
    const gtIdx = lower.indexOf('>', gmailIdx);
    if (gtIdx !== -1) {
      const afterGt = lower.slice(gtIdx + 1, gtIdx + 180).replace(/\s+/g, ' ');
      if (afterGt.includes('forwarded message')) {
        return true;
      }
    }
    gmailIdx = lower.indexOf('gmail_attr', gmailIdx + 10);
  }

  // 3. Outlook/Exchange `divRplyFwdMsg` whose header Subject/Betreff/Objet/Asunto carries a forward prefix
  let divIdx = lower.indexOf('divrplyfwdmsg');
  while (divIdx !== -1) {
    const gtIdx = lower.indexOf('>', divIdx);
    if (gtIdx !== -1) {
      const rawSlice = raw.slice(gtIdx + 1, gtIdx + 1801);
      const visibleLower = ExtractVisibleTextFromHtml(rawSlice).toLowerCase().replace(/\s+/g, ' ');
      for (const label of LOCALIZED_SUBJECT_LABELS) {
        let lblIdx = visibleLower.indexOf(label);
        while (lblIdx !== -1) {
          const rest = visibleLower.slice(lblIdx + label.length).trimStart();
          if (FORWARDED_VALUE_PREFIXES.some((prefix) => rest.startsWith(prefix))) {
            return true;
          }
          lblIdx = visibleLower.indexOf(label, lblIdx + label.length);
        }
      }
    }
    divIdx = lower.indexOf('divrplyfwdmsg', divIdx + 13);
  }

  return false;
}

/**
 * Detect whether an email message is a forwarded message (via `Fwd:`/`FW:` subject prefix,
 * including `Re: Fwd:`, or explicit forwarded-message header blocks in the HTML/plain body).
 */
export function IsForwardedEmailMessage(input: {
  Subject?: string | null;
  BodyHTML?: string | null;
  BodyPlainText?: string | null;
}): boolean {
  const subject = (input.Subject ?? '').trim();
  if (subject && FORWARDED_SUBJECT_RE.test(subject)) {
    return true;
  }
  const html = input.BodyHTML ?? '';
  if (html && bodyContainsForwardedMarker(html)) {
    return true;
  }
  const plain = input.BodyPlainText ?? '';
  if (plain && bodyContainsForwardedMarker(plain)) {
    return true;
  }
  return false;
}

/**
 * Evaluate the smart external remote-image privacy policy for a single email message:
 * - Explicit user click (`Load images`) always permits remote images for that message.
 * - Forwarded messages ALWAYS block external images by default (even from internal/trusted forwarders).
 * - Internal senders (matching connected account org domain or configured `InternalDomains`) auto-load.
 * - User-trusted senders/domains (`UserInfoEngine` persisted list) auto-load.
 * - External untrusted senders stay blocked by default.
 */
export function EvaluateEmailImagePolicy(input: EmailImagePolicyInput): EmailImagePolicyDecision {
  const normalizedSender = (input.SenderAddress ?? '').trim().toLowerCase() || null;
  const senderDomain =
    normalizedSender && normalizedSender.includes('@')
      ? normalizedSender.slice(normalizedSender.lastIndexOf('@') + 1)
      : null;
  const effectiveInternalDomains = BuildEffectiveInternalDomains(
    input.InternalDomains ?? [],
    input.AccountAddress,
  );
  const isInternalSender = Boolean(
    senderDomain && effectiveInternalDomains.some((d) => d === senderDomain),
  );
  const isTrustedSender = DoesSenderMatchTrustedImages(
    normalizedSender,
    input.TrustedImageSenders,
  );
  const isForwarded = IsForwardedEmailMessage(input);
  const canAlwaysTrustSender = Boolean(normalizedSender && normalizedSender.includes('@') && !isInternalSender && !isTrustedSender);

  if (input.UserExplicitlyLoaded) {
    return {
      AllowExternalImages: true,
      Reason: 'user-loaded',
      IsForwarded: isForwarded,
      IsInternalSender: isInternalSender,
      IsTrustedSender: isTrustedSender,
      CanAlwaysTrustSender: canAlwaysTrustSender,
      NormalizedSender: normalizedSender,
    };
  }

  if (isForwarded) {
    return {
      AllowExternalImages: false,
      Reason: 'forwarded-blocked',
      IsForwarded: true,
      IsInternalSender: isInternalSender,
      IsTrustedSender: isTrustedSender,
      CanAlwaysTrustSender: canAlwaysTrustSender,
      NormalizedSender: normalizedSender,
    };
  }

  if (isInternalSender) {
    return {
      AllowExternalImages: true,
      Reason: 'internal-sender',
      IsForwarded: false,
      IsInternalSender: true,
      IsTrustedSender: isTrustedSender,
      CanAlwaysTrustSender: false,
      NormalizedSender: normalizedSender,
    };
  }

  if (isTrustedSender) {
    return {
      AllowExternalImages: true,
      Reason: 'trusted-sender',
      IsForwarded: false,
      IsInternalSender: false,
      IsTrustedSender: true,
      CanAlwaysTrustSender: false,
      NormalizedSender: normalizedSender,
    };
  }

  return {
    AllowExternalImages: false,
    Reason: 'external-blocked',
    IsForwarded: false,
    IsInternalSender: false,
    IsTrustedSender: false,
    CanAlwaysTrustSender: canAlwaysTrustSender,
    NormalizedSender: normalizedSender,
  };
}

function isLocalSafeEmailResourceUrl(rawUrl: string): boolean {
  const decoded = DecodeBasicHtmlEntities(rawUrl);
  // Strip ASCII whitespace & C0 control chars just as WHATWG URL parsing does.
  let cleaned = '';
  for (let i = 0; i < decoded.length; i++) {
    const code = decoded.charCodeAt(i);
    if (code > 32) {
      cleaned += decoded[i]!;
    }
  }
  if (!cleaned) return false;
  return /^(?:data:|cid:)/i.test(cleaned);
}

function srcsetHasRemoteResource(rawSrcset: string): boolean {
  const candidates = rawSrcset.split(',');
  for (const cand of candidates) {
    const urlToken = cand.trim().split(/\s+/)[0] ?? '';
    if (urlToken && !isLocalSafeEmailResourceUrl(urlToken)) {
      return true;
    }
  }
  return false;
}

/**
 * Block all external remote resource loads (allowlisting ONLY local `data:`, `cid:`, and `#` URLs;
 * blocking `https://`, `http://`, protocol-relative `//`, backslash `\\`, `http:host`, `srcset`,
 * `poster`, legacy `background`, CSS `url()`, `image-set()`, and `@import`) in email HTML.
 * Rewrites `src` -> `data-mj-blocked-src` and stamps `data-mj-blocked-img="true"` so broken-image
 * boxes never appear. Defense-in-depth alongside the iframe's strict `default-src 'none'; img-src data: blob:` CSP.
 */
export function BlockExternalEmailImages(html: string): ExternalImageBlockResult {
  if (!html) {
    return { Html: html, BlockedCount: 0 };
  }
  let blockedCount = 0;

  // 1. Rewrite <img ...> src & srcset carrying non-local URLs (handles whitespace, `/`, and quote separators).
  let out = html.replace(/<img\b([^>]*)>/gi, (fullTag, attrs: string) => {
    let tagBlocked = false;

    let nextAttrs = attrs.replace(
      /(^|[\s/"'])src\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))/gi,
      (attrMatch, leadSep: string, dq: string | undefined, sq: string | undefined, bare: string | undefined) => {
        const value = (dq ?? sq ?? bare ?? '').trim();
        if (!value || isLocalSafeEmailResourceUrl(value)) {
          return attrMatch;
        }
        tagBlocked = true;
        const prefix = leadSep === '/' ? ' ' : leadSep === '"' || leadSep === "'" ? `${leadSep} ` : leadSep;
        return `${prefix}data-mj-blocked-src="${escapeAttrValue(value)}"`;
      },
    );

    nextAttrs = nextAttrs.replace(
      /(^|[\s/"'])srcset\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))/gi,
      (attrMatch, leadSep: string, dq: string | undefined, sq: string | undefined, bare: string | undefined) => {
        const value = (dq ?? sq ?? bare ?? '').trim();
        if (!srcsetHasRemoteResource(value)) {
          return attrMatch;
        }
        tagBlocked = true;
        const prefix = leadSep === '/' ? ' ' : leadSep === '"' || leadSep === "'" ? `${leadSep} ` : leadSep;
        return `${prefix}data-mj-blocked-srcset="${escapeAttrValue(value)}"`;
      },
    );

    if (!tagBlocked) {
      return fullTag;
    }
    blockedCount++;
    const hasFlag = /(?:^|\s)data-mj-blocked-img\s*=/i.test(nextAttrs);
    return `<img${nextAttrs}${hasFlag ? '' : ' data-mj-blocked-img="true"'}>`;
  });

  // 2. Rewrite <source>, <input>, <video>, <audio>, <track> src / srcset / poster attributes.
  out = out.replace(/<(source|input|video|audio|track)\b([^>]*)>/gi, (fullTag, tagName: string, attrs: string) => {
    let changed = false;
    const nextAttrs = attrs.replace(
      /(^|[\s/"'])(src|srcset|poster)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))/gi,
      (
        attrMatch,
        leadSep: string,
        attrName: string,
        dq: string | undefined,
        sq: string | undefined,
        bare: string | undefined,
      ) => {
        const value = (dq ?? sq ?? bare ?? '').trim();
        const isRemote =
          attrName.toLowerCase() === 'srcset'
            ? srcsetHasRemoteResource(value)
            : Boolean(value) && !isLocalSafeEmailResourceUrl(value);
        if (!isRemote) {
          return attrMatch;
        }
        changed = true;
        const prefix = leadSep === '/' ? ' ' : leadSep === '"' || leadSep === "'" ? `${leadSep} ` : leadSep;
        return `${prefix}data-mj-blocked-${attrName.toLowerCase()}="${escapeAttrValue(value)}"`;
      },
    );
    if (!changed) {
      return fullTag;
    }
    blockedCount++;
    return `<${tagName}${nextAttrs}>`;
  });

  // 3. Rewrite legacy HTML `background="..."` attributes on tables/cells/body.
  out = out.replace(
    /(^|[\s/"'])background\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))/gi,
    (attrMatch, leadSep: string, dq: string | undefined, sq: string | undefined, bare: string | undefined) => {
      const value = (dq ?? sq ?? bare ?? '').trim();
      if (!value || isLocalSafeEmailResourceUrl(value)) {
        return attrMatch;
      }
      blockedCount++;
      const prefix = leadSep === '/' ? ' ' : leadSep === '"' || leadSep === "'" ? `${leadSep} ` : leadSep;
      return `${prefix}data-mj-blocked-bg="${escapeAttrValue(value)}"`;
    },
  );

  // 4. Neutralize CSS `@import` rules, `image-set(...)`, CSS-escaped `url(...)`, and remote `url(...)`
  // inside both inline styles (including &quot;-serialized URLs) and <style> blocks.
  out = out.replace(/@import\s+(?:url\([^)]*\)|"[^"]*"|'[^']*'|&quot;[^&]*&quot;)[^;]*;?/gi, () => {
    blockedCount++;
    return '/* blocked-import */';
  });

  // Linear-time disjoint alternation (single-char `[^()]` prevents `(a*)*` catastrophic backtracking).
  out = out.replace(/(?:-webkit-)?image-set\((?:[^()]|\([^()]*\))*\)/gi, (full) => {
    if (/data:|cid:/i.test(full) && !/(?:https?:|\/\/|\\\\)/i.test(full)) {
      return full;
    }
    blockedCount++;
    return 'none';
  });

  // Match CSS `url(...)` (including CSS hex escapes like `\75rl(...)`) and allowlist only local schemes.
  out = out.replace(
    /(?:url|\\0{0,4}75\s?rl|\\0{0,4}55\s?rl)\(\s*(?:"([^"]*)"|'([^']*)'|&quot;([^&]*)&quot;|([^)\s]+))\s*\)/gi,
    (
      full,
      dq: string | undefined,
      sq: string | undefined,
      ent: string | undefined,
      bare: string | undefined,
    ) => {
      const value = (dq ?? sq ?? ent ?? bare ?? '').trim();
      if (isLocalSafeEmailResourceUrl(value)) {
        return full;
      }
      blockedCount++;
      return 'none';
    },
  );

  return { Html: out, BlockedCount: blockedCount };
}

/** Add `referrerpolicy="no-referrer"` to all `<img>` tags in sanitized email HTML. */
export function AddNoReferrerToEmailImages(html: string): string {
  if (!html || !/<\s*img\b/i.test(html)) {
    return html;
  }
  return html.replace(/<img\b([^>]*)>/gi, (_full, attrs: string) => {
    const cleaned = attrs.replace(/(^|\s)referrerpolicy\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
    return `<img${cleaned} referrerpolicy="no-referrer">`;
  });
}

/** Compute an ISO timestamp for a quick Snooze preset (`Later Today`, `Tomorrow 9 AM`, `Next Week`). */
export function ComputeSnoozePresetIso(preset: InboxSnoozePreset, now: Date = new Date()): string {
  const base = new Date(now.getTime());
  if (preset === 'laterToday') {
    const plusThreeHours = new Date(base.getTime() + 3 * 3_600_000); // 3 hours later today
    const fivePm = new Date(base.getTime());
    fivePm.setHours(17, 0, 0, 0);
    // Use 5 PM if it's at least 1 hour away and before +3h, else +3 hours.
    let target =
      fivePm.getTime() - base.getTime() >= 3_600_000 && fivePm.getTime() <= plusThreeHours.getTime()
        ? fivePm
        : plusThreeHours;
    // Never let "Later Today" spill into early next morning (e.g. 2:30 AM): clamp to 23:55 today if before 23:00, else tomorrow 9 AM.
    if (target.getDate() !== base.getDate()) {
      const endOfToday = new Date(base.getTime());
      endOfToday.setHours(23, 55, 0, 0);
      if (endOfToday.getTime() - base.getTime() >= 30 * 60_000) {
        target = endOfToday;
      } else {
        const tomorrowMorning = new Date(base.getTime());
        tomorrowMorning.setDate(tomorrowMorning.getDate() + 1);
        tomorrowMorning.setHours(9, 0, 0, 0);
        target = tomorrowMorning;
      }
    }
    return target.toISOString();
  }
  if (preset === 'tomorrowMorning') {
    const tomorrow = new Date(base.getTime());
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(9, 0, 0, 0);
    return tomorrow.toISOString();
  }
  // Next Week = next Monday 9:00 AM local time (always strictly in the future).
  const nextMonday = new Date(base.getTime());
  const day = nextMonday.getDay(); // 0=Sun, 1=Mon, ...
  const daysUntilMonday = day === 0 ? 1 : 8 - day;
  nextMonday.setDate(nextMonday.getDate() + daysUntilMonday);
  nextMonday.setHours(9, 0, 0, 0);
  return nextMonday.toISOString();
}

function escapeAttrValue(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const TRAILING_SPACER_BLOCK_TAGS: ReadonlySet<string> = new Set(['p', 'div', 'span', 'o:p']);
const BLANK_SPACER_ALLOWED_TAGS: ReadonlySet<string> = new Set([
  'br',
  'o:p',
  'span',
  'font',
  'b',
  'strong',
  'i',
  'em',
  'u',
  'p',
  'div',
]);
const TRAILING_SINGLE_BR_RE = /^<br\b[^<>]*\/?>$/i;

function isBlankSpacerContent(innerHtml: string): boolean {
  if (!innerHtml) return true;
  // Single-pass linear scanner: returns true ONLY when every tag is in the benign empty-formatting
  // allowlist and every text segment contains only whitespace or non-breaking/zero-width spaces.
  let pos = 0;
  while (pos < innerHtml.length) {
    const lt = innerHtml.indexOf('<', pos);
    const textEnd = lt === -1 ? innerHtml.length : lt;
    if (textEnd > pos) {
      const textSegment = innerHtml
        .slice(pos, textEnd)
        .replace(/&nbsp;|&#160;|&#xa0;|\u00a0|\u200b|\ufeff/gi, '')
        .trim();
      if (textSegment.length > 0) {
        return false;
      }
    }
    if (lt === -1) {
      break;
    }
    const gt = innerHtml.indexOf('>', lt + 1);
    if (gt === -1) {
      return false;
    }
    const rawTag = innerHtml.slice(lt + 1, gt).trim();
    const withoutSlash = rawTag.startsWith('/') ? rawTag.slice(1).trimStart() : rawTag;
    const nameMatch = /^([a-z][a-z0-9:-]*)/i.exec(withoutSlash);
    const tagName = nameMatch ? nameMatch[1]!.toLowerCase() : '';
    if (!BLANK_SPACER_ALLOWED_TAGS.has(tagName)) {
      return false;
    }
    pos = gt + 1;
  }
  return true;
}

/**
 * Trim trailing empty Outlook/Exchange HTML spacers (`<p class="MsoNormal"><o:p>&nbsp;</o:p></p>`,
 * `<div><br></div>`, trailing `<br>` runs) at the end of an HTML email fragment (including inside
 * a trailing `</body>` / `</html>` or single trailing `</div>` wrapper) so rendered emails do not
 * exhibit 200–350px of blank vertical void beneath their signature.
 *
 * Strictly bounded linear scanning — never runs polynomial regexes over untrusted HTML.
 */
export function TrimTrailingEmptyHtmlSpacers(html: string): string {
  if (!html || !html.trim()) {
    return html;
  }

  // Peel off trailing </body></html> closing suffix so we can trim empty blocks right before </body>.
  let suffix = '';
  let body = html.trimEnd();
  for (let pass = 0; pass < 3; pass++) {
    const closeHtmlMatch = /(<\/(?:body|html)\s*>\s*)$/i.exec(body);
    if (!closeHtmlMatch) break;
    suffix = closeHtmlMatch[1]! + suffix;
    body = body.slice(0, body.length - closeHtmlMatch[1]!.length).trimEnd();
  }

  // Also preserve a trailing closing `</div>` (e.g. Outlook `<div class="WordSection1">...</div>`)
  // by trimming empty spacers right inside it without breaking balanced wrapper tags.
  let wrapperSuffix = '';
  for (let depth = 0; depth < 3; depth++) {
    const prev = body;
    body = trimTrailingSpacerSequence(body);
    if (body !== prev) continue;
    const trailingDivClose = /(<\/div\s*>\s*)$/i.exec(body);
    if (!trailingDivClose) break;
    const beforeClose = body.slice(0, body.length - trailingDivClose[1]!.length).trimEnd();
    const trimmedInner = trimTrailingSpacerSequence(beforeClose);
    if (trimmedInner === beforeClose) {
      break;
    }
    wrapperSuffix = trailingDivClose[1]! + wrapperSuffix;
    body = trimmedInner;
  }

  return `${body}${wrapperSuffix}${suffix}`;
}

function trimTrailingSpacerSequence(input: string): string {
  // Lowercase once and shrink `endIdx` monotonically so peeling thousands of trailing empty
  // spacers runs in strictly O(n) time instead of O(n^2) repeated string lowercasing/slicing.
  let endIdx = input.length;
  while (endIdx > 0 && /\s/.test(input[endIdx - 1]!)) {
    endIdx--;
  }
  if (endIdx === 0) return '';
  const lower = input.slice(0, endIdx).toLowerCase();

  while (endIdx > 0) {
    const prevEnd = endIdx;
    const lastGt = endIdx - 1;
    if (input[lastGt] !== '>') {
      break;
    }
    const lastLt = input.lastIndexOf('<', lastGt);
    if (lastLt === -1) {
      break;
    }
    const tailTag = input.slice(lastLt, lastGt + 1);
    if (TRAILING_SINGLE_BR_RE.test(tailTag)) {
      endIdx = lastLt;
      while (endIdx > 0 && /\s/.test(input[endIdx - 1]!)) endIdx--;
      if (endIdx >= prevEnd) break;
      continue;
    }
    const closeMatch = /^<\/\s*([a-z][a-z0-9:-]*)\s*>$/i.exec(tailTag);
    if (!closeMatch) {
      break;
    }
    const tagName = closeMatch[1]!.toLowerCase();
    if (!TRAILING_SPACER_BLOCK_TAGS.has(tagName)) {
      break;
    }
    const openStart = findMatchingOpenTagBefore(input, lower, lastLt, tagName);
    if (openStart < 0 || openStart >= lastLt) {
      break;
    }
    const openEnd = input.indexOf('>', openStart);
    if (openEnd < 0 || openEnd >= lastLt) {
      break;
    }
    const inner = input.slice(openEnd + 1, lastLt);
    if (!isBlankSpacerContent(inner)) {
      break;
    }
    endIdx = openStart;
    while (endIdx > 0 && /\s/.test(input[endIdx - 1]!)) endIdx--;
    if (endIdx >= prevEnd) break;
  }
  return input.slice(0, endIdx);
}

function findMatchingOpenTagBefore(
  html: string,
  lower: string,
  closeTagStart: number,
  tagName: string,
): number {
  const openNeedle = `<${tagName}`;
  const closeNeedle = `</${tagName}`;
  let depth = 1;
  let searchEnd = closeTagStart;

  while (searchEnd > 0) {
    const prevOpen = lower.lastIndexOf(openNeedle, searchEnd - 1);
    const prevClose = lower.lastIndexOf(closeNeedle, searchEnd - 1);
    if (prevOpen === -1) {
      return -1;
    }
    if (prevClose > prevOpen) {
      const afterClose = lower[prevClose + closeNeedle.length] ?? '';
      if (!afterClose || /[\s>]/.test(afterClose)) {
        depth++;
      }
      searchEnd = prevClose;
      continue;
    }
    const afterOpen = lower[prevOpen + openNeedle.length] ?? '';
    if (!afterOpen || /[\s/>]/.test(afterOpen)) {
      const openEnd = html.indexOf('>', prevOpen);
      const isSelfClosing = openEnd > prevOpen && html[openEnd - 1] === '/';
      if (!isSelfClosing) {
        depth--;
        if (depth === 0) {
          return prevOpen;
        }
      }
    }
    searchEnd = prevOpen;
  }
  return -1;
}
