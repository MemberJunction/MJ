import { describe, it, expect, vi, afterEach } from 'vitest';
import { MJQueryEntityExtended, QueryEngine } from '@memberjunction/core-entities';
import { renderComponentFixture, query, queryAll, click, capture } from '@memberjunction/ng-test-utils';
import { QueryViewerModule } from '../query-viewer.module';
import { QuerySqlViewerComponent } from './query-sql-viewer.component';
import { NormalizeCompositionPath, ResolveQueryByCompositionPath } from './query-composition-resolver';
import { OpenQueryRecordEvent } from '../query-info-panel/query-info-panel.component';

function makeQuery(params: {
    id: string;
    name: string;
    categoryPath: string;
    sql: string;
    description?: string;
}): MJQueryEntityExtended {
    return {
        ID: params.id,
        Name: params.name,
        CategoryPath: params.categoryPath,
        Category: params.categoryPath.split('/').pop() ?? '',
        SQL: params.sql,
        Description: params.description ?? '',
    } as unknown as MJQueryEntityExtended;
}

describe('QuerySqlViewerComponent & ResolveQueryByCompositionPath', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('normalizes parameterized composition calls and resolves queries by category path + name', () => {
        const orgLookup = makeQuery({
            id: '11111111-1111-4111-8111-111111111111',
            name: 'Common: Party Lookup Organizations',
            categoryPath: '/Common/',
            sql: 'SELECT ID, Name FROM vwOrganizations',
        });
        const activeUsers = makeQuery({
            id: '22222222-2222-4222-8222-222222222222',
            name: 'Active Users',
            categoryPath: 'Demos',
            sql: 'SELECT ID, Name FROM __mj.vwUsers WHERE IsActive = 1',
        });

        expect(NormalizeCompositionPath('Common/Common: Party Lookup Organizations(Term=a)')).toBe(
            'Common/Common: Party Lookup Organizations'
        );

        const resolvedParam = ResolveQueryByCompositionPath(
            'Common/Common: Party Lookup Organizations(Term=a)',
            [orgLookup, activeUsers]
        );
        expect(resolvedParam?.ID).toBe(orgLookup.ID);

        const resolvedSimple = ResolveQueryByCompositionPath('Demos/Active Users', [orgLookup, activeUsers]);
        expect(resolvedSimple?.ID).toBe(activeUsers.ID);
    });

    it('opens inline referenced-query SQL inspector with nested breadcrumbs and emits OpenQueryRecord', async () => {
        const leafQuery = makeQuery({
            id: '33333333-3333-4333-8333-333333333333',
            name: 'Active Users',
            categoryPath: 'Demos',
            sql: 'SELECT ID, Name FROM __mj.vwUsers WHERE IsActive = 1',
            description: 'Returns active platform users.',
        });
        const midQuery = makeQuery({
            id: '44444444-4444-4444-8444-444444444444',
            name: 'Team Roster',
            categoryPath: 'Analytics',
            sql: 'SELECT * FROM {{query:"Demos/Active Users"}}',
            description: 'Composes Active Users.',
        });

        vi.spyOn(QueryEngine.Instance, 'Queries', 'get').mockReturnValue([midQuery, leafQuery]);

        const fixture = renderComponentFixture(QuerySqlViewerComponent, {
            imports: [QueryViewerModule],
            inputs: {
                SQL: 'SELECT * FROM {{query:"Analytics/Team Roster(Team=Core)"}}',
            },
        });
        const component = fixture.componentInstance;
        const opened = capture<OpenQueryRecordEvent>(component.OpenQueryRecord);

        // 1. Click outer parameterized composition token -> opens inline inspector for Team Roster
        await component.OnTokenClicked({
            FullToken: '{{query:"Analytics/Team Roster(Team=Core)"}}',
            QueryName: 'Team Roster',
            CategorySegments: ['Analytics'],
            FullPath: 'Analytics/Team Roster(Team=Core)',
            MouseEvent: new MouseEvent('click'),
        });
        fixture.detectChanges();

        expect(query(fixture, '[data-query-sql-inspector]')).not.toBeNull();
        expect(component.InspectionStack.map((q) => q.Name)).toEqual(['Team Roster']);

        // 2. Click nested token inside inspected query -> pushes Active Users onto breadcrumb stack
        await component.OnTokenClicked({
            FullToken: '{{query:"Demos/Active Users"}}',
            QueryName: 'Active Users',
            CategorySegments: ['Demos'],
            FullPath: 'Demos/Active Users',
            MouseEvent: new MouseEvent('click'),
        });
        fixture.detectChanges();

        expect(component.InspectionStack.map((q) => q.Name)).toEqual(['Team Roster', 'Active Users']);
        expect(queryAll(fixture, '[data-query-crumb]')).toHaveLength(2);

        // 3. Click "Open Query Record" -> emits OpenQueryRecord for Active Users
        click(fixture, '[data-query-sql-open-record]');
        expect(opened).toEqual([{ queryId: leafQuery.ID, queryName: 'Active Users' }]);

        // 4. Close inspector
        click(fixture, '[data-query-sql-close-inspector]');
        fixture.detectChanges();
        expect(query(fixture, '[data-query-sql-inspector]')).toBeNull();
    });
});
