/**
 * Pure L0 ViewType schematic preview motif resolver and strict allowlist SVG sanitizer.
 * Zero MJ runtime, zero framework, zero DOM dependencies.
 */

/** Subtype schematic preview rule matching a saved view-type config property. */
export interface ViewTypePreviewMotifRule {
  MatchField: string;
  MatchValue: string;
  SubtypeLabel?: string;
  PreviewSvg: string;
}

/** Resolved preview badge and sanitized SVG markup for a saved display card. */
export interface ResolvedViewTypePreviewMotif {
  BadgeLabel: string;
  SubtypeLabel?: string;
  PreviewSvg: string;
}

/** Safe fallback schematic SVG using strictly `--mj-*` CSS tokens. */
export const FALLBACK_VIEW_TYPE_PREVIEW_SVG =
  '<svg viewBox="0 0 160 56" fill="none">' +
  '<rect x="6" y="4" width="148" height="48" rx="6" fill="var(--mj-bg-surface)" stroke="var(--mj-border-default)" stroke-width="1"/>' +
  '<rect x="14" y="12" width="56" height="6" rx="3" fill="var(--mj-brand-primary)" fill-opacity="0.45"/>' +
  '<rect x="14" y="24" width="126" height="5" rx="2.5" fill="var(--mj-text-muted)" fill-opacity="0.3"/>' +
  '<rect x="14" y="34" width="102" height="5" rx="2.5" fill="var(--mj-text-muted)" fill-opacity="0.25"/>' +
  '</svg>';

const ALLOWED_SVG_TAGS = new Set<string>(['svg', 'g', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'path', 'defs', 'lineargradient', 'stop']);
const ALLOWED_SVG_ATTRS = new Set<string>([
  'viewbox', 'width', 'height', 'x', 'y', 'rx', 'ry', 'cx', 'cy', 'r', 'x1', 'y1', 'x2', 'y2',
  'd', 'points', 'fill', 'stroke', 'stroke-width', 'stroke-dasharray', 'stroke-linecap',
  'stroke-linejoin', 'opacity', 'fill-opacity', 'stroke-opacity', 'transform', 'offset',
  'stop-color', 'stop-opacity', 'id', 'gradientunits',
]);
const CANONICAL_SVG_ATTR: Record<string, string> = { viewbox: 'viewBox', gradientunits: 'gradientUnits' };
const CANONICAL_SVG_TAG: Record<string, string> = { lineargradient: 'linearGradient' };

/** Strict allowlist-based SVG sanitizer operating identically in Node, Angular, and React. */
export function SanitizePreviewSvg(svg: string | null | undefined): string {
  if (typeof svg !== 'string') return '';
  let cleaned = stripBlock(svg, '<!--', '-->');
  cleaned = stripBlock(cleaned, '<![CDATA[', ']]>');
  cleaned = stripBlock(cleaned, '<!DOCTYPE', '>');
  cleaned = stripBlock(cleaned, '<?', '?>');
  cleaned = cleaned.trim();
  if (!cleaned) return '';

  const tokens = tokenizeTags(cleaned);
  const out: string[] = [];
  const stack: string[] = [];
  let skipDepth = 0;
  let sawRoot = false;

  for (const tok of tokens) {
    const lower = tok.TagName.toLowerCase();
    if (tok.IsClosing) {
      if (skipDepth > 0) { skipDepth--; continue; }
      if (!ALLOWED_SVG_TAGS.has(lower)) continue;
      const canon = CANONICAL_SVG_TAG[lower] ?? lower;
      if (stack.length > 0 && stack[stack.length - 1] === canon) {
        stack.pop();
        out.push(`</${canon}>`);
        if (sawRoot && stack.length === 0) break;
      }
      continue;
    }
    if (skipDepth > 0 || !ALLOWED_SVG_TAGS.has(lower)) {
      if (!tok.IsSelfClosing) skipDepth++;
      continue;
    }
    if (!sawRoot) {
      if (lower !== 'svg') { if (!tok.IsSelfClosing) skipDepth++; continue; }
      sawRoot = true;
    } else if (lower === 'svg') {
      if (!tok.IsSelfClosing) skipDepth++;
      continue;
    }
    const canon = CANONICAL_SVG_TAG[lower] ?? lower;
    const safeAttrs: string[] = [];
    const seen = new Set<string>();
    for (const attr of parseAttrs(tok.RawAttrs)) {
      const al = attr.Name.toLowerCase();
      if (al.startsWith('on') || al === 'href' || al.endsWith(':href') || al === 'style') continue;
      if (!ALLOWED_SVG_ATTRS.has(al) || !isSafeAttrValue(al, attr.Value)) continue;
      const ca = CANONICAL_SVG_ATTR[al] ?? al;
      if (seen.has(ca)) continue;
      seen.add(ca);
      safeAttrs.push(`${ca}="${escapeAttr(attr.Value.trim())}"`);
    }
    const attrStr = safeAttrs.length > 0 ? ` ${safeAttrs.join(' ')}` : '';
    if (tok.IsSelfClosing) {
      out.push(`<${canon}${attrStr}/>`);
      if (canon === 'svg' && stack.length === 0) break;
    } else {
      stack.push(canon);
      out.push(`<${canon}${attrStr}>`);
    }
  }
  while (stack.length > 0) {
    const open = stack.pop();
    if (open) out.push(`</${open}>`);
  }
  return sawRoot && out.length > 0 ? out.join('') : '';
}

