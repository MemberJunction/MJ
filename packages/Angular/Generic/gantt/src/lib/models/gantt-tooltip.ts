/** Selector for every left-grid cell carrying a column name attribute. */
export const GANTT_GRID_CELL_TOOLTIP_SELECTOR = '[data-column-name]';

/** Escapes HTML special characters so task names and metadata cannot inject markup. */
export function EscapeGanttHtml(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/** Fields rendered in a task tooltip. */
export interface GanttTooltipFields {
    Name: string;
    Start?: Date | string | null;
    End?: Date | string | null;
    Progress?: number | null;
    TotalFloat?: number | null;
    IsCritical?: boolean;
    VarianceLabel?: string | null;
    Assignee?: string | null;
}

/** Returns escaped HTML for a task tooltip. Empty string means "do not show". */
export function BuildGanttTaskTooltipHtml(fields: GanttTooltipFields): string {
    const name = fields.Name.trim();
    if (!name) {
        return '';
    }
    const parts = [
        `<div class="mj-gantt-tooltip__name">${EscapeGanttHtml(name)}</div>`,
    ];
    const meta = formatTooltipMeta(fields);
    if (meta) {
        parts.push(`<div class="mj-gantt-tooltip__meta">${EscapeGanttHtml(meta)}</div>`);
    }
    if (fields.VarianceLabel) {
        parts.push(`<div class="mj-gantt-tooltip__variance">${EscapeGanttHtml(fields.VarianceLabel)}</div>`);
    }
    if (fields.IsCritical) {
        parts.push(`<div class="mj-gantt-tooltip__critical">Critical path (0d float)</div>`);
    } else if (typeof fields.TotalFloat === 'number' && Number.isFinite(fields.TotalFloat)) {
        parts.push(`<div class="mj-gantt-tooltip__float">Float: ${fields.TotalFloat}d</div>`);
    }
    return `<div class="mj-gantt-tooltip">${parts.join('')}</div>`;
}

function formatTooltipMeta(fields: GanttTooltipFields): string {
    const start = formatTooltipDate(fields.Start);
    const end = formatTooltipDate(fields.End);
    const progress = formatTooltipProgress(fields.Progress);
    const range = start && end ? `${start} – ${end}` : start || end || '';
    const pieces = [range, progress, fields.Assignee ?? ''].filter(Boolean);
    return pieces.join(' · ');
}

function formatTooltipDate(value: Date | string | null | undefined): string {
    if (value == null || value === '') {
        return '';
    }
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) {
        return '';
    }
    return date.toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
    });
}

function formatTooltipProgress(value: number | null | undefined): string {
    if (value == null || !Number.isFinite(value)) {
        return '';
    }
    const percent = value > 0 && value < 1 ? value * 100 : value;
    return `${Math.round(percent)}%`;
}
