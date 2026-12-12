import { describe, expect, it, vi } from 'vitest';
import { EntityInfo } from '@memberjunction/core';
import { createFakeProvider, query, queryAll, renderComponentFixture } from '@memberjunction/ng-test-utils';
import { ClusteringModule } from '../clustering.module';
import { ClusterViewRendererComponent } from './cluster-view-renderer.component';

function makeClusterEntity(): EntityInfo {
  return new EntityInfo({
    ID: 'E-CLU-01',
    Name: 'Accounts',
    DisplayName: 'Accounts',
    Fields: [
      { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
      { ID: 'F2', Name: 'Name', Type: 'nvarchar', AllowsNull: false, IsNameField: true },
    ],
  });
}

describe('ClusterViewRendererComponent (DOM)', () => {
  it('opens cluster drill-down panel on cluster selection and saves cluster members as an MJ List', async () => {
    const savedEntities: Array<{ EntityName: string; Fields: Record<string, unknown> }> = [];
    const fakeProvider = createFakeProvider({ runViewResults: [] });
    fakeProvider.GetEntityObject = vi.fn().mockImplementation(async (entityName: string) => {
      const obj: Record<string, unknown> = {
        ID: entityName === 'MJ: Lists' ? 'LIST-123' : `DET-${savedEntities.length}`,
        Save: async () => {
          savedEntities.push({ EntityName: entityName, Fields: { ...obj } });
          return true;
        },
      };
      return obj;
    });

    const fixture = renderComponentFixture(ClusterViewRendererComponent, {
      imports: [ClusteringModule],
      setup: (c) => {
        c.Provider = fakeProvider;
        c.entity = makeClusterEntity();
        c.Points = [
          { X: 100, Y: 100, ClusterId: 0, Label: 'Acme Corp', VectorKey: 'v1', Metadata: { RecordID: 'R1' } },
          { X: 120, Y: 110, ClusterId: 0, Label: 'Beta LLC', VectorKey: 'v2', Metadata: { RecordID: 'R2' } },
        ];
        c.Clusters = [{ Id: 0, Label: 'Enterprise Accounts', Color: '#5b8def', MemberCount: 2 }];
      },
    });

    fixture.componentInstance.OnClusterSelected({
      ClusterId: 0,
      Label: 'Enterprise Accounts',
      Color: '#5b8def',
      MemberCount: 2,
    });
    fixture.detectChanges();

    expect(query(fixture, '[data-testid="cluster-drilldown-panel"]')).not.toBeNull();
    expect(queryAll(fixture, '[data-testid="cluster-drilldown-member"]').length).toBe(2);

    const saved = await fixture.componentInstance.SaveActiveClusterAsList();
    fixture.detectChanges();

    expect(saved).toBe(true);
    expect(savedEntities.filter((e) => e.EntityName === 'MJ: Lists').length).toBe(1);
    expect(savedEntities.filter((e) => e.EntityName === 'MJ: List Details').length).toBe(2);
    expect(query(fixture, '[data-testid="cluster-save-notice"]')?.textContent).toContain('Saved 2 records');
  });
});
