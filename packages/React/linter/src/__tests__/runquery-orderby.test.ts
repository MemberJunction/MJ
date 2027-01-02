import { describe, it, expect } from 'vitest';
import { ComponentLinter } from '../component-linter';
import { GenerateComponentSpecDeclarations } from '../tsx/declaration-generator';
import type { ComponentSpec } from '@memberjunction/interactive-component-types';

function buildSpec(code: string): ComponentSpec {
    return {
        name: 'SortedQueryWidget',
        title: 'Sorted Query Widget',
        description: 'Tests RunQuery OrderBy lint validation',
        type: 'report',
        location: 'embedded',
        code,
        functionalRequirements: 'Runs a sorted query',
        technicalDesign: 'Uses utilities.rq.RunQuery with OrderBy',
        exampleUsage: '<SortedQueryWidget />',
        dataRequirements: {
            mode: 'queries',
            entities: [],
            queries: [
                {
                    name: 'Top Accounts',
                    categoryPath: '/Reports',
                    fields: [
                        { name: 'ID', type: 'uniqueidentifier' },
                        { name: 'Name', type: 'nvarchar' },
                    ],
                    parameters: [],
                    permissionLevelNeeded: ['read'],
                },
            ],
        },
    };
}

describe('React linter — RunQuery OrderBy support (MJ#8310)', () => {
    it('accepts structured OrderBy: [{ Field, Direction }] on utilities.rq.RunQuery', async () => {
        const spec = buildSpec(`
            function SortedQueryWidget({ utilities }) {
                const [rows, setRows] = useState([]);
                useEffect(() => {
                    utilities.rq.RunQuery({
                        QueryName: 'Top Accounts',
                        CategoryPath: '/Reports',
                        OrderBy: [{ Field: 'Name', Direction: 'DESC' }],
                        StartRow: 0,
                        MaxRows: 25
                    }).then(res => {
                        if (res?.Success) setRows(res.Results || []);
                    });
                }, []);
                return <div>{rows.length}</div>;
            }
        `);
        const result = await ComponentLinter.lintComponent(spec.code, 'SortedQueryWidget', spec, false);
        const orderByViolations = result.violations.filter(v => v.rule === 'runquery-call-validation' && v.message.includes('OrderBy'));
        expect(orderByViolations).toEqual([]);
    });

    it('rejects raw SQL string OrderBy and invalid Direction values on RunQuery', async () => {
        const rawStringSpec = buildSpec(`
            function SortedQueryWidget({ utilities }) {
                useEffect(() => {
                    utilities.rq.RunQuery({
                        QueryName: 'Top Accounts',
                        CategoryPath: '/Reports',
                        OrderBy: 'Name DESC'
                    });
                }, []);
                return <div />;
            }
        `);
        const rawRes = await ComponentLinter.lintComponent(rawStringSpec.code, 'SortedQueryWidget', rawStringSpec, false);
        expect(
            rawRes.violations.some(
                v => v.rule === 'runquery-call-validation' && v.message.includes('must be an array'),
            ),
        ).toBe(true);

        const badDirSpec = buildSpec(`
            function SortedQueryWidget({ utilities }) {
                useEffect(() => {
                    utilities.rq.RunQuery({
                        QueryName: 'Top Accounts',
                        CategoryPath: '/Reports',
                        OrderBy: [{ Field: 'Name', Direction: 'UP' }]
                    });
                }, []);
                return <div />;
            }
        `);
        const badDirRes = await ComponentLinter.lintComponent(badDirSpec.code, 'SortedQueryWidget', badDirSpec, false);
        expect(
            badDirRes.violations.some(
                v => v.rule === 'runquery-call-validation' && v.message.includes("must be 'ASC' or 'DESC'"),
            ),
        ).toBe(true);
    });

    it('emits OrderBy / orderBy types in TSX ambient declarations for utilities.rq.RunQuery and utilities.queries.ExecuteQuery', () => {
        const spec = buildSpec('function SortedQueryWidget() { return <div />; }');
        const { declarations } = GenerateComponentSpecDeclarations(spec);
        expect(declarations).toContain("OrderBy?: Array<{ Field: string; Direction: 'ASC' | 'DESC' }>");
        expect(declarations).toContain("orderBy?: Array<{ Field: string; Direction: 'ASC' | 'DESC' }>");
    });
});
