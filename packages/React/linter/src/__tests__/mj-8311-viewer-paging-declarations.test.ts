import { describe, it, expect } from 'vitest';
import type { ComponentSpec } from '@memberjunction/interactive-component-types';
import { TypeCheckTsxComponentSpec } from '../tsx';

describe('MJ#8311 — Gate G8 TSX declarations for controlled DataGrid paging/sorting & viewer PageSize/MaxCachedRows', () => {
  it('accepts controlled Page/PageSize/TotalRowCount/ExternalPagination/ExternalSort/OnPageChange/OnSortChange on DataGrid & DataViewer, and PageSize/MaxCachedRows on UserViewViewer & QueryViewer', () => {
    const code = `
      function PagedDashboard({ displays, utilities }: PagedDashboardProps) {
        const { DataGrid, DataViewer, UserViewViewer, QueryViewer } = displays;
        const [page, setPage] = React.useState<number>(1);
        const [pageSize, setPageSize] = React.useState<number>(25);
        const [sort, setSort] = React.useState<readonly MJSortState[]>([]);
        const rows: MJDisplayRecord[] = [{ ID: '1', Name: 'Alpha' }];

        return (
          <div>
            <DataGrid
              Data={rows}
              Page={page}
              PageSize={pageSize}
              TotalRowCount={1015}
              ExternalPagination={true}
              ExternalSort={true}
              Sort={sort}
              OnPageChange={(e) => {
                setPage(e.Page);
                setPageSize(e.PageSize);
              }}
              OnSortChange={(e) => {
                setSort(e.Sort);
              }}
            />
            <DataViewer
              Data={rows}
              ViewType="Grid"
              Page={page}
              PageSize={pageSize}
              TotalRowCount={1015}
              ExternalPagination={true}
              ExternalSort={true}
              Sort={sort}
              OnPageChange={(e) => setPage(e.Page)}
              OnSortChange={(e) => setSort(e.Sort)}
            />
            <UserViewViewer
              EntityName="Deals"
              ViewName="Active Deals"
              PageSize={25}
              MaxCachedRows={1000}
              Utilities={utilities}
            />
            <QueryViewer
              QueryName="Pipeline Summary"
              CategoryPath="Sales"
              PageSize={25}
              MaxCachedRows={1000}
              Utilities={utilities}
            />
          </div>
        );
      }
    `;

    const spec: ComponentSpec = {
      name: 'PagedDashboard',
      title: 'Paged Dashboard',
      description: 'Tests MJ#8311 controlled paging & sorting props in TSX',
      type: 'dashboard',
      language: 'tsx',
      erasableSyntaxOnly: true,
      location: 'embedded',
      functionalRequirements: 'Shows paged views and queries',
      technicalDesign: 'Uses controlled DataGrid, UserViewViewer, QueryViewer',
      exampleUsage: '<PagedDashboard />',
      code,
      dataRequirements: {
        mode: 'hybrid',
        entities: [{ name: 'Deals', displayFields: ['ID', 'Name'], permissionLevelNeeded: ['read'] }],
        views: [{ entityName: 'Deals', viewName: 'Active Deals' }],
        queries: [{ name: 'Pipeline Summary', categoryPath: 'Sales', entityNames: ['Deals'], fields: [] }],
      },
    };

    const result = TypeCheckTsxComponentSpec(spec);
    expect(result.diagnostics).toEqual([]);
    expect(result.passed).toBe(true);
  });
});
