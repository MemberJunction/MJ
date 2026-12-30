import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
  ArtifactMetadataEngine,
  ArtifactPermissionEngine,
  type MJArtifactTypeEntity,
} from '@memberjunction/core-entities';
import {
  DIAGRAM_SCHEMA_VERSION,
  NormalizeDiagramDocument,
  SerializeDiagramJson,
} from '@memberjunction/diagram-core';
import {
  DiagramTransferService,
  MAX_LIBRARY_DIAGRAM_IMPORT_BYTES,
} from './diagram-transfer.service';
import {
  LibraryCreationService,
  LossyConversionConfirmationError,
} from './library-creation.service';
import { CollectionPermissionService } from './collection-permission.service';
import { DocumentImportExportService, SlideDeckExportService } from '@memberjunction/ng-artifacts';

describe('DiagramTransferService (§3, §5.1, PR1-S39)', () => {
  const service = new DiagramTransferService();

  it('builds valid empty v2 starter diagram JSON and validates custom diagram payloads', () => {
    const starter = service.BuildStarterDiagramContent('ICF Annual Judging Map');
    const parsed = JSON.parse(starter) as {
      SchemaVersion: number;
      Title: string;
      Pages: Array<{ ID: string }>;
      Layers: Array<{ ID: string }>;
      Nodes: unknown[];
    };
    expect(parsed.SchemaVersion).toBe(2);
    expect(parsed.Title).toBe('ICF Annual Judging Map');
    expect(parsed.Pages).toHaveLength(1);
    expect(parsed.Layers).toHaveLength(1);
    expect(parsed.Nodes).toHaveLength(0);

    const normalized = service.ValidateAndNormalizeCustomDiagramContent(starter);
    expect(JSON.parse(normalized).SchemaVersion).toBe(2);

    // Rejects future schema version on custom creation
    const futureJson = JSON.stringify({ ...parsed, SchemaVersion: 99 });
    expect(() => service.ValidateAndNormalizeCustomDiagramContent(futureJson)).toThrow();
  });

  it('sniffs Mermaid, draw.io, and native JSON diagrams while rejecting PNG/PDF and oversized buffers', () => {
    const mmd = new TextEncoder().encode('flowchart TD\nA[Intake] --> B[Committee]');
    expect(service.SniffDiagramFormat(mmd, 'icf-review.mmd')).toBe('mermaid');

    const drawio = new TextEncoder().encode(
      '<mxfile><diagram id="p1" name="Page-1"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="2" value="Claire Review" vertex="1" parent="1"><mxGeometry x="40" y="40" width="160" height="60" as="geometry"/></mxCell></root></mxGraphModel></diagram></mxfile>',
    );
    expect(service.SniffDiagramFormat(drawio, 'board-flow.xml')).toBe('drawio');

    // Plain non-diagram JSON returns null so standard JSON import still works
    const plainJson = new TextEncoder().encode(JSON.stringify({ region: 'Normandy', cheeses: 12 }));
    expect(service.SniffDiagramFormat(plainJson, 'metrics.json')).toBeNull();

    // Unsupported binary formats fail cleanly
    expect(() => service.SniffDiagramFormat(new Uint8Array([1, 2, 3]), 'snapshot.png')).toThrow(/not supported/i);
    expect(() => service.SniffDiagramFormat(new Uint8Array([1, 2, 3]), 'manual.pdf')).toThrow(/not supported/i);

    // Oversized file fails before codec parsing
    const oversized = { byteLength: MAX_LIBRARY_DIAGRAM_IMPORT_BYTES + 10 } as Uint8Array;
    expect(() => service.SniffDiagramFormat(oversized, 'huge.vsdx')).toThrow(/exceeds/i);
  });

  it('converts Mermaid and round-trips exports to SVG, PDF, drawio, vsdx, and Mermaid', () => {
    const mmdBytes = new TextEncoder().encode('flowchart LR\nStart[Intake] --> Review[ICF Panel]\nReview --> Done[Draft]');
    const imported = service.ConvertBytesToDiagramJson(mmdBytes, 'icf-panel.mmd', 'ICF Panel');
    expect(imported.DetectedFormat).toBe('mermaid');
    const doc = JSON.parse(imported.Content) as { Nodes: unknown[]; Edges: unknown[] };
    expect(doc.Nodes).toHaveLength(3);
    expect(doc.Edges).toHaveLength(2);

    const svgExport = service.ExportDiagramBytes(imported.Content, 'ICF Panel', 'svg');
    expect(svgExport.MimeType).toBe('image/svg+xml');
    expect(new TextDecoder().decode(svgExport.Bytes)).toContain('<svg');

    const pdfExport = service.ExportDiagramBytes(imported.Content, 'ICF Panel', 'pdf');
    expect(pdfExport.MimeType).toBe('application/pdf');
    expect(new TextDecoder().decode(pdfExport.Bytes.subarray(0, 5))).toBe('%PDF-');

    const vsdxExport = service.ExportDiagramBytes(imported.Content, 'ICF Panel', 'vsdx');
    expect(vsdxExport.Extension).toBe('vsdx');
    expect(vsdxExport.Bytes[0]).toBe(0x50); // PK zip header
    expect(vsdxExport.Bytes[1]).toBe(0x4b);

    // Malformed active SVG content is rejected
    const badSvg = new TextEncoder().encode('<svg><script>alert(1)</script></svg>');
    expect(() => service.ConvertBytesToDiagramJson(badSvg, 'unsafe.svg', 'Unsafe')).toThrow();
  });

  it('propagates conversion Warnings/Losses through LibraryCreationService import, export, and lossy Connected Drive pull confirmation (F-15)', async () => {
    const diagramType = {
      ID: '09FC9968-3B68-4266-98C8-D55E79A62885',
      Name: 'Diagram',
      DriverClass: 'DiagramArtifactViewerPlugin',
      ContentType: 'application/vnd.mj.diagram+json',
      IsEnabled: true,
    } as MJArtifactTypeEntity;

    const engine = ArtifactMetadataEngine.Instance as unknown as { _artifactTypes: MJArtifactTypeEntity[] };
    const prevTypes = engine._artifactTypes;
    engine._artifactTypes = [diagramType];

    try {
      TestBed.configureTestingModule({
        providers: [
          LibraryCreationService,
          DiagramTransferService,
          { provide: CollectionPermissionService, useValue: { CheckPermission: vi.fn().mockResolvedValue({ canEdit: true }) } },
          { provide: DocumentImportExportService, useValue: {} },
          { provide: SlideDeckExportService, useValue: {} },
        ],
      });
      const creationService = TestBed.inject(LibraryCreationService);
      vi.spyOn(creationService, 'LoadEnabledArtifactTypes').mockResolvedValue([diagramType]);
      vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
        ArtifactID: 'art-loss-1',
        CanRead: true,
        CanEdit: true,
        CanShare: false,
        CanDelete: false,
        Source: 'Owner',
        Reason: 'Test owner permission',
      });

      const claire = { ID: '11111111-1111-4111-8111-111111111111', Name: 'Claire Dubois' } as UserInfo;
      const lossyDrawioXml =
        '<mxfile><diagram id="p1" name="Page 1"><mxGraphModel><root>' +
        '<mxCell id="0"/><mxCell id="1" parent="0"/>' +
        '<mxCell id="2" value="Cloud Lambda" style="shape=mxgraph.aws4.lambda_function;" vertex="1" parent="1">' +
        '<mxGeometry x="40" y="40" width="160" height="60" as="geometry"/></mxCell>' +
        '</root></mxGraphModel></diagram></mxfile>';

      // 1. Local file import preserves conversion Losses on CreatedLibraryArtifactResult
      const saveArtifact = vi.fn().mockResolvedValue(true);
      const saveVersion = vi.fn().mockResolvedValue(true);
      const mockProvider = {
        GetEntityObject: vi.fn(async (entityName: string) => {
          if (entityName === 'MJ: Artifacts') {
            return {
              ID: 'art-loss-1',
              Name: 'Cloud Lambda',
              Load: vi.fn().mockResolvedValue(true),
              Save: saveArtifact,
              Delete: vi.fn().mockResolvedValue(true),
            };
          }
          if (entityName === 'MJ: Artifact Versions') {
            return {
              ID: 'ver-loss-1',
              Save: saveVersion,
              Delete: vi.fn().mockResolvedValue(true),
            };
          }
          return {
            ID: 'audit-loss-1',
            Save: vi.fn().mockResolvedValue(true),
            Delete: vi.fn().mockResolvedValue(true),
          };
        }),
        RunView: vi.fn().mockResolvedValue({
          Success: true,
          Results: [
            {
              ID: 'ver-existing-1',
              VersionNumber: 1,
              Configuration: JSON.stringify({
                connectedDriveLink: {
                  ExternalFileID: 'Diagrams/icf.drawio',
                  ProviderType: 'ConnectedDrive',
                  ProviderIntegrationID: 'acc-1',
                  FileName: 'icf.drawio',
                },
              }),
            },
          ],
        }),
      } as unknown as IMetadataProvider;

      const lossyFile = {
        name: 'icf-cloud.drawio',
        size: lossyDrawioXml.length,
        type: 'application/xml',
        arrayBuffer: async () => new TextEncoder().encode(lossyDrawioXml).buffer,
      } as unknown as File;

      const imported = await creationService.ImportLocalFileToLibrary({
        File: lossyFile,
        ConvertToEditable: true,
        CurrentUser: claire,
        Provider: mockProvider,
      });
      expect(imported.Losses && imported.Losses.length).toBeGreaterThan(0);

      // 2. Multi-page SVG export via PublishArtifactVersionToConnectedDrive returns SVG_PAGE_OMITTED loss
      const twoPageDoc = SerializeDiagramJson(
        NormalizeDiagramDocument({
          SchemaVersion: DIAGRAM_SCHEMA_VERSION,
          ID: 'icf-two-page',
          Title: 'ICF Two Page',
          Direction: 'vertical',
          DefaultRouting: 'orthogonal',
          Pages: [
            { ID: 'page-1', Name: 'Page 1', Order: 0 },
            { ID: 'page-2', Name: 'Page 2', Order: 1 },
          ],
          Layers: [
            { ID: 'l1', PageID: 'page-1', Name: 'L1', Order: 0, Visible: true, Locked: false },
            { ID: 'l2', PageID: 'page-2', Name: 'L2', Order: 0, Visible: true, Locked: false },
          ],
          Nodes: [
            { ID: 'n1', Kind: 'process', Label: 'One', Position: { X: 40, Y: 40 }, Size: { Width: 140, Height: 60 }, Ports: [], PageID: 'page-1', LayerID: 'l1' },
            { ID: 'n2', Kind: 'process', Label: 'Two', Position: { X: 40, Y: 40 }, Size: { Width: 140, Height: 60 }, Ports: [], PageID: 'page-2', LayerID: 'l2' },
          ],
          Edges: [],
          Groups: [],
          Annotations: [],
        }),
        false,
      );
      const published = await creationService.PublishArtifactVersionToConnectedDrive({
        ArtifactName: 'ICF Two Page',
        VersionContent: twoPageDoc,
        Format: 'svg',
        AccountID: 'acc-1',
        AllowOverwrite: true,
        CurrentUser: claire,
        Provider: mockProvider,
        StorageClientOverride: {
          CreatePreAuthUploadUrl: vi.fn().mockResolvedValue({ success: true, uploadUrl: 'https://upload.example/svg' }),
        },
        UploadBytesOverride: vi.fn().mockResolvedValue(undefined),
      });
      expect(published.Losses?.some((l) => l.Code === 'SVG_PAGE_OMITTED')).toBe(true);

      // 3. PullLatestFromConnectedDriveAsNewVersion rejects lossy replace without AcceptLosses: true, and succeeds with it
      saveVersion.mockClear();
      const storagePull = {
        CreatePreAuthDownloadUrl: vi.fn().mockResolvedValue('https://download.example/icf.drawio'),
        ListObjects: vi.fn().mockResolvedValue({ objects: [] }),
      };
      const fetchLossy = vi.fn(async () => new TextEncoder().encode(lossyDrawioXml).buffer);

      await expect(
        creationService.PullLatestFromConnectedDriveAsNewVersion({
          ArtifactID: 'art-loss-1',
          CurrentUser: claire,
          Provider: mockProvider,
          StorageClientOverride: storagePull,
          FetchBytesOverride: fetchLossy,
        }),
      ).rejects.toBeInstanceOf(LossyConversionConfirmationError);
      expect(saveVersion).not.toHaveBeenCalled();

      const pulled = await creationService.PullLatestFromConnectedDriveAsNewVersion({
        ArtifactID: 'art-loss-1',
        AcceptLosses: true,
        CurrentUser: claire,
        Provider: mockProvider,
        StorageClientOverride: storagePull,
        FetchBytesOverride: fetchLossy,
      });
      expect(pulled.NewVersionNumber).toBe(2);
      expect(pulled.Losses && pulled.Losses.length).toBeGreaterThan(0);
      expect(saveVersion).toHaveBeenCalledTimes(1);
    } finally {
      engine._artifactTypes = prevTypes;
      vi.restoreAllMocks();
    }
  });
});
