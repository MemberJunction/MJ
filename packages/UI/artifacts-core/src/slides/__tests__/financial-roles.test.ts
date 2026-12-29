import { expect, it } from 'vitest';
import { ExtractSlideChartDataFromSnapshot } from '../slide-chart-model.js';
import type { DocumentBlockSpec } from '../../docs/document-blocks.js';

it('infers untyped financial strings and respects both category and value aliases', () => {
    const block: DocumentBlockSpec = {
        Kind: 'SavedQuery', BlockID: 'financial', Mode: 'Frozen', DisplayMode: 'chart',
        FrozenSnapshot: {
            FrozenAt: '2026-12-01', FrozenByUserID: 'owner', FrozenByUserName: 'Owner',
            SecurityWarningAcknowledged: true, TotalRowCount: 2,
            Columns: ['Label', 'Amount'].map(Name => ({ Name, DisplayName: Name })),
            Rows: [{ Label: 'East', Amount: '12%' }, { Label: 'West', Amount: '($25)' }],
        },
    };
    const inferred = ExtractSlideChartDataFromSnapshot(block, '');
    expect(inferred?.Series[0].Values).toEqual([0.12, -25]);
    block.FrozenSnapshot!.Columns.unshift({ Name: 'Year', DisplayName: 'Year' });
    for (const row of block.FrozenSnapshot!.Rows) row.Year = 2026;
    const aliases = ExtractSlideChartDataFromSnapshot({ ...block, CategoryField: 'Label', ValueFields: ['Amount'] }, '');
    expect(aliases).toEqual(inferred);
    expect(aliases).toEqual(ExtractSlideChartDataFromSnapshot({ ...block, XColumn: 'Label', YColumns: ['Amount'] }, ''));
});
