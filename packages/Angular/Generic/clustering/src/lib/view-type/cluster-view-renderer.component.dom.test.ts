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

  it('P1 #16: returns false and surfaces explicit error (never "Saved 0 records") when all List Detail saves fail', async () => {
    const fakeProvider = createFakeProvider({ runViewResults: [] });
    fakeProvider.GetEntityObject = vi.fn().mockImplementation(async (entityName: string) => {
      if (entityName === 'MJ: Lists') {
        return { ID: 'LIST-999', Save: async () => true };
      }
      return {
        Save: async () => false,
        LatestResult: { Message: 'FLS denied List Details insert', CompleteMessage: 'FLS denied List Details insert' },
      };
    });

    const fixture = renderComponentFixture(ClusterViewRendererComponent, {
      imports: [ClusteringModule],
      setup: (c) => {
        c.Provider = fakeProvider;
        c.entity = makeClusterEntity();
        c.Points = [
          { X: 10, Y: 10, ClusterId: 0, Label: 'Acme Corp', VectorKey: 'v1', Metadata: { RecordID: 'R1' } },
          { X: 20, Y: 20, ClusterId: 0, Label: 'Beta LLC', VectorKey: 'v2', Metadata: { RecordID: 'R2' } },
        ];
        c.Clusters = [{ Id: 0, Label: 'Enterprise Accounts', Color: '#5b8def', MemberCount: 2 }];
      },
    });

    fixture.componentInstance.OnClusterSelected({ ClusterId: 0, Label: 'Enterprise Accounts', Color: '#5b8def', MemberCount: 2 });
    const result = await fixture.componentInstance.SaveActiveClusterAsList();
    fixture.detectChanges();

    expect(result).toBe(false);
    expect(fixture.componentInstance.SaveListNotice).toContain('Failed to save cluster members');
    expect(fixture.componentInstance.SaveListNotice).toContain('FLS denied List Details insert');
    expect(fixture.componentInstance.SaveListNotice).not.toContain('Saved 0 records');
  });

  it('P1 #16: returns false with explicit partial-failure counts when some List Detail saves fail', async () => {
    let detailIdx = 0;
    const fakeProvider = createFakeProvider({ runViewResults: [] });
    fakeProvider.GetEntityObject = vi.fn().mockImplementation(async (entityName: string) => {
      if (entityName === 'MJ: Lists') {
        return { ID: 'LIST-PARTIAL', Save: async () => true };
      }
      const idx = detailIdx++;
      return {
        Save: async () => idx === 0,
        LatestResult: { CompleteMessage: 'Duplicate key constraint' },
      };
    });

    const fixture = renderComponentFixture(ClusterViewRendererComponent, {
      imports: [ClusteringModule],
      setup: (c) => {
        c.Provider = fakeProvider;
        c.entity = makeClusterEntity();
        c.Points = [
          { X: 10, Y: 10, ClusterId: 0, Label: 'Acme Corp', VectorKey: 'v1', Metadata: { RecordID: 'R1' } },
          { X: 20, Y: 20, ClusterId: 0, Label: 'Beta LLC', VectorKey: 'v2', Metadata: { RecordID: 'R2' } },
        ];
        c.Clusters = [{ Id: 0, Label: 'Enterprise Accounts', Color: '#5b8def', MemberCount: 2 }];
      },
    });

    fixture.componentInstance.OnClusterSelected({ ClusterId: 0, Label: 'Enterprise Accounts', Color: '#5b8def', MemberCount: 2 });
    const result = await fixture.componentInstance.SaveActiveClusterAsList();
    fixture.detectChanges();

    expect(result).toBe(false);
    expect(fixture.componentInstance.SaveListNotice).toContain('1 saved, 1 failed');
    expect(fixture.componentInstance.SaveListNotice).toContain('Duplicate key constraint');
  });

  it('P1 #16: snapshots SelectedClusterMembers before awaiting so changing selection mid-save saves the original cluster', async () => {
    let resolveListSave!: (ok: boolean) => void;
    const savedDetailRecordIds: string[] = [];
    const fakeProvider = createFakeProvider({ runViewResults: [] });
    fakeProvider.GetEntityObject = vi.fn().mockImplementation(async (entityName: string) => {
      if (entityName === 'MJ: Lists') {
        return {
          ID: 'LIST-SNAP',
          Save: () => new Promise<boolean>((resolve) => { resolveListSave = resolve; }),
        };
      }
      const detail: Record<string, unknown> = {
        Save: async () => {
          savedDetailRecordIds.push(String(detail['RecordID']));
          return true;
        },
      };
      return detail;
    });

    const fixture = renderComponentFixture(ClusterViewRendererComponent, {
      imports: [ClusteringModule],
      setup: (c) => {
        c.Provider = fakeProvider;
        c.entity = makeClusterEntity();
        c.Points = [
          { X: 10, Y: 10, ClusterId: 0, Label: 'Cluster0-A', VectorKey: 'v1', Metadata: { RecordID: 'R1' } },
          { X: 20, Y: 20, ClusterId: 0, Label: 'Cluster0-B', VectorKey: 'v2', Metadata: { RecordID: 'R2' } },
          { X: 80, Y: 80, ClusterId: 1, Label: 'Cluster1-X', VectorKey: 'v3', Metadata: { RecordID: 'R99' } },
        ];
        c.Clusters = [
          { Id: 0, Label: 'Original Cluster', Color: '#5b8def', MemberCount: 2 },
          { Id: 1, Label: 'Other Cluster', Color: '#f59e0b', MemberCount: 1 },
        ];
      },
    });

    fixture.componentInstance.OnClusterSelected({ ClusterId: 0, Label: 'Original Cluster', Color: '#5b8def', MemberCount: 2 });
    const savePromise = fixture.componentInstance.SaveActiveClusterAsList();
    // Flush GetEntityObject microtask so listEntity.Save() is awaiting
    await Promise.resolve();

    // User clicks another cluster mid-save, mutating SelectedClusterMembers
    fixture.componentInstance.OnClusterSelected({ ClusterId: 1, Label: 'Other Cluster', Color: '#f59e0b', MemberCount: 1 });
    resolveListSave(true);
    const result = await savePromise;

    expect(result).toBe(true);
    expect(savedDetailRecordIds).toEqual(['R1', 'R2']);
  });

  it('P1-L: rejects cluster members missing Metadata.RecordID and NEVER saves document/vector keys (DOC-A, DOC-B) as ListDetail.RecordID', async () => {
    const savedEntities: Array<{ EntityName: string; RecordID?: unknown }> = [];
    const fakeProvider = createFakeProvider({ runViewResults: [] });
    const getEntitySpy = vi.fn().mockImplementation(async (entityName: string) => {
      const obj: Record<string, unknown> = {
        ID: entityName === 'MJ: Lists' ? 'LIST-BAD' : `DET-${savedEntities.length}`,
        Save: async () => {
          savedEntities.push({ EntityName: entityName, RecordID: obj['RecordID'] });
          return true;
        },
      };
      return obj;
    });
    fakeProvider.GetEntityObject = getEntitySpy;

    const fixture = renderComponentFixture(ClusterViewRendererComponent, {
      imports: [ClusteringModule],
      setup: (c) => {
        c.Provider = fakeProvider;
        c.entity = makeClusterEntity();
        c.Points = [
          { X: 10, Y: 10, ClusterId: 0, Label: 'Doc Alpha', VectorKey: 'DOC-A', Metadata: { Title: 'Doc Alpha' } },
          { X: 20, Y: 20, ClusterId: 0, Label: 'Doc Beta', VectorKey: 'DOC-B', Metadata: { RecordID: '   ' } },
        ];
        c.Clusters = [{ Id: 0, Label: 'Vector Docs', Color: '#5b8def', MemberCount: 2 }];
      },
    });

    fixture.componentInstance.OnClusterSelected({ ClusterId: 0, Label: 'Vector Docs', Color: '#5b8def', MemberCount: 2 });
    const result = await fixture.componentInstance.SaveActiveClusterAsList();
    fixture.detectChanges();

    expect(result).toBe(false);
    expect(getEntitySpy).not.toHaveBeenCalled();
    expect(savedEntities).toHaveLength(0);
    expect(fixture.componentInstance.SaveListNotice).toContain('missing valid entity RecordID');
  });
});
