import 'reflect-metadata';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BuildBlockIdentityBinding,
  ComputeFrozenSnapshotHash,
  ProjectDiagramForFreeze,
  SetFrozenSnapshotSigningSecret,
  VerifyProtectedDiagramFrozenBlock,
  type DocumentBlockSpec,
  type FrozenBlockSnapshot,
} from '@memberjunction/artifacts-core';
import { DocumentLiveBlockEngine } from '@memberjunction/core-entities';
import { DIAGRAM_SCHEMA_VERSION, RESTRICTED_CARD_PLACEHOLDER_LABEL, type DiagramDocument } from '@memberjunction/diagram-core';
import type { WorkflowDraftDocument } from '@memberjunction/workflow-studio-core';

const TEST_SECRET = 'icf-server-whiteboard-auth-secret-minimum-32-bytes!';
const WHITEBOARD_HOST_ID = '90000000-0000-4000-8000-000000000101';
const OTHER_WHITEBOARD_HOST_ID = '90000000-0000-4000-8000-000000000202';
const DIAGRAM_ID = 'a1000000-0000-4000-8000-000000000303';
const DIAGRAM_VERSION_ID = 'a2000000-0000-4000-8000-000000000404';
const WORKFLOW_ID = 'b1000000-0000-4000-8000-000000000505';
const WORKFLOW_VERSION_ID = 'b2000000-0000-4000-8000-000000000606';

function buildIcfDiagramWithKpiCard(): DiagramDocument {
  return {
    SchemaVersion: DIAGRAM_SCHEMA_VERSION,
    ID: DIAGRAM_ID,
    Title: 'ICF Member Renewal Revenue View',
    Direction: 'horizontal',
    DefaultRouting: 'orthogonal',
    GridSize: 16,
    Pages: [
      { ID: 'page-summary', Name: 'Summary', Order: 0 },
      { ID: 'page-detail', Name: 'Detail', Order: 1 },
    ],
    Layers: [
      { ID: 'layer-1', PageID: 'page-summary', Name: 'Main', Order: 0, Visible: true, Locked: false },
      { ID: 'layer-2', PageID: 'page-detail', Name: 'Main', Order: 0, Visible: true, Locked: false },
    ],
    Nodes: [
      {
        ID: 'node-claire-kpi',
        Kind: 'card',
        Label: 'ICF Sponsorship Metric',
        PageID: 'page-summary',
        LayerID: 'layer-1',
        Position: { X: 80, Y: 80 },
        Size: { Width: 260, Height: 120 },
        Ports: [],
        Card: {
          Kind: 'EntityView',
          ViewID: 'v-secret-view-id-777',
          EntityName: 'ICF Sponsorship Deals',
          ValueField: 'SENTINEL_AMOUNT_998877',
          Display: 'kpi',
        },
      },
    ],
    Edges: [],
    Groups: [],
    Annotations: [],
  };
}

function buildIcfWorkflowWithSentinels(): WorkflowDraftDocument {
  return {
    Kind: 'Flow',
    SchemaVersion: 1,
    Revision: 2,
    Base: { AgentID: WORKFLOW_ID },
    Agent: {
      Name: 'Claire Dubois Standards Review',
      Description: 'SENTINEL_AGENT_DESC_NEVER_SIGN',
      Status: 'Active',
      TypeConfiguration: null,
    },
    StepsByID: {
      'step-intake': {
        Name: 'Evidence Intake',
        StepType: 'Human',
        StartingStep: true,
        PositionX: 100,
        PositionY: 60,
        Width: 220,
        Height: 80,
        PromptText: 'SENTINEL_PROMPT_TEXT_ALPHA',
        ActionInputMapping: '{"secret":"SENTINEL_INPUT_MAPPING"}',
        ActionOutputMapping: '{"secret":"SENTINEL_OUTPUT_MAPPING"}',
      },
      'step-brief': {
        Name: 'Committee Briefing',
        StepType: 'Human',
        StartingStep: false,
        PositionX: 100,
        PositionY: 220,
        Width: 220,
        Height: 80,
      },
    },
    PathsByID: {
      'path-1': {
        OriginStepID: 'step-intake',
        DestinationStepID: 'step-brief',
        Condition: 'payload.SENTINEL_CONDITION_SECRET === true',
        Priority: 1,
        Sequence: 1,
      },
    },
    Triggers: [],
    Notifications: [],
    Fixtures: [],
    Losses: [],
  } as unknown as WorkflowDraftDocument;
}

