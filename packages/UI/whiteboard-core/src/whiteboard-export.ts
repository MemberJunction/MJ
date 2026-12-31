import {
  WHITEBOARD_RESTRICTED_CARD_LABEL,
  WhiteboardArtifactDisplayTitle,
  type WhiteboardArtifactExportVisual,
  type WhiteboardArtifactItem,
} from './whiteboard-artifact.js';
import {
  ComputeWhiteboardConnectorGeometry,
  TranslateWhiteboardSvgPath,
} from './whiteboard-connector.js';
import {
  IsWhiteboardFontFamily,
  IsWhiteboardFontWeight,
  IsWhiteboardHexColor,
  WHITEBOARD_DEFAULTS,
  WhiteboardAuthor,
  WhiteboardBounds,
  WhiteboardConnectorItem,
  WhiteboardFontFamily,
  WhiteboardFontWeight,
  WhiteboardHighlightItem,
  WhiteboardHtmlItem,
  WhiteboardImageItem,
  WhiteboardInkItem,
  WhiteboardItem,
  WhiteboardMarkdownItem,
  WhiteboardShapeItem,
  WhiteboardState,
  WhiteboardStickyItem,
  WhiteboardTextItem
} from './whiteboard-state.js';

/**
 * LIVE WHITEBOARD — EXPORT builders (pure, Angular-free).
 *
 * {@link BuildWhiteboardExportHtml} renders a board snapshot as ONE fully self-contained
 * HTML document (inline CSS only, zero external references) suitable for "Download HTML"
 * and the host's Print path; {@link BuildWhiteboardExportSvg} renders the same snapshot
 * as a standalone SVG document for "Download SVG".
 *
 * Rendering model (mirrors the live board):
 *  - BOX items (sticky / shape / text / image placeholder) become absolutely positioned
 *    divs honoring the optional text-style fields (FontSize / FontFamily / FontWeight /
 *    Color), each garnished with a small ownership chip (You / the agent's name);
 *  - MARKDOWN panels render their formatted content through {@link RenderMarkdownInert}
 *    (escape-FIRST, no raw-HTML passthrough); HTML widgets export as a placeholder card
 *    (title + note + escaped source in a <details>) — live widget HTML is NEVER inlined
 *    into the export document (no iframe sandbox exists there, so it would be XSS);
 *  - VECTOR items (ink strokes, connectors, highlight regions) render in one inline SVG
 *    layer underneath the boxes — connectors anchor to item centers via the engine's own
 *    {@link WhiteboardState.ResolveEndpoint} bounds math, highlights become dashed
 *    outlines;
 *  - the palette is a light, paper-friendly literal palette (exports must stand alone, so
 *    no design tokens here — this is the documented exception for self-contained output).
 *
 * SECURITY: every piece of user/agent-authored text (item text, labels, names, the title,
 * the agent name, the timestamp) is HTML-escaped via {@link escapeHtml} before it touches
 * the document. Closed-set fields (`Author`, `FontWeight`, `FontFamily`) are emitted only as
 * one of their literal values ({@link authorOf}, {@link fontWeightOf}, {@link fontStackOf}),
 * never as the raw item value — board JSON is shared between users. Output is
 * deterministic for a given state + options (the caller passes `GeneratedAt`).
 */

/** Options for {@link BuildWhiteboardExportHtml}. */
export interface WhiteboardExportOptions {
  /** Document / header title (e.g. the board title). */
  Title: string;
  /** Display name of the session's agent — ownership chips + header byline. */
  AgentName: string;
  /** Preformatted generation timestamp (passed in so output stays deterministic). */
  GeneratedAt: string;
  /** Optional viewer-authorized projected visuals for native artifact cards, keyed by item ID. */
  ArtifactVisuals?: Readonly<Record<string, WhiteboardArtifactExportVisual>>;
}

/** Optional extra parameters for standalone SVG board exports. */
export interface WhiteboardSvgExportOptions {
  /** Optional viewer-authorized projected visuals for native artifact cards, keyed by item ID. */
  ArtifactVisuals?: Readonly<Record<string, WhiteboardArtifactExportVisual>>;
}

/** Padding (px) added around the content bounds so nothing renders flush to the edge. */
const EXPORT_PAD = 36;
/** Fallback board size when the board is empty. */
const EMPTY_BOARD_W = 640;
const EMPTY_BOARD_H = 240;

/** Paper-friendly literal palette (self-contained exports cannot reference app tokens). */
const PALETTE = {
  PageBg: '#f6f5f1',
  PaperBg: '#ffffff',
  PaperBorder: '#d9d4c8',
  TextPrimary: '#1f2937',
  TextMuted: '#6b7280',
  UserChipBg: '#eef2f7',
  UserChipBorder: '#cbd5e1',
  UserChipText: '#475569',
  AgentChipBg: '#ede9fe',
  AgentChipBorder: '#c4b5fd',
  AgentChipText: '#6d28d9',
  StickyAmberBg: '#fef3c7',
  StickyAmberBorder: '#f0d48a',
  StickyAmberLightBg: '#fffbeb',
  StickyAmberLightBorder: '#f3e3b3',
  StickyAgentBg: '#f1ecfe',
  StickyAgentBorder: '#c4b5fd',
  ShapeUserBg: '#fdfdfb',
  ShapeUserBorder: '#94a3b8',
  ShapeAgentBg: '#f5f3ff',
  ShapeAgentBorder: '#a78bfa',
  ImageBg: '#f1f5f9',
  ImageBorder: '#cbd5e1',
  ConnectorUser: '#64748b',
  ConnectorAgent: '#8b5cf6',
  HighlightUser: '#d97706',
  HighlightAgent: '#8b5cf6'
} as const;

/** Map a {@link WhiteboardFontFamily} key to a literal font stack. */
const FONT_STACKS: Record<WhiteboardFontFamily, string> = {
  sans: "ui-sans-serif, system-ui, 'Segoe UI', Helvetica, Arial, sans-serif",
  serif: "Georgia, 'Times New Roman', serif",
  mono: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
};

