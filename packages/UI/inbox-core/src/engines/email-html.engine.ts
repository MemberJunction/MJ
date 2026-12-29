/**
 * Pure L0 Email HTML Privacy, Inline `cid:` Resolution, Luminance-Aware Dark-Mode Color Lifting,
 * Embedded Quoted-History Splitting, and Snooze Preset Calculation Engine.
 * Zero DOM, Angular, React, or MemberJunction runtime dependencies.
 */

import { BuildEffectiveInternalDomains } from './compose-reply.engine.js';

/** WCAG relative luminance ceiling below which dark-mode foreground text colors are lifted. */
export const DARK_MODE_TEXT_LUMINANCE_THRESHOLD = 0.28; // WCAG threshold ensuring dark navy/charcoal/forest text lifts cleanly on dark surfaces

/** Minimum target WCAG relative luminance for lifted chromatic text colors in dark mode. */
const DARK_MODE_LIFTED_TARGET_LUMINANCE = 0.45; // guarantees >= 6:1 contrast against #111827 dark reader surfaces

/** Binary-search precision steps when lifting dark chromatic colors in HSL space (`2^-16` precision). */
const HSL_BISECTION_STEPS = 16;

/** sRGB chroma floor (`(max-min)/255`) distinguishing genuinely chromatic colors from near-black/slate neutrals. */
const CHROMATIC_SRGB_CHROMA_FLOOR = 0.14; // avoids turning slate neutrals like #111827/#1f2937/#0f172a into blue

/** Relative luminance floor above which inline backgrounds are darkened in dark mode so lifted light text stays readable. */
const LIGHT_BACKGROUND_LUMINANCE_THRESHOLD = 0.40; // catches light grays (#eeeeee, #e9ecef), callouts (#e3f2fd), amber (#ffc107), and paper (#fff)

/** Relative luminance floor above which neutral light backgrounds snap directly to the host dark surface color. */
const PAPER_BACKGROUND_LUMINANCE_THRESHOLD = 0.85;

/** Default dark-mode primary foreground fallback when host token is unavailable. */
const DEFAULT_DARK_TEXT_HEX = '#e5e7eb';

/** Default dark-mode surface background fallback when host token is unavailable. */
const DEFAULT_DARK_BG_HEX = '#111827';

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

/** Standard CSS named colors commonly appearing in corporate/Outlook HTML email signatures & bodies. */
const NAMED_CSS_COLORS: Readonly<Record<string, readonly [number, number, number]>> = {
  black: [0, 0, 0],
  windowtext: [0, 0, 0],
  white: [255, 255, 255],
  navy: [0, 0, 128],
  darkblue: [0, 0, 139],
  mediumblue: [0, 0, 205],
  blue: [0, 0, 255],
  midnightblue: [25, 25, 112],
  darkslateblue: [72, 61, 139],
  indigo: [75, 0, 130],
  purple: [128, 0, 128],
  darkmagenta: [139, 0, 139],
  darkviolet: [148, 0, 211],
  rebeccapurple: [102, 51, 153],
  darkred: [139, 0, 0],
  maroon: [128, 0, 0],
  brown: [165, 42, 42],
  firebrick: [178, 34, 34],
  crimson: [220, 20, 60],
  red: [255, 0, 0],
  saddlebrown: [139, 69, 19],
  sienna: [160, 82, 45],
  chocolate: [210, 105, 30],
  darkgreen: [0, 100, 0],
  green: [0, 128, 0],
  forestgreen: [34, 139, 34],
  darkolivegreen: [85, 107, 47],
  seagreen: [46, 139, 87],
  teal: [0, 128, 128],
  darkcyan: [0, 139, 139],
  darkslategray: [47, 79, 79],
  darkslategrey: [47, 79, 79],
  dimgray: [105, 105, 105],
  dimgrey: [105, 105, 105],
  gray: [128, 128, 128],
  grey: [128, 128, 128],
  slategray: [112, 128, 144],
  slategrey: [112, 128, 144],
  steelblue: [70, 130, 180],
  royalblue: [65, 105, 225],
  olive: [128, 128, 0],
  snow: [255, 250, 250],
  ivory: [255, 255, 240],
  ghostwhite: [248, 248, 255],
  whitesmoke: [245, 245, 245],
  aliceblue: [240, 248, 255],
  seashell: [255, 245, 238],
  floralwhite: [255, 250, 240],
  linen: [250, 240, 230],
  cornsilk: [255, 248, 220],
  lavenderblush: [255, 240, 245],
  mintcream: [245, 255, 250],
  azure: [240, 255, 255],
};

