/**
 * Pure L0 metadata-driven ViewType configuration types, schematic preview motif resolver,
 * and strict allowlist SVG sanitizer for Saved View cards and View Properties studio.
 */

/**
 * Standard built-in tab keys supported by the unified View Properties studio
 * (`<mj-view-config-panel>`).
 */
export type ViewConfigStandardTabKey =
  | 'view-type'
  | 'type-settings'
  | 'columns'
  | 'filters'
  | 'sorting'
  | 'aggregates'
  | 'sharing'
  | 'properties';

/**
 * Pluggable per-tab component definition inside `ViewTypeConfiguration.PropSheetTabs`.
 * The View Properties studio resolves `DriverClass` through `MJGlobal.Instance.ClassFactory`
 * and renders the plugin component inside its own left-rail tab.
 */
export interface ViewConfigCustomTabDefinition {
  /** Stable unique tab key (e.g. 'chart-styling', 'geo-layers'). */
  Key: string;
  /** Tab display label in the View Properties left rail. */
  Label: string;
  /** Optional Font Awesome icon class (e.g. 'fa-solid fa-palette'). */
  Icon?: string;
  /** Registered ClassFactory driver class implementing a pluggable prop-sheet tab component. */
  DriverClass: string;
}

/** Either a built-in standard tab key or a pluggable custom tab descriptor. */
export type ViewConfigTabEntry = ViewConfigStandardTabKey | ViewConfigCustomTabDefinition;

/**
 * Metadata-driven subtype schematic preview rule for Saved View cards (e.g., Data Explorer Overview).
 */
export interface ViewTypePreviewMotifRule {
  /** Config property name in `DisplayState.viewTypeConfigs[viewTypeId]` to match (e.g. `'chartType'`, `'renderMode'`). */
  MatchField: string;
  /** Expected value (case-insensitive string match, e.g. `'donut'`, `'combo'`, `'cluster'`, `'heatmap'`, `'gantt'`). */
  MatchValue: string;
  /** Crisp subtype suffix appended to the badge (e.g. `'Donut'` -> `'Chart · Donut'`). */
  SubtypeLabel?: string;
  /** Compact schematic SVG markup using strictly `var(--mj-*)` CSS tokens (`viewBox="0 0 160 56"`). */
  PreviewSvg: string;
}

/**
 * Metadata-driven configuration stored as JSON in `MJ: View Types.Configuration`.
 */
export interface ViewTypeConfiguration {
  /**
   * - `'unified'` (default): mounts `PropertySheetDriverClass` inside the `'type-settings'` tab
   *   alongside the standard/custom tabs declared in `PropSheetTabs`.
   * - `'custom'`: `PropertySheetDriverClass` completely takes over the entire View Properties dialog.
   */
  PropertySheetMode?: 'unified' | 'custom';
  /** Ordered list of tabs shown in the unified View Properties dialog. */
  PropSheetTabs?: ViewConfigTabEntry[];
  /** Which tab activates by default when opening View Properties (e.g. `'columns'` or `'type-settings'`). */
  DefaultPropSheetTab?: string;
  /** Custom display label for the built-in `'type-settings'` tab (e.g. `'Chart Studio'`). */
  TypeSettingsTabLabel?: string;
  /** Custom Font Awesome icon class for the built-in `'type-settings'` tab. */
  TypeSettingsTabIcon?: string;
  /** Whether saving requires at least one visible GridState column (`true` for Grid; `false` for non-Grid views). */
  RequiresVisibleColumns?: boolean;
  /** Whether the ViewType supports multi-column sorting in View Properties. */
  SupportsSorting?: boolean;
  /** Whether the ViewType supports summary aggregates in View Properties. */
  SupportsAggregates?: boolean;
  /** Whether the ViewType supports interactive drill-down tabs. */
  SupportsDrillDown?: boolean;
  /** Default schematic SVG preview (`viewBox="0 0 160 56"`, strictly `--mj-*` CSS tokens) for Saved View cards. */
  DefaultPreviewSvg?: string;
  /** Ordered subtype preview rules matching saved view config properties for richer card thumbnails & subtype badges. */
  PreviewMotifs?: ViewTypePreviewMotifRule[];
}

