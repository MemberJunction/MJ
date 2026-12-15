import { describe, expect, it } from 'vitest';
import { ParseComponentSpecificationDetails, ParseComponentSpecificationRefs } from '../../../graph/providers/ComponentSpecParser';

describe('ComponentSpecParser Layer-3 rich metadata extraction (Step 7A)', () => {
    it('extracts DefaultParams, FilterNames, KpiLabels, OpenRecordBindings, and ChildComponentRefs while preserving base refs', () => {
        const spec = JSON.stringify({
            name: 'MembershipHealthDashboard',
            entityName: 'Members',
            kpiCards: [{ label: 'Active Members' }, { title: 'YTD Dues Revenue' }],
            dataRequirements: {
                entities: [{ name: 'Members' }, { name: 'Invoices' }],
                queries: [
                    {
                        name: 'ActiveMembersSummary',
                        categoryPath: 'Skip/Membership',
                        parameters: [
                            { name: 'FiscalYear', defaultValue: '2026' },
                            { name: 'Tier', defaultValue: 'All' },
                        ],
                    },
                ],
            },
            dependencies: [{ name: 'ProjectionSeriesChart', namespace: 'skip/charts', registry: 'Skip' }],
            code: `function Dashboard({ callbacks }) { return <button onClick={() => callbacks.OpenEntityRecord('Members', row.MemberID)}>Open</button>; }`,
        });

        const base = ParseComponentSpecificationRefs(spec, 'comp-1');
        expect(base.EntityNames).toEqual(['Members', 'Members', 'Invoices']);
        expect(base.QueryRefs).toEqual([{ Name: 'ActiveMembersSummary', CategoryPath: 'Skip/Membership' }]);

        const details = ParseComponentSpecificationDetails(spec, 'comp-1');
        expect(details.ComponentName).toBe('MembershipHealthDashboard');
        expect(details.DefaultParams).toEqual({ FiscalYear: '2026', Tier: 'All' });
        expect(details.FilterNames).toEqual(['FiscalYear', 'Tier']);
        expect(details.KpiLabels).toEqual(['Active Members', 'YTD Dues Revenue']);
        expect(details.OpenRecordBindings).toEqual([{ EntityName: 'Members', IdExpression: 'row.MemberID' }]);
        expect(details.ChildComponentRefs).toEqual([
            { Name: 'ProjectionSeriesChart', Namespace: 'skip/charts', Registry: 'Skip' },
        ]);
    });
});
