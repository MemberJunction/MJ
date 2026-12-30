import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
  ArtifactMetadataEngine,
  type MJArtifactTypeEntity,
} from '@memberjunction/core-entities';
import {
  DIAGRAM_SCHEMA_VERSION,
  NormalizeDiagramDocument,
  SerializeDiagramJson,
} from '@memberjunction/diagram-core';
import { DocumentImportExportService, SlideDeckExportService } from '@memberjunction/ng-artifacts';
import { CollectionPermissionService } from './collection-permission.service';
import { DiagramTransferService } from './diagram-transfer.service';
import { LibraryCreationService } from './library-creation.service';

/**
 * PR3-S07 creation contract tests for `LibraryCreationService.CreateCustomTextArtifact`
 * when invoked from Knowledge Hub's "Send Subgraph to MJ Diagram" action (§5.8).
 */
describe('LibraryCreationService graph-to-diagram creation contract (§5.8, PR3-S07)', () => {
  const DIAGRAM_TYPE_ID = '09FC9968-3B68-4266-98C8-D55E79A62885';
  const WORKFLOW_TYPE_ID = 'F79C8599-A2F6-4AC4-B5CF-A58DB3FFD232';
  const ENV_ICF_ID = 'E1000000-0000-4000-8000-000000000042';
  const COLLECTION_ICF_ID = 'C1000000-0000-4000-8000-000000000099';
  const CLAIRE_USER: UserInfo = {
    ID: '11111111-1111-4111-8111-111111111111',
    Name: 'Claire Dubois',
    Email: 'claire.dubois@icf.example',
  } as UserInfo;

  const diagramType = {
    ID: DIAGRAM_TYPE_ID,
    Name: 'Diagram',
    DriverClass: 'DiagramArtifactViewerPlugin',
    ContentType: 'application/vnd.mj.diagram+json',
    IsEnabled: true,
  } as MJArtifactTypeEntity;

  const workflowType = {
    ID: WORKFLOW_TYPE_ID,
    Name: 'Workflow',
    DriverClass: 'WorkflowArtifactViewerPlugin',
    ContentType: 'application/json',
    IsEnabled: true,
  } as MJArtifactTypeEntity;

  function buildIcfGraphDiagramJson(): string {
    const doc = NormalizeDiagramDocument({
      SchemaVersion: DIAGRAM_SCHEMA_VERSION,
      ID: 'icf-graph-subgraph-1',
      Title: 'ICF Standards Subgraph',
      Direction: 'horizontal',
      DefaultRouting: 'orthogonal',
      GridSize: 16,
      Pages: [{ ID: 'page-1', Name: 'Graph View', Order: 0 }],
      Layers: [{ ID: 'layer-1', PageID: 'page-1', Name: 'Default', Order: 0, Visible: true, Locked: false }],
      Groups: [
        {
          ID: 'cluster-policy',
          Kind: 'group',
          Label: 'Policy',
          PageID: 'page-1',
          LayerID: 'layer-1',
          Position: { X: 20, Y: 20 },
          Size: { Width: 300, Height: 200 },
          AccentColor: 'var(--mj-brand-primary)',
        },
      ],
      Nodes: [
        {
          ID: 'icf-policy-60d',
          Kind: 'process',
          Label: '60-Day Cave Cure Rule',
          Subtitle: 'Policy',
          PageID: 'page-1',
          LayerID: 'layer-1',
          GroupID: 'cluster-policy',
          Position: { X: 60, Y: 72 },
          Size: { Width: 200, Height: 76 },
          Ports: [],
        },
        {
          ID: 'icf-process-judging',
          Kind: 'process',
          Label: 'Cup Blind Flight Review',
          Subtitle: 'Process',
          PageID: 'page-1',
          LayerID: 'layer-1',
          Position: { X: 360, Y: 72 },
          Size: { Width: 200, Height: 76 },
          Ports: [],
        },
      ],
      Edges: [
        {
          ID: 'e-policy-process',
          SourceNodeID: 'icf-policy-60d',
          TargetNodeID: 'icf-process-judging',
          Label: 'Applies To',
          Routing: 'orthogonal',
          PageID: 'page-1',
          LayerID: 'layer-1',
        },
      ],
      Annotations: [],
    });
    return SerializeDiagramJson(doc, false);
  }

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
  });

  it('persists a normalized Diagram v2 artifact + v1 + Collection link with scoped EnvironmentID and CollectionID', async () => {
    const engine = ArtifactMetadataEngine.Instance as unknown as { _artifactTypes: MJArtifactTypeEntity[] };
    const prevTypes = engine._artifactTypes;
    engine._artifactTypes = [diagramType, workflowType];

    try {
      const checkPerm = vi.fn().mockResolvedValue({ canEdit: true });
      TestBed.configureTestingModule({
        providers: [
          LibraryCreationService,
          DiagramTransferService,
          { provide: CollectionPermissionService, useValue: { CheckPermission: checkPerm, Provider: null } },
          { provide: DocumentImportExportService, useValue: {} },
          { provide: SlideDeckExportService, useValue: {} },
        ],
      });

      const service = TestBed.inject(LibraryCreationService);
      vi.spyOn(service, 'LoadEnabledArtifactTypes').mockResolvedValue([diagramType, workflowType]);

      const savedArtifactRecord: Record<string, unknown> = { ID: 'art-icf-graph-1' };
      const savedVersionRecord: Record<string, unknown> = { ID: 'ver-icf-graph-1' };
      const savedLinkRecord: Record<string, unknown> = { ID: 'link-icf-graph-1' };

      const mockProvider = {
        CurrentUser: CLAIRE_USER,
        GetEntityObject: vi.fn(async (entityName: string) => {
          if (entityName === 'MJ: Collections') {
            return {
              ID: COLLECTION_ICF_ID,
              OwnerID: '22222222-2222-4222-8222-222222222222',
              Load: vi.fn().mockResolvedValue(true),
            };
          }
          if (entityName === 'MJ: Artifacts') {
            return Object.assign(savedArtifactRecord, {
              Save: vi.fn().mockResolvedValue(true),
              Delete: vi.fn().mockResolvedValue(true),
            });
          }
          if (entityName === 'MJ: Artifact Versions') {
            return Object.assign(savedVersionRecord, {
              Save: vi.fn().mockResolvedValue(true),
              Delete: vi.fn().mockResolvedValue(true),
            });
          }
          if (entityName === 'MJ: Collection Artifacts') {
            return Object.assign(savedLinkRecord, {
              Save: vi.fn().mockResolvedValue(true),
              Delete: vi.fn().mockResolvedValue(true),
            });
          }
          throw new Error(`Unexpected entity requested: ${entityName}`);
        }),
      } as unknown as IMetadataProvider;

      const created = await service.CreateCustomTextArtifact({
        Title: 'ICF Standards Subgraph',
        Description: 'Created from ICF Canon Graph',
        Content: buildIcfGraphDiagramJson(),
        ArtifactTypeID: DIAGRAM_TYPE_ID,
        CollectionID: COLLECTION_ICF_ID,
        EnvironmentID: ENV_ICF_ID,
        CurrentUser: CLAIRE_USER,
        Provider: mockProvider,
      });

      expect(created.Artifact.ID).toBe('art-icf-graph-1');
      expect(created.Version.ID).toBe('ver-icf-graph-1');
      expect(created.Version.VersionNumber).toBe(1);
      expect(created.CollectionLink?.ID).toBe('link-icf-graph-1');
      expect(savedArtifactRecord['EnvironmentID']).toBe(ENV_ICF_ID);
      expect(savedArtifactRecord['TypeID']).toBe(DIAGRAM_TYPE_ID);
      expect(savedArtifactRecord['UserID']).toBe(CLAIRE_USER.ID);
      expect(savedVersionRecord['ContentMode']).toBe('Text');
      expect(savedVersionRecord['MimeType']).toBe('application/vnd.mj.diagram+json');
      expect(savedLinkRecord['CollectionID']).toBe(COLLECTION_ICF_ID);
      expect(savedLinkRecord['ArtifactVersionID']).toBe('ver-icf-graph-1');
      expect(checkPerm).toHaveBeenCalledWith(COLLECTION_ICF_ID, CLAIRE_USER.ID, CLAIRE_USER);

      const persistedDoc = JSON.parse(String(savedVersionRecord['Content'])) as {
        SchemaVersion: number;
        Nodes: unknown[];
        Edges: unknown[];
        Groups: unknown[];
      };
      expect(persistedDoc.SchemaVersion).toBe(2);
      expect(persistedDoc.Nodes).toHaveLength(2);
      expect(persistedDoc.Edges).toHaveLength(1);
      expect(persistedDoc.Groups).toHaveLength(1);
    } finally {
      engine._artifactTypes = prevTypes;
    }
  });

  it('rejects unauthorized collection writes, future schema versions, raw Workflow creation, and rolls back on link failure', async () => {
    const engine = ArtifactMetadataEngine.Instance as unknown as { _artifactTypes: MJArtifactTypeEntity[] };
    const prevTypes = engine._artifactTypes;
    engine._artifactTypes = [diagramType, workflowType];

    try {
      const checkPerm = vi.fn().mockResolvedValue({ canEdit: false });
      TestBed.configureTestingModule({
        providers: [
          LibraryCreationService,
          DiagramTransferService,
          { provide: CollectionPermissionService, useValue: { CheckPermission: checkPerm, Provider: null } },
          { provide: DocumentImportExportService, useValue: {} },
          { provide: SlideDeckExportService, useValue: {} },
        ],
      });

      const service = TestBed.inject(LibraryCreationService);
      vi.spyOn(service, 'LoadEnabledArtifactTypes').mockResolvedValue([diagramType, workflowType]);

      const artifactSave = vi.fn().mockResolvedValue(true);
      const artifactDelete = vi.fn().mockResolvedValue(true);
      const versionDelete = vi.fn().mockResolvedValue(true);

      const deniedProvider = {
        CurrentUser: CLAIRE_USER,
        GetEntityObject: vi.fn(async (entityName: string) => {
          if (entityName === 'MJ: Collections') {
            return {
              ID: COLLECTION_ICF_ID,
              OwnerID: '22222222-2222-4222-8222-222222222222',
              Load: vi.fn().mockResolvedValue(true),
            };
          }
          return { ID: 'should-not-save', Save: artifactSave, Delete: artifactDelete };
        }),
      } as unknown as IMetadataProvider;

      // 1. Denied collection write fails closed before creating MJ: Artifacts
      await expect(
        service.CreateCustomTextArtifact({
          Title: 'Denied Collection Diagram',
          Content: buildIcfGraphDiagramJson(),
          ArtifactTypeID: DIAGRAM_TYPE_ID,
          CollectionID: COLLECTION_ICF_ID,
          EnvironmentID: ENV_ICF_ID,
          CurrentUser: CLAIRE_USER,
          Provider: deniedProvider,
        }),
      ).rejects.toThrow(/Edit permission/i);
      expect(artifactSave).not.toHaveBeenCalled();

      // 2. Rejects future schema version on Diagram creation
      const futureDoc = JSON.stringify({ ...JSON.parse(buildIcfGraphDiagramJson()), SchemaVersion: 99 });
      await expect(
        service.CreateCustomTextArtifact({
          Title: 'Future Schema Diagram',
          Content: futureDoc,
          ArtifactTypeID: DIAGRAM_TYPE_ID,
          EnvironmentID: ENV_ICF_ID,
          CurrentUser: CLAIRE_USER,
          Provider: deniedProvider,
        }),
      ).rejects.toThrow();

      // 3. Rejects raw Workflow creation through custom text path
      await expect(
        service.CreateCustomTextArtifact({
          Title: 'Invalid Raw Workflow',
          Content: '{}',
          ArtifactTypeID: WORKFLOW_TYPE_ID,
          EnvironmentID: ENV_ICF_ID,
          CurrentUser: CLAIRE_USER,
          Provider: deniedProvider,
        }),
      ).rejects.toThrow(/Workflow Studio/i);

      // 4. Rolls back both Version and Artifact if MJ: Collection Artifacts link save fails
      checkPerm.mockResolvedValue({ canEdit: true });
      const rollbackProvider = {
        CurrentUser: CLAIRE_USER,
        GetEntityObject: vi.fn(async (entityName: string) => {
          if (entityName === 'MJ: Collections') {
            return { ID: COLLECTION_ICF_ID, OwnerID: CLAIRE_USER.ID, Load: vi.fn().mockResolvedValue(true) };
          }
          if (entityName === 'MJ: Artifacts') {
            return { ID: 'art-rb-1', Save: vi.fn().mockResolvedValue(true), Delete: artifactDelete };
          }
          if (entityName === 'MJ: Artifact Versions') {
            return { ID: 'ver-rb-1', Save: vi.fn().mockResolvedValue(true), Delete: versionDelete };
          }
          if (entityName === 'MJ: Collection Artifacts') {
            return {
              ID: 'link-rb-1',
              Save: vi.fn().mockResolvedValue(false),
              LatestResult: { Message: 'Collection link rejected' },
            };
          }
          throw new Error(`Unexpected entity ${entityName}`);
        }),
      } as unknown as IMetadataProvider;

      await expect(
        service.CreateCustomTextArtifact({
          Title: 'Rollback Diagram',
          Content: buildIcfGraphDiagramJson(),
          ArtifactTypeID: DIAGRAM_TYPE_ID,
          CollectionID: COLLECTION_ICF_ID,
          EnvironmentID: ENV_ICF_ID,
          CurrentUser: CLAIRE_USER,
          Provider: rollbackProvider,
        }),
      ).rejects.toThrow(/Collection link rejected/);
      expect(versionDelete).toHaveBeenCalledTimes(1);
      expect(artifactDelete).toHaveBeenCalledTimes(1);
    } finally {
      engine._artifactTypes = prevTypes;
    }
  });
});