/** Result produced by {@link ResolveViewTypePreviewMotif}. */
export interface ResolvedViewTypePreviewMotif {
  /** Badge text rendered in the card preview top-left pill (e.g. `'Chart · Combo'`, `'Grid'`). */
  BadgeLabel: string;
  /** Matched subtype label if a {@link ViewTypePreviewMotifRule} matched, otherwise `undefined`. */
  SubtypeLabel?: string;
  /** Sanitized schematic `<svg>...</svg>` string safe for inline rendering. */
  PreviewSvg: string;
}

/** Safe fallback schematic SVG when a ViewType has no configured `DefaultPreviewSvg`. */
export const FALLBACK_VIEW_TYPE_PREVIEW_SVG =
  '<svg viewBox="0 0 160 56" fill="none">' +
  '<rect x="6" y="4" width="148" height="48" rx="6" fill="var(--mj-bg-surface)" stroke="var(--mj-border-default)" stroke-width="1"/>' +
  '<rect x="14" y="12" width="56" height="6" rx="3" fill="var(--mj-brand-primary)" fill-opacity="0.45"/>' +
  '<rect x="14" y="24" width="126" height="5" rx="2.5" fill="var(--mj-text-muted)" fill-opacity="0.3"/>' +
  '<rect x="14" y="34" width="102" height="5" rx="2.5" fill="var(--mj-text-muted)" fill-opacity="0.25"/>' +
  '</svg>';

const ALLOWED_SVG_TAGS = new Set<string>([
  'svg',
  'g',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polyline',
  'polygon',
  'path',
  'defs',
  'lineargradient',
  'stop',
]);

const ALLOWED_SVG_ATTRS = new Set<string>([
  'viewbox',
  'width',
  'height',
  'x',
  'y',
  'rx',
  'ry',
  'cx',
  'cy',
  'r',
  'x1',
  'y1',
  'x2',
  'y2',
  'd',
  'points',
  'fill',
  'stroke',
  'stroke-width',
  'stroke-dasharray',
  'stroke-linecap',
  'stroke-linejoin',
  'opacity',
  'fill-opacity',
  'stroke-opacity',
  'transform',
  'offset',
  'stop-color',
  'stop-opacity',
  'id',
  'gradientunits',
]);

const CANONICAL_SVG_ATTR_NAME: Record<string, string> = {
  viewbox: 'viewBox',
  gradientunits: 'gradientUnits',
};

const CANONICAL_SVG_TAG_NAME: Record<string, string> = {
  lineargradient: 'linearGradient',
};

/**
 * Checks whether an individual SVG attribute value is strictly safe:
 * rejects event handlers, `javascript:`, `data:`, `expression(`, CSS `@import`,
 * external `url(...)` (only local `#id` fragments allowed), and HTML angle brackets.
 */
