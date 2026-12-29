/**
 * @fileoverview Pure helpers for dashboard part classification, permission-error detection,
 * embedded component spec extraction, and query result visualization selection.
 */

import type { ComponentSpec } from '@memberjunction/react-runtime';
import type { ChartDatum, ChartSpec } from '@/components/charts/chart-spec';
import { ParseInteractiveSpec, ToInteractiveSpec } from '@/data/services/interactive-components';
import type { DashboardPart, QueryRunResult } from '@/data/services/explorer';

/** Maximum number of KPI tiles displayed in a single-row Query dashboard panel. */
export const MAX_QUERY_KPI_TILES = 4; // Keeps 2x2 mobile KPI grid balanced inside a card

/** Maximum number of rows rendered as a bar chart before falling back to stacked row cards. */
export const MAX_QUERY_CHART_ROWS = 12; // More than 12 bars become unreadable on a narrow phone viewport

/** Maximum columns shown per stacked row card in Query and View dashboard panels. */
export const MAX_PANEL_ROW_COLUMNS = 6; // Preserves key fields without making each mobile card excessively tall

/** Maximum stacked row cards rendered inline inside a dashboard panel before summarizing remainder. */
export const MAX_PANEL_PREVIEW_ROWS = 5; // Keeps a single panel from dominating the scrollable dashboard

const PERMISSION_DENIED_RE = /\b(permission|forbidden|unauthorized|not authorized|access denied|denied)\b/i;

/** A single KPI tile rendered for a 1-row numeric query result. */
export interface QueryKpiTile {
    readonly Label: string;
    readonly Value: string;
}

/** Selected native rendering mode for a {@link QueryRunResult}. */
export type DashboardQueryView =
    | { readonly Mode: 'empty' }
    | { readonly Mode: 'kpi'; readonly Tiles: readonly QueryKpiTile[] }
    | { readonly Mode: 'chart'; readonly Spec: ChartSpec }
    | { readonly Mode: 'table'; readonly Columns: readonly string[]; readonly Rows: readonly Record<string, unknown>[] };

/** Fallback metadata displayed for genuinely desktop-only dashboard parts. */
export interface DesktopFallbackCopy {
    readonly Badge: string;
    readonly Title: string;
    readonly Hint: string;
    readonly Url?: string;
}

/** Returns `true` when an error message indicates a read/access permission denial. */
export function IsPermissionDeniedMessage(message: string | null | undefined): boolean {
    if (!message) return false;
    return PERMISSION_DENIED_RE.test(message);
}

/**
 * Extracts a portable {@link ComponentSpec} embedded directly in a Component part's `config`
 * (`specification` or `spec`), if present.
 */
export function ResolveEmbeddedComponentSpec(config: Record<string, unknown>): ComponentSpec | null {
    const candidate = config['specification'] ?? config['spec'];
    if (typeof candidate === 'string' && candidate.trim()) {
        return ParseInteractiveSpec(candidate, 'component');
    }
    if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
        return ToInteractiveSpec(candidate, 'component');
    }
    return null;
}

/**
 * Returns `true` only when a `component` dashboard part points exclusively at a compiled
 * desktop Angular widget class with no portable `componentName` or embedded `ComponentSpec`.
 */
export function IsDesktopOnlyComponentPart(part: Pick<DashboardPart, 'kind' | 'config'>): boolean {
    if (part.kind !== 'component') return false;
    const componentName = typeof part.config['componentName'] === 'string' ? part.config['componentName'].trim() : '';
    const compiledClass =
        typeof part.config['compiledWidgetClassName'] === 'string'
            ? part.config['compiledWidgetClassName'].trim()
            : '';
    const embeddedSpec = ResolveEmbeddedComponentSpec(part.config);
    return !componentName && !embeddedSpec && Boolean(compiledClass);
}

/**
 * Returns `true` ONLY for dashboard parts that cannot render natively or in `DomComponentHost`:
 * `weburl`, `unknown` custom parts, and desktop-only compiled Angular widget classes.
 *
 * `view`, `query`, `artifact`, and spec-backed `component` parts are all natively supported.
 */
export function IsDesktopOnlyDashboardPart(part: Pick<DashboardPart, 'kind' | 'config'>): boolean {
    if (part.kind === 'weburl' || part.kind === 'unknown') {
        return true;
    }
    return IsDesktopOnlyComponentPart(part);
}

/** Produces honest, specific fallback copy for genuinely desktop-only parts. */
export function ResolvePartFallbackCopy(part: DashboardPart): DesktopFallbackCopy {
    const url = typeof part.config['url'] === 'string' ? part.config['url'].trim() || undefined : undefined;
    if (part.kind === 'weburl') {
        return {
            Badge: 'DESKTOP WEB PANEL',
            Title: 'Embedded web content',
            Hint: 'This web panel is designed for a full desktop browser viewport.',
            Url: url,
        };
    }
    if (IsDesktopOnlyComponentPart(part)) {
        const className =
            typeof part.config['compiledWidgetClassName'] === 'string'
                ? part.config['compiledWidgetClassName'].trim()
                : part.title;
        return {
            Badge: 'ANGULAR DESKTOP WIDGET',
            Title: className,
            Hint: 'This compiled Angular widget runs in the MemberJunction web app.',
            Url: url,
        };
    }
    return {
        Badge: 'DESKTOP ONLY',
        Title: `${part.typeName} panel`,
        Hint: `This ${part.typeName.toLowerCase()} panel requires the MemberJunction web app.`,
        Url: url,
    };
}

/** Coerces a cell value to a finite number, or returns `null`. */
function toFiniteNumber(value: unknown): number | null {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && value.trim() !== '') {
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : null;
    }
    return null;
}

/** Formats a raw dashboard cell value compactly for mobile KPI tiles and cards. */
export function FormatDashboardCell(value: unknown): string {
    if (value === null || value === undefined) return '—';
    if (typeof value === 'number' && Number.isFinite(value)) {
        const abs = Math.abs(value);
        if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
        if (abs >= 1_000) return `${(value / 1_000).toFixed(1)}K`;
    }
    return String(value);
}

/**
 * Chooses the best native mobile visualization for a {@link QueryRunResult}:
 * single row → KPI tiles; label + numeric column (≤ 12 rows) → bar chart; else stacked row cards.
 */
export function AnalyzeDashboardQueryResult(result: QueryRunResult): DashboardQueryView {
    const { Columns: columns, Rows: rows } = result;
    if (rows.length === 0 || columns.length === 0) {
        return { Mode: 'empty' };
    }

    const numeric = columns.filter((col) => rows.every((row) => toFiniteNumber(row[col]) !== null));

    if (rows.length === 1) {
        const cols = numeric.length > 0 ? numeric : columns;
        const tiles: QueryKpiTile[] = cols
            .slice(0, MAX_QUERY_KPI_TILES)
            .map((col) => ({ Label: col, Value: FormatDashboardCell(rows[0][col]) }));
        return { Mode: 'kpi', Tiles: tiles };
    }

    const labelCol = columns.find((col) => !numeric.includes(col));
    if (labelCol && numeric.length > 0 && rows.length <= MAX_QUERY_CHART_ROWS) {
        const valueCol = numeric[0];
        const data: ChartDatum[] = rows.map((row) => ({
            label: String(row[labelCol] ?? ''),
            value: toFiniteNumber(row[valueCol]) ?? 0,
        }));
        return { Mode: 'chart', Spec: { Kind: 'bar', Data: data } };
    }

    return { Mode: 'table', Columns: columns, Rows: rows };
}
