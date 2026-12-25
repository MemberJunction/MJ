import { afterEach, describe, expect, it, vi } from 'vitest';
import { EntityInfo } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { GraphQLAIClient, GraphQLDataProvider } from '@memberjunction/graphql-dataprovider';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { BuildCompositeKey, ClusterLabelCache } from '@memberjunction/viewing-core';
import { capture, createFakeProvider, query, queryAll, renderComponentFixture, text } from '@memberjunction/ng-test-utils';
import { ClusteringModule } from '../clustering.module';
import { ClusteringService } from '../clustering.service';
import { ClusterPoint, ClusterVisualizationResult, DefaultClusterConfig } from '../clustering.types';
import { ClusterViewRendererComponent } from './cluster-view-renderer.component';
import { ComputeClusterMembershipFingerprint, ParseClusterLabelCache, ToClusterViewConfig } from './cluster-view.types';
import { EntityDocumentAvailabilityEngine } from './entity-document-availability.engine';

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

  it('Bug 1: emits real entity PK (never VectorKey) when clicking points/members with bare, prefixed ID|, paginated, custom PK, composite PK, or missing RecordID', async () => {
    const queriesEntity = new EntityInfo({
      ID: 'E-QRY-01',
      Name: 'MJ: Queries',
      DisplayName: 'Queries',
      Fields: [
        { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
        { ID: 'F2', Name: 'Name', Type: 'nvarchar', AllowsNull: false, IsNameField: true },
      ],
    });
    const fakeProvider = createFakeProvider({ runViewResults: [] });

    const fixture = renderComponentFixture(ClusterViewRendererComponent, {
      imports: [ClusteringModule],
      setup: (c) => {
        c.Provider = fakeProvider;
        c.entity = queriesEntity;
        // Simulates page 1 containing only 1 of the clustered records
        c.records = [{ ID: '11111111-1111-1111-1111-111111111111', Name: 'Loaded Query', Extra: 'full-row' }];
        c.Points = [
          {
            X: 10,
            Y: 10,
            ClusterId: 0,
            Label: 'Loaded Query',
            VectorKey: 'ERD-VEC-001',
            Metadata: { RecordID: 'ID|11111111-1111-1111-1111-111111111111', Name: 'Loaded Query' },
          },
          {
            X: 20,
            Y: 20,
            ClusterId: 0,
            Label: 'Off-Page Query (prefixed)',
            VectorKey: 'ERD-VEC-002',
            Metadata: { RecordID: 'ID|22222222-2222-2222-2222-222222222222', Name: 'Off-Page Query' },
          },
          {
            X: 30,
            Y: 30,
            ClusterId: 0,
            Label: 'Off-Page Query (bare)',
            VectorKey: 'ERD-VEC-003',
            Metadata: { RecordID: '33333333-3333-3333-3333-333333333333', Name: 'Off-Page Bare' },
          },
          {
            X: 40,
            Y: 40,
            ClusterId: 0,
            Label: 'Missing RecordID',
            VectorKey: 'ERD-VEC-004',
            Metadata: { Name: 'Orphan Vector' },
          },
        ];
        c.Clusters = [{ Id: 0, Label: 'Analytics Queries', Color: '#5b8def', MemberCount: 4 }];
      },
    });

    const comp = fixture.componentInstance;
    const selected = capture<unknown>(comp.recordSelected);
    const opened = capture<unknown>(comp.recordOpened);

    // 1. Prefixed ID|<uuid> matches loaded record in this.records
    comp.OnPointClicked(comp.Points[0]);
    expect(selected[0]).toEqual({ ID: '11111111-1111-1111-1111-111111111111', Name: 'Loaded Query', Extra: 'full-row' });

    // 2. Prefixed ID|<uuid> NOT in this.records strips ID| and emits real entity PK (never VectorKey)
    comp.OnPointClicked(comp.Points[1]);
    expect(selected[1]).toEqual({ ID: '22222222-2222-2222-2222-222222222222' });
    const builtKey = BuildCompositeKey(selected[1] as Record<string, unknown>, queriesEntity);
    expect(builtKey.HasValue).toBe(true);
    expect(builtKey.KeyValuePairs).toEqual([{ FieldName: 'ID', Value: '22222222-2222-2222-2222-222222222222' }]);

    // 3. Bare UUID NOT in this.records emits real entity PK (never VectorKey)
    comp.OnOpenRecordRequested(comp.Points[2]);
    expect(opened[0]).toEqual({ ID: '33333333-3333-3333-3333-333333333333' });

    // 4. Missing RecordID emits NOTHING (never falls back to { ID: point.VectorKey })
    const countBefore = selected.length;
    comp.OnPointClicked(comp.Points[3]);
    comp.OnOpenRecordRequested(comp.Points[3]);
    expect(selected.length).toBe(countBefore);
    expect(opened.length).toBe(1);

    // 5. Custom primary key field name (non-ID) and composite primary key
    const customPkEntity = new EntityInfo({
      ID: 'E-CUSTOM-PK',
      Name: 'CustomItems',
      DisplayName: 'Custom Items',
      Fields: [
        { ID: 'F1', Name: 'OrderID', Type: 'int', AllowsNull: false, IsPrimaryKey: true },
        { ID: 'F2', Name: 'LineNumber', Type: 'int', AllowsNull: false, IsPrimaryKey: true },
        { ID: 'F3', Name: 'Name', Type: 'nvarchar', AllowsNull: false, IsNameField: true },
      ],
    });
    comp.entity = customPkEntity;
    comp.records = [{ OrderID: 10, LineNumber: 2, Name: 'Loaded Order Line' }];
    // Reversed field order in RecordID still matches the loaded record via canonical PK ordering (L5)
    comp.OnPointClicked({
      X: 50,
      Y: 50,
      ClusterId: 0,
      Label: 'Order Line',
      VectorKey: 'ERD-VEC-COMP',
      Metadata: { RecordID: 'LineNumber|2||OrderID|10' },
    });
    expect(selected[selected.length - 1]).toEqual({ OrderID: 10, LineNumber: 2, Name: 'Loaded Order Line' });

    comp.records = [];
    comp.OnPointClicked({
      X: 50,
      Y: 50,
      ClusterId: 0,
      Label: 'Order Line Off-Page',
      VectorKey: 'ERD-VEC-COMP-2',
      Metadata: { RecordID: 'OrderID|10||LineNumber|3' },
    });
    expect(selected[selected.length - 1]).toEqual({ OrderID: '10', LineNumber: '3' });
    const compKey = BuildCompositeKey(selected[selected.length - 1] as Record<string, unknown>, customPkEntity);
    expect(compKey.KeyValuePairs).toEqual([
      { FieldName: 'OrderID', Value: '10' },
      { FieldName: 'LineNumber', Value: '3' },
    ]);

    // Partially-empty composite key is rejected (never emitted or saved) (L-1)
    const countBeforeMalformed = selected.length;
    comp.OnPointClicked({
      X: 55,
      Y: 55,
      ClusterId: 0,
      Label: 'Malformed Composite',
      VectorKey: 'ERD-VEC-BAD-COMP',
      Metadata: { RecordID: 'OrderID|10||LineNumber|' },
    });
    expect(selected.length).toBe(countBeforeMalformed);

    // 6. Bug 4: hosted inside Data Explorer hides redundant View as table toggle & collapses A11y summary strip
    comp.entity = queriesEntity;
    comp.Points = [
      { X: 10, Y: 10, ClusterId: 0, Label: 'Q1', VectorKey: 'v1', Metadata: { RecordID: '11111111-1111-1111-1111-111111111111' } },
      { X: 20, Y: 20, ClusterId: 0, Label: 'Q2', VectorKey: 'v2', Metadata: { RecordID: '22222222-2222-2222-2222-222222222222' } },
      { X: 15, Y: 25, ClusterId: 0, Label: 'Q3', VectorKey: 'v3', Metadata: { RecordID: '33333333-3333-3333-3333-333333333333' } },
    ];
    comp.Clusters = [{ Id: 0, Label: 'Analytics Queries', Color: '#5b8def', MemberCount: 3 }];
    fixture.detectChanges();
    expect(query(fixture, '[data-mj-table-toggle="true"]')).toBeNull();
    expect(query(fixture, '[data-mj-a11y-bar="true"]')?.classList.contains('mj-a11y-sr-only')).toBe(true);
  });

  describe('Semantic Hull Badge Sync & 2-Tier Cluster Label Caching', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    const SAMPLE_DOC_ID = 'DOC-QUERIES-01';
    const SAMPLE_POINTS: ClusterPoint[] = [
      { X: 150, Y: 150, ClusterId: 0, Label: 'Q1', VectorKey: 'vec-1', Metadata: { Name: 'Monthly Revenue', RecordID: 'R1' } },
      { X: 170, Y: 165, ClusterId: 0, Label: 'Q2', VectorKey: 'vec-2', Metadata: { Name: 'Gross Margin', RecordID: 'R2' } },
      { X: 160, Y: 185, ClusterId: 0, Label: 'Q3', VectorKey: 'vec-3', Metadata: { Name: 'Net ARR', RecordID: 'R3' } },
      { X: 620, Y: 420, ClusterId: 1, Label: 'Q4', VectorKey: 'vec-4', Metadata: { Name: 'Active Members', RecordID: 'R4' } },
      { X: 640, Y: 435, ClusterId: 1, Label: 'Q5', VectorKey: 'vec-5', Metadata: { Name: 'Chapter Growth', RecordID: 'R5' } },
      { X: 630, Y: 455, ClusterId: 1, Label: 'Q6', VectorKey: 'vec-6', Metadata: { Name: 'Renewal Rate', RecordID: 'R6' } },
    ];

    function buildSampleClusteringResult(): ClusterVisualizationResult {
      return {
        Points: SAMPLE_POINTS.map((p) => ({ ...p })),
        Clusters: [
          { Id: 0, Label: 'Cluster 1', Color: '#5b8def', MemberCount: 3 },
          { Id: 1, Label: 'Cluster 2', Color: '#34d399', MemberCount: 3 },
        ],
        Metrics: { SilhouetteScore: 0.72, ClusterCount: 2, ComputationTimeMs: 12, RecordCount: 6, OutlierCount: 0 },
        Config: { ...DefaultClusterConfig(), EntityName: 'Accounts', EntityDocumentID: SAMPLE_DOC_ID, K: 2 },
      };
    }

    function stubPipeline(options: {
      runAIPromptResult?: Array<{ clusterId: number; label: string }>;
      userSettings?: Map<string, string>;
    } = {}) {
      const userSettings = options.userSettings ?? new Map<string, string>();
      const gqlProvider = Object.create(GraphQLDataProvider.prototype) as GraphQLDataProvider;
      Object.defineProperty(gqlProvider, 'CurrentUser', { value: { ID: 'U-1', Name: 'Test' }, configurable: true });

      vi.spyOn(EntityDocumentAvailabilityEngine.Instance, 'Config').mockResolvedValue(undefined);
      vi.spyOn(EntityDocumentAvailabilityEngine.Instance, 'GetActiveEntityDocumentsForEntity').mockReturnValue([
        { ID: SAMPLE_DOC_ID } as unknown as ReturnType<EntityDocumentAvailabilityEngine['GetActiveEntityDocumentsForEntity']>[number],
      ]);

      vi.spyOn(GraphQLAIClient.prototype, 'FetchEntityVectors').mockResolvedValue({
        Success: true,
        Results: SAMPLE_POINTS.map((p) => ({
          ID: p.VectorKey,
          Values: [p.X, p.Y],
          Metadata: JSON.stringify(p.Metadata),
        })),
      } as unknown as Awaited<ReturnType<GraphQLAIClient['FetchEntityVectors']>>);

      const runAIPromptSpy = vi.spyOn(GraphQLAIClient.prototype, 'RunAIPrompt').mockResolvedValue({
        success: true,
        parsedResult: options.runAIPromptResult ?? [
          { clusterId: 0, label: 'Sales and Financial Performance' },
          { clusterId: 1, label: 'Membership Engagement Metrics' },
        ],
      } as unknown as Awaited<ReturnType<GraphQLAIClient['RunAIPrompt']>>);

      vi.spyOn(AIEngineBase.Instance, 'EnsureLoaded').mockResolvedValue(undefined);
      vi.spyOn(AIEngineBase.Instance, 'Prompts', 'get').mockReturnValue([
        { ID: 'PROMPT-CLUSTER-NAMING', Name: 'Cluster Naming' } as unknown as AIEngineBase['Prompts'][number],
      ]);

      const getSettingSpy = vi
        .spyOn(UserInfoEngine.Instance, 'GetSetting')
        .mockImplementation((key: string) => userSettings.get(key));
      const setSettingSpy = vi
        .spyOn(UserInfoEngine.Instance, 'SetSettingDebounced')
        .mockImplementation((key: string, value: string) => {
          userSettings.set(key, value);
        });

      const runClusteringSpy = vi
        .spyOn(ClusteringService.prototype, 'RunClustering')
        .mockImplementation(async () => buildSampleClusteringResult());

      return { gqlProvider, runAIPromptSpy, getSettingSpy, setSettingSpy, runClusteringSpy, userSettings };
    }

    async function flushClustering(): Promise<void> {
      await new Promise((resolve) => setTimeout(resolve, 90));
      await Promise.resolve();
      await Promise.resolve();
    }

    it('computes a deterministic, order-independent cluster membership fingerprint and preserves cachedLabels in ToClusterViewConfig', () => {
      const fp1 = ComputeClusterMembershipFingerprint('kmeans', 2, SAMPLE_DOC_ID, SAMPLE_POINTS);
      const fp2 = ComputeClusterMembershipFingerprint('kmeans', 2, SAMPLE_DOC_ID.toLowerCase(), [...SAMPLE_POINTS].reverse());
      const fpDiffK = ComputeClusterMembershipFingerprint('kmeans', 3, SAMPLE_DOC_ID, SAMPLE_POINTS);
      const fpDiffMember = ComputeClusterMembershipFingerprint('kmeans', 2, SAMPLE_DOC_ID, [
        { ...SAMPLE_POINTS[0], ClusterId: 1 },
        ...SAMPLE_POINTS.slice(1),
      ]);

      expect(fp1).toBe(fp2);
      expect(fp1).not.toBe(fpDiffK);
      expect(fp1).not.toBe(fpDiffMember);

      const cache: ClusterLabelCache = {
        fingerprint: fp1,
        updatedAt: '2026-12-12T20:00:00.000Z',
        labels: [{ clusterId: 0, label: 'Revenue' }],
      };
      const parsed = ToClusterViewConfig({ k: 2, cachedLabels: cache });
      expect(parsed.cachedLabels).toEqual(cache);
      expect(ParseClusterLabelCache({ fingerprint: '', labels: [] })).toBeUndefined();
    });

    it('fetches vectors from the document that has a vector index, not an older one without', async () => {
      const { gqlProvider } = stubPipeline();
      vi.mocked(EntityDocumentAvailabilityEngine.Instance.GetActiveEntityDocumentsForEntity).mockReturnValue([
        { ID: 'DOC-CANON', VectorIndexID: null, __mj_CreatedAt: new Date('2026-01-01T00:00:00Z') },
        { ID: SAMPLE_DOC_ID, VectorIndexID: 'INDEX-1', __mj_CreatedAt: new Date('2026-06-01T00:00:00Z') },
      ] as unknown as ReturnType<EntityDocumentAvailabilityEngine['GetActiveEntityDocumentsForEntity']>);

      renderComponentFixture(ClusterViewRendererComponent, {
        imports: [ClusteringModule],
        setup: (c) => {
          c.Provider = gqlProvider;
          c.entity = makeClusterEntity();
          c.config = { algorithm: 'kmeans', k: 2, nameClusters: false };
        },
      });
      await flushClustering();

      const requested = vi.mocked(GraphQLAIClient.prototype.FetchEntityVectors).mock.calls.map(([params]) => params.entityDocumentID);
      expect(requested).toEqual([SAMPLE_DOC_ID]);
    });

    it('Tier 1 cache hit: applies ActiveConfig.cachedLabels immutably to legend + SVG hull badges and skips RunAIPrompt', async () => {
      const { gqlProvider, runAIPromptSpy } = stubPipeline();
      const fingerprint = ComputeClusterMembershipFingerprint('kmeans', 2, SAMPLE_DOC_ID, SAMPLE_POINTS);
      const cachedLabels: ClusterLabelCache = {
        fingerprint,
        updatedAt: '2026-12-12T20:00:00.000Z',
        labels: [
          { clusterId: 0, label: 'Revenue Analytics', isUserEdited: false },
          { clusterId: 1, label: 'Member Growth', isUserEdited: false },
        ],
      };

      const fixture = renderComponentFixture(ClusterViewRendererComponent, {
        imports: [ClusteringModule],
        setup: (c) => {
          c.Provider = gqlProvider;
          c.entity = makeClusterEntity();
          c.config = { algorithm: 'kmeans', k: 2, nameClusters: true, cachedLabels };
        },
      });

      await flushClustering();
      fixture.detectChanges();

      expect(runAIPromptSpy).not.toHaveBeenCalled();
      const badgeTexts = queryAll(fixture, '[data-testid="cluster-semantic-badge"] text').map((el) => el.textContent?.trim());
      expect(badgeTexts).toContain('Revenue Analytics (3)');
      expect(badgeTexts).toContain('Member Growth (3)');
    });

    it('Tier 2 cache hit: reads UserInfoEngine per-user cache when View JSON lacks cachedLabels and skips RunAIPrompt', async () => {
      const fingerprint = ComputeClusterMembershipFingerprint('kmeans', 2, SAMPLE_DOC_ID, SAMPLE_POINTS);
      const entity = makeClusterEntity();
      const cacheKey = `mj.cluster.labels.${entity.ID.toLowerCase()}.${fingerprint}`;
      const userSettings = new Map<string, string>([
        [
          cacheKey,
          JSON.stringify({
            fingerprint,
            updatedAt: '2026-12-12T20:00:00.000Z',
            labels: [
              { clusterId: 0, label: 'Cached Finance Queries', isUserEdited: false },
              { clusterId: 1, label: 'Cached Member Queries', isUserEdited: false },
            ],
          }),
        ],
      ]);
      const { gqlProvider, runAIPromptSpy } = stubPipeline({ userSettings });

      const fixture = renderComponentFixture(ClusterViewRendererComponent, {
        imports: [ClusteringModule],
        setup: (c) => {
          c.Provider = gqlProvider;
          c.entity = entity;
          c.config = { algorithm: 'kmeans', k: 2, nameClusters: true };
        },
      });

      await flushClustering();
      fixture.detectChanges();

      expect(runAIPromptSpy).not.toHaveBeenCalled();
      const badgeTexts = queryAll(fixture, '[data-testid="cluster-semantic-badge"] text').map((el) => el.textContent?.trim());
      expect(badgeTexts).toContain('Cached Finance Queries (3)');
      expect(badgeTexts).toContain('Cached Member Queries (3)');
    });

    it('Cache miss: runs LLM once, refreshes SVG hull badges + open SelectedCluster, persists Tier 1 & Tier 2 without re-cluster loop, and supports Relabel + inline edit', async () => {
      const { gqlProvider, runAIPromptSpy, setSettingSpy, runClusteringSpy } = stubPipeline();

      const fixture = renderComponentFixture(ClusterViewRendererComponent, {
        imports: [ClusteringModule],
        setup: (c) => {
          c.Provider = gqlProvider;
          c.entity = makeClusterEntity();
          c.config = { algorithm: 'kmeans', k: 2, nameClusters: true };
        },
      });
      const emittedConfigs = capture<Record<string, unknown>>(fixture.componentInstance.configChanged);

      // Select Cluster 0 before LLM completes to verify SelectedCluster also updates
      fixture.componentInstance.OnClusterSelected({ ClusterId: 0, Label: 'Cluster 1', Color: '#5b8def', MemberCount: 3 });

      await flushClustering();
      fixture.detectChanges();

      expect(runAIPromptSpy).toHaveBeenCalledTimes(1);
      expect(setSettingSpy).toHaveBeenCalledTimes(1);
      expect(emittedConfigs.length).toBe(1);
      expect(fixture.componentInstance.SelectedCluster?.Label).toBe('Sales and Financial Performance');

      const badgeTexts = queryAll(fixture, '[data-testid="cluster-semantic-badge"] text').map((el) => el.textContent?.trim());
      expect(badgeTexts.some((t) => t?.includes('Sales and Financial Performance'))).toBe(true);
      expect(badgeTexts.some((t) => t?.includes('Membership Engagement Metrics'))).toBe(true);

      // Feeding the emitted config (with cachedLabels) back into [config] MUST NOT trigger re-clustering!
      const priorClusterCalls = runClusteringSpy.mock.calls.length;
      fixture.componentInstance.config = emittedConfigs[0];
      await flushClustering();
      expect(runClusteringSpy.mock.calls.length).toBe(priorClusterCalls);

      // Inline label edit updates hull badge + marks isUserEdited: true + emits configChanged
      fixture.componentInstance.OnLabelEdited({
        ClusterId: 0,
        OldLabel: 'Sales and Financial Performance',
        NewLabel: 'Executive Finance',
      });
      fixture.detectChanges();

      expect(fixture.componentInstance.SelectedCluster?.Label).toBe('Executive Finance');
      const updatedBadgeTexts = queryAll(fixture, '[data-testid="cluster-semantic-badge"] text').map((el) => el.textContent?.trim());
      expect(updatedBadgeTexts).toContain('Executive Finance (3)');
      const latestCache = fixture.componentInstance.ActiveConfig.cachedLabels;
      expect(latestCache?.labels.find((l) => l.clusterId === 0)).toEqual({
        clusterId: 0,
        label: 'Executive Finance',
        isUserEdited: true,
      });

      // Manual Relabel button bypasses both caches and forces a fresh LLM call
      const relabelBtn = query(fixture, '[data-testid="cluster-relabel-btn"]') as HTMLButtonElement | null;
      expect(relabelBtn).not.toBeNull();
      expect(text(fixture, '[data-testid="cluster-relabel-btn"]')).toContain('Relabel');
      await fixture.componentInstance.RegenerateLabels();
      fixture.detectChanges();

      expect(runAIPromptSpy).toHaveBeenCalledTimes(2);
    });

    it.each<'field-security' | 'declared-column'>(['field-security', 'declared-column'])('P1 #1 (%s fail-closed): ignores shared ActiveConfig.cachedLabels, scrubs denied fields from LLM prompt, skips shared configChanged emit, and keys Tier-2 cache by user + FLS policy hash', async (kind) => {
      const entity = makeClusterEntity();
      if (kind === 'field-security') {
        Object.defineProperty(entity, 'FieldLevelSecurityApplies', { get: () => true, configurable: true });
        entity.GetDeniedReadFields = () => new Set(['description']);
      } else {
        // A declared column withheld from the user: field security stays off.
        Object.defineProperty(entity, 'HasDeclaredColumns', { get: () => true, configurable: true });
        entity.GetDeclaredColumnWithheldFields = () => new Set(['description']);
      }

      const pointsWithSecret: ClusterPoint[] = SAMPLE_POINTS.map((p, i) => ({
        ...p,
        Metadata: {
          ...p.Metadata,
          Description: `SECRET_SALARY_${900000 + i}`,
        },
      }));
      const { gqlProvider, runAIPromptSpy, setSettingSpy } = stubPipeline();
      vi.spyOn(ClusteringService.prototype, 'RunClustering').mockResolvedValue({
        Points: pointsWithSecret,
        Clusters: [
          { Id: 0, Label: 'Cluster 1', Color: '#5b8def', MemberCount: 3 },
          { Id: 1, Label: 'Cluster 2', Color: '#34d399', MemberCount: 3 },
        ],
        Metrics: { SilhouetteScore: 0.72, ClusterCount: 2, ComputationTimeMs: 10, RecordCount: 6, OutlierCount: 0 },
        Config: { ...DefaultClusterConfig(), EntityName: 'Accounts', EntityDocumentID: SAMPLE_DOC_ID, K: 2 },
      });

      const fingerprint = ComputeClusterMembershipFingerprint('kmeans', 2, SAMPLE_DOC_ID, pointsWithSecret);
      const privilegedSharedCache: ClusterLabelCache = {
        fingerprint,
        updatedAt: '2026-12-12T20:00:00.000Z',
        labels: [
          { clusterId: 0, label: 'Executive Compensation Secrets', isUserEdited: false },
          { clusterId: 1, label: 'Confidential Severance Bands', isUserEdited: false },
        ],
      };

      const fixture = renderComponentFixture(ClusterViewRendererComponent, {
        imports: [ClusteringModule],
        setup: (c) => {
          c.Provider = gqlProvider;
          c.entity = entity;
          c.config = { algorithm: 'kmeans', k: 2, nameClusters: true, cachedLabels: privilegedSharedCache };
        },
      });
      const emittedConfigs = capture<Record<string, unknown>>(fixture.componentInstance.configChanged);

      await flushClustering();
      fixture.detectChanges();

      // Shared cachedLabels MUST be ignored on FLS entities; LLM runs on scrubbed metadata instead
      expect(runAIPromptSpy).toHaveBeenCalledTimes(1);
      const promptPayload = JSON.stringify(runAIPromptSpy.mock.calls[0][0]);
      expect(promptPayload).not.toContain('SECRET_SALARY_');
      expect(promptPayload).not.toContain('Description:');

      // Restricted shared labels never rendered; safe viewer labels rendered instead
      const badgeTexts = queryAll(fixture, '[data-testid="cluster-semantic-badge"] text').map((el) => el.textContent?.trim());
      expect(badgeTexts.some((t) => t?.includes('Executive Compensation Secrets'))).toBe(false);
      expect(badgeTexts.some((t) => t?.includes('Sales and Financial Performance'))).toBe(true);

      // Resulting labels MUST NOT be emitted back into shared UserView configChanged
      expect(emittedConfigs).toHaveLength(0);

      // Tier-2 UserInfoEngine cache key MUST be scoped to user ID + FLS policy hash
      expect(setSettingSpy).toHaveBeenCalledTimes(1);
      const savedKey = setSettingSpy.mock.calls[0][0];
      expect(savedKey).toContain('u-1');
      expect(savedKey).toContain(fingerprint);
    });

    it('fails closed on shared cachedLabels for an entity with declared columns even when nothing is withheld from this user', async () => {
      const entity = makeClusterEntity();
      Object.defineProperty(entity, 'HasDeclaredColumns', { get: () => true, configurable: true });
      entity.GetDeclaredColumnWithheldFields = () => new Set<string>();

      const { gqlProvider, runAIPromptSpy } = stubPipeline();
      vi.spyOn(ClusteringService.prototype, 'RunClustering').mockResolvedValue({
        Points: SAMPLE_POINTS,
        Clusters: [
          { Id: 0, Label: 'Cluster 1', Color: '#5b8def', MemberCount: 3 },
          { Id: 1, Label: 'Cluster 2', Color: '#34d399', MemberCount: 3 },
        ],
        Metrics: { SilhouetteScore: 0.72, ClusterCount: 2, ComputationTimeMs: 10, RecordCount: 6, OutlierCount: 0 },
        Config: { ...DefaultClusterConfig(), EntityName: 'Accounts', EntityDocumentID: SAMPLE_DOC_ID, K: 2 },
      });
      const sharedCache: ClusterLabelCache = {
        fingerprint: ComputeClusterMembershipFingerprint('kmeans', 2, SAMPLE_DOC_ID, SAMPLE_POINTS),
        updatedAt: '2026-12-12T20:00:00.000Z',
        labels: [
          { clusterId: 0, label: 'Labels Computed By Another Reader', isUserEdited: false },
          { clusterId: 1, label: 'More Labels From Another Reader', isUserEdited: false },
        ],
      };

      const fixture = renderComponentFixture(ClusterViewRendererComponent, {
        imports: [ClusteringModule],
        setup: (c) => {
          c.Provider = gqlProvider;
          c.entity = entity;
          c.config = { algorithm: 'kmeans', k: 2, nameClusters: true, cachedLabels: sharedCache };
        },
      });
      const emittedConfigs = capture<Record<string, unknown>>(fixture.componentInstance.configChanged);

      await flushClustering();
      fixture.detectChanges();

      expect(runAIPromptSpy).toHaveBeenCalledTimes(1);
      expect(emittedConfigs).toHaveLength(0);
    });

    it('P1 #3a: destroying component mid-LLM-request cancels stale persist (0 configChanged emits and 0 UserInfoEngine writes)', async () => {
      let resolvePrompt!: (value: { success: boolean; parsedResult: Array<{ clusterId: number; label: string }> }) => void;
      const { gqlProvider, setSettingSpy } = stubPipeline();
      vi.spyOn(GraphQLAIClient.prototype, 'RunAIPrompt').mockImplementation(
        () =>
          new Promise((resolve) => {
            resolvePrompt = resolve;
          }) as unknown as ReturnType<GraphQLAIClient['RunAIPrompt']>
      );

      const fixture = renderComponentFixture(ClusterViewRendererComponent, {
        imports: [ClusteringModule],
        setup: (c) => {
          c.Provider = gqlProvider;
          c.entity = makeClusterEntity();
          c.config = { algorithm: 'kmeans', k: 2, nameClusters: true };
        },
      });
      const emittedConfigs = capture<Record<string, unknown>>(fixture.componentInstance.configChanged);

      // Let clustering finish and start the in-flight RunAIPrompt call
      await flushClustering();
      expect(resolvePrompt).toBeDefined();

      // Destroy component while RunAIPrompt is still pending
      fixture.destroy();

      // Now resolve the stale AI prompt response
      resolvePrompt({
        success: true,
        parsedResult: [
          { clusterId: 0, label: 'Stale Destroyed Label A' },
          { clusterId: 1, label: 'Stale Destroyed Label B' },
        ],
      });
      await Promise.resolve();
      await Promise.resolve();

      expect(emittedConfigs).toHaveLength(0);
      expect(setSettingSpy).not.toHaveBeenCalled();
    });

    it('P1 #3b: inline manual edit made while LLM naming is in flight is preserved when the AI response resolves', async () => {
      let resolvePrompt!: (value: { success: boolean; parsedResult: Array<{ clusterId: number; label: string }> }) => void;
      const { gqlProvider } = stubPipeline();
      vi.spyOn(GraphQLAIClient.prototype, 'RunAIPrompt').mockImplementation(
        () =>
          new Promise((resolve) => {
            resolvePrompt = resolve;
          }) as unknown as ReturnType<GraphQLAIClient['RunAIPrompt']>
      );

      const fixture = renderComponentFixture(ClusterViewRendererComponent, {
        imports: [ClusteringModule],
        setup: (c) => {
          c.Provider = gqlProvider;
          c.entity = makeClusterEntity();
          c.config = { algorithm: 'kmeans', k: 2, nameClusters: true };
        },
      });

      await flushClustering();
      expect(resolvePrompt).toBeDefined();

      // User manually renames Cluster 0 while LLM prompt is still in flight
      fixture.componentInstance.OnLabelEdited({
        ClusterId: 0,
        OldLabel: 'Cluster 1',
        NewLabel: 'My Hand-Curated Cluster',
      });
      fixture.detectChanges();

      // Now resolve the in-flight LLM response with a competing label for Cluster 0 and a fresh label for Cluster 1
      resolvePrompt({
        success: true,
        parsedResult: [
          { clusterId: 0, label: 'AI Overwrite Attempt' },
          { clusterId: 1, label: 'AI Generated Cluster Two' },
        ],
      });
      await Promise.resolve();
      await Promise.resolve();
      fixture.detectChanges();

      const c0 = fixture.componentInstance.Clusters.find((c) => c.Id === 0);
      const c1 = fixture.componentInstance.Clusters.find((c) => c.Id === 1);
      expect(c0?.Label).toBe('My Hand-Curated Cluster');
      expect(c1?.Label).toBe('AI Generated Cluster Two');
      expect(
        fixture.componentInstance.ActiveConfig.cachedLabels?.labels.find((l) => l.clusterId === 0)
      ).toEqual({
        clusterId: 0,
        label: 'My Hand-Curated Cluster',
        isUserEdited: true,
      });
    });

    it('revalidates FLS context after EnsureLoaded() (scrubbing newly revoked fields) and after RunAIPrompt() (discarding response if permissions tightened mid-flight)', async () => {
      const entity = makeClusterEntity();
      Object.defineProperty(entity, 'FieldLevelSecurityApplies', { get: () => true, configurable: true });
      let deniedFields = new Set<string>();
      entity.GetDeniedReadFields = () => new Set(deniedFields);

      const pointsWithMetadata: ClusterPoint[] = SAMPLE_POINTS.map((p, i) => ({
        ...p,
        Metadata: {
          ...p.Metadata,
          Description: `SENSITIVE_DESC_${i}`,
          Title: `SAFE_TITLE_${i}`,
        },
      }));
      const { gqlProvider, setSettingSpy } = stubPipeline();
      vi.spyOn(ClusteringService.prototype, 'RunClustering').mockResolvedValue({
        Points: pointsWithMetadata,
        Clusters: [
          { Id: 0, Label: 'Cluster 1', Color: '#5b8def', MemberCount: 3 },
          { Id: 1, Label: 'Cluster 2', Color: '#34d399', MemberCount: 3 },
        ],
        Metrics: { SilhouetteScore: 0.72, ClusterCount: 2, ComputationTimeMs: 10, RecordCount: 6, OutlierCount: 0 },
        Config: { ...DefaultClusterConfig(), EntityName: 'Accounts', EntityDocumentID: SAMPLE_DOC_ID, K: 2 },
      });

      // Part A: Permission for 'Description' is revoked WHILE EnsureLoaded() awaits -> prompt MUST omit Description
      let resolveEnsureLoaded!: () => void;
      vi.spyOn(AIEngineBase.Instance, 'EnsureLoaded').mockImplementation(
        () => new Promise<void>((resolve) => { resolveEnsureLoaded = resolve; })
      );

      // Part B: Permission for 'Title' is revoked WHILE RunAIPrompt() awaits -> response MUST be discarded with 0 cache writes
      let resolvePrompt!: (value: { success: boolean; parsedResult: Array<{ clusterId: number; label: string }> }) => void;
      const runAIPromptSpy = vi.spyOn(GraphQLAIClient.prototype, 'RunAIPrompt').mockImplementation(
        () =>
          new Promise((resolve) => {
            resolvePrompt = resolve;
          }) as unknown as ReturnType<GraphQLAIClient['RunAIPrompt']>
      );

      const fixture = renderComponentFixture(ClusterViewRendererComponent, {
        imports: [ClusteringModule],
        setup: (c) => {
          c.Provider = gqlProvider;
          c.entity = entity;
          c.config = { algorithm: 'kmeans', k: 2, nameClusters: true };
        },
      });

      await flushClustering();
      expect(resolveEnsureLoaded).toBeDefined();

      // Revoke Description mid-EnsureLoaded
      deniedFields = new Set(['description']);
      resolveEnsureLoaded();
      await Promise.resolve();
      await Promise.resolve();

      expect(runAIPromptSpy).toHaveBeenCalledTimes(1);
      const sentPayload = JSON.stringify(runAIPromptSpy.mock.calls[0][0]);
      expect(sentPayload).not.toContain('SENSITIVE_DESC_');
      expect(sentPayload).toContain('SAFE_TITLE_');

      // Revoke Title mid-RunAIPrompt -> response must be discarded completely (not applied, not cached under new policy hash)
      deniedFields = new Set(['description', 'title']);
      resolvePrompt({
        success: true,
        parsedResult: [
          { clusterId: 0, label: 'Leaked Pre-Revocation Label A' },
          { clusterId: 1, label: 'Leaked Pre-Revocation Label B' },
        ],
      });
      await Promise.resolve();
      await Promise.resolve();
      fixture.detectChanges();

      expect(fixture.componentInstance.Clusters.map((c) => c.Label)).toEqual(['Cluster 1', 'Cluster 2']);
      expect(setSettingSpy).not.toHaveBeenCalled();
    });

    it('strips legacy cachedLabels from outgoing configChanged emissions (e.g. ToggleOverlay) on FLS entities', () => {
      const entity = makeClusterEntity();
      Object.defineProperty(entity, 'FieldLevelSecurityApplies', { get: () => true, configurable: true });
      entity.GetDeniedReadFields = () => new Set(['description']);
      const fakeProvider = createFakeProvider({ runViewResults: [] });

      const fixture = renderComponentFixture(ClusterViewRendererComponent, {
        imports: [ClusteringModule],
        setup: (c) => {
          c.Provider = fakeProvider;
          c.entity = entity;
          c.config = {
            algorithm: 'kmeans',
            k: 2,
            showConvexHulls: true,
            cachedLabels: {
              fingerprint: 'v1:kmeans:2:abcdef0123456789',
              updatedAt: '2026-12-12T20:00:00.000Z',
              labels: [{ clusterId: 0, label: 'Legacy Privileged Label' }],
            },
          };
        },
      });
      const emittedConfigs = capture<Record<string, unknown>>(fixture.componentInstance.configChanged);

      expect(fixture.componentInstance.ActiveConfig.cachedLabels).toBeUndefined();
      fixture.componentInstance.ToggleOverlay('showConvexHulls');

      expect(emittedConfigs).toHaveLength(1);
      expect(emittedConfigs[0]['showConvexHulls']).toBe(false);
      expect(emittedConfigs[0]['cachedLabels']).toBeUndefined();
      expect('cachedLabels' in emittedConfigs[0]).toBe(false);
    });

    it('never leaks pre-revocation point.Label fallback when all metadata fields are denied, and aborts when same-ID entity instance is replaced mid-RunAIPrompt', async () => {
      const entityV1 = makeClusterEntity();
      Object.defineProperty(entityV1, 'FieldLevelSecurityApplies', { get: () => true, configurable: true });
      let deniedV1 = new Set<string>(['name']);
      entityV1.GetDeniedReadFields = () => new Set(deniedV1);

      // Simulate point whose pre-revocation Label was derived from Description before Description was revoked
      const pointsWithDescLabel: ClusterPoint[] = SAMPLE_POINTS.map((p, i) => ({
        ...p,
        Label: `PRE_REVOCATION_DESC_SECRET_${i}`,
        Metadata: {
          Description: `PRE_REVOCATION_DESC_SECRET_${i}`,
          RecordID: `R${i}`,
        },
      }));
      const { gqlProvider, setSettingSpy } = stubPipeline();
      vi.spyOn(ClusteringService.prototype, 'RunClustering').mockResolvedValue({
        Points: pointsWithDescLabel,
        Clusters: [
          { Id: 0, Label: 'Cluster 1', Color: '#5b8def', MemberCount: 3 },
          { Id: 1, Label: 'Cluster 2', Color: '#34d399', MemberCount: 3 },
        ],
        Metrics: { SilhouetteScore: 0.72, ClusterCount: 2, ComputationTimeMs: 10, RecordCount: 6, OutlierCount: 0 },
        Config: { ...DefaultClusterConfig(), EntityName: 'Accounts', EntityDocumentID: SAMPLE_DOC_ID, K: 2 },
      });

      let resolveEnsureLoaded!: () => void;
      vi.spyOn(AIEngineBase.Instance, 'EnsureLoaded').mockImplementation(
        () => new Promise<void>((resolve) => { resolveEnsureLoaded = resolve; })
      );

      let resolvePrompt!: (value: { success: boolean; parsedResult: Array<{ clusterId: number; label: string }> }) => void;
      const runAIPromptSpy = vi.spyOn(GraphQLAIClient.prototype, 'RunAIPrompt').mockImplementation(
        () =>
          new Promise((resolve) => {
            resolvePrompt = resolve;
          }) as unknown as ReturnType<GraphQLAIClient['RunAIPrompt']>
      );

      const fixture = renderComponentFixture(ClusterViewRendererComponent, {
        imports: [ClusteringModule],
        setup: (c) => {
          c.Provider = gqlProvider;
          c.entity = entityV1;
          c.config = { algorithm: 'kmeans', k: 2, nameClusters: true };
        },
      });

      await flushClustering();
      // Revoke Description during EnsureLoaded -> all metadata fields are now denied!
      deniedV1 = new Set(['name', 'description']);
      resolveEnsureLoaded();
      await Promise.resolve();
      await Promise.resolve();

      expect(runAIPromptSpy).toHaveBeenCalledTimes(1);
      const sentPayload = JSON.stringify(runAIPromptSpy.mock.calls[0][0]);
      // Must fall back to Record <VectorKey>, NEVER leaking point.Label!
      expect(sentPayload).not.toContain('PRE_REVOCATION_DESC_SECRET_');
      expect(sentPayload).toContain('Record vec-1');

      // Replace `entity` with a NEW EntityInfo instance sharing the EXACT SAME ID (e.g. refreshed stricter FLS metadata)
      const entityV2SameId = makeClusterEntity();
      Object.defineProperty(entityV2SameId, 'FieldLevelSecurityApplies', { get: () => true, configurable: true });
      entityV2SameId.GetDeniedReadFields = () => new Set(['name', 'description', 'title']);
      fixture.componentInstance.entity = entityV2SameId;

      resolvePrompt({
        success: true,
        parsedResult: [
          { clusterId: 0, label: 'Stale EntityV1 Label' },
          { clusterId: 1, label: 'Stale EntityV1 Label 2' },
        ],
      });
      await Promise.resolve();
      await Promise.resolve();
      fixture.detectChanges();

      // Replaced same-ID entity instance synchronously cleared prior clusters and MUST abort stale response application and cache write!
      expect(fixture.componentInstance.Clusters).toEqual([]);
      expect(setSettingSpy).not.toHaveBeenCalled();

      // Atomic persist check: calling persistCachedLabels with a stale dispatchSecurity refuses to write under a newer policy hash
      const rendererInternals = fixture.componentInstance as unknown as {
        persistCachedLabels: (
          e: EntityInfo,
          cache: ClusterLabelCache,
          expectedSecurity?: { flsApplies: boolean; userId: string | null; flsPolicyHash: string }
        ) => void;
      };
      rendererInternals.persistCachedLabels(
        entityV2SameId,
        {
          fingerprint: 'v1:kmeans:2:1234567890abcdef',
          updatedAt: '2026-12-12T22:00:00.000Z',
          labels: [{ clusterId: 0, label: 'Must Not Persist Under New Policy' }],
        },
        { flsApplies: true, userId: 'u-1', flsPolicyHash: '0000000000000000' }
      );
      expect(setSettingSpy).not.toHaveBeenCalled();
    });

    it('rejects old Tier-2 cached labels after same-ID EntityInfo replacement during RunClustering', async () => {
      const entityV1 = makeClusterEntity();
      Object.defineProperty(entityV1, 'FieldLevelSecurityApplies', { get: () => true, configurable: true });
      entityV1.GetDeniedReadFields = () => new Set<string>();

      const entityV2Stricter = makeClusterEntity();
      Object.defineProperty(entityV2Stricter, 'FieldLevelSecurityApplies', { get: () => true, configurable: true });
      entityV2Stricter.GetDeniedReadFields = () => new Set<string>(['description']);

      const fingerprint = ComputeClusterMembershipFingerprint('kmeans', 2, SAMPLE_DOC_ID, SAMPLE_POINTS);
      // Pre-populate Tier-2 cache ONLY for entityV1's unrestricted policy hash
      const userSettings = new Map<string, string>();
      const { gqlProvider, runAIPromptSpy } = stubPipeline({
        userSettings,
        runAIPromptResult: [
          { clusterId: 0, label: 'Safe Restricted Cluster A' },
          { clusterId: 1, label: 'Safe Restricted Cluster B' },
        ],
      });

      // Defer RunClustering for the first call (entityV1) so we can swap entityV2Stricter mid-flight
      let resolveFirstCluster!: (res: ClusterVisualizationResult) => void;
      let clusterCallCount = 0;
      vi.spyOn(ClusteringService.prototype, 'RunClustering').mockImplementation(() => {
        clusterCallCount++;
        if (clusterCallCount === 1) {
          return new Promise<ClusterVisualizationResult>((resolve) => {
            resolveFirstCluster = resolve;
          });
        }
        return Promise.resolve(buildSampleClusteringResult());
      });

      const fixture = renderComponentFixture(ClusterViewRendererComponent, {
        imports: [ClusteringModule],
        setup: (c) => {
          c.Provider = gqlProvider;
          c.entity = entityV1;
          c.config = { algorithm: 'kmeans', k: 2, nameClusters: true };
        },
      });

      // Seed the exact entityV1 Tier-2 cache key with privileged labels
      const v1CacheKey = (
        fixture.componentInstance as unknown as { buildUserLabelCacheKey: (e: EntityInfo, fp: string) => string | null }
      ).buildUserLabelCacheKey(entityV1, fingerprint)!;
      userSettings.set(
        v1CacheKey,
        JSON.stringify({
          fingerprint,
          updatedAt: '2026-12-12T22:00:00.000Z',
          labels: [
            { clusterId: 0, label: 'Revoked Privileged Label A', isUserEdited: false },
            { clusterId: 1, label: 'Revoked Privileged Label B', isUserEdited: false },
          ],
        })
      );

      // Let first run reach await RunClustering(...)
      await flushClustering();
      expect(resolveFirstCluster).toBeDefined();

      // Replace entity with stricter same-ID instance while RunClustering is still pending
      fixture.componentInstance.entity = entityV2Stricter;

      // Resolve the stale first RunClustering call — MUST be ignored (NEVER serving Revoked Privileged Labels!)
      resolveFirstCluster(buildSampleClusteringResult());
      await Promise.resolve();
      await Promise.resolve();
      expect(fixture.componentInstance.Clusters.map((c) => c.Label)).not.toContain('Revoked Privileged Label A');

      // Let the newly scheduled recluster for entityV2Stricter finish
      await flushClustering();
      fixture.detectChanges();

      expect(fixture.componentInstance.Clusters.map((c) => c.Label)).toEqual([
        'Safe Restricted Cluster A',
        'Safe Restricted Cluster B',
      ]);
      expect(runAIPromptSpy).toHaveBeenCalledTimes(1);
    });

    it('synchronously clears SelectedCluster/Clusters and blocks inline-edit persistence during the 50ms debounce on same-ID EntityInfo replacement', async () => {
      const entityV1 = makeClusterEntity();
      Object.defineProperty(entityV1, 'FieldLevelSecurityApplies', { get: () => true, configurable: true });
      entityV1.GetDeniedReadFields = () => new Set<string>();

      const entityV2Stricter = makeClusterEntity();
      Object.defineProperty(entityV2Stricter, 'FieldLevelSecurityApplies', { get: () => true, configurable: true });
      entityV2Stricter.GetDeniedReadFields = () => new Set<string>(['description']);

      const { gqlProvider, setSettingSpy } = stubPipeline({
        runAIPromptResult: [
          { clusterId: 0, label: 'Privileged Secret Cluster A' },
          { clusterId: 1, label: 'Privileged Secret Cluster B' },
        ],
      });

      const fixture = renderComponentFixture(ClusterViewRendererComponent, {
        imports: [ClusteringModule],
        setup: (c) => {
          c.Provider = gqlProvider;
          c.entity = entityV1;
          c.config = { algorithm: 'kmeans', k: 2, nameClusters: true };
        },
      });

      await flushClustering();
      fixture.detectChanges();

      // Open drill-down for Cluster 0 while V1 (privileged) is active
      fixture.componentInstance.OnClusterSelected({
        ClusterId: 0,
        Label: 'Privileged Secret Cluster A',
        Color: '#5c6bc0',
        MemberCount: 3,
      });
      fixture.detectChanges();
      expect(fixture.componentInstance.SelectedCluster?.Label).toBe('Privileged Secret Cluster A');

      setSettingSpy.mockClear();

      // Replace entity with same-ID stricter EntityInfo — do NOT advance timers yet (still inside 50ms debounce!)
      fixture.componentInstance.entity = entityV2Stricter;
      fixture.detectChanges();

      // 1. SelectedCluster & rendered state MUST be cleared synchronously (no stale drill-down!)
      expect(fixture.componentInstance.SelectedCluster).toBeNull();
      expect(fixture.componentInstance.SelectedClusterMembers).toEqual([]);
      expect(fixture.componentInstance.Clusters).toEqual([]);
      expect(fixture.componentInstance.Points).toEqual([]);
      expect(query(fixture, '[data-testid="cluster-drilldown-panel"]')).toBeNull();

      // 2. An inline edit attempted during the 50ms debounce MUST NOT persist prior-policy labels under the new stricter policy!
      fixture.componentInstance.OnLabelEdited({
        ClusterId: 0,
        OldLabel: 'Privileged Secret Cluster A',
        NewLabel: 'Attempted Leak Edit',
      });
      expect(setSettingSpy).not.toHaveBeenCalled();
    });

    it('tears down child SelectedPoint and EditingLabelDraft when entity is replaced while isLoading is true', async () => {
      const entityV1 = makeClusterEntity();
      Object.defineProperty(entityV1, 'FieldLevelSecurityApplies', { get: () => true, configurable: true });
      entityV1.GetDeniedReadFields = () => new Set<string>();

      const entityV2Stricter = makeClusterEntity();
      Object.defineProperty(entityV2Stricter, 'FieldLevelSecurityApplies', { get: () => true, configurable: true });
      entityV2Stricter.GetDeniedReadFields = () => new Set<string>(['description']);

      const { gqlProvider, setSettingSpy } = stubPipeline({
        runAIPromptResult: [
          { clusterId: 0, label: 'Privileged Secret Cluster A' },
          { clusterId: 1, label: 'Privileged Secret Cluster B' },
        ],
      });

      let clusterCall = 0;
      let resolveSecondCluster!: (res: ClusterVisualizationResult) => void;
      vi.spyOn(ClusteringService.prototype, 'RunClustering').mockImplementation(() => {
        clusterCall++;
        if (clusterCall === 2) {
          return new Promise<ClusterVisualizationResult>((resolve) => {
            resolveSecondCluster = resolve;
          });
        }
        return Promise.resolve(buildSampleClusteringResult());
      });

      const fixture = renderComponentFixture(ClusterViewRendererComponent, {
        imports: [ClusteringModule],
        setup: (c) => {
          c.Provider = gqlProvider;
          c.entity = entityV1;
          c.config = { algorithm: 'kmeans', k: 2, nameClusters: true };
        },
      });

      await flushClustering();
      fixture.detectChanges();

      // Select a data point in the child scatter so detail slot renders, and start an inline legend edit
      const dot = query(fixture, '.data-point') as SVGElement | null;
      expect(dot).not.toBeNull();
      dot!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      fixture.detectChanges();
      expect(query(fixture, '.mj-cluster-card-slot')).not.toBeNull();

      const scatterEl = fixture.debugElement.query((d) => d.name === 'mj-cluster-scatter')?.componentInstance as
        | { SelectedPoint: unknown; EditingClusterId: number | null; EditingLabelDraft: string }
        | undefined;
      expect(scatterEl?.SelectedPoint).not.toBeNull();
      if (scatterEl) {
        scatterEl.EditingClusterId = 0;
        scatterEl.EditingLabelDraft = 'Draft Label';
      }

      // Trigger a pending recluster (e.g. k change) so isLoading === true while child still mounted
      fixture.componentInstance.config = { algorithm: 'kmeans', k: 3, nameClusters: true };
      await flushClustering();
      expect(resolveSecondCluster).toBeDefined();
      expect(fixture.componentInstance.isLoading).toBe(true);

      setSettingSpy.mockClear();

      // Replace entity while isLoading === true
      fixture.componentInstance.entity = entityV2Stricter;
      fixture.detectChanges();

      // Child scatter MUST be torn down immediately so .mj-cluster-card-slot is gone!
      expect(fixture.componentInstance.isLoading).toBe(false);
      expect(query(fixture, '.mj-cluster-card-slot')).toBeNull();

      // Flush recluster for entityV2Stricter (with nameClusters disabled so only a leaked edit could call SetSettingDebounced)
      fixture.componentInstance.config = { algorithm: 'kmeans', k: 2, nameClusters: false };
      resolveSecondCluster(buildSampleClusteringResult());
      await flushClustering();
      fixture.detectChanges();

      // Neither detail slot nor stale draft may linger
      expect(query(fixture, '.mj-cluster-card-slot')).toBeNull();
      expect(setSettingSpy).not.toHaveBeenCalled();
    });
  });
});