/** HTML/SVG-escape every user-authored string: & < > " ' (also valid in XML text/attrs). */
function escapeHtml(text: string): string {
  return (text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ────────────────────────────────────────────── minimal inert markdown renderer

/**
 * Format ONE already-escaped line's inline markdown: code spans, links (http/https/mailto
 * only — anything else stays literal text), bold, italic. Code spans are protected from
 * the other inline formats via placeholders.
 */
function markdownInline(escaped: string): string {
  const codeSpans: string[] = [];
  let text = escaped.replace(/`([^`]+)`/g, (_m, c: string) => {
    codeSpans.push(c);
    return `\u0000${codeSpans.length - 1}\u0000`;
  });
  // href is escaped text in a whitelisted scheme — quotes are entities, so it can't break the attribute
  text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^()\s]+|mailto:[^()\s]+)\)/g,
    '<a href="$2" rel="noopener noreferrer">$1</a>');
  text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  text = text.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  return text.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => `<code>${codeSpans[Number(i)]}</code>`);
}

/**
 * Minimal, SAFE markdown → HTML renderer for the self-contained exports (the live board
 * renders through the shared `mj-markdown` Angular component instead — this exists only
 * because export builders are pure functions with no Angular available).
 *
 * SECURITY: ESCAPE-FIRST — the whole source is HTML-escaped before any formatting, so raw
 * HTML in the markdown can never become live markup (NO passthrough, ever). Supported:
 * headings, bold/italic, inline code, fenced code blocks, un/ordered lists, paragraphs,
 * and links restricted to http(s)/mailto.
 */
export function RenderMarkdownInert(markdown: string): string {
  const lines = escapeHtml(markdown ?? '').split('\n');
  const out: string[] = [];
  let para: string[] = [];
  let list: { tag: 'ul' | 'ol'; items: string[] } | null = null;
  let code: string[] | null = null;
  const flushPara = (): void => {
    if (para.length > 0) {
      out.push(`<p>${para.join('<br>')}</p>`);
      para = [];
    }
  };
  const flushList = (): void => {
    if (list) {
      out.push(`<${list.tag}>${list.items.map((i) => `<li>${i}</li>`).join('')}</${list.tag}>`);
      list = null;
    }
  };
  for (const line of lines) {
    if (code) {
      if (/^```/.test(line)) {
        out.push(`<pre><code>${code.join('\n')}</code></pre>`);
        code = null;
      }
      else {
        code.push(line);
      }
      continue;
    }
    if (/^```/.test(line)) {
      flushPara();
      flushList();
      code = [];
      continue;
    }
    // Each `\s+` is followed by `\S` (or the line's end), so a line of tabs is read in linear time
    // (CodeQL js/polynomial-redos); the captured text is the same as with `\s+(.*)$`.
    const heading = /^(#{1,6})\s+((?:\S.*)?)$/.exec(line);
    if (heading) {
      flushPara();
      flushList();
      out.push(`<h${heading[1].length}>${markdownInline(heading[2])}</h${heading[1].length}>`);
      continue;
    }
    const ul = /^\s*[-*]\s+((?:\S.*)?)$/.exec(line);
    const ol = /^\s*\d+\.\s+((?:\S.*)?)$/.exec(line);
    if (ul || ol) {
      flushPara();
      const tag: 'ul' | 'ol' = ul ? 'ul' : 'ol';
      if (!list || list.tag !== tag) {
        flushList();
        list = { tag, items: [] };
      }
      list.items.push(markdownInline((ul ?? ol)![1]));
      continue;
    }
    if (line.trim().length === 0) {
      flushPara();
      flushList();
      continue;
    }
    flushList();
    para.push(markdownInline(line));
  }
  if (code) {
    out.push(`<pre><code>${code.join('\n')}</code></pre>`); // unterminated fence
  }
  flushPara();
  flushList();
  return out.join('');
}

/** Round to 2 decimals for compact, deterministic coordinate output. */
function n(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Computes the padded bounding box used by HTML and SVG whiteboard exports.
 * Includes obstacle-detoured orthogonal connector route points so exported SVGs never clip
 * around-obstacle bends.
 */
export function ComputeWhiteboardExportBounds(state: WhiteboardState): WhiteboardBounds {
  const content = state.ContentBounds();
  if (!content) {
    return { X: 0, Y: 0, W: EMPTY_BOARD_W, H: EMPTY_BOARD_H };
  }
  let minX = content.X;
  let minY = content.Y;
  let maxX = content.X + content.W;
  let maxY = content.Y + content.H;
  for (const item of state.Items) {
    if (item.Kind !== 'connector' || item.Routing !== 'orthogonal') {
      continue;
    }
    const geom = ComputeWhiteboardConnectorGeometry(item, state);
    for (const pt of geom.Points) {
      if (Number.isFinite(pt.X) && Number.isFinite(pt.Y)) {
        if (pt.X < minX) minX = pt.X;
        if (pt.Y < minY) minY = pt.Y;
        if (pt.X > maxX) maxX = pt.X;
        if (pt.Y > maxY) maxY = pt.Y;
      }
    }
  }
  return {
    X: minX - EXPORT_PAD,
    Y: minY - EXPORT_PAD,
    W: (maxX - minX) + EXPORT_PAD * 2,
    H: (maxY - minY) + EXPORT_PAD * 2
  };
}

/** Board bounds padded for export (or a default empty stage). */
function exportBounds(state: WhiteboardState): WhiteboardBounds {
  return ComputeWhiteboardExportBounds(state);
}

/**
 * The item's author as a closed-set value. Board JSON is shared between users, so the
 * persisted `Author` is not trusted to be one of the literals: anything but `'agent'`
 * renders as `'user'`. Interpolate THIS, never `item.Author`.
 */
function authorOf(item: WhiteboardItem): WhiteboardAuthor {
  return item.Author === 'agent' ? 'agent' : 'user';
}

/** The item's font weight when it is one of the {@link WhiteboardFontWeight} literals, else `null`. */
function fontWeightOf(item: WhiteboardStickyItem | WhiteboardTextItem): WhiteboardFontWeight | null {
  return IsWhiteboardFontWeight(item.FontWeight) ? item.FontWeight : null;
}

/** The literal font stack for the item's family key (sans for a missing or unknown key). */
function fontStackOf(item: WhiteboardStickyItem | WhiteboardTextItem): string {
  return FONT_STACKS[IsWhiteboardFontFamily(item.FontFamily) ? item.FontFamily : 'sans'];
}

/** Inline font-style fragment from the optional text-style fields. */
function textStyleCss(item: WhiteboardStickyItem | WhiteboardTextItem): string {
  const parts: string[] = [];
  if (item.FontSize != null) {
    parts.push(`font-size:${n(item.FontSize)}px`);
  }
  if (IsWhiteboardFontFamily(item.FontFamily)) {
    parts.push(`font-family:${FONT_STACKS[item.FontFamily]}`);
  }
  const weight = fontWeightOf(item);
  if (weight != null) {
    parts.push(`font-weight:${weight}`);
  }
  return parts.length > 0 ? parts.join(';') + ';' : '';
}

/** The small ownership chip rendered on each box/ink item. */
function chipHtml(item: WhiteboardItem, agentName: string): string {
  const author = authorOf(item);
  const label = author === 'agent' ? escapeHtml(agentName) : 'You';
  return `<span class="chip chip--${author}">${label}</span>`;
}

// ────────────────────────────────────────────── box items (positioned divs)

function stickyHtml(item: WhiteboardStickyItem, ox: number, oy: number, agentName: string): string {
  const w = item.W ?? WHITEBOARD_DEFAULTS.StickyW;
  const isAgent = item.Author === 'agent';
  const bg = isAgent ? PALETTE.StickyAgentBg : item.Tint === 'amber-light' ? PALETTE.StickyAmberLightBg : PALETTE.StickyAmberBg;
  const border = isAgent ? PALETTE.StickyAgentBorder : item.Tint === 'amber-light' ? PALETTE.StickyAmberLightBorder : PALETTE.StickyAmberBorder;
  const rotate = item.Rotation ? `transform:rotate(${n(item.Rotation)}deg);` : '';
  const style = `left:${n(item.X - ox)}px;top:${n(item.Y - oy)}px;width:${n(w)}px;min-height:${WHITEBOARD_DEFAULTS.StickyH}px;` +
    `background:${bg};border-color:${border};${rotate}${textStyleCss(item)}`;
  return `<div class="it sticky" style="${style}">${chipHtml(item, agentName)}<div class="it-text">${escapeHtml(item.Text)}</div></div>`;
}

function shapeHtml(item: WhiteboardShapeItem, ox: number, oy: number, agentName: string): string {
  const isAgent = item.Author === 'agent';
  const bg = isAgent ? PALETTE.ShapeAgentBg : PALETTE.ShapeUserBg;
  const border = isAgent ? PALETTE.ShapeAgentBorder : PALETTE.ShapeUserBorder;
  const shapeCss =
    item.Shape === 'ellipse' ? 'border-radius:50%;'
      : item.Shape === 'diamond' ? 'clip-path:polygon(50% 0,100% 50%,50% 100%,0 50%);border:none;'
        : '';
  const style = `left:${n(item.X - ox)}px;top:${n(item.Y - oy)}px;width:${n(item.W)}px;height:${n(item.H)}px;` +
    `background:${bg};border-color:${border};${shapeCss}`;
  const sub = item.Sub ? `<div class="it-sub">${escapeHtml(item.Sub)}</div>` : '';
  return `<div class="it shape" style="${style}">${chipHtml(item, agentName)}<div class="it-label">${escapeHtml(item.Label)}</div>${sub}</div>`;
}

/**
 * Whether an item's `Color` may be written into a style or SVG attribute: only a hex color
 * ({@link IsWhiteboardHexColor}). Anything else could add CSS declarations or a `url(...)` the
 * viewer's browser would fetch, so callers fall back to the palette instead. State loaded from
 * a saved board is already normalized; this covers state built some other way.
 */
function safeColor(color: string | undefined): color is string {
  return typeof color === 'string' && IsWhiteboardHexColor(color);
}

function textHtml(item: WhiteboardTextItem, ox: number, oy: number, agentName: string): string {
  const color = safeColor(item.Color) ? `color:${item.Color};` : '';
  // explicit wrap width wins; otherwise wrap at the on-board default max width
  const width = item.W ? `width:${n(item.W)}px;` : 'max-width:380px;';
  const style = `left:${n(item.X - ox)}px;top:${n(item.Y - oy)}px;${width}${color}${textStyleCss(item)}`;
  return `<div class="it label" style="${style}">${chipHtml(item, agentName)}<div class="it-text">${escapeHtml(item.Text)}</div></div>`;
}

function imageHtml(item: WhiteboardImageItem, ox: number, oy: number, agentName: string): string {
  const w = item.W ?? WHITEBOARD_DEFAULTS.ImageW;
  const style = `left:${n(item.X - ox)}px;top:${n(item.Y - oy)}px;width:${n(w)}px;height:${WHITEBOARD_DEFAULTS.ImageH}px;`;
  // Url is a runtime object URL (not persisted as pixels) — always export a named placeholder.
  return `<div class="it image" style="${style}">${chipHtml(item, agentName)}` +
    `<div class="image-glyph">▦</div><div class="image-name">${escapeHtml(item.Name)}</div></div>`;
}

/** Markdown panel: rendered through the inert escape-first renderer (never raw HTML). */
function markdownItemHtml(item: WhiteboardMarkdownItem, ox: number, oy: number, agentName: string): string {
  const maxH = item.H ? `max-height:${n(item.H)}px;overflow:hidden;` : '';
  const style = `left:${n(item.X - ox)}px;top:${n(item.Y - oy)}px;width:${n(item.W)}px;${maxH}`;
  return `<div class="it md" style="${style}">${chipHtml(item, agentName)}` +
    `<div class="md-body">${RenderMarkdownInert(item.Markdown)}</div></div>`;
}

/**
 * HTML widget: exported as a PLACEHOLDER card — title, an "interactive widget" note, and
 * the ESCAPED source inside a collapsed <details>. The live HTML is deliberately NOT
 * inlined into the export document: the board's iframe sandbox doesn't exist here, so
 * embedding it would hand arbitrary script a same-origin document (XSS).
 */
function htmlWidgetItemHtml(item: WhiteboardHtmlItem, ox: number, oy: number, agentName: string): string {
  const title = escapeHtml(item.Title || 'HTML widget');
  const style = `left:${n(item.X - ox)}px;top:${n(item.Y - oy)}px;width:${n(item.W)}px;min-height:${n(item.H)}px;`;
  return `<div class="it htmlw" style="${style}">${chipHtml(item, agentName)}` +
    `<div class="htmlw-title">${title}</div>` +
    `<div class="htmlw-note">Interactive HTML widget — renders sandboxed on the live board; not embedded in this export.</div>` +
    `<details class="htmlw-src"><summary>View source</summary><pre>${escapeHtml(item.Html)}</pre></details></div>`;
}

function isSafeProjectedSvg(markup: string | undefined): markup is string {
  if (typeof markup !== 'string') {
    return false;
  }
  const trimmed = markup.trim();
  if (!trimmed.startsWith('<svg') || !trimmed.endsWith('</svg>')) {
    return false;
  }
  const lower = trimmed.toLowerCase();
  return !lower.includes('<script')
    && !lower.includes('<foreignobject')
    && !lower.includes('<iframe')
    && !lower.includes('<object')
    && !lower.includes('<embed')
    && !lower.includes('javascript:')
    && !lower.includes('vbscript:')
    && !lower.includes('data:text/html')
    && !/<use\b[^>]*\b(?:xlink:)?href\s*=\s*["']\s*(?:https?:|\/\/)/i.test(trimmed)
    && !/\son[a-z]+\s*=/.test(lower);
}

/**
 * Rewrites the opening `<svg ...>` tag of a verified projected SVG so it embeds cleanly inside
 * an outer SVG card without duplicate `x`, `y`, `width`, `height`, or `preserveAspectRatio`
 * XML attributes (duplicate attributes are fatal in strict XML/SVG parsers).
 */
function buildNestedSvgMarkup(markup: string, x: number, y: number, width: number, height: number): string {
  const trimmed = markup.trim();
  const openTagEnd = trimmed.indexOf('>');
  if (openTagEnd === -1) {
    return trimmed;
  }
  const openTag = trimmed.slice(0, openTagEnd + 1);
  const rest = trimmed.slice(openTagEnd + 1);
  const selfClosing = openTag.endsWith('/>');
  const rawAttrs = openTag
    .replace(/^<svg\b/i, '')
    .replace(/\/?>$/, '');
  const strippedAttrs = rawAttrs.replace(
    /\s+(?:x|y|width|height|preserveAspectRatio)\s*=\s*(?:"[^"]*"|'[^']*')/gi,
    '',
  );
  const closing = selfClosing ? '/>' : '>';
  return `<svg x="${n(x)}" y="${n(y)}" width="${n(width)}" height="${n(height)}" preserveAspectRatio="xMidYMid meet"${strippedAttrs}${closing}${rest}`;
}

/**
 * Native embedded Diagram / Workflow card: renders either a viewer-authorized verified
 * structural SVG projection or a safe sized masked placeholder card. Never treated as raw
 * HTML and never emits raw artifact JSON or live KPI values (§5.7, §2.7.2).
 */
function artifactItemHtml(
  item: WhiteboardArtifactItem,
  ox: number,
  oy: number,
  agentName: string,
  visuals?: Readonly<Record<string, WhiteboardArtifactExportVisual>>,
): string {
  const title = escapeHtml(WhiteboardArtifactDisplayTitle(item));
  const kindBadge = escapeHtml(item.ArtifactType);
  const modeBadge = escapeHtml(item.Mode);
  const style = `left:${n(item.X - ox)}px;top:${n(item.Y - oy)}px;width:${n(item.W)}px;height:${n(item.H)}px;`;
  const visual = visuals?.[item.ID];
  if (visual && visual.Masked !== true && isSafeProjectedSvg(visual.SvgMarkup)) {
    return `<div class="it artw" data-artifact-type="${kindBadge}" data-artifact-mode="${modeBadge}" style="${style}">${chipHtml(item, agentName)}` +
      `<div class="artw-head"><span class="artw-title">${title}</span><span class="artw-badge">${kindBadge} &middot; ${modeBadge}</span></div>` +
      `<div class="artw-body artw-body--svg">${visual.SvgMarkup}</div></div>`;
  }
  const note = escapeHtml(visual?.StatusLabel || `${WHITEBOARD_RESTRICTED_CARD_LABEL} — offline or restricted preview.`);
  return `<div class="it artw artw--masked" data-artifact-type="${kindBadge}" data-artifact-mode="${modeBadge}" style="${style}">${chipHtml(item, agentName)}` +
    `<div class="artw-head"><span class="artw-title">${title}</span><span class="artw-badge">${kindBadge} &middot; ${modeBadge}</span></div>` +
    `<div class="artw-masked">${note}</div></div>`;
}

/** Ink strokes draw in the SVG layer, but their ownership chip is an HTML div at the stroke's bounds. */
function inkChipHtml(item: WhiteboardInkItem, state: WhiteboardState, ox: number, oy: number, agentName: string): string {
  const b = state.ItemBounds(item);
  return `<div class="ink-chip" style="left:${n(b.X - ox)}px;top:${n(b.Y - oy - 18)}px;">${chipHtml(item, agentName)}</div>`;
}

// ────────────────────────────────────────────── vector layer (one inline SVG)

function inkSvg(item: WhiteboardInkItem, ox: number, oy: number): string {
  const points = item.Points.map((p) => `${n(p.X - ox)},${n(p.Y - oy)}`).join(' ');
  return `<polyline points="${points}" fill="none" stroke="${safeColor(item.Color) ? item.Color : PALETTE.TextPrimary}" stroke-width="${n(item.StrokeWidth)}" stroke-linecap="round" stroke-linejoin="round"/>`;
}

function connectorSvg(item: WhiteboardConnectorItem, state: WhiteboardState, ox: number, oy: number): string {
  const stroke = item.Author === 'agent' ? PALETTE.ConnectorAgent : PALETTE.ConnectorUser;
  if (item.Routing === 'orthogonal') {
    const geom = ComputeWhiteboardConnectorGeometry(item, state);
    const pathD = TranslateWhiteboardSvgPath(geom.PathD, ox, oy);
    const arrowD = TranslateWhiteboardSvgPath(geom.ArrowPathD, ox, oy);
    return `<path d="${pathD}" fill="none" stroke="${stroke}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>` +
      `<path d="${arrowD}" fill="none" stroke="${stroke}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`;
  }
  // Legacy default: reuse the engine's own bounds math (endpoints anchor to the referenced item's center).
  const from = state.ResolveEndpoint(item, 'from');
  const to = state.ResolveEndpoint(item, 'to');
  return `<line x1="${n(from.X - ox)}" y1="${n(from.Y - oy)}" x2="${n(to.X - ox)}" y2="${n(to.Y - oy)}" ` +
    `stroke="${stroke}" stroke-width="2" marker-end="url(#wb-arrow)"/>`;
}

