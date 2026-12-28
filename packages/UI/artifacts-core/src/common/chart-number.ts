import type { BlockDataValue } from '../docs/document-blocks.js';

/** Recognize spreadsheet errors separately from empty or nonnumeric observations. */
export function IsChartErrorValue(raw: BlockDataValue): boolean {
    return typeof raw === 'string' && /^#[A-Z0-9_/?!]+$/i.test(raw.trim());
}

/** Shared Sheets/Slides/Docs chart coercion. Reject malformed grouping and mixed signs. */
export function ParseChartNumericValue(raw: BlockDataValue): number | null {
    if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    const accounting = trimmed.startsWith('(') && trimmed.endsWith(')');
    const token = accounting ? trimmed.slice(1, -1).trim() : trimmed;
    const match = /^([+-]?)(?:[$€£¥]\s*([+-]?))?((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d*)?|\.\d+)([eE][+-]?\d+)?(%)?$/.exec(token);
    if (!match || (match[1] && match[2]) || (accounting && (match[1] || match[2]))) return null;
    const sign = accounting || match[1] === '-' || match[2] === '-' ? -1 : 1;
    const magnitude = Number(match[3].replace(/,/g, '') + (match[4] ?? ''));
    return Number.isFinite(magnitude) ? sign * magnitude / (match[5] ? 100 : 1) : null;
}
