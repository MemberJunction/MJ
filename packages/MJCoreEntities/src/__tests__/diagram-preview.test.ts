import { describe, expect, it } from 'vitest';
import {
  BuildArtifactPreviewSnapshot,
  BuildArtifactVersionConfigurationWithPreview,
  ResolveArtifactTypeThumbnailPolicy,
} from '../custom/ArtifactPreviewSnapshot';
import { ArtifactMetadataEngine } from '../engines/artifacts';
import type { MJArtifactTypeEntity } from '../generated/entity_subclasses';

function makeType(
  overrides: Partial<Pick<MJArtifactTypeEntity, 'ID' | 'Name' | 'ParentID' | 'DriverClass' | 'ToolLibraryClass' | 'ContentType' | 'IsEnabled' | 'Configuration'>>,
): MJArtifactTypeEntity {
  return {
    ID: overrides.ID ?? '00000000-0000-0000-0000-000000000000',
    Name: overrides.Name ?? 'Type',
    ParentID: overrides.ParentID ?? null,
    DriverClass: overrides.DriverClass ?? null,
    ToolLibraryClass: overrides.ToolLibraryClass ?? null,
    ContentType: overrides.ContentType ?? 'application/json',
    IsEnabled: overrides.IsEnabled ?? true,
    Configuration: overrides.Configuration ?? null,
  } as MJArtifactTypeEntity;
}

describe('Diagram & Workflow structural previews and capability metadata (PR1-S24 / §2.1–2.2)', () => {
  it('defaults Diagram and Workflow to Structural thumbnail policy with MaskLiveDataBlocks=true', () => {
    const diagramPolicy = ResolveArtifactTypeThumbnailPolicy({
      Name: 'Diagram',
      DriverClass: 'DiagramArtifactViewerPlugin',
    });
    expect(diagramPolicy).toEqual({ Enabled: true, Mode: 'Structural', MaskLiveDataBlocks: true });

    const workflowPolicy = ResolveArtifactTypeThumbnailPolicy({
      Name: 'Workflow',
      DriverClass: 'WorkflowArtifactViewerPlugin',
    });
    expect(workflowPolicy).toEqual({ Enabled: true, Mode: 'Structural', MaskLiveDataBlocks: true });
  });

  it('builds structural Diagram preview without leaking card parameters, KPI sentinels, or opaque Data', () => {
    const diagramJson = JSON.stringify({
      SchemaVersion: 2,
      ID: 'icf-review-diagram',
      Title: 'ICF Member Renewal Map',
      Pages: [{ ID: 'p1', Name: 'Overview', Order: 0 }, { ID: 'p2', Name: 'Escalations', Order: 1 }],
      Layers: [{ ID: 'l1', PageID: 'p1', Name: 'Base', Order: 0, Visible: true, Locked: false }],
      Groups: [],
      Nodes: [
        {
          ID: 'n1',
          Kind: 'card',
          Label: 'Renewal KPI',
          Position: { X: 0, Y: 0 },
          Size: { Width: 200, Height: 100 },
          Ports: [],
          Card: { Kind: 'SavedQuery', QueryID: 'SECRET-QUERY-ID', Parameters: { secretParam: 'TOP_SECRET_991' }, Display: 'kpi' },
          Data: { privateValue: 'DO_NOT_LEAK_42' },
        },
        {
          ID: 'n2',
          Kind: 'process',
          Label: 'Claire Review',
          Position: { X: 260, Y: 0 },
          Size: { Width: 180, Height: 80 },
          Ports: [],
        },
      ],
      Edges: [{ ID: 'e1', SourceNodeID: 'n1', TargetNodeID: 'n2' }],
    });

    const snap = BuildArtifactPreviewSnapshot(diagramJson, 'DiagramArtifactViewerPlugin');
    expect(snap).toEqual({
      Kind: 'doc',
      Heading: 'ICF Member Renewal Map',
      Excerpt: '2 nodes · 1 connector · 2 pages',
      Callout: 'Structural diagram preview',
    });
    const serialized = JSON.stringify(snap);
    expect(serialized).not.toContain('SECRET-QUERY-ID');
    expect(serialized).not.toContain('TOP_SECRET_991');
    expect(serialized).not.toContain('DO_NOT_LEAK_42');

    // Structural policy strips rendered thumbnail capture and preserves unrelated config keys
    const config = BuildArtifactVersionConfigurationWithPreview(
      JSON.stringify({ preserved: true, thumbnailDataUrl: 'data:image/png;base64,AAAA' }),
      diagramJson,
      'DiagramArtifactViewerPlugin',
      'ICF Member Renewal Map',
      {
        ArtifactType: { Name: 'Diagram', DriverClass: 'DiagramArtifactViewerPlugin' },
        CapturedThumbnailDataUrl: 'data:image/png;base64,BBBB',
      },
    );
    expect(JSON.parse(config!)).toEqual({ preserved: true });
  });

  it('resolves ArtifactMetadataEngine capability policy and fails closed on cycles and missing parents', () => {
    const engine = Object.create(ArtifactMetadataEngine.prototype) as ArtifactMetadataEngine;
    const jsonId = '11111111-1111-1111-1111-111111111111';
    const diagramId = '22222222-2222-2222-2222-222222222222';
    const workflowId = 'F79C8599-A2F6-4AC4-B5CF-A58DB3FFD232';

    const types: MJArtifactTypeEntity[] = [
      makeType({ ID: jsonId, Name: 'JSON', DriverClass: 'JsonArtifactViewerPlugin' }),
      makeType({ ID: diagramId, Name: 'Diagram', ParentID: jsonId, DriverClass: 'DiagramArtifactViewerPlugin' }),
      makeType({ ID: workflowId, Name: 'Workflow', ParentID: diagramId, DriverClass: 'WorkflowArtifactViewerPlugin' }),
    ];
    Reflect.set(engine, '_artifactTypes', types);

    const wfPolicy = engine.ResolveArtifactCapabilityPolicy(workflowId.toLowerCase());
    expect(wfPolicy.FailClosed).toBe(false);
    expect(wfPolicy.Family).toBe('Diagrams');
    expect(wfPolicy.FamilyBadge).toBe('Workflow');
    expect(wfPolicy.GuestShareAllowed).toBe(false);
    expect(wfPolicy.MessagingMode).toBe('title-only');

    // Cycle fails closed
    types[0].ParentID = workflowId;
    const cyclic = engine.ResolveArtifactCapabilityPolicy(workflowId);
    expect(cyclic.FailClosed).toBe(true);
    expect(cyclic.CanEdit).toBe(false);
  });
});