function highlightSvg(item: WhiteboardHighlightItem, ox: number, oy: number): string {
  const stroke = item.Author === 'agent' ? PALETTE.HighlightAgent : PALETTE.HighlightUser;
  const rect = `<rect x="${n(item.X - ox)}" y="${n(item.Y - oy)}" width="${n(item.W)}" height="${n(item.H)}" rx="10" ` +
    `fill="none" stroke="${stroke}" stroke-width="2" stroke-dasharray="7 5"/>`;
  const label = item.Label
    ? `<text x="${n(item.X - ox + 6)}" y="${n(item.Y - oy - 7)}" font-size="11" fill="${stroke}">${escapeHtml(item.Label)}</text>`
    : '';
  return rect + label;
}

/** The single vector layer: ink + connectors + highlight outlines, in render (Z) order. */
function vectorLayerSvg(state: WhiteboardState, b: WhiteboardBounds): string {
  const parts: string[] = [];
  for (const item of state.Items) {
    if (item.Kind === 'ink') {
      parts.push(inkSvg(item, b.X, b.Y));
    }
    else if (item.Kind === 'connector') {
      parts.push(connectorSvg(item, state, b.X, b.Y));
    }
    else if (item.Kind === 'highlight') {
      parts.push(highlightSvg(item, b.X, b.Y));
    }
  }
  return `<svg class="vector" width="${n(b.W)}" height="${n(b.H)}" viewBox="0 0 ${n(b.W)} ${n(b.H)}" xmlns="http://www.w3.org/2000/svg">` +
    `<defs><marker id="wb-arrow" markerWidth="8" markerHeight="8" refX="7" refY="3" orient="auto">` +
    `<path d="M0,0 L7,3 L0,6 Z" fill="${PALETTE.ConnectorUser}"/></marker></defs>${parts.join('')}</svg>`;
}