function createSignedBlockSpec(params: {
  HostArtifactID: string;
  BlockID: string;
  SourceType: 'Diagram' | 'Workflow';
  SourceArtifactID: string;
  SourceVersionID: string;
  PageID: string;
  Source: DiagramDocument | WorkflowDraftDocument;
}): DocumentBlockSpec {
  const projected = ProjectDiagramForFreeze(params.Source, {
    SourceType: params.SourceType,
    SourceArtifactID: params.SourceArtifactID,
    SourceVersionID: params.SourceVersionID,
    PageID: params.PageID,
  });
  const baseSpec: DocumentBlockSpec = {
    BlockID: params.BlockID,
    Kind: 'Artifact',
    ArtifactID: params.SourceArtifactID,
    ArtifactType: params.SourceType,
    VersionID: params.SourceVersionID,
    PageID: params.PageID,
    Mode: 'Frozen',
  };
  const binding = BuildBlockIdentityBinding(baseSpec, params.HostArtifactID);
  const snap: FrozenBlockSnapshot = {
    FrozenAt: '2026-12-29T18:00:00.000Z',
    FrozenByUserID: 'icf-owner-1',
    FrozenByUserName: 'ICF Owner',
    Columns: [],
    Rows: [],
    TotalRowCount: 0,
    ArtifactContentSnapshot: JSON.stringify(projected),
    ArtifactTypeSnapshot: params.SourceType,
    Binding: binding,
    SecurityWarningAcknowledged: true,
  };
  snap.SnapshotContentHash = ComputeFrozenSnapshotHash(snap, TEST_SECRET);
  return { ...baseSpec, FrozenSnapshot: snap };
}

