import { describe, it, expect, vi } from 'vitest';
import {
  ExtractDiagramPresenceTargets,
  ProjectDiagramPresenceToViewport,
  SERVER_AGENT_PRESENCE_MIN_CLIENT_ID,
  type CollaboratorPresence,
} from '@memberjunction/artifacts-core';
import type { ParsedDelegationArtifact } from '@memberjunction/realtime-runtime';
import {
  COLLABORATIVE_ARTIFACT_DRIVERS,
  COLLABORATIVE_ARTIFACT_TYPES,
  IsCollaborativeArtifactDescriptor,
  IsComponentArtifactDescriptor,
  type ArtifactNavigateToAnchorPayload,
} from './artifact-workspace-types';
import { ArtifactWorkspaceChannel } from './artifact-workspace-channel';

const DIAGRAM_ID = '11111111-1111-4111-8111-111111111111';
const DIAGRAM_V1 = '11111111-1111-4111-8111-000000000001';
const DIAGRAM_V2 = '11111111-1111-4111-8111-000000000002';
const WORKFLOW_ID = '22222222-2222-4222-8222-222222222222';
const WORKFLOW_V1 = '22222222-2222-4222-8222-000000000001';

describe('PR1-S42 ArtifactWorkspace Diagram & Workflow realtime tabs, anchors, viewports & failed delegation (§4.4)', () => {
  it('accepts diagram and workflow in both type and driver allowlists while rejecting Component', () => {
    expect(COLLABORATIVE_ARTIFACT_TYPES.has('diagram')).toBe(true);
    expect(COLLABORATIVE_ARTIFACT_TYPES.has('workflow')).toBe(true);
    expect(COLLABORATIVE_ARTIFACT_DRIVERS.has('diagramartifactviewerplugin')).toBe(true);
    expect(COLLABORATIVE_ARTIFACT_DRIVERS.has('workflowartifactviewerplugin')).toBe(true);

    expect(IsCollaborativeArtifactDescriptor('Diagram')).toBe(true);
    expect(IsCollaborativeArtifactDescriptor('Workflow')).toBe(true);
    expect(IsCollaborativeArtifactDescriptor(undefined, 'DiagramArtifactViewerPlugin')).toBe(true);
    expect(IsCollaborativeArtifactDescriptor(undefined, 'WorkflowArtifactViewerPlugin')).toBe(true);
    expect(IsCollaborativeArtifactDescriptor('Component', 'ComponentArtifactViewerPlugin')).toBe(false);
    expect(IsComponentArtifactDescriptor('Component')).toBe(true);
  });

  it('supports open, focus, navigate_to_anchor (with pageId/elementKind/elementId/point), set_view_mode, show_version, refresh, selection deltas, and close without payload leaks', async () => {
    const channel = new ArtifactWorkspaceChannel();
    const emitted: Array<{ Name: string; Payload: Record<string, unknown> }> = [];
    const eventSub = channel.Events$.subscribe((ev) => {
      emitted.push({ Name: ev.Name, Payload: (ev.Payload ?? {}) as Record<string, unknown> });
    });

    const openDiagram = await channel.Open({
      artifactId: DIAGRAM_ID,
      artifactVersionId: DIAGRAM_V1,
      versionNumber: 1,
      name: 'ICF Cup Architecture',
      artifactTypeName: 'Diagram',
      driverClass: 'DiagramArtifactViewerPlugin',
    });
    expect(openDiagram.Success).toBe(true);

    const openWorkflow = await channel.Open({
      artifactId: WORKFLOW_ID,
      artifactVersionId: WORKFLOW_V1,
      versionNumber: 1,
      name: 'ICF Renewal Flow',
      artifactTypeName: 'Workflow',
      driverClass: 'WorkflowArtifactViewerPlugin',
    });
    expect(openWorkflow.Success).toBe(true);
    expect(channel.Engine.Instances).toHaveLength(2);

    // Focus diagram tab
    const focusRes = await channel.ApplyVerb('focus', { artifactId: DIAGRAM_ID }, 'agent');
    expect(focusRes.Success).toBe(true);
    expect(channel.Engine.FindByArtifact(DIAGRAM_ID)?.InstanceID).toBe(channel.Engine.ActiveID);

    // Navigate to typed diagram anchor (domain, pageId, elementKind, elementId, diagram-space point)
    const navEvents: ArtifactNavigateToAnchorPayload[] = [];
    channel.Engine.NavigateAnchor$.subscribe((evt) => navEvents.push(evt));
    const navRes = await channel.ApplyVerb(
      'navigate_to_anchor',
      {
        artifactId: DIAGRAM_ID,
        pageId: 'page-scoring',
        elementKind: 'node',
        elementId: 'node-jury',
        point: { x: 320.25, y: 144.5 },
        highlightMs: 2500,
      },
      'agent',
    );
    expect(navRes.Success).toBe(true);
    expect(navEvents).toHaveLength(1);
    expect(navEvents[0].PageID).toBe('page-scoring');
    expect(navEvents[0].ElementKind).toBe('node');
    expect(navEvents[0].ElementID).toBe('node-jury');
    expect(navEvents[0].Point).toEqual({ X: 320.25, Y: 144.5 });

    const navAnchor = (navRes.Result as { anchor: Record<string, unknown> }).anchor;
    expect(navAnchor).toEqual({
      domain: 'diagram',
      pageId: 'page-scoring',
      elementKind: 'node',
      elementId: 'node-jury',
      point: { x: 320.25, y: 144.5 },
    });

    // Selection delta propagates typed anchor without raw content payloads
    const activeInstId = channel.Engine.ActiveID!;
    channel.EmitSelectionDelta({
      instanceId: activeInstId,
      artifactId: DIAGRAM_ID,
      artifactTypeName: 'Diagram',
      anchor: {
        domain: 'diagram',
        pageId: 'page-scoring',
        elementKind: 'edge',
        elementId: 'edge-1',
      },
    });
    expect(channel.Engine.Get(activeInstId)?.Selection?.elementId).toBe('edge-1');
    const selEvent = emitted.find((e) => e.Name === 'selection_changed');
    expect(selEvent).toBeDefined();
    expect(JSON.stringify(selEvent?.Payload)).toContain('page-scoring');

    // View mode, show_version, refresh, close
    expect((await channel.ApplyVerb('set_view_mode', { artifactId: DIAGRAM_ID, mode: 'suggest' }, 'agent')).Success).toBe(true);
    expect(channel.Engine.FindByArtifact(DIAGRAM_ID)?.ViewMode).toBe('suggest');

    expect((await channel.ApplyVerb('show_version', { artifactId: DIAGRAM_ID, versionId: DIAGRAM_V2, versionNumber: 2 }, 'agent')).Success).toBe(true);
    expect(channel.Engine.FindByArtifact(DIAGRAM_ID)?.ArtifactVersionID).toBe(DIAGRAM_V2);
    expect(channel.Engine.FindByArtifact(DIAGRAM_ID)?.VersionNumber).toBe(2);

    expect((await channel.ApplyVerb('refresh', { artifactId: DIAGRAM_ID, versionNumber: 2 }, 'agent')).Success).toBe(true);

    // State round-trip serialization & restore drops CanEdit until rehydration
    const savedState = channel.SerializeState();
    expect(savedState).toBeTruthy();
    const restored = new ArtifactWorkspaceChannel();
    expect(restored.RestoreState(savedState!)).toBe(true);
    expect(restored.Engine.Instances).toHaveLength(2);
    expect(restored.Engine.Instances.every((r) => r.CanEdit === false)).toBe(true);

    expect((await channel.ApplyVerb('close', { artifactId: DIAGRAM_ID }, 'agent')).Success).toBe(true);
    expect(channel.Engine.FindByArtifact(DIAGRAM_ID)).toBeUndefined();
    eventSub.unsubscribe();
    channel.Dispose();
    restored.Dispose();
  });

  it('projects agent presence target into two distinct peer viewports independently and preserves open tabs on failed delegation', async () => {
    const now = 1_700_000_000_000;
    const collaborators: CollaboratorPresence[] = [
      {
        ClientID: SERVER_AGENT_PRESENCE_MIN_CLIENT_ID + 1,
        UserID: 'agent-sage',
        Name: 'Sage',
        Color: '#0284c7',
        CanEdit: true,
        IsAgent: true,
        AgentName: 'Sage',
        ActingForUserName: 'Claire Dubois',
        AgentPhase: 'working',
        ActionSummary: 'Routing judging flow',
        AgentLocation: { Domain: 'diagram', PageID: 'page-1', ElementID: 'node-2' },
        DiagramPreview: { PageID: 'page-1', Cursor: { X: 200, Y: 100 }, TimestampMs: now },
      },
    ];

    const targets = ExtractDiagramPresenceTargets(collaborators, { ActivePageID: 'page-1', NowMs: now });
    expect(targets).toHaveLength(1);

    // Peer A: desktop viewport at 1.0x pan (0, 0) -> screen (200, 100), visible
    const peerA = ProjectDiagramPresenceToViewport(
      targets[0],
      { X: 0, Y: 0, Scale: 1 },
      { Width: 1200, Height: 800 },
    );
    expect(peerA.InViewport).toBe(true);
    expect(peerA.ViewportPoint).toEqual({ X: 200, Y: 100 });

    // Peer B: zoomed 2.0x panned (-300, -150) inside 680px drawer -> screen (100, 50), visible at distinct coordinates
    const peerB = ProjectDiagramPresenceToViewport(
      targets[0],
      { X: -300, Y: -150, Scale: 2 },
      { Width: 680, Height: 600 },
    );
    expect(peerB.InViewport).toBe(true);
    expect(peerB.ViewportPoint).toEqual({ X: 100, Y: 50 });

    // Peer C: panned far away -> offscreen (InViewport === false)
    const peerC = ProjectDiagramPresenceToViewport(
      targets[0],
      { X: -1000, Y: -1000, Scale: 1 },
      { Width: 680, Height: 600 },
    );
    expect(peerC.InViewport).toBe(false);

    // Failed delegation (denied/missing artifact) leaves existing open tabs untouched
    const channel = new ArtifactWorkspaceChannel();
    await channel.Open({
      artifactId: DIAGRAM_ID,
      artifactVersionId: DIAGRAM_V1,
      versionNumber: 1,
      name: 'ICF Cup Architecture',
      artifactTypeName: 'Diagram',
      driverClass: 'DiagramArtifactViewerPlugin',
    });

    const failingArtifact: ParsedDelegationArtifact = {
      ArtifactID: '', // invalid / failed delegation payload
      ArtifactVersionID: '',
      Name: '',
      ArtifactTypeName: 'Diagram',
      DriverClass: 'DiagramArtifactViewerPlugin',
    };
    expect(channel.AcceptsDelegationArtifacts([failingArtifact], {})).toBe(true);
    await channel.OnDelegationArtifacts([failingArtifact]);
    // Existing Diagram tab remains intact and active
    expect(channel.Engine.Instances).toHaveLength(1);
    expect(channel.Engine.FindByArtifact(DIAGRAM_ID)?.Name).toBe('ICF Cup Architecture');
    channel.Dispose();
  });
});