/** Parsed RGBA color channels (`R`, `G`, `B` in `0..255`, `Alpha` in `0..1`). */
export interface ParsedRgbColor {
  R: number;
  G: number;
  B: number;
  Alpha: number;
}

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

/** Result of splitting primary HTML email prose from embedded quoted reply/forward history. */
export interface SplitHtmlQuotedHistoryResult {
  MainHtml: string;
  QuotedHtml: string | null;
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

/** Extract unique normalized `cid:` content IDs referenced by `<img src>` or CSS `url(...)` in HTML (linear-time, ReDoS-free). */
export function ExtractCidReferences(html: string): string[] {
  if (!html || !/cid:/i.test(html)) {
    return [];
  }
  const seen = new Set<string>();
  const ordered: string[] = [];
  const add = (rawCid: string): void => {
    const norm = NormalizeContentId(decodeBasicHtmlEntities(rawCid));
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
      const val = decodeBasicHtmlEntities((attrMatch[1] ?? attrMatch[2] ?? attrMatch[3] ?? '').trim());
      if (/^cid:/i.test(val)) {
        add(val);
      }
      attrMatch = srcRe.exec(attrs);
    }
    tagMatch = imgTagRe.exec(html);
  }

  // 2. CSS `url(cid:...)` (handles raw quotes, &quot;, and avoids overlapping whitespace quantifiers)
  const cssUrlRe = /url\(\s*(?:"cid:([^"]*)"|'cid:([^']*)'|&quot;cid:([^&]*)&quot;|cid:([^\s"')&]+))\s*\)/gi;
  let cssMatch: RegExpExecArray | null = cssUrlRe.exec(html);
  while (cssMatch !== null) {
    add(cssMatch[1] ?? cssMatch[2] ?? cssMatch[3] ?? cssMatch[4] ?? '');
    cssMatch = cssUrlRe.exec(html);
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
        const rawVal = decodeBasicHtmlEntities((dq ?? sq ?? bare ?? '').trim());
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

  // Emit unquoted `url(data:...)` so double-quoted `style="..."` attributes are never terminated prematurely.
  out = out.replace(
    /url\(\s*(?:"cid:([^"]*)"|'cid:([^']*)'|&quot;cid:([^&]*)&quot;|cid:([^\s"')&]+))\s*\)/gi,
    (
      _full,
      dqCid: string | undefined,
      sqCid: string | undefined,
      entCid: string | undefined,
      bareCid: string | undefined,
    ) => {
      const normCid = NormalizeContentId(decodeBasicHtmlEntities(dqCid ?? sqCid ?? entCid ?? bareCid ?? ''));
      const dataUrl = normCid ? cidDataUrlMap.get(normCid) : undefined;
      if (isValidSafeInlineRasterDataUrl(dataUrl)) {
        resolvedCount++;
        return `url(${dataUrl})`;
      }
      if (normCid) {
        unresolvedSet.add(normCid);
      }
      return 'none';
    },
  );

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
const FORWARDED_BODY_MARKER_RE =
  /(?:----------\s*forwarded\s+message\s*----------|begin\s+forwarded\s+message\s*:|---\s*forwarded\s+message\s*---|class\s*=\s*["'][^"']*gmail_attr[^"']*["'][^>]*>[\s\S]{0,160}forwarded\s+message|id\s*=\s*["']divRplyFwdMsg["'][^>]*>[\s\S]{0,1800}(?:Subject|Betreff|Objet|Asunto)\s*:\s*(?:<[^>]+>)*\s*(?:fwd?|fw|wg|tr|rv)\s*:)/i;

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
  if (html && FORWARDED_BODY_MARKER_RE.test(html)) {
    return true;
  }
  const plain = input.BodyPlainText ?? '';
  if (plain && FORWARDED_BODY_MARKER_RE.test(plain)) {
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
  const decoded = decodeBasicHtmlEntities(rawUrl);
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

/** Compute exact WCAG 2.1 sRGB relative luminance (`0` = black, `1` = white). */
export function ComputeRelativeLuminance(r: number, g: number, b: number): number {
  const linearize = (channel: number): number => {
    const srgb = Math.max(0, Math.min(255, channel)) / 255;
    return srgb <= 0.03928 ? srgb / 12.92 : Math.pow((srgb + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b);
}

/** Parse hex (`#rgb`, `#rrggbb`, `#rrggbbaa`), `rgb()`, `rgba()`, `hsl()`, `hsla()`, or named CSS color to RGB. */
export function ParseCssColorToRgb(raw: string): ParsedRgbColor | null {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || trimmed === 'transparent' || trimmed === 'inherit' || trimmed === 'currentcolor' || trimmed === 'initial') {
    return null;
  }

  const named = NAMED_CSS_COLORS[trimmed];
  if (named) {
    return { R: named[0], G: named[1], B: named[2], Alpha: 1 };
  }

  const hexMatch = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(trimmed);
  if (hexMatch) {
    const hex = hexMatch[1]!;
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(hex[0]! + hex[0]!, 16);
      const g = parseInt(hex[1]! + hex[1]!, 16);
      const b = parseInt(hex[2]! + hex[2]!, 16);
      const a = hex.length === 4 ? parseInt(hex[3]! + hex[3]!, 16) / 255 : 1;
      return { R: r, G: g, B: b, Alpha: a };
    }
    const r = parseInt(hex.slice(0, 2), 16);
    const g = parseInt(hex.slice(2, 4), 16);
    const b = parseInt(hex.slice(4, 6), 16);
    const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
    return { R: r, G: g, B: b, Alpha: a };
  }

  const rgbMatch =
    /^rgba?\(\s*(\d+(?:\.\d+)?%?)\s*[,\s]\s*(\d+(?:\.\d+)?%?)\s*[,\s]\s*(\d+(?:\.\d+)?%?)(?:\s*[,/]\s*(\d*(?:\.\d+)?%?))?\s*\)$/.exec(
      trimmed,
    );
  if (rgbMatch) {
    const parseChannel = (token: string): number =>
      token.endsWith('%') ? Math.round((parseFloat(token) / 100) * 255) : Math.round(parseFloat(token));
    const r = clampByte(parseChannel(rgbMatch[1]!));
    const g = clampByte(parseChannel(rgbMatch[2]!));
    const b = clampByte(parseChannel(rgbMatch[3]!));
    const alpha = rgbMatch[4] !== undefined ? parseAlpha(rgbMatch[4]) : 1;
    return { R: r, G: g, B: b, Alpha: alpha };
  }

  const hslMatch =
    /^hsla?\(\s*(-?\d+(?:\.\d+)?)(?:deg)?\s*[,\s]\s*(\d+(?:\.\d+)?)%\s*[,\s]\s*(\d+(?:\.\d+)?)%(?:\s*[,/]\s*(\d*(?:\.\d+)?%?))?\s*\)$/.exec(
      trimmed,
    );
  if (hslMatch) {
    const h = ((parseFloat(hslMatch[1]!) % 360) + 360) % 360;
    const s = Math.max(0, Math.min(100, parseFloat(hslMatch[2]!))) / 100;
    const l = Math.max(0, Math.min(100, parseFloat(hslMatch[3]!))) / 100;
    const [r, g, b] = hslToRgb(h, s, l);
    const alpha = hslMatch[4] !== undefined ? parseAlpha(hslMatch[4]) : 1;
    return { R: r, G: g, B: b, Alpha: alpha };
  }

  return null;
}

/**
 * Lift a single CSS foreground color for dark-mode readability if its WCAG relative luminance
 * falls below {@link DARK_MODE_TEXT_LUMINANCE_THRESHOLD} (`0.28`).
 * - Neutral/low-chroma dark colors (including near-black slates like `#111827`, `#1f2937`, `#0f172a`)
 *   lift cleanly to `fallbackLightColor` (resolved host primary text hex).
 * - Genuinely chromatic dark colors (e.g. corporate navy `#004B87`, forest green, burgundy) preserve their
 *   hue and natural saturation while raising lightness until relative luminance reaches `>= 0.45`.
 * Returns `null` when the color is already readable or unparseable.
 */
export function LiftColorForDarkMode(
  rawColor: string,
  fallbackLightColor: string = DEFAULT_DARK_TEXT_HEX,
): string | null {
  const parsed = ParseCssColorToRgb(rawColor);
  if (!parsed || parsed.Alpha === 0) {
    return null;
  }
  const lum = ComputeRelativeLuminance(parsed.R, parsed.G, parsed.B);
  if (lum >= DARK_MODE_TEXT_LUMINANCE_THRESHOLD) {
    return null;
  }

  // Use sRGB chroma (max-min)/255 rather than HSL saturation (which inflates at very low lightness
  // and would otherwise turn Tailwind slate body text like #111827/#1f2937 into blue).
  const chroma = (Math.max(parsed.R, parsed.G, parsed.B) - Math.min(parsed.R, parsed.G, parsed.B)) / 255;
  if (chroma < CHROMATIC_SRGB_CHROMA_FLOOR) {
    if (parsed.Alpha < 1) {
      const fb = ParseCssColorToRgb(fallbackLightColor) ?? { R: 229, G: 231, B: 235, Alpha: 1 };
      return `rgba(${fb.R}, ${fb.G}, ${fb.B}, ${roundAlpha(parsed.Alpha)})`;
    }
    return fallbackLightColor;
  }

  const [h, s, l] = rgbToHsl(parsed.R, parsed.G, parsed.B);
  // Chromatic dark color: preserve hue and natural saturation (capped gently so dark tints stay clean)
  // and binary-search HSL lightness up to target WCAG relative luminance >= 0.45.
  const targetSat = Math.min(0.88, Math.max(0.35, s));
  let lo = Math.max(l, 0.42);
  let hi = 0.92;
  for (let i = 0; i < HSL_BISECTION_STEPS; i++) {
    const mid = (lo + hi) / 2;
    const [mr, mg, mb] = hslToRgb(h, targetSat, mid);
    if (ComputeRelativeLuminance(mr, mg, mb) < DARK_MODE_LIFTED_TARGET_LUMINANCE) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  const [lr, lg, lb] = hslToRgb(h, targetSat, hi);
  if (parsed.Alpha < 1) {
    return `rgba(${lr}, ${lg}, ${lb}, ${roundAlpha(parsed.Alpha)})`;
  }
  return rgbToHex(lr, lg, lb);
}

/**
 * Darken a light inline background (`luminance >= 0.40`, including `#ffffff`, `#eeeeee`, `#e9ecef`,
 * `#e3f2fd`, `#ffc107`) into a dark-mode-safe surface preserving hue so lifted light text always
 * maintains high contrast. Returns `null` if the background is already dark or transparent.
 */
export function DarkenBackgroundForDarkMode(
  rawColor: string,
  hostBgColor: string = DEFAULT_DARK_BG_HEX,
): string | null {
  const parsed = ParseCssColorToRgb(rawColor);
  if (!parsed || parsed.Alpha <= 0.5) {
    return null;
  }
  const lum = ComputeRelativeLuminance(parsed.R, parsed.G, parsed.B);
  if (lum < LIGHT_BACKGROUND_LUMINANCE_THRESHOLD) {
    return null;
  }
  const chroma = (Math.max(parsed.R, parsed.G, parsed.B) - Math.min(parsed.R, parsed.G, parsed.B)) / 255;
  // Near-white / neutral light paper snaps directly to host dark canvas.
  if (lum >= PAPER_BACKGROUND_LUMINANCE_THRESHOLD && chroma < 0.10) {
    return hostBgColor;
  }
  // Mid-light neutrals (e.g. #eeeeee, #e9ecef table headers) map to a subtle elevated dark surface.
  if (chroma < 0.10) {
    const [dr, dg, db] = hslToRgb(220, 0.14, 0.16);
    return parsed.Alpha < 1 ? `rgba(${dr}, ${dg}, ${db}, ${roundAlpha(parsed.Alpha)})` : rgbToHex(dr, dg, db);
  }
  // Tinted light callouts/banners (e.g. #e3f2fd info box, #ffc107 amber banner) preserve hue in dark range.
  const [h, s] = rgbToHsl(parsed.R, parsed.G, parsed.B);
  const darkSat = Math.min(0.45, Math.max(0.20, s * 0.55));
  const [dr, dg, db] = hslToRgb(h, darkSat, 0.17);
  if (parsed.Alpha < 1) {
    return `rgba(${dr}, ${dg}, ${db}, ${roundAlpha(parsed.Alpha)})`;
  }
  return rgbToHex(dr, dg, db);
}

function resolveHexFallback(color: string, defaultHex: string): string {
  const trimmed = color.trim();
  const parsed = ParseCssColorToRgb(trimmed);
  if (parsed) {
    return rgbToHex(parsed.R, parsed.G, parsed.B);
  }
  return defaultHex;
}

/**
 * Rewrite low-luminance foreground text colors (`style="... color: ..."`, `<font color="...">`,
 * and `<style>` blocks) and light inline backgrounds (`luminance >= 0.40`) across email HTML so
 * corporate/Outlook signatures, callouts, and table cells read effortlessly in dark mode.
 */
export function LiftDarkModeHtmlColors(
  html: string,
  hostTextColor: string = DEFAULT_DARK_TEXT_HEX,
  hostBgColor: string = DEFAULT_DARK_BG_HEX,
): string {
  if (!html) return html;
  const safeText = hostTextColor.trim() || DEFAULT_DARK_TEXT_HEX;
  const safeBg = hostBgColor.trim() || DEFAULT_DARK_BG_HEX;
  // Legacy HTML attributes (<font color>, bgcolor) do not understand CSS var(...) expressions.
  const legacyTextHex = resolveHexFallback(safeText, DEFAULT_DARK_TEXT_HEX);
  const legacyBgHex = resolveHexFallback(safeBg, DEFAULT_DARK_BG_HEX);

  // 1. Lift foreground & darken light backgrounds inside inline `style="..."` attributes.
  let out = html.replace(/\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi, (full, dq: string | undefined, sq: string | undefined) => {
    const quote = dq !== undefined ? '"' : "'";
    const rawStyle = dq ?? sq ?? '';
    const transformed = transformCssDeclarationListForDarkMode(rawStyle, safeText, safeBg);
    return transformed === rawStyle ? full : `style=${quote}${transformed}${quote}`;
  });

  // 2. Lift foreground & darken light backgrounds inside `<style>...</style>` blocks.
  out = out.replace(/<style\b([^>]*)>([\s\S]*?)<\/style>/gi, (_full, attrs: string, cssBody: string) => {
    const transformedCss = cssBody.replace(/\{([^{}]*)\}/g, (_block, decls: string) => {
      return `{${transformCssDeclarationListForDarkMode(decls, safeText, safeBg)}}`;
    });
    return `<style${attrs}>${transformedCss}</style>`;
  });

  // 3. Lift legacy `<font color="...">` attributes (strictly resolved hex).
  out = out.replace(/<font\b([^>]*)>/gi, (full, attrs: string) => {
    const nextAttrs = attrs.replace(
      /(^|\s)color\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))/gi,
      (attrMatch, leadWs: string, dq: string | undefined, sq: string | undefined, bare: string | undefined) => {
        const rawColor = (dq ?? sq ?? bare ?? '').trim();
        const lifted = LiftColorForDarkMode(rawColor, legacyTextHex);
        return lifted ? `${leadWs}color="${resolveHexFallback(lifted, legacyTextHex)}"` : attrMatch;
      },
    );
    return nextAttrs === attrs ? full : `<font${nextAttrs}>`;
  });

  // 4. Darken legacy `bgcolor="..."` attributes (strictly resolved hex).
  out = out.replace(
    /(^|\s)bgcolor\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))/gi,
    (attrMatch, leadWs: string, dq: string | undefined, sq: string | undefined, bare: string | undefined) => {
      const rawColor = (dq ?? sq ?? bare ?? '').trim();
      const darkened = DarkenBackgroundForDarkMode(rawColor, legacyBgHex);
      if (darkened) {
        return `${leadWs}bgcolor="${resolveHexFallback(darkened, legacyBgHex)}"`;
      }
      return attrMatch;
    },
  );