describe('PR3-S04 Server Authorization: Whiteboard slot-bound Diagram & Workflow frozen verification', () => {
  afterEach(() => {
    SetFrozenSnapshotSigningSecret(null);
  });

  it('masks KPI cards and Workflow execution sentinels prior to signing and verifies slot-bound Whiteboard snapshots', () => {
    SetFrozenSnapshotSigningSecret(TEST_SECRET);

    const diagramSpec = createSignedBlockSpec({
      HostArtifactID: WHITEBOARD_HOST_ID,
      BlockID: 'artifact-slot-1',
      SourceType: 'Diagram',
      SourceArtifactID: DIAGRAM_ID,
      SourceVersionID: DIAGRAM_VERSION_ID,
      PageID: 'page-summary',
      Source: buildIcfDiagramWithKpiCard(),
    });
    const diagPayload = diagramSpec.FrozenSnapshot!.ArtifactContentSnapshot!;
    expect(diagPayload).toContain(RESTRICTED_CARD_PLACEHOLDER_LABEL);
    expect(diagPayload).not.toContain('SENTINEL_AMOUNT_998877');
    expect(diagPayload).not.toContain('v-secret-view-id-777');

    const diagramVerified = VerifyProtectedDiagramFrozenBlock(diagramSpec, WHITEBOARD_HOST_ID, TEST_SECRET);
    expect(diagramVerified.Valid).toBe(true);
    expect(diagramVerified.SnapshotVerified).toBe(true);

    const wfSpec = createSignedBlockSpec({
      HostArtifactID: WHITEBOARD_HOST_ID,
      BlockID: 'artifact-slot-2',
      SourceType: 'Workflow',
      SourceArtifactID: WORKFLOW_ID,
      SourceVersionID: WORKFLOW_VERSION_ID,
      PageID: 'flow',
      Source: buildIcfWorkflowWithSentinels(),
    });
    const wfPayload = wfSpec.FrozenSnapshot!.ArtifactContentSnapshot!;
    expect(wfPayload).toContain('Evidence Intake');
    expect(wfPayload).not.toContain('SENTINEL_PROMPT_TEXT_ALPHA');
    expect(wfPayload).not.toContain('SENTINEL_INPUT_MAPPING');
    expect(wfPayload).not.toContain('SENTINEL_OUTPUT_MAPPING');
    expect(wfPayload).not.toContain('SENTINEL_CONDITION_SECRET');
    expect(wfPayload).not.toContain('SENTINEL_AGENT_DESC_NEVER_SIGN');

    const wfVerified = VerifyProtectedDiagramFrozenBlock(wfSpec, WHITEBOARD_HOST_ID, TEST_SECRET);
    expect(wfVerified.Valid).toBe(true);
    expect(wfVerified.SnapshotVerified).toBe(true);
  });

  it('rejects every Whiteboard slot/host/selector/signature tamper fail-closed', () => {
    SetFrozenSnapshotSigningSecret(TEST_SECRET);
    const valid = createSignedBlockSpec({
      HostArtifactID: WHITEBOARD_HOST_ID,
      BlockID: 'artifact-slot-1',
      SourceType: 'Diagram',
      SourceArtifactID: DIAGRAM_ID,
      SourceVersionID: DIAGRAM_VERSION_ID,
      PageID: 'page-summary',
      Source: buildIcfDiagramWithKpiCard(),
    });

    // 1. Replaying snapshot onto a different Whiteboard host artifact
    expect(VerifyProtectedDiagramFrozenBlock(valid, OTHER_WHITEBOARD_HOST_ID, TEST_SECRET).Valid).toBe(false);
    // 2. Missing hostArtifactId
    expect(VerifyProtectedDiagramFrozenBlock(valid, '', TEST_SECRET).Valid).toBe(false);
    // 3. Replaying snapshot onto a different Whiteboard card slot (BlockID)
    expect(VerifyProtectedDiagramFrozenBlock({ ...valid, BlockID: 'artifact-slot-99' }, WHITEBOARD_HOST_ID, TEST_SECRET).Valid).toBe(false);
    // 4. Altering outer PageID while inner signed signature stays unchanged
    expect(VerifyProtectedDiagramFrozenBlock({ ...valid, PageID: 'page-detail' }, WHITEBOARD_HOST_ID, TEST_SECRET).Valid).toBe(false);
    // 5. Altering outer VersionID while inner signed signature stays unchanged
    expect(VerifyProtectedDiagramFrozenBlock({ ...valid, VersionID: WORKFLOW_VERSION_ID }, WHITEBOARD_HOST_ID, TEST_SECRET).Valid).toBe(false);
    // 6. Altering ArtifactType
    expect(VerifyProtectedDiagramFrozenBlock({ ...valid, ArtifactType: 'Workflow' }, WHITEBOARD_HOST_ID, TEST_SECRET).Valid).toBe(false);
    // 7. Wrong secret
    expect(VerifyProtectedDiagramFrozenBlock(valid, WHITEBOARD_HOST_ID, 'wrong-secret-32-bytes-minimum-padding!').Valid).toBe(false);
    // 8. Tampered signature
    expect(VerifyProtectedDiagramFrozenBlock({
      ...valid,
      FrozenSnapshot: { ...valid.FrozenSnapshot!, SnapshotContentHash: 'hmac-sha256:0000000000000000' },
    }, WHITEBOARD_HOST_ID, TEST_SECRET).Valid).toBe(false);
  });

  it('redacts ArtifactContentSnapshot completely when DocumentLiveBlockEngine denies a viewer', async () => {
    SetFrozenSnapshotSigningSecret(TEST_SECRET);
    const engine = DocumentLiveBlockEngine.Instance;
    const valid = createSignedBlockSpec({
      HostArtifactID: WHITEBOARD_HOST_ID,
      BlockID: 'artifact-slot-1',
      SourceType: 'Diagram',
      SourceArtifactID: DIAGRAM_ID,
      SourceVersionID: DIAGRAM_VERSION_ID,
      PageID: 'page-summary',
      Source: buildIcfDiagramWithKpiCard(),
    });

    // Missing hostArtifactId triggers fail-closed denial with zero snapshot leak
    const result = await engine.ProjectFrozenSnapshotForViewer(
      valid,
      null as never,
      { HostArtifactID: '' },
    );
    expect(result.Allowed).toBe(false);
    if (result.Snapshot) {
      expect(result.Snapshot.ArtifactContentSnapshot).toBe('');
      expect(result.Snapshot.Rows).toEqual([]);
      expect(result.Snapshot.Columns).toEqual([]);
      expect(result.Snapshot.TotalRowCount).toBe(0);
    }
  });
});
