/**
 * Unit tests for teams-data-table.ts — the Markdown table that shows a data preview's rows in Teams.
 */
import { describe, it, expect } from 'vitest';
import { BuildDataTableMarkdown } from '../teams/teams-data-table.js';
import type { DataPreview } from '../base/types.js';

function dataPreview(overrides: Partial<DataPreview> = {}): DataPreview {
    return {
        Kind: 'data',
        Title: 'Actions with more than 7 parameters',
        TotalRowCount: 361,
        SQL: 'SELECT Name FROM __mj.vwActions',
        Columns: ['Action', 'Category', 'Parameters'],
        Rows: [
            ['HubSpot - Search Contact', 'HubSpot', '31'],
            ['Perplexity Search', '', '23'],
        ],
        MoreTableCount: 0,
        ...overrides,
    };
}

describe('BuildDataTableMarkdown', () => {
    it('makes a table of every column and row, with number columns aligned right, and a note on what it leaves out', () => {
        expect(BuildDataTableMarkdown(dataPreview())).toBe([
            '| Action | Category | Parameters |',
            '| --- | --- | ---: |',
            '| HubSpot - Search Contact | HubSpot | 31 |',
            '| Perplexity Search |  | 23 |',
            '',
            '_First 2 of 361 rows._',
        ].join('\n'));
    });

    it('escapes text that Markdown would read as formatting', () => {
        const value = 'a|b *bold* _it_ `code` [link](https://x.example) <b>tag</b> $5 or $6 \\ ~strike~ &amp;';

        const markdown = BuildDataTableMarkdown(dataPreview({ Columns: ['Name|Note'], Rows: [[value]], TotalRowCount: 1 }));

        expect(markdown.split('\n')).toEqual([
            '| Name\\|Note |',
            '| --- |',
            '| a\\|b \\*bold\\* \\_it\\_ \\`code\\` \\[link\\](https://x.example) \\<b\\>tag\\</b\\> \\$5 or \\$6 \\\\ \\~strike\\~ \\&amp; |',
        ]);
    });

    it('shows fewer rows when the table does not fit in one Teams message', () => {
        const wideRow = Array.from({ length: 20 }, () => 'v'.repeat(100));

        const markdown = BuildDataTableMarkdown(dataPreview({
            Columns: Array.from({ length: 20 }, (_, i) => `Column ${i + 1}`),
            Rows: Array.from({ length: 25 }, () => wideRow),
        }));

        expect(markdown.length).toBeLessThanOrEqual(40_000);
        const shownRows = markdown.split('\n').filter((line) => line.startsWith('| v')).length;
        expect(shownRows).toBeGreaterThan(0);
        expect(shownRows).toBeLessThan(25);
        expect(markdown).toContain(`_First ${shownRows} of 361 rows._`);
    });
});