function isSafeSvgAttributeValue(attrNameLower: string, rawValue: string): boolean {
  const trimmed = rawValue.trim();
  if (trimmed.length === 0 || trimmed.length > 1024) {
    return false;
  }
  if (/[<>]/.test(trimmed)) {
    return false;
  }
  const lower = trimmed.toLowerCase();
  if (
    lower.includes('javascript:') ||
    lower.includes('vbscript:') ||
    lower.includes('data:') ||
    lower.includes('expression(') ||
    lower.includes('@import')
  ) {
    return false;
  }
  if (lower.includes('url(')) {
    // Only allow internal local fragment references like url(#grad1)
    if (!/^url\(\s*#[a-zA-Z_][a-zA-Z0-9_-]*\s*\)$/.test(trimmed)) {
      return false;
    }
  }
  if (attrNameLower === 'id') {
    return /^[a-zA-Z_][a-zA-Z0-9_-]{0,63}$/.test(trimmed);
  }
  if (attrNameLower === 'viewbox') {
    return /^-?\d+(?:\.\d+)?(?:\s+|,\s*)-?\d+(?:\.\d+)?(?:\s+|,\s*)\d+(?:\.\d+)?(?:\s+|,\s*)\d+(?:\.\d+)?$/.test(trimmed);
  }
  if (attrNameLower === 'transform') {
    return /^(?:(?:translate|scale|rotate|skewX|skewY|matrix)\(\s*[-0-9.,\s]+\)\s*)+$/.test(trimmed);
  }
  if (attrNameLower === 'fill' || attrNameLower === 'stroke' || attrNameLower === 'stop-color') {
    return (
      lower === 'none' ||
      lower === 'transparent' ||
      lower === 'currentcolor' ||
      /^var\(\s*--mj-[a-z0-9-]+(?:\s*,\s*var\(\s*--mj-[a-z0-9-]+\s*\))?\s*\)$/i.test(trimmed) ||
      /^url\(\s*#[a-zA-Z_][a-zA-Z0-9_-]*\s*\)$/.test(trimmed)
    );
  }
  if (
    attrNameLower === 'width' ||
    attrNameLower === 'height' ||
    attrNameLower === 'x' ||
    attrNameLower === 'y' ||
    attrNameLower === 'rx' ||
    attrNameLower === 'ry' ||
    attrNameLower === 'cx' ||
    attrNameLower === 'cy' ||
    attrNameLower === 'r' ||
    attrNameLower === 'x1' ||
    attrNameLower === 'y1' ||
    attrNameLower === 'x2' ||
    attrNameLower === 'y2' ||
    attrNameLower === 'stroke-width' ||
    attrNameLower === 'opacity' ||
    attrNameLower === 'fill-opacity' ||
    attrNameLower === 'stroke-opacity' ||
    attrNameLower === 'stop-opacity'
  ) {
    return /^-?\d+(?:\.\d+)?%?$/.test(trimmed);
  }
  if (attrNameLower === 'offset') {
    return /^\d+(?:\.\d+)?%?$/.test(trimmed);
  }
  if (attrNameLower === 'stroke-dasharray') {
    return /^(?:none|[\d.\s,]+)$/.test(trimmed);
  }
  if (attrNameLower === 'stroke-linecap') {
    return lower === 'butt' || lower === 'round' || lower === 'square';
  }
  if (attrNameLower === 'stroke-linejoin') {
    return lower === 'miter' || lower === 'round' || lower === 'bevel';
  }
  if (attrNameLower === 'points') {
    return /^[-0-9.,\s]+$/.test(trimmed);
  }
  if (attrNameLower === 'd') {
    return /^[MmLlHhVvCcSsQqTtAaZz0-9.,\s+-]+$/.test(trimmed);
  }
  if (attrNameLower === 'gradientunits') {
    return trimmed === 'userSpaceOnUse' || trimmed === 'objectBoundingBox';
  }
  return false;
}

function escapeXmlAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Strips all delimited blocks (`startMarker ... endMarker`) in strictly O(N) linear time
 * using `indexOf`, preventing polynomial regex backtracking on pathological unclosed prefixes.
 */
function stripDelimitedBlock(
  input: string,
  startMarker: string,
  endMarker: string,
  caseInsensitive = false
): string {
  const haystack = caseInsensitive ? input.toLowerCase() : input;
  const startNeedle = caseInsensitive ? startMarker.toLowerCase() : startMarker;
  const endNeedle = caseInsensitive ? endMarker.toLowerCase() : endMarker;

  let cursor = 0;
  let matchStart = haystack.indexOf(startNeedle, cursor);
  if (matchStart === -1) {
    return input;
  }

  const parts: string[] = [];
  while (matchStart !== -1) {
    const matchEnd = haystack.indexOf(endNeedle, matchStart + startNeedle.length);
    if (matchEnd === -1) {
      break;
    }
    if (matchStart > cursor) {
      parts.push(input.slice(cursor, matchStart));
    }
    cursor = matchEnd + endNeedle.length;
    matchStart = haystack.indexOf(startNeedle, cursor);
  }

  if (cursor < input.length) {
    parts.push(input.slice(cursor));
  }
  return parts.join('');
}

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isTagNameChar(code: number): boolean {
  return isAsciiLetter(code) || (code >= 48 && code <= 57) || code === 58 || code === 45;
}

function isAttrNameStart(code: number): boolean {
  return isAsciiLetter(code) || code === 95 || code === 58;
}

function isAttrNameChar(code: number): boolean {
  return isAttrNameStart(code) || (code >= 48 && code <= 57) || code === 46 || code === 45;
}

function isWhitespaceCode(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12;
}

interface ParsedSvgTagToken {
  IsClosing: boolean;
  TagName: string;
  RawAttrs: string;
  IsSelfClosing: boolean;
}

/**
 * Tokenizes `<tag ...>` segments in strictly O(N) linear time without regex backtracking.
 */
function tokenizeSvgTags(input: string): ParsedSvgTagToken[] {
  const tokens: ParsedSvgTagToken[] = [];
  let cursor = 0;
  let cachedGt = -1;

  while (cursor < input.length) {
    const lt = input.indexOf('<', cursor);
    if (lt === -1) {
      break;
    }
    if (cachedGt <= lt) {
      cachedGt = input.indexOf('>', lt + 1);
      if (cachedGt === -1) {
        break;
      }
    }
    // If another '<' appears before the next '>' (e.g., unclosed '<!--' prefixes),
    // skip the malformed prefix and continue at the later '<' in O(N) amortized time.
    const nextLt = input.indexOf('<', lt + 1);
    if (nextLt !== -1 && nextLt < cachedGt) {
      cursor = nextLt;
      continue;
    }
    const gt = cachedGt;
    cursor = gt + 1;

    const inner = input.slice(lt + 1, gt).trim();
    if (!inner) {
      continue;
    }

    const isClosing = inner.startsWith('/');
    let body = isClosing ? inner.slice(1).trimStart() : inner;
    const isSelfClosing = !isClosing && body.endsWith('/');
    if (isSelfClosing) {
      body = body.slice(0, -1).trimEnd();
    }
    if (body.length === 0 || !isAsciiLetter(body.charCodeAt(0))) {
      continue;
    }

    let nameEnd = 1;
    while (nameEnd < body.length && isTagNameChar(body.charCodeAt(nameEnd))) {
      nameEnd++;
    }
    tokens.push({
      IsClosing: isClosing,
      TagName: body.slice(0, nameEnd),
      RawAttrs: body.slice(nameEnd),
      IsSelfClosing: isSelfClosing,
    });
  }

  return tokens;
}

/**
 * Extracts quoted `name="value"` / `name='value'` attributes in strictly O(N) linear time
 * without regex backtracking on repeated non-matching identifier characters (e.g. `::::...`).
 */
function parseSvgAttributes(rawAttrs: string): Array<{ Name: string; Value: string }> {
  const attrs: Array<{ Name: string; Value: string }> = [];
  let i = 0;
  const len = rawAttrs.length;

  while (i < len) {
    while (i < len && isWhitespaceCode(rawAttrs.charCodeAt(i))) {
      i++;
    }
    if (i >= len) {
      break;
    }
    if (!isAttrNameStart(rawAttrs.charCodeAt(i))) {
      i++;
      continue;
    }

    const nameStart = i;
    i++;
    while (i < len && isAttrNameChar(rawAttrs.charCodeAt(i))) {
      i++;
    }
    const name = rawAttrs.slice(nameStart, i);

    while (i < len && isWhitespaceCode(rawAttrs.charCodeAt(i))) {
      i++;
    }
    if (i >= len || rawAttrs.charCodeAt(i) !== 61 /* '=' */) {
      continue;
    }
    i++; // consume '='

    while (i < len && isWhitespaceCode(rawAttrs.charCodeAt(i))) {
      i++;
    }
    if (i >= len) {
      break;
    }
    const quoteCode = rawAttrs.charCodeAt(i);
    if (quoteCode !== 34 /* '"' */ && quoteCode !== 39 /* "'" */) {
      continue;
    }
    const quoteChar = quoteCode === 34 ? '"' : "'";
    const closeIdx = rawAttrs.indexOf(quoteChar, i + 1);
    if (closeIdx === -1) {
      break;
    }
    attrs.push({ Name: name, Value: rawAttrs.slice(i + 1, closeIdx) });
    i = closeIdx + 1;
  }

  return attrs;
}

/**
 * Strict allowlist-based schematic SVG sanitizer.
 *
 * Parses `<tag ...>` tokens without relying on DOM/innerHTML so it runs identically in Node,
 * Angular, and React/TSX runtimes. Strips comments, CDATA, processing instructions, text nodes,
 * and every tag/attribute outside the geometric SVG allowlist (strictly rejecting `<script>`,
 * `<foreignObject>`, `<image>`, `on*`, `href`, `xlink:href`, `style`, `javascript:`, and external `url(...)`).
 *
 * Enforces single-root well-formed XML (stops immediately after the root `<svg>` closes and deduplicates
 * repeated attributes per element). Returns `''` if the input does not produce a valid root `<svg>...</svg>` element.
 */
export function SanitizePreviewSvg(svg: string | null | undefined): string {
  if (typeof svg !== 'string') {
    return '';
  }
  // Strip XML comments, CDATA, DOCTYPE, and processing instructions in O(N) linear time
  let cleaned = stripDelimitedBlock(svg, '<!--', '-->', false);
  cleaned = stripDelimitedBlock(cleaned, '<![CDATA[', ']]>', true);
  cleaned = stripDelimitedBlock(cleaned, '<!DOCTYPE', '>', true);
  cleaned = stripDelimitedBlock(cleaned, '<?', '?>', false);
  cleaned = cleaned.trim();

  if (!cleaned) {
    return '';
  }

  // Tokenize strictly into HTML/XML tags in O(N) linear time; drop any inner text content
  const tokens = tokenizeSvgTags(cleaned);
  const output: string[] = [];
  const openStack: string[] = [];
  let skipDepth = 0;
  let sawRootSvg = false;

  for (const token of tokens) {
    const isClosing = token.IsClosing;
    const tagLower = token.TagName.toLowerCase();
    const rawAttrs = token.RawAttrs;
    const isSelfClosing = token.IsSelfClosing;

    if (isClosing) {
      if (skipDepth > 0) {
        skipDepth--;
        continue;
      }
      if (!ALLOWED_SVG_TAGS.has(tagLower)) {
        continue;
      }
      const canonicalTag = CANONICAL_SVG_TAG_NAME[tagLower] ?? tagLower;
      if (openStack.length > 0 && openStack[openStack.length - 1] === canonicalTag) {
        openStack.pop();
        output.push(`</${canonicalTag}>`);
        if (sawRootSvg && openStack.length === 0) {
          break;
        }
      }
      continue;
    }

    if (skipDepth > 0) {
      if (!isSelfClosing) {
        skipDepth++;
      }
      continue;
    }

    if (!ALLOWED_SVG_TAGS.has(tagLower)) {
      if (!isSelfClosing) {
        skipDepth++;
      }
      continue;
    }

    // Must start with root <svg>
    if (!sawRootSvg) {
      if (tagLower !== 'svg') {
        if (!isSelfClosing) {
          skipDepth++;
        }
        continue;
      }
      sawRootSvg = true;
    } else if (tagLower === 'svg') {
      // Disallow nested <svg> elements
      if (!isSelfClosing) {
        skipDepth++;
      }
      continue;
    }

    const canonicalTag = CANONICAL_SVG_TAG_NAME[tagLower] ?? tagLower;
    const safeAttrs: string[] = [];
    const seenAttrs = new Set<string>();
    for (const attr of parseSvgAttributes(rawAttrs)) {
      const attrLower = attr.Name.toLowerCase();
      const attrValue = attr.Value;
      if (attrLower.startsWith('on') || attrLower === 'href' || attrLower.endsWith(':href') || attrLower === 'style') {
        continue;
      }
      if (!ALLOWED_SVG_ATTRS.has(attrLower)) {
        continue;
      }
      if (!isSafeSvgAttributeValue(attrLower, attrValue)) {
        continue;
      }
      const canonicalAttr = CANONICAL_SVG_ATTR_NAME[attrLower] ?? attrLower;
      if (seenAttrs.has(canonicalAttr)) {
        continue;
      }
      seenAttrs.add(canonicalAttr);
      safeAttrs.push(`${canonicalAttr}="${escapeXmlAttr(attrValue.trim())}"`);
    }

    const attrPrefix = safeAttrs.length > 0 ? ' ' + safeAttrs.join(' ') : '';
    if (isSelfClosing) {
      output.push(`<${canonicalTag}${attrPrefix}/>`);
      if (canonicalTag === 'svg' && openStack.length === 0) {
        break;
      }
    } else {
      openStack.push(canonicalTag);
      output.push(`<${canonicalTag}${attrPrefix}>`);
    }
  }

  // Close any unclosed safe tags cleanly
  while (openStack.length > 0) {
    const tag = openStack.pop()!;
    output.push(`</${tag}>`);
  }

  if (!sawRootSvg || output.length === 0) {
    return '';
  }
  return output.join('');
}

/**
 * Safely parses `MJViewTypeEntity.Configuration` (either raw JSON string or pre-parsed object)
 * into a {@link ViewTypeConfiguration}. Returns `null` for null/empty/malformed inputs.
 */
export function ParseViewTypeConfiguration(
  raw: ViewTypeConfiguration | string | null | undefined
): ViewTypeConfiguration | null {
  if (!raw) {
    return null;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) {
      return null;
    }
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as ViewTypeConfiguration)
        : null;
    } catch {
      return null;
    }
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    return raw;
  }
  return null;
}