/** All positioned box-item divs (+ ink ownership chips), in render (Z) order. */
function boxLayerHtml(
  state: WhiteboardState,
  b: WhiteboardBounds,
  agentName: string,
  artifactVisuals?: Readonly<Record<string, WhiteboardArtifactExportVisual>>,
): string {
  const parts: string[] = [];
  for (const item of state.Items) {
    switch (item.Kind) {
      case 'sticky': parts.push(stickyHtml(item, b.X, b.Y, agentName)); break;
      case 'shape': parts.push(shapeHtml(item, b.X, b.Y, agentName)); break;
      case 'text': parts.push(textHtml(item, b.X, b.Y, agentName)); break;
      case 'image': parts.push(imageHtml(item, b.X, b.Y, agentName)); break;
      case 'markdown': parts.push(markdownItemHtml(item, b.X, b.Y, agentName)); break;
      case 'html': parts.push(htmlWidgetItemHtml(item, b.X, b.Y, agentName)); break;
      case 'artifact': parts.push(artifactItemHtml(item, b.X, b.Y, agentName, artifactVisuals)); break;
      case 'ink': parts.push(inkChipHtml(item, state, b.X, b.Y, agentName)); break;
      case 'connector':
      case 'highlight':
        break; // vector layer only
    }
  }
  return parts.join('');
}