/** Resolves a schematic preview badge and sanitized SVG against configured motif rules. */
export function ResolveViewTypePreviewMotif(
  viewTypeName: string,
  defaultSvg?: string | null,
  motifs?: readonly ViewTypePreviewMotifRule[] | null,
  savedConfig?: Readonly<Record<string, unknown>> | null,
): ResolvedViewTypePreviewMotif {
  const baseLabel = viewTypeName.trim() || 'Grid';
  if (motifs && savedConfig) {
    for (const rule of motifs) {
      const actual = readConfigValue(savedConfig, rule.MatchField);
      if (actual !== null && actual.toLowerCase() === rule.MatchValue.trim().toLowerCase()) {
        const sanitized = SanitizePreviewSvg(rule.PreviewSvg) || SanitizePreviewSvg(defaultSvg) || FALLBACK_VIEW_TYPE_PREVIEW_SVG;
        const subtype = rule.SubtypeLabel?.trim() || undefined;
        return {
          BadgeLabel: subtype ? `${baseLabel} · ${subtype}` : baseLabel,
          SubtypeLabel: subtype,
          PreviewSvg: sanitized,
        };
      }
    }
  }
  return {
    BadgeLabel: baseLabel,
    PreviewSvg: SanitizePreviewSvg(defaultSvg) || FALLBACK_VIEW_TYPE_PREVIEW_SVG,
  };
}

function readConfigValue(cfg: Readonly<Record<string, unknown>>, fieldName: string): string | null {
  const direct = cfg[fieldName];
  if (direct !== undefined && direct !== null) return String(direct).trim();
  const target = fieldName.toLowerCase();
  for (const [k, v] of Object.entries(cfg)) {
    if (k.toLowerCase() === target && v !== undefined && v !== null) return String(v).trim();
  }
  return null;
}

function stripBlock(input: string, start: string, end: string): string {
  const hay = input.toLowerCase();
  const sn = start.toLowerCase();
  const en = end.toLowerCase();
  let cursor = 0;
  let ms = hay.indexOf(sn, cursor);
  if (ms === -1) return input;
  const parts: string[] = [];
  while (ms !== -1) {
    const me = hay.indexOf(en, ms + sn.length);
    if (me === -1) break;
    if (ms > cursor) parts.push(input.slice(cursor, ms));
    cursor = me + en.length;
    ms = hay.indexOf(sn, cursor);
  }
  if (cursor < input.length) parts.push(input.slice(cursor));
  return parts.join('');
}

function tokenizeTags(input: string): Array<{ IsClosing: boolean; TagName: string; RawAttrs: string; IsSelfClosing: boolean }> {
  const tokens: Array<{ IsClosing: boolean; TagName: string; RawAttrs: string; IsSelfClosing: boolean }> = [];
  let cursor = 0;
  let cachedGt = -1;
  while (cursor < input.length) {
    const lt = input.indexOf('<', cursor);
    if (lt === -1) break;
    if (cachedGt <= lt) {
      cachedGt = input.indexOf('>', lt + 1);
      if (cachedGt === -1) break;
    }
    const nextLt = input.indexOf('<', lt + 1);
    if (nextLt !== -1 && nextLt < cachedGt) {
      cursor = nextLt;
      continue;
    }
    const gt = cachedGt;
    cursor = gt + 1;
    const inner = input.slice(lt + 1, gt).trim();
    if (!inner) continue;
    const isClosing = inner.startsWith('/');
    let body = isClosing ? inner.slice(1).trimStart() : inner;
    const isSelfClosing = !isClosing && body.endsWith('/');
    if (isSelfClosing) body = body.slice(0, -1).trimEnd();
    const match = /^([A-Za-z][A-Za-z0-9:-]*)([\s\S]*)$/.exec(body);
    if (!match) continue;
    tokens.push({ IsClosing: isClosing, TagName: match[1] ?? '', RawAttrs: match[2] ?? '', IsSelfClosing: isSelfClosing });
  }
  return tokens;
}

function parseAttrs(raw: string): Array<{ Name: string; Value: string }> {
  const attrs: Array<{ Name: string; Value: string }> = [];
  let i = 0;
  while (i < raw.length) {
    while (i < raw.length && /\s/.test(raw[i] ?? '')) i++;
    const nameStart = i;
    while (i < raw.length && /[A-Za-z0-9_.:-]/.test(raw[i] ?? '')) i++;
    if (i === nameStart) { i++; continue; }
    const name = raw.slice(nameStart, i);
    while (i < raw.length && /\s/.test(raw[i] ?? '')) i++;
    if (raw[i] !== '=') continue;
    i++;
    while (i < raw.length && /\s/.test(raw[i] ?? '')) i++;
    const quote = raw[i];
    if (quote !== '"' && quote !== "'") continue;
    const end = raw.indexOf(quote, i + 1);
    if (end === -1) break;
    attrs.push({ Name: name, Value: raw.slice(i + 1, end) });
    i = end + 1;
  }
  return attrs;
}

function isSafeAttrValue(attrLower: string, raw: string): boolean {
  const t = raw.trim();
  if (!t || t.length > 1024 || /[<>]/.test(t)) return false;
  const l = t.toLowerCase();
  if (l.includes('javascript:') || l.includes('vbscript:') || l.includes('data:') || l.includes('expression(') || l.includes('@import')) return false;
  if (l.includes('url(') && !/^url\(\s*#[a-zA-Z_][a-zA-Z0-9_-]*\s*\)$/.test(t)) return false;
  if (attrLower === 'fill' || attrLower === 'stroke' || attrLower === 'stop-color') {
    return l === 'none' || l === 'transparent' || l === 'currentcolor' || /^var\(\s*--mj-[a-z0-9-]+\s*\)$/i.test(t) || /^url\(\s*#[a-zA-Z_][a-zA-Z0-9_-]*\s*\)$/.test(t);
  }
  return true;
}

function escapeAttr(val: string): string {
  return val.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