function readCaseInsensitiveConfigValue(
  config: Readonly<Record<string, unknown>> | null | undefined,
  fieldName: string
): string | null {
  if (!config || !fieldName) {
    return null;
  }
  const direct = config[fieldName];
  if (direct !== undefined && direct !== null) {
    return String(direct).trim();
  }
  const targetLower = fieldName.toLowerCase();
  for (const [key, value] of Object.entries(config)) {
    if (key.toLowerCase() === targetLower && value !== undefined && value !== null) {
      return String(value).trim();
    }
  }
  return null;
}

/**
 * Resolves the metadata-driven schematic preview SVG and subtype badge label for a Saved View card.
 *
 * Evaluates `viewTypeConfig.PreviewMotifs` in order against `savedViewTypeConfig`
 * (the view's `DisplayState.viewTypeConfigs[viewTypeId]` object), falling back to
 * `viewTypeConfig.DefaultPreviewSvg` and finally {@link FALLBACK_VIEW_TYPE_PREVIEW_SVG}.
 * Every returned SVG passes through {@link SanitizePreviewSvg}.
 */
export function ResolveViewTypePreviewMotif(
  viewTypeName: string | null | undefined,
  viewTypeDisplayName: string | null | undefined,
  viewTypeConfig: ViewTypeConfiguration | string | null | undefined,
  savedViewTypeConfig?: Readonly<Record<string, unknown>> | null
): ResolvedViewTypePreviewMotif {
  const baseLabel = (viewTypeDisplayName || viewTypeName || 'Grid').trim() || 'Grid';
  const parsed = ParseViewTypeConfiguration(viewTypeConfig);

  if (parsed && Array.isArray(parsed.PreviewMotifs) && savedViewTypeConfig) {
    for (const rule of parsed.PreviewMotifs) {
      if (!rule || typeof rule.MatchField !== 'string' || typeof rule.MatchValue !== 'string') {
        continue;
      }
      const actual = readCaseInsensitiveConfigValue(savedViewTypeConfig, rule.MatchField);
      if (actual !== null && actual.toLowerCase() === rule.MatchValue.trim().toLowerCase()) {
        const sanitizedRuleSvg = SanitizePreviewSvg(rule.PreviewSvg);
        const subtype = typeof rule.SubtypeLabel === 'string' && rule.SubtypeLabel.trim().length > 0
          ? rule.SubtypeLabel.trim()
          : undefined;
        return {
          BadgeLabel: subtype ? `${baseLabel} · ${subtype}` : baseLabel,
          SubtypeLabel: subtype,
          PreviewSvg:
            sanitizedRuleSvg ||
            SanitizePreviewSvg(parsed.DefaultPreviewSvg) ||
            FALLBACK_VIEW_TYPE_PREVIEW_SVG,
        };
      }
    }
  }

  const defaultSvg = SanitizePreviewSvg(parsed?.DefaultPreviewSvg);
  return {
    BadgeLabel: baseLabel,
    PreviewSvg: defaultSvg || FALLBACK_VIEW_TYPE_PREVIEW_SVG,
  };
}