// ────────────────────────────────────────────── document chrome

function documentCss(): string {
  return `
  * { box-sizing: border-box; }
  body { margin: 0; padding: 24px; background: ${PALETTE.PageBg}; color: ${PALETTE.TextPrimary};
         font-family: ${FONT_STACKS.sans}; }
  .exp-head { margin-bottom: 14px; }
  .exp-head h1 { margin: 0 0 4px; font-size: 19px; }
  .exp-meta { font-size: 12px; color: ${PALETTE.TextMuted}; }
  .board-wrap { overflow: auto; }
  .board { position: relative; background: ${PALETTE.PaperBg}; border: 1px solid ${PALETTE.PaperBorder};
           border-radius: 8px; box-shadow: 0 2px 10px rgba(15, 23, 42, 0.08); overflow: hidden; }
  .vector { position: absolute; left: 0; top: 0; }
  .it { position: absolute; border: 1px solid transparent; border-radius: 6px; padding: 18px 10px 10px;
        font-size: 12px; line-height: 1.35; box-shadow: 0 1px 4px rgba(15, 23, 42, 0.10); }
  .it-text { white-space: pre-wrap; word-break: break-word; }
  .it.shape { display: flex; flex-direction: column; align-items: center; justify-content: center;
              text-align: center; padding: 10px; }
  .it-label { font-weight: 600; }
  .it-sub { font-size: 10.5px; color: ${PALETTE.TextMuted}; margin-top: 2px; }
  .it.label { background: transparent; border: none; box-shadow: none; padding: 14px 2px 2px; }
  .it.image { background: ${PALETTE.ImageBg}; border-color: ${PALETTE.ImageBorder}; display: flex;
              flex-direction: column; align-items: center; justify-content: center; gap: 6px; }
  .image-glyph { font-size: 22px; color: ${PALETTE.TextMuted}; }
  .image-name { font-size: 10.5px; color: ${PALETTE.TextMuted}; max-width: 100%; overflow: hidden;
                text-overflow: ellipsis; white-space: nowrap; }
  .ink-chip { position: absolute; }
  .it.md { background: ${PALETTE.PaperBg}; border-color: ${PALETTE.PaperBorder}; }
  .md-body h1 { font-size: 16px; margin: 2px 0 6px; }
  .md-body h2 { font-size: 14px; margin: 2px 0 6px; }
  .md-body h3, .md-body h4, .md-body h5, .md-body h6 { font-size: 12.5px; margin: 2px 0 4px; }
  .md-body p { margin: 0 0 6px; }
  .md-body ul, .md-body ol { margin: 0 0 6px; padding-left: 18px; }
  .md-body pre { background: ${PALETTE.ImageBg}; border: 1px solid ${PALETTE.ImageBorder}; border-radius: 4px;
                 padding: 6px 8px; margin: 0 0 6px; font-size: 10.5px; overflow: auto; white-space: pre-wrap; }
  .md-body code { font-family: ${FONT_STACKS.mono}; font-size: 10.5px; }
  .md-body a { color: ${PALETTE.AgentChipText}; }
  .it.htmlw { background: ${PALETTE.ImageBg}; border-color: ${PALETTE.ImageBorder}; border-style: dashed; }
  .htmlw-title { font-weight: 700; margin-bottom: 4px; }
  .htmlw-note { font-size: 10.5px; color: ${PALETTE.TextMuted}; margin-bottom: 6px; }
  .htmlw-src summary { font-size: 10.5px; color: ${PALETTE.TextMuted}; cursor: pointer; }
  .htmlw-src pre { background: ${PALETTE.PaperBg}; border: 1px solid ${PALETTE.ImageBorder}; border-radius: 4px;
                   padding: 6px 8px; margin: 4px 0 0; font-size: 9.5px; font-family: ${FONT_STACKS.mono};
                   overflow: auto; white-space: pre-wrap; word-break: break-word; max-height: 220px; }
  .it.artw { background: ${PALETTE.PaperBg}; border-color: ${PALETTE.ShapeUserBorder}; display: flex; flex-direction: column;
             padding: 14px 10px 10px; overflow: hidden; }
  .it.artw--masked { background: ${PALETTE.ImageBg}; border-style: dashed; border-color: ${PALETTE.ImageBorder}; }
  .artw-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 6px; }
  .artw-title { font-weight: 700; font-size: 12px; color: ${PALETTE.TextPrimary}; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .artw-badge { font-size: 9.5px; font-weight: 600; color: ${PALETTE.TextMuted}; background: ${PALETTE.UserChipBg};
                border: 1px solid ${PALETTE.UserChipBorder}; border-radius: 999px; padding: 1px 6px; white-space: nowrap; }
  .artw-body { flex: 1; min-height: 0; overflow: hidden; display: flex; align-items: center; justify-content: center; }
  .artw-body--svg svg { max-width: 100%; max-height: 100%; width: 100%; height: 100%; display: block; }
  .artw-masked { flex: 1; display: flex; align-items: center; justify-content: center; text-align: center;
                 font-size: 11px; color: ${PALETTE.TextMuted}; padding: 8px; }
  .chip { position: absolute; top: -9px; left: 8px; font-size: 9px; font-weight: 700; letter-spacing: 0.02em;
          padding: 1px 7px; border-radius: 999px; border: 1px solid ${PALETTE.UserChipBorder};
          background: ${PALETTE.UserChipBg}; color: ${PALETTE.UserChipText}; white-space: nowrap; }
  .chip--agent { border-color: ${PALETTE.AgentChipBorder}; background: ${PALETTE.AgentChipBg};
                 color: ${PALETTE.AgentChipText}; }
  .ink-chip .chip { position: static; }
  .exp-empty { padding: 48px 0; text-align: center; color: ${PALETTE.TextMuted}; font-size: 13px; }
  .exp-foot { margin-top: 12px; font-size: 11px; color: ${PALETTE.TextMuted}; }
  .exp-page { margin-bottom: 22px; }
  .exp-page__name { margin: 0 0 8px; font-size: 15px; }
  .exp-page__idx { color: ${PALETTE.TextMuted}; font-weight: 400; font-size: 12px; }
  @media print {
    body { background: #ffffff; padding: 0; }
    .board, .it { box-shadow: none !important; }
    .board-wrap { overflow: visible; }
    .exp-page { break-inside: avoid; }
    .exp-page + .exp-page { break-before: page; }
  }
  @page { margin: 12mm; }`;
}