  return out;
}

function transformCssDeclarationListForDarkMode(
  declarations: string,
  hostTextColor: string,
  hostBgColor: string,
): string {
  const parts = declarations.split(';');
  let changed = false;

  const nextParts = parts.map((part) => {
    const colonIdx = part.indexOf(':');
    if (colonIdx <= 0) return part;
    const prop = part.slice(0, colonIdx).trim().toLowerCase();
    const rawVal = part.slice(colonIdx + 1).trim();
    if (!rawVal) return part;

    const importantMatch = /\s*!important\s*$/i.exec(rawVal);
    const hasImportant = Boolean(importantMatch);
    const valueOnly = importantMatch ? rawVal.slice(0, importantMatch.index).trim() : rawVal;

    if (prop === 'color') {
      const lifted = LiftColorForDarkMode(valueOnly, hostTextColor);
      if (lifted) {
        changed = true;
        return `${part.slice(0, colonIdx)}: ${lifted}${hasImportant ? ' !important' : ''}`;
      }
    } else if (prop === 'background-color' || prop === 'background') {
      const darkened = DarkenBackgroundForDarkMode(valueOnly, hostBgColor);
      if (darkened) {
        changed = true;
        return `${part.slice(0, colonIdx)}: ${darkened}${hasImportant ? ' !important' : ''}`;
      }
    }
    return part;
  });

  return changed ? nextParts.join(';') : declarations;
}

