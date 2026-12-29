import { describe, expect, it } from 'vitest';
import {
    BuildGanttTaskTooltipHtml,
    EscapeGanttHtml,
    GANTT_GRID_CELL_TOOLTIP_SELECTOR,
} from './gantt-tooltip';

describe('Gantt tooltip helpers', () => {
    it('targets grid cells by column name', () => {
        expect(GANTT_GRID_CELL_TOOLTIP_SELECTOR).toBe('[data-column-name]');
    });

    it('escapes HTML so task names cannot inject markup', () => {
        expect(EscapeGanttHtml(`Website <b>Redesign</b> & "Portal"`)).toBe(
            'Website &lt;b&gt;Redesign&lt;/b&gt; &amp; &quot;Portal&quot;',
        );
    });

    it('returns empty HTML when the name is blank', () => {
        expect(BuildGanttTaskTooltipHtml({ Name: '   ' })).toBe('');
    });

    it('renders the full name without meta when only the name is provided', () => {
        const html = BuildGanttTaskTooltipHtml({ Name: 'Website Redesign & Portal Launch' });
        expect(html).toContain('Website Redesign &amp; Portal Launch');
        expect(html).not.toContain('mj-gantt-tooltip__meta');
    });

    it('renders dates, progress, assignee, variance, and critical path status', () => {
        const html = BuildGanttTaskTooltipHtml({
            Name: 'Core API',
            Start: new Date(2026, 7, 1),
            End: new Date(2026, 7, 31),
            Progress: 45,
            Assignee: 'Ada Lovelace',
            VarianceLabel: '+3d slip',
            IsCritical: true,
        });
        expect(html).toContain('45%');
        expect(html).toContain('Ada Lovelace');
        expect(html).toContain('+3d slip');
        expect(html).toContain('Critical path (0d float)');
    });

    it('shows total float for non-critical tasks', () => {
        const html = BuildGanttTaskTooltipHtml({
            Name: 'Docs',
            TotalFloat: 4,
            IsCritical: false,
        });
        expect(html).toContain('Float: 4d');
    });
});