/**
 * Build a fully self-contained HTML document for the given board snapshot — inline CSS
 * only, light paper-friendly palette, header (title / generated-at / agent byline), the
 * positioned board, ownership chips, item-count footer and print-friendly `@media print`
 * rules. Deterministic for a given state + options; all text is HTML-escaped.
 *
 * Renders the ACTIVE page only — see {@link BuildWhiteboardExportHtmlAllPages} for the
 * every-page document.
 */
export function BuildWhiteboardExportHtml(state: WhiteboardState, opts: WhiteboardExportOptions): string {
  const b = exportBounds(state);
  const title = escapeHtml(opts.Title);
  const agent = escapeHtml(opts.AgentName);
  const empty = state.Items.length === 0;
  const boardInner = empty
    ? `<div class="exp-empty">This whiteboard is empty.</div>`
    : vectorLayerSvg(state, b) + boxLayerHtml(state, b, opts.AgentName, opts.ArtifactVisuals);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${title}</title>
<style>${documentCss()}</style>
</head>
<body>
<header class="exp-head">
<h1>${title}</h1>
<div class="exp-meta">Generated ${escapeHtml(opts.GeneratedAt)} &middot; Live session with ${agent}</div>
</header>
<main class="board-wrap">
<div class="board" style="width:${n(b.W)}px;height:${n(b.H)}px;">${boardInner}</div>
</main>
<footer class="exp-foot">${state.ElementCount} elements &middot; you ${state.CountByAuthor('user')} &middot; ${agent} ${state.CountByAuthor('agent')}</footer>
</body>
</html>`;
}

// ────────────────────────────────────────────── standalone SVG export

/** First line of a (possibly multi-line) text, clipped for single-line SVG rendering. */
function svgLine(text: string, max = 60): string {
  const line = (text ?? '').split('\n')[0].trim();
  return escapeHtml(line.length > max ? `${line.slice(0, max).trimEnd()}…` : line);
}

function boxItemSvg(
  item: WhiteboardItem,
  state: WhiteboardState,
  ox: number,
  oy: number,
  artifactVisuals?: Readonly<Record<string, WhiteboardArtifactExportVisual>>,
): string {
  switch (item.Kind) {
    case 'sticky': {
      const b = state.ItemBounds(item);
      const isAgent = item.Author === 'agent';
      const fill = isAgent ? PALETTE.StickyAgentBg : PALETTE.StickyAmberBg;
      const stroke = isAgent ? PALETTE.StickyAgentBorder : PALETTE.StickyAmberBorder;
      const fs = item.FontSize ?? 12;
      const font = fontStackOf(item);
      const weight = fontWeightOf(item) ?? 400;
      return `<rect x="${n(b.X - ox)}" y="${n(b.Y - oy)}" width="${n(b.W)}" height="${n(b.H)}" rx="6" fill="${fill}" stroke="${stroke}"/>` +
        `<text x="${n(b.X - ox + 10)}" y="${n(b.Y - oy + 10 + fs)}" font-size="${n(fs)}" font-family="${font}" font-weight="${weight}" fill="${PALETTE.TextPrimary}">${svgLine(item.Text)}</text>`;
    }
    case 'shape': {
      const isAgent = item.Author === 'agent';
      const fill = isAgent ? PALETTE.ShapeAgentBg : PALETTE.ShapeUserBg;
      const stroke = isAgent ? PALETTE.ShapeAgentBorder : PALETTE.ShapeUserBorder;
      const x = item.X - ox, y = item.Y - oy;
      const cx = x + item.W / 2, cy = y + item.H / 2;
      const geom =
        item.Shape === 'ellipse'
          ? `<ellipse cx="${n(cx)}" cy="${n(cy)}" rx="${n(item.W / 2)}" ry="${n(item.H / 2)}" fill="${fill}" stroke="${stroke}"/>`
          : item.Shape === 'diamond'
            ? `<polygon points="${n(cx)},${n(y)} ${n(x + item.W)},${n(cy)} ${n(cx)},${n(y + item.H)} ${n(x)},${n(cy)}" fill="${fill}" stroke="${stroke}"/>`
            : `<rect x="${n(x)}" y="${n(y)}" width="${n(item.W)}" height="${n(item.H)}" rx="6" fill="${fill}" stroke="${stroke}"/>`;
      const sub = item.Sub
        ? `<text x="${n(cx)}" y="${n(cy + 16)}" font-size="10.5" text-anchor="middle" fill="${PALETTE.TextMuted}">${svgLine(item.Sub)}</text>`
        : '';
      return geom +
        `<text x="${n(cx)}" y="${n(cy + 4)}" font-size="12" font-weight="600" text-anchor="middle" fill="${PALETTE.TextPrimary}">${svgLine(item.Label)}</text>` + sub;
    }
    case 'text': {
      const fs = item.FontSize ?? 12;
      const font = fontStackOf(item);
      const weight = fontWeightOf(item) ?? 400;
      const color = safeColor(item.Color) ? item.Color : PALETTE.TextPrimary;
      return `<text x="${n(item.X - ox)}" y="${n(item.Y - oy + fs)}" font-size="${n(fs)}" font-family="${font}" font-weight="${weight}" fill="${color}">${svgLine(item.Text)}</text>`;
    }
    case 'image': {
      const b = state.ItemBounds(item);
      return `<rect x="${n(b.X - ox)}" y="${n(b.Y - oy)}" width="${n(b.W)}" height="${n(b.H)}" rx="6" fill="${PALETTE.ImageBg}" stroke="${PALETTE.ImageBorder}"/>` +
        `<text x="${n(b.X - ox + b.W / 2)}" y="${n(b.Y - oy + b.H / 2 + 4)}" font-size="10.5" text-anchor="middle" fill="${PALETTE.TextMuted}">${svgLine(item.Name)}</text>`;
    }
    case 'markdown': {
      // simple labeled rect — the first markdown line as the label
      const b = state.ItemBounds(item);
      return `<rect x="${n(b.X - ox)}" y="${n(b.Y - oy)}" width="${n(b.W)}" height="${n(b.H)}" rx="6" fill="${PALETTE.PaperBg}" stroke="${PALETTE.PaperBorder}"/>` +
        `<text x="${n(b.X - ox + 10)}" y="${n(b.Y - oy + 20)}" font-size="11" fill="${PALETTE.TextPrimary}">${svgLine(item.Markdown)}</text>` +
        `<text x="${n(b.X - ox + 10)}" y="${n(b.Y - oy + 36)}" font-size="9.5" fill="${PALETTE.TextMuted}">markdown panel</text>`;
    }
    case 'html': {
      // simple labeled rect — title + an "interactive widget" note (never live HTML)
      const x = item.X - ox, y = item.Y - oy;
      return `<rect x="${n(x)}" y="${n(y)}" width="${n(item.W)}" height="${n(item.H)}" rx="6" fill="${PALETTE.ImageBg}" stroke="${PALETTE.ImageBorder}" stroke-dasharray="5 4"/>` +
        `<text x="${n(x + item.W / 2)}" y="${n(y + item.H / 2 - 4)}" font-size="11" font-weight="600" text-anchor="middle" fill="${PALETTE.TextPrimary}">${svgLine(item.Title || 'HTML widget')}</text>` +
        `<text x="${n(x + item.W / 2)}" y="${n(y + item.H / 2 + 12)}" font-size="9.5" text-anchor="middle" fill="${PALETTE.TextMuted}">interactive HTML widget</text>`;
    }
    case 'artifact': {
      const x = item.X - ox;
      const y = item.Y - oy;
      const title = svgLine(WhiteboardArtifactDisplayTitle(item));
      const subtitle = escapeHtml(`${item.ArtifactType} · ${item.Mode}`);
      const visual = artifactVisuals?.[item.ID];
      const headerH = 26;
      const frame = `<rect x="${n(x)}" y="${n(y)}" width="${n(item.W)}" height="${n(item.H)}" rx="6" fill="${visual && visual.Masked !== true && isSafeProjectedSvg(visual.SvgMarkup) ? PALETTE.PaperBg : PALETTE.ImageBg}" stroke="${PALETTE.ShapeUserBorder}"${visual && visual.Masked !== true && isSafeProjectedSvg(visual.SvgMarkup) ? '' : ' stroke-dasharray="5 4"'}/>` +
        `<text x="${n(x + 10)}" y="${n(y + 17)}" font-size="11" font-weight="600" fill="${PALETTE.TextPrimary}">${title}</text>` +
        `<text x="${n(x + item.W - 10)}" y="${n(y + 17)}" font-size="9.5" text-anchor="end" fill="${PALETTE.TextMuted}">${subtitle}</text>`;
      if (visual && visual.Masked !== true && isSafeProjectedSvg(visual.SvgMarkup)) {
        const innerH = Math.max(24, item.H - headerH - 6);
        const innerW = Math.max(24, item.W - 12);
        const nested = buildNestedSvgMarkup(visual.SvgMarkup, x + 6, y + headerH, innerW, innerH);
        return `<g data-artifact-id="${escapeHtml(item.ID)}">${frame}${nested}</g>`;
      }
      const statusText = svgLine(visual?.StatusLabel || WHITEBOARD_RESTRICTED_CARD_LABEL);
      return `<g data-artifact-id="${escapeHtml(item.ID)}">${frame}` +
        `<text x="${n(x + item.W / 2)}" y="${n(y + headerH + (item.H - headerH) / 2)}" font-size="10" text-anchor="middle" fill="${PALETTE.TextMuted}">${statusText}</text></g>`;
    }
    default:
      return '';
  }
}

/**
 * Build a standalone SVG document of the board snapshot: box items as SVG rects / shapes /
 * single-line text, plus the same vector layer (ink, connectors, highlight outlines).
 * All text is escaped; output is deterministic for a given state.
 *
 * Renders the ACTIVE page only — see {@link BuildWhiteboardExportSvgPages} for one SVG
 * document per page.
 */
export function BuildWhiteboardExportSvg(state: WhiteboardState, opts?: WhiteboardSvgExportOptions): string {
  const b = exportBounds(state);
  const parts: string[] = [];
  for (const item of state.Items) {
    if (item.Kind === 'ink') {
      parts.push(inkSvg(item, b.X, b.Y));
    }
    else if (item.Kind === 'connector') {
      parts.push(connectorSvg(item, state, b.X, b.Y));
    }
    else if (item.Kind === 'highlight') {
      parts.push(highlightSvg(item, b.X, b.Y));
    }
    else {
      parts.push(boxItemSvg(item, state, b.X, b.Y, opts?.ArtifactVisuals));
    }
  }
  return `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<svg xmlns="http://www.w3.org/2000/svg" width="${n(b.W)}" height="${n(b.H)}" viewBox="0 0 ${n(b.W)} ${n(b.H)}" font-family="${FONT_STACKS.sans}">` +
    `<defs><marker id="wb-arrow" markerWidth="8" markerHeight="8" refX="7" refY="3" orient="auto">` +
    `<path d="M0,0 L7,3 L0,6 Z" fill="${PALETTE.ConnectorUser}"/></marker></defs>` +
    `<rect x="0" y="0" width="${n(b.W)}" height="${n(b.H)}" fill="${PALETTE.PaperBg}"/>` +
    `${parts.join('')}</svg>`;
}

// ────────────────────────────────────────────── multi-page export

/** One page's rendered export document — the per-page output of the all-pages builders. */
export interface WhiteboardPageExport {
  /** The page's stable id (e.g. `page-2`). */
  PageID: string;
  /** The page's display name — callers typically suffix download filenames with it. */
  PageName: string;
  /** The fully rendered export document for that page. */
  Content: string;
}

/**
 * Enumerate per-page snapshot states WITHOUT mutating the live engine: the board's
 * persisted JSON is rehydrated once per page with that page forced active, so the pure
 * single-page builders (which always render the ACTIVE page) can render ANY page.
 * Pure: the live `state` is only read (`ToJSON` / `Pages`), never switched.
 */
function buildPageStates(state: WhiteboardState): { Page: { ID: string; Name: string }; BoardState: WhiteboardState }[] {
  const raw = JSON.parse(state.ToJSON()) as Record<string, unknown>;
  return state.Pages.map((page) => {
    raw['activePageId'] = page.ID;
    return { Page: { ID: page.ID, Name: page.Name }, BoardState: WhiteboardState.FromJSON(JSON.stringify(raw)) };
  });
}

/**
 * Build one standalone SVG document PER PAGE (SVG is a single-image format, so "all
 * pages" means one file per page — the host downloads them sequentially, suffixing each
 * filename with the page name). Page order matches the board's page strip; each entry's
 * content is exactly what {@link BuildWhiteboardExportSvg} produces for that page.
 */
export function BuildWhiteboardExportSvgPages(
  state: WhiteboardState,
  opts?: WhiteboardSvgExportOptions,
): WhiteboardPageExport[] {
  return buildPageStates(state).map(({ Page, BoardState }) => ({
    PageID: Page.ID,
    PageName: Page.Name,
    Content: BuildWhiteboardExportSvg(BoardState, opts)
  }));
}

/**
 * Build ONE fully self-contained HTML document containing EVERY page of the board —
 * each page renders as its own titled section ("name (n of m)") with the same
 * board/chip/vector rendering as the single-page export, and the print CSS breaks
 * between pages. The footer totals span all pages. Deterministic and escape-safe like
 * the single-page builder. (The board's JSON/state persistence already carries all
 * pages inherently — this is the human-readable counterpart.)
 */
export function BuildWhiteboardExportHtmlAllPages(state: WhiteboardState, opts: WhiteboardExportOptions): string {
  const pages = buildPageStates(state);
  const title = escapeHtml(opts.Title);
  const agent = escapeHtml(opts.AgentName);
  let totalElements = 0;
  let totalUser = 0;
  let totalAgent = 0;
  const sections = pages.map(({ Page, BoardState }, index) => {
    totalElements += BoardState.ElementCount;
    totalUser += BoardState.CountByAuthor('user');
    totalAgent += BoardState.CountByAuthor('agent');
    const b = exportBounds(BoardState);
    const inner = BoardState.Items.length === 0
      ? `<div class="exp-empty">This page is empty.</div>`
      : vectorLayerSvg(BoardState, b) + boxLayerHtml(BoardState, b, opts.AgentName, opts.ArtifactVisuals);
    return `<section class="exp-page">
<h2 class="exp-page__name">${escapeHtml(Page.Name)} <span class="exp-page__idx">(${index + 1} of ${pages.length})</span></h2>
<div class="board-wrap"><div class="board" style="width:${n(b.W)}px;height:${n(b.H)}px;">${inner}</div></div>
</section>`;
  }).join('\n');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${title}</title>
<style>${documentCss()}</style>
</head>
<body>
<header class="exp-head">
<h1>${title}</h1>
<div class="exp-meta">Generated ${escapeHtml(opts.GeneratedAt)} &middot; Live session with ${agent} &middot; ${pages.length} ${pages.length === 1 ? 'page' : 'pages'}</div>
</header>
<main>
${sections}
</main>
<footer class="exp-foot">${totalElements} elements across ${pages.length} ${pages.length === 1 ? 'page' : 'pages'} &middot; you ${totalUser} &middot; ${agent} ${totalAgent}</footer>
</body>
</html>`;
}