const HTML_QUOTE_START_PATTERNS: ReadonlyArray<RegExp> = [
  // Outlook Web / Desktop / Exchange reply/forward divider (with optional immediately preceding <hr> or <div id="appendonsend">)
  /(?:<div\b[^>]*\bid\s*=\s*["']appendonsend["'][^>]*>\s*<\/div>\s*)?(?:<hr\b[^>]*\/?>\s*)?<div\b[^>]*\bid\s*=\s*["']divRplyFwdMsg["'][^>]*>/i,
  // Gmail quote wrapper / container
  /<div\b[^>]*\bclass\s*=\s*["'][^"']*\bgmail_quote(?:_container)?\b[^"']*["'][^>]*>/i,
  // Gmail blockquote
  /<blockquote\b[^>]*\bclass\s*=\s*["'][^"']*\bgmail_quote\b[^"']*["'][^>]*>/i,
  // Apple Mail / Thunderbird cited blockquote (with optional immediately preceding "On ... wrote:" line)
  /(?:<(?:div|p)\b[^>]*>\s*On\s+[\s\S]{1,180}?wrote:\s*<\/(?:div|p)>\s*)?<blockquote\b[^>]*\btype\s*=\s*["']cite["'][^>]*>/i,
  // Generic <hr> followed by Outlook/Exchange email header block (requires email Sent:/Subject: or @-address to avoid itinerary false positives)
  /<hr\b[^>]*\/?>\s*(?:<(?:div|p|span|b|strong|font)\b[^>]*>\s*)*From\s*:\s*[\s\S]{0,600}?(?:Sent\s*:|@[\s\S]{0,300}?(?:Sent|Date)\s*:)[\s\S]{0,600}?Subject\s*:/i,
];

function extractVisibleTextLength(htmlFragment: string): number {
  const withoutStyle = htmlFragment
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
  const text = withoutStyle
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length;
}

/**
 * Detect embedded Outlook (`divRplyFwdMsg`), Gmail (`.gmail_quote`), Apple Mail (`blockquote[type=cite]`),
 * or `<hr>` + `From:/Sent:/To:/Subject:` quoted reply history inside HTML email bodies and split it
 * into `{ MainHtml, QuotedHtml }` so the UI can tuck quoted history behind a crisp `•••` toggle.
 * Preserves the full HTML unsplit when there is no substantive primary prose before the quote block,
 * or when `options.IsForwarded` is true (so forwarded content isn't hidden behind `•••`).
 * Copies `<style>` blocks into `QuotedHtml` so quoted frames retain email CSS classes.
 */
export function SplitHtmlQuotedHistory(
  html: string,
  options?: { IsForwarded?: boolean },
): SplitHtmlQuotedHistoryResult {
  if (!html || !html.trim() || options?.IsForwarded) {
    return { MainHtml: html, QuotedHtml: null };
  }

  let earliestIndex = -1;
  for (const pattern of HTML_QUOTE_START_PATTERNS) {
    const match = pattern.exec(html);
    if (match && match.index > 0) {
      if (earliestIndex === -1 || match.index < earliestIndex) {
        earliestIndex = match.index;
      }
    }
  }

  if (earliestIndex <= 0) {
    return { MainHtml: html, QuotedHtml: null };
  }

  const mainPart = html.slice(0, earliestIndex).trim();
  const quotedPart = html.slice(earliestIndex).trim();

  // Never collapse the entire email if there is no meaningful primary prose before the quote block.
  if (extractVisibleTextLength(mainPart) === 0 || extractVisibleTextLength(quotedPart) === 0) {
    return { MainHtml: html, QuotedHtml: null };
  }

  // Carry any `<style>` definitions from the main half into the quoted iframe so MSO/email classes remain styled.
  const styleBlocks = mainPart.match(/<style\b[^>]*>[\s\S]*?<\/style>/gi);
  const styledQuoted =
    styleBlocks && styleBlocks.length > 0 && !/<style\b/i.test(quotedPart)
      ? `${styleBlocks.join('\n')}\n${quotedPart}`
      : quotedPart;

  return {
    MainHtml: mainPart,
    QuotedHtml: styledQuoted,
  };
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

function decodeBasicHtmlEntities(value: string): string {
  if (!value.includes('&')) return value;
  return value
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#0*39;|&#x0*27;/gi, "'")
    .replace(/&#0*34;|&#x0*22;/gi, '"')
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&amp;/gi, '&');
}

function escapeAttrValue(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Number.isFinite(n) ? n : 0));
}

function parseAlpha(token: string): number {
  const cleaned = token.trim();
  if (!cleaned) return 1;
  const val = cleaned.endsWith('%') ? parseFloat(cleaned) / 100 : parseFloat(cleaned);
  return Math.max(0, Math.min(1, Number.isFinite(val) ? val : 1));
}

function roundAlpha(alpha: number): string {
  return Number(alpha.toFixed(3)).toString();
}

function rgbToHex(r: number, g: number, b: number): string {
  const toHex = (c: number) => clampByte(Math.round(c)).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) {
    return [0, 0, l];
  }
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) {
    h = (gn - bn) / d + (gn < bn ? 6 : 0);
  } else if (max === gn) {
    h = (bn - rn) / d + 2;
  } else {
    h = (rn - gn) / d + 4;
  }
  return [h * 60, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (h < 60) {
    [r1, g1, b1] = [c, x, 0];
  } else if (h < 120) {
    [r1, g1, b1] = [x, c, 0];
  } else if (h < 180) {
    [r1, g1, b1] = [0, c, x];
  } else if (h < 240) {
    [r1, g1, b1] = [0, x, c];
  } else if (h < 300) {
    [r1, g1, b1] = [x, 0, c];
  } else {
    [r1, g1, b1] = [c, 0, x];
  }
  return [
    clampByte(Math.round((r1 + m) * 255)),
    clampByte(Math.round((g1 + m) * 255)),
    clampByte(Math.round((b1 + m) * 255)),
  ];
}
