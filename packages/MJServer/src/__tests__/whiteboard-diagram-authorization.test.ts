import 'reflect-metadata';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
import { ValidateSignedFrozenScenesInVersionContent } from '@memberjunction/core-entities-server';
import { DIAGRAM_SCHEMA_VERSION, RESTRICTED_CARD_PLACEHOLDER_LABEL, type DiagramDocument } from '@memberjunction/diagram-core';
import { WhiteboardState } from '@memberjunction/whiteboard-core';
import type { WorkflowDraftDocument } from '@memberjunction/workflow-studio-core';
import { InspectFrozenGuestShareContent } from '../operations/ArtifactGuestShareServerOperations.js';

vi.mock('../config.js', () => ({ configInfo: { apiBasePath: '/', cors: { allowedOrigins: ['*'] } } }));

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

  describe('H3: Guest-share (InspectFrozenGuestShareContent) and save-time (ValidateSignedFrozenScenesInVersionContent) Whiteboard artifact enforcement across all pages and legacy top-level items', () => {
    function toWhiteboardItemFromSpec(
      spec: DocumentBlockSpec,
      overrides?: Partial<{
        ID: string;
        Kind: string;
        Mode: string;
        ArtifactID: string;
        ArtifactType: string;
        VersionID: string | null;
        PageID: string | null;
        Title: string;
        AllowSignedFallback: boolean;
        IncludeFrozenSnapshot: boolean;
        BlockRefOverride: Record<string, unknown> | null;
      }>,
    ): Record<string, unknown> {
      const id = overrides?.ID ?? spec.BlockID;
      const mode = overrides?.Mode ?? spec.Mode;
      const artifactId = overrides?.ArtifactID ?? spec.ArtifactID!;
      const artifactType = overrides?.ArtifactType ?? spec.ArtifactType!;
      const versionId = overrides && 'VersionID' in overrides ? overrides.VersionID : spec.VersionID;
      const pageId = overrides && 'PageID' in overrides ? overrides.PageID : spec.PageID;
      const snap = spec.FrozenSnapshot;
      const blockRef = overrides && 'BlockRefOverride' in overrides
        ? overrides.BlockRefOverride
        : {
            BlockID: spec.BlockID,
            ArtifactID: artifactId,
            ArtifactType: artifactType,
            Mode: mode,
            VersionID: versionId,
            PageID: pageId,
            ...(overrides?.AllowSignedFallback !== undefined ? { AllowSignedFallback: overrides.AllowSignedFallback } : {}),
            ...(overrides?.IncludeFrozenSnapshot === false
              ? {}
              : {
                  FrozenSnapshot: snap
                    ? {
                        ArtifactContentSnapshot: snap.ArtifactContentSnapshot,
                        ArtifactTypeSnapshot: snap.ArtifactTypeSnapshot,
                        SnapshotContentHash: snap.SnapshotContentHash,
                        Binding: snap.Binding,
                        FrozenAt: snap.FrozenAt,
                        FrozenByUserID: snap.FrozenByUserID,
                        FrozenByUserName: snap.FrozenByUserName,
                        SecurityWarningAcknowledged: snap.SecurityWarningAcknowledged,
                      }
                    : null,
                }),
          };
      return {
        ID: id,
        Kind: overrides?.Kind ?? 'artifact',
        Author: 'user',
        Z: 1,
        ArtifactID: artifactId,
        ArtifactType: artifactType,
        Mode: mode,
        VersionID: versionId,
        PageID: pageId,
        Title: overrides?.Title ?? `${artifactType} Card`,
        ...(blockRef !== null ? { BlockRef: blockRef } : {}),
        X: 40,
        Y: 40,
        W: 480,
        H: 320,
      };
    }

    function buildPagedWhiteboardJson(activeItems: Record<string, unknown>[], inactiveItems: Record<string, unknown>[]): string {
      return JSON.stringify({
        version: 2,
        seq: 4,
        idCounter: 4,
        zCounter: 4,
        pageCounter: 2,
        activePageId: 'page-active',
        pages: [
          { id: 'page-active', name: 'Active Page', author: 'user', items: activeItems },
          { id: 'page-inactive', name: 'Hidden Page 2', author: 'user', items: inactiveItems },
        ],
      });
    }

    function buildLegacyWhiteboardJson(items: Record<string, unknown>[]): string {
      return JSON.stringify({
        version: 1,
        seq: 2,
        items,
      });
    }

    it('accepts valid signed Frozen Diagram & Workflow cards across active page, inactive page, and legacy items while collecting full FrozenProvenance', () => {
      SetFrozenSnapshotSigningSecret(TEST_SECRET);

      const diagramSpec = createSignedBlockSpec({
        HostArtifactID: WHITEBOARD_HOST_ID,
        BlockID: 'artifact-active-diag',
        SourceType: 'Diagram',
        SourceArtifactID: DIAGRAM_ID,
        SourceVersionID: DIAGRAM_VERSION_ID,
        PageID: 'page-summary',
        Source: buildIcfDiagramWithKpiCard(),
      });
      const wfSpec = createSignedBlockSpec({
        HostArtifactID: WHITEBOARD_HOST_ID,
        BlockID: 'artifact-inactive-wf',
        SourceType: 'Workflow',
        SourceArtifactID: WORKFLOW_ID,
        SourceVersionID: WORKFLOW_VERSION_ID,
        PageID: 'flow',
        Source: buildIcfWorkflowWithSentinels(),
      });

      // Round-trip through real WhiteboardState.ToJSON() across 2 pages
      const wb = new WhiteboardState();
      wb.AddItem({
        Kind: 'artifact',
        ArtifactID: DIAGRAM_ID,
        ArtifactType: 'Diagram',
        Mode: 'Frozen',
        VersionID: DIAGRAM_VERSION_ID,
        PageID: 'page-summary',
        Title: 'Active Page Diagram',
        BlockRef: toWhiteboardItemFromSpec(diagramSpec)['BlockRef'] as never,
        X: 40,
        Y: 40,
        W: 480,
        H: 320,
      }, 'user');
      wb.AddPage('Hidden Page 2', 'user');
      wb.AddItem({
        Kind: 'artifact',
        ArtifactID: WORKFLOW_ID,
        ArtifactType: 'Workflow',
        Mode: 'Frozen',
        VersionID: WORKFLOW_VERSION_ID,
        PageID: 'flow',
        Title: 'Inactive Page Workflow',
        BlockRef: toWhiteboardItemFromSpec(wfSpec)['BlockRef'] as never,
        X: 40,
        Y: 40,
        W: 480,
        H: 320,
      }, 'user');
      wb.SwitchPage('page-1', 'user');
      const pagedJson = wb.ToJSON();

      // Guest share inspection passes AND emits provenance for BOTH active & inactive page cards
      const guestCheck = InspectFrozenGuestShareContent(pagedJson, '{}', 'Text', WHITEBOARD_HOST_ID);
      expect(guestCheck.UnfrozenReason).toBeNull();
      expect(guestCheck.FrozenProvenance).toHaveLength(2);
      expect(guestCheck.FrozenProvenance.map((p) => p.ArtifactID)).toEqual([DIAGRAM_ID, WORKFLOW_ID]);
      expect(guestCheck.FrozenProvenance.every((p) => p.SnapshotVerified === true)).toBe(true);

      // Save-time validation passes for BOTH active & inactive pages
      const saveCheck = ValidateSignedFrozenScenesInVersionContent({
        Content: pagedJson,
        HostArtifactID: WHITEBOARD_HOST_ID,
        SigningSecret: TEST_SECRET,
        RequireSignature: true,
      });
      expect(saveCheck.Valid).toBe(true);

      // Legacy top-level items shape also passes both gates
      const legacyJson = buildLegacyWhiteboardJson([toWhiteboardItemFromSpec(diagramSpec)]);
      const legacyGuest = InspectFrozenGuestShareContent(legacyJson, '{}', 'Text', WHITEBOARD_HOST_ID);
      expect(legacyGuest.UnfrozenReason).toBeNull();
      expect(legacyGuest.FrozenProvenance).toHaveLength(1);
      expect(legacyGuest.FrozenProvenance[0].ArtifactID).toBe(DIAGRAM_ID);
      expect(
        ValidateSignedFrozenScenesInVersionContent({
          Content: legacyJson,
          HostArtifactID: WHITEBOARD_HOST_ID,
          SigningSecret: TEST_SECRET,
          RequireSignature: true,
        }).Valid,
      ).toBe(true);
    });

    it('rejects Live whiteboard cards (including Live cards carrying signed FrozenSnapshot) on active page, inactive page, and legacy items for guest share while allowing valid Live saves', () => {
      SetFrozenSnapshotSigningSecret(TEST_SECRET);

      const validActiveFrozen = toWhiteboardItemFromSpec(
        createSignedBlockSpec({
          HostArtifactID: WHITEBOARD_HOST_ID,
          BlockID: 'artifact-active-ok',
          SourceType: 'Diagram',
          SourceArtifactID: DIAGRAM_ID,
          SourceVersionID: DIAGRAM_VERSION_ID,
          PageID: 'page-summary',
          Source: buildIcfDiagramWithKpiCard(),
        }),
      );

      const liveCardNoSnap = toWhiteboardItemFromSpec(
        createSignedBlockSpec({
          HostArtifactID: WHITEBOARD_HOST_ID,
          BlockID: 'artifact-live-1',
          SourceType: 'Diagram',
          SourceArtifactID: DIAGRAM_ID,
          SourceVersionID: DIAGRAM_VERSION_ID,
          PageID: 'page-summary',
          Source: buildIcfDiagramWithKpiCard(),
        }),
        { Mode: 'Live', IncludeFrozenSnapshot: false },
      );

      const liveCardWithSignedFallback = toWhiteboardItemFromSpec(
        createSignedBlockSpec({
          HostArtifactID: WHITEBOARD_HOST_ID,
          BlockID: 'artifact-live-fallback',
          SourceType: 'Workflow',
          SourceArtifactID: WORKFLOW_ID,
          SourceVersionID: WORKFLOW_VERSION_ID,
          PageID: 'flow',
          Source: buildIcfWorkflowWithSentinels(),
        }),
        { Mode: 'Live', AllowSignedFallback: true },
      );

      // Live card on active page -> guest share rejected, save allowed
      const activeLiveJson = buildPagedWhiteboardJson([liveCardNoSnap], []);
      expect(InspectFrozenGuestShareContent(activeLiveJson, '{}', 'Text', WHITEBOARD_HOST_ID).UnfrozenReason).toMatch(/Mode='Frozen'/i);
      expect(ValidateSignedFrozenScenesInVersionContent({
        Content: activeLiveJson,
        HostArtifactID: WHITEBOARD_HOST_ID,
        SigningSecret: TEST_SECRET,
        RequireSignature: true,
      }).Valid).toBe(true);

      // Live card hidden on INACTIVE page -> guest share rejected!
      const inactiveLiveJson = buildPagedWhiteboardJson([validActiveFrozen], [liveCardNoSnap]);
      const inactiveLiveRes = InspectFrozenGuestShareContent(inactiveLiveJson, '{}', 'Text', WHITEBOARD_HOST_ID);
      expect(inactiveLiveRes.UnfrozenReason).toMatch(/Hidden Page 2/i);
      expect(inactiveLiveRes.FrozenProvenance).toEqual([]);

      // Live card carrying a valid signed FrozenSnapshot (fallback) -> guest share STILL rejected, save allowed!
      const liveWithSnapJson = buildPagedWhiteboardJson([validActiveFrozen], [liveCardWithSignedFallback]);
      expect(InspectFrozenGuestShareContent(liveWithSnapJson, '{}', 'Text', WHITEBOARD_HOST_ID).UnfrozenReason).toMatch(/Mode='Frozen'/i);
      expect(ValidateSignedFrozenScenesInVersionContent({
        Content: liveWithSnapJson,
        HostArtifactID: WHITEBOARD_HOST_ID,
        SigningSecret: TEST_SECRET,
        RequireSignature: true,
      }).Valid).toBe(true);

      // Legacy top-level items with lowercase `kind: 'artifact'` Live card -> guest share rejected
      const legacyLiveJson = buildLegacyWhiteboardJson([{ ...liveCardNoSnap, Kind: undefined, kind: 'artifact' }]);
      expect(InspectFrozenGuestShareContent(legacyLiveJson, '{}', 'Text', WHITEBOARD_HOST_ID).UnfrozenReason).toMatch(/Mode='Frozen'/i);
    });

    it('rejects unsigned, raw unprojected, and tampered whiteboard FrozenSnapshots on BOTH active and inactive pages in BOTH guest-share and save-time gates', () => {
      SetFrozenSnapshotSigningSecret(TEST_SECRET);

      const validActiveFrozen = toWhiteboardItemFromSpec(
        createSignedBlockSpec({
          HostArtifactID: WHITEBOARD_HOST_ID,
          BlockID: 'artifact-active-ok',
          SourceType: 'Diagram',
          SourceArtifactID: DIAGRAM_ID,
          SourceVersionID: DIAGRAM_VERSION_ID,
          PageID: 'page-summary',
          Source: buildIcfDiagramWithKpiCard(),
        }),
      );

      const validInactiveSpec = createSignedBlockSpec({
        HostArtifactID: WHITEBOARD_HOST_ID,
        BlockID: 'artifact-inactive-target',
        SourceType: 'Diagram',
        SourceArtifactID: DIAGRAM_ID,
        SourceVersionID: DIAGRAM_VERSION_ID,
        PageID: 'page-summary',
        Source: buildIcfDiagramWithKpiCard(),
      });

      // 1. Unsigned Frozen card (missing SnapshotContentHash)
      const unsignedItem = toWhiteboardItemFromSpec({
        ...validInactiveSpec,
        FrozenSnapshot: { ...validInactiveSpec.FrozenSnapshot!, SnapshotContentHash: undefined },
      });

      // 2. Missing FrozenSnapshot entirely on a Frozen card
      const missingSnapItem = toWhiteboardItemFromSpec(validInactiveSpec, { IncludeFrozenSnapshot: false });

      // 3. Raw unprojected Diagram JSON (even if signed with the real secret!)
      const rawDiagramSnapPayload: Omit<FrozenBlockSnapshot, 'SnapshotContentHash'> = {
        FrozenAt: '2026-12-29T18:00:00.000Z',
        FrozenByUserID: 'icf-owner-1',
        FrozenByUserName: 'ICF Owner',
        Columns: [],
        Rows: [],
        TotalRowCount: 0,
        ArtifactContentSnapshot: JSON.stringify(buildIcfDiagramWithKpiCard()),
        ArtifactTypeSnapshot: 'Diagram',
        Binding: validInactiveSpec.FrozenSnapshot!.Binding,
        SecurityWarningAcknowledged: true,
      };
      const rawDiagramItem = toWhiteboardItemFromSpec({
        ...validInactiveSpec,
        FrozenSnapshot: {
          ...rawDiagramSnapPayload,
          SnapshotContentHash: ComputeFrozenSnapshotHash(rawDiagramSnapPayload, TEST_SECRET),
        },
      });

      // 4. Raw unprojected Workflow draft JSON (even if signed!)
      const wfBaseSpec: DocumentBlockSpec = {
        BlockID: 'artifact-raw-wf',
        Kind: 'Artifact',
        ArtifactID: WORKFLOW_ID,
        ArtifactType: 'Workflow',
        VersionID: WORKFLOW_VERSION_ID,
        PageID: 'flow',
        Mode: 'Frozen',
      };
      const rawWfSnapPayload: Omit<FrozenBlockSnapshot, 'SnapshotContentHash'> = {
        FrozenAt: '2026-12-29T18:00:00.000Z',
        FrozenByUserID: 'icf-owner-1',
        FrozenByUserName: 'ICF Owner',
        Columns: [],
        Rows: [],
        TotalRowCount: 0,
        ArtifactContentSnapshot: JSON.stringify(buildIcfWorkflowWithSentinels()),
        ArtifactTypeSnapshot: 'Workflow',
        Binding: BuildBlockIdentityBinding(wfBaseSpec, WHITEBOARD_HOST_ID),
        SecurityWarningAcknowledged: true,
      };
      const rawWorkflowItem = toWhiteboardItemFromSpec({
        ...wfBaseSpec,
        FrozenSnapshot: {
          ...rawWfSnapPayload,
          SnapshotContentHash: ComputeFrozenSnapshotHash(rawWfSnapPayload, TEST_SECRET),
        },
      });

      // 5. Tampered HMAC signature
      const tamperedSigItem = toWhiteboardItemFromSpec({
        ...validInactiveSpec,
        FrozenSnapshot: { ...validInactiveSpec.FrozenSnapshot!, SnapshotContentHash: 'hmac-sha256:0000000000000000' },
      });

      // 6. Cross-host replay (signed for OTHER_WHITEBOARD_HOST_ID)
      const wrongHostItem = toWhiteboardItemFromSpec(
        createSignedBlockSpec({
          HostArtifactID: OTHER_WHITEBOARD_HOST_ID,
          BlockID: 'artifact-wrong-host',
          SourceType: 'Diagram',
          SourceArtifactID: DIAGRAM_ID,
          SourceVersionID: DIAGRAM_VERSION_ID,
          PageID: 'page-summary',
          Source: buildIcfDiagramWithKpiCard(),
        }),
      );

      // 7. Outer PageID selector tampered while signature remains untouched
      const tamperedPageItem = toWhiteboardItemFromSpec(validInactiveSpec, { PageID: 'page-detail' });

      // 8. Live card carrying a raw/tampered fallback FrozenSnapshot (must be rejected on BOTH save AND guest share!)
      const liveWithRawFallback = { ...rawDiagramItem, Mode: 'Live' };

      const badItems: Array<[string, Record<string, unknown>]> = [
        ['unsigned', unsignedItem],
        ['missing FrozenSnapshot', missingSnapItem],
        ['raw Diagram JSON', rawDiagramItem],
        ['raw Workflow JSON', rawWorkflowItem],
        ['tampered HMAC', tamperedSigItem],
        ['wrong host binding', wrongHostItem],
        ['tampered outer PageID', tamperedPageItem],
        ['live card with raw fallback snapshot', liveWithRawFallback],
      ];

      for (const [label, badItem] of badItems) {
        // Test on ACTIVE page
        const onActive = buildPagedWhiteboardJson([badItem], []);
        expect(InspectFrozenGuestShareContent(onActive, '{}', 'Text', WHITEBOARD_HOST_ID).UnfrozenReason, `guest active: ${label}`).not.toBeNull();
        expect(
          ValidateSignedFrozenScenesInVersionContent({
            Content: onActive,
            HostArtifactID: WHITEBOARD_HOST_ID,
            SigningSecret: TEST_SECRET,
            RequireSignature: true,
          }).Valid,
          `save active: ${label}`,
        ).toBe(false);

        // Test on INACTIVE page (with valid Frozen card on active page)
        const onInactive = buildPagedWhiteboardJson([validActiveFrozen], [badItem]);
        const inactiveGuest = InspectFrozenGuestShareContent(onInactive, '{}', 'Text', WHITEBOARD_HOST_ID);
        expect(inactiveGuest.UnfrozenReason, `guest inactive: ${label}`).not.toBeNull();
        expect(inactiveGuest.FrozenProvenance, `guest inactive provenance empty: ${label}`).toEqual([]);
        expect(
          ValidateSignedFrozenScenesInVersionContent({
            Content: onInactive,
            HostArtifactID: WHITEBOARD_HOST_ID,
            SigningSecret: TEST_SECRET,
            RequireSignature: true,
          }).Valid,
          `save inactive: ${label}`,
        ).toBe(false);

        // Test in LEGACY top-level items array
        const onLegacy = buildLegacyWhiteboardJson([badItem]);
        expect(InspectFrozenGuestShareContent(onLegacy, '{}', 'Text', WHITEBOARD_HOST_ID).UnfrozenReason, `guest legacy: ${label}`).not.toBeNull();
        expect(
          ValidateSignedFrozenScenesInVersionContent({
            Content: onLegacy,
            HostArtifactID: WHITEBOARD_HOST_ID,
            SigningSecret: TEST_SECRET,
            RequireSignature: true,
          }).Valid,
          `save legacy: ${label}`,
        ).toBe(false);
      }
    });
  });
});
