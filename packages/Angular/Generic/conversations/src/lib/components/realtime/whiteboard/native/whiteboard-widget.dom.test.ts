import { afterEach, describe, expect, it, vi } from 'vitest';
import { Subject } from 'rxjs';
import { renderComponentFixture } from '@memberjunction/ng-test-utils';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
  BuildBlockIdentityBinding,
  ComputeFrozenSnapshotHash,
  ProjectDiagramForFreeze,
  type DocumentBlockSpec,
  type FrozenBlockSnapshot,
} from '@memberjunction/artifacts-core';
import { DIAGRAM_SCHEMA_VERSION, type DiagramDocument } from '@memberjunction/diagram-core';
import type { DocumentCollaborationService } from '@memberjunction/ng-artifacts';
import {
  WHITEBOARD_RESTRICTED_CARD_LABEL,
  WhiteboardWidgetBroker,
  type WhiteboardArtifactItem,
  type WhiteboardNativeWidgetHandler,
  type WhiteboardWidgetBrokerHost,
} from '@memberjunction/whiteboard-core';
import type { WorkflowDraftDocument } from '@memberjunction/workflow-studio-core';
import {
  BuildWhiteboardArtifactSubscriptionKey,
  VerifyWhiteboardSlotFrozenSnapshot,
  WhiteboardArtifactSessionService,
  type WhiteboardArtifactLiveLoader,
  type WhiteboardArtifactLiveLoadResult,
} from './whiteboard-artifact-session.service';
import { WhiteboardDiagramWidgetComponent, type WhiteboardDiagramWidgetIntent } from './whiteboard-diagram-widget.component';

const TEST_SIGNING_SECRET = 'icf-test-whiteboard-signing-secret-32bytes-min!';
const HOST_BOARD_ID = '90000000-0000-4000-8000-000000000001';
const OTHER_BOARD_ID = '90000000-0000-4000-8000-000000000002';
const DIAGRAM_ARTIFACT_ID = 'a1000000-0000-4000-8000-000000000011';
const DIAGRAM_VERSION_ID = 'a2000000-0000-4000-8000-000000000022';
const WORKFLOW_ARTIFACT_ID = 'b1000000-0000-4000-8000-000000000033';
const WORKFLOW_VERSION_ID = 'b2000000-0000-4000-8000-000000000044';

function makeUser(id: string): UserInfo {
  return { ID: id, Name: 'ICF Reviewer', Email: 'reviewer@icf.example' } as UserInfo;
}

function makeDiagramDoc(): DiagramDocument {
  return {
    SchemaVersion: DIAGRAM_SCHEMA_VERSION,
    ID: DIAGRAM_ARTIFACT_ID,
    Title: 'ICF Member Renewal Architecture',
    Direction: 'horizontal',
    DefaultRouting: 'orthogonal',
    GridSize: 16,
    Pages: [
      { ID: 'page-1', Name: 'Overview', Order: 0 },
      { ID: 'page-2', Name: 'Exceptions', Order: 1 },
    ],
    Layers: [
      { ID: 'layer-1', PageID: 'page-1', Name: 'Main', Order: 0, Visible: true, Locked: false },
      { ID: 'layer-2', PageID: 'page-2', Name: 'Main', Order: 0, Visible: true, Locked: false },
    ],
    Nodes: [
      {
        ID: 'n-1',
        Kind: 'process',
        Label: 'Claire Dubois Intake',
        PageID: 'page-1',
        LayerID: 'layer-1',
        Position: { X: 40, Y: 40 },
        Size: { Width: 200, Height: 80 },
        Ports: [],
      },
      {
        ID: 'n-2',
        Kind: 'decision',
        Label: 'Exception Escalation',
        PageID: 'page-2',
        LayerID: 'layer-2',
        Position: { X: 80, Y: 60 },
        Size: { Width: 200, Height: 80 },
        Ports: [],
      },
    ],
    Edges: [],
    Groups: [],
    Annotations: [],
  };
}

function makeWorkflowDraft(): WorkflowDraftDocument {
  return {
    SchemaVersion: 1,
    Revision: 3,
    Base: { AgentID: WORKFLOW_ARTIFACT_ID },
    Agent: {
      Name: 'ICF Cup Judging Review',
      Description: 'Synthetic ICF review',
      Status: 'Active',
      TypeConfiguration: null,
    },
    StepsByID: {
      'step-1': {
        Name: 'Flight Intake',
        StepType: 'Human',
        StartingStep: true,
        PositionX: 80,
        PositionY: 60,
        Width: 220,
        Height: 80,
        PromptText: 'SECRET-PROMPT-MUST-NOT-APPEAR',
      },
      'step-2': {
        Name: 'Jury Recommendation',
        StepType: 'Human',
        StartingStep: false,
        PositionX: 80,
        PositionY: 220,
        Width: 220,
        Height: 80,
      },
    },
    PathsByID: {
      'path-1': {
        OriginStepID: 'step-1',
        DestinationStepID: 'step-2',
        Condition: 'payload.secretInternalFlag === true',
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

function buildSignedDiagramItem(options: {
  ItemID: string;
  HostArtifactID: string;
  Mode: 'Live' | 'Frozen';
  AllowSignedFallback?: boolean;
}): WhiteboardArtifactItem {
  const projected = ProjectDiagramForFreeze(makeDiagramDoc(), {
    SourceType: 'Diagram',
    SourceArtifactID: DIAGRAM_ARTIFACT_ID,
    SourceVersionID: DIAGRAM_VERSION_ID,
    PageID: 'page-1',
    Title: 'ICF Member Renewal Architecture',
  });
  const specBase: DocumentBlockSpec = {
    BlockID: options.ItemID,
    Kind: 'Artifact',
    ArtifactID: DIAGRAM_ARTIFACT_ID,
    ArtifactType: 'Diagram',
    VersionID: DIAGRAM_VERSION_ID,
    PageID: 'page-1',
    Mode: 'Frozen',
  };
  const binding = BuildBlockIdentityBinding(specBase, options.HostArtifactID);
  const snap: FrozenBlockSnapshot = {
    FrozenAt: '2026-12-29T12:00:00.000Z',
    FrozenByUserID: 'user-owner',
    FrozenByUserName: 'ICF Owner',
    Columns: [],
    Rows: [],
    TotalRowCount: 0,
    ArtifactContentSnapshot: JSON.stringify(projected),
    ArtifactTypeSnapshot: 'Diagram',
    Binding: binding,
    SecurityWarningAcknowledged: true,
  };
  snap.SnapshotContentHash = ComputeFrozenSnapshotHash(snap, TEST_SIGNING_SECRET);

  return {
    ID: options.ItemID,
    Kind: 'artifact',
    Author: 'user',
    Z: 1,
    ArtifactID: DIAGRAM_ARTIFACT_ID,
    ArtifactType: 'Diagram',
    Mode: options.Mode,
    VersionID: DIAGRAM_VERSION_ID,
    PageID: 'page-1',
    Title: 'ICF Member Renewal Architecture',
    BlockRef: {
      BlockID: options.ItemID,
      ArtifactID: DIAGRAM_ARTIFACT_ID,
      ArtifactType: 'Diagram',
      Mode: options.Mode,
      VersionID: DIAGRAM_VERSION_ID,
      PageID: 'page-1',
      AllowSignedFallback: options.AllowSignedFallback,
      FrozenSnapshot: {
        ArtifactContentSnapshot: snap.ArtifactContentSnapshot,
        ArtifactTypeSnapshot: snap.ArtifactTypeSnapshot,
        SnapshotContentHash: snap.SnapshotContentHash,
        Binding: snap.Binding,
        FrozenAt: snap.FrozenAt,
        FrozenByUserID: snap.FrozenByUserID,
        FrozenByUserName: snap.FrozenByUserName,
        SecurityWarningAcknowledged: snap.SecurityWarningAcknowledged,
      },
    },
    X: 40,
    Y: 40,
    W: 480,
    H: 320,
  };
}

describe('PR3-S04: WhiteboardArtifactSessionService & WhiteboardDiagramWidgetComponent', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('deduplicates subscriptions by provider, viewer, artifact, version, and page with strict refcount teardown', async () => {
    const service = new WhiteboardArtifactSessionService();
    const providerA = { ProviderName: 'A' } as unknown as IMetadataProvider;
    const providerB = { ProviderName: 'B' } as unknown as IMetadataProvider;
    const user1 = makeUser('11111111-1111-4111-8111-111111111111');
    const user2 = makeUser('22222222-2222-4222-8222-222222222222');

    const unsubSpy = vi.fn();
    const loadSpy = vi.fn(async (): Promise<WhiteboardArtifactLiveLoadResult> => ({
      Authorized: true,
      VersionID: DIAGRAM_VERSION_ID,
      DiagramJson: JSON.stringify(makeDiagramDoc()),
    }));
    const loader: WhiteboardArtifactLiveLoader = {
      Load: loadSpy,
      Subscribe: () => unsubSpy,
    };

    const item = buildSignedDiagramItem({ ItemID: 'artifact-1', HostArtifactID: HOST_BOARD_ID, Mode: 'Live' });
    const h1 = service.AcquireSubscription({ HostArtifactID: HOST_BOARD_ID, Item: item, Provider: providerA, CurrentUser: user1, LiveLoader: loader });
    const h2 = service.AcquireSubscription({ HostArtifactID: HOST_BOARD_ID, Item: item, Provider: providerA, CurrentUser: user1, LiveLoader: loader });

    // Same (provider, viewer, host, artifact, version, page) deduplicates to refcount 2 with 1 Load call
    expect(h1.Key).toBe(h2.Key);
    expect(service.ActiveSubscriptionCount).toBe(1);
    expect(service.GetRefCount(h1.Key)).toBe(2);
    expect(loadSpy).toHaveBeenCalledTimes(1);

    // Different viewer or different provider gets an isolated subscription key
    const hOtherUser = service.AcquireSubscription({ HostArtifactID: HOST_BOARD_ID, Item: item, Provider: providerA, CurrentUser: user2, LiveLoader: loader });
    const hOtherProvider = service.AcquireSubscription({ HostArtifactID: HOST_BOARD_ID, Item: item, Provider: providerB, CurrentUser: user1, LiveLoader: loader });
    expect(new Set([h1.Key, hOtherUser.Key, hOtherProvider.Key]).size).toBe(3);
    expect(service.ActiveSubscriptionCount).toBe(3);

    // Page targeting switches rendered page cleanly ONLY on h1 (h2 stays isolated on page-1)
    await new Promise<void>((r) => setTimeout(r, 0));
    expect(h1.Snapshot.Status).toBe('live');
    expect(h1.Snapshot.PageID).toBe('page-1');
    expect(h2.Snapshot.PageID).toBe('page-1');
    await h1.SetPage('page-2');
    expect(h1.Snapshot.PageID).toBe('page-2');
    expect(h2.Snapshot.PageID).toBe('page-1');
    expect(h1.Snapshot.SvgMarkup).toContain('data-page-id="page-2"');
    expect(h1.Snapshot.SvgMarkup).toContain('Exception');
    expect(h1.Snapshot.SvgMarkup).toContain('Escalation');

    // Releasing first handle keeps entry alive; releasing last handle unsubscribes & deletes entry
    h1.Release();
    expect(service.GetRefCount(h1.Key)).toBe(1);
    expect(unsubSpy).toHaveBeenCalledTimes(0);

    h2.Release();
    expect(service.GetRefCount(h1.Key)).toBe(0);
    expect(unsubSpy).toHaveBeenCalledTimes(1);

    hOtherUser.Release();
    hOtherProvider.Release();
    expect(service.ActiveSubscriptionCount).toBe(0);
    service.Dispose();
  });

  it('clears content on permission loss, honors slot-bound signed fallback only when host-authorized, and rechecks export', async () => {
    const service = new WhiteboardArtifactSessionService();
    const user = makeUser('11111111-1111-4111-8111-111111111111');
    const unsubSpy = vi.fn();

    const loader: WhiteboardArtifactLiveLoader = {
      Load: async () => ({
        Authorized: true,
        VersionID: DIAGRAM_VERSION_ID,
        DiagramJson: JSON.stringify(makeDiagramDoc()),
      }),
      Subscribe: () => unsubSpy,
    };

    const itemWithFallback = buildSignedDiagramItem({
      ItemID: 'artifact-slot-a',
      HostArtifactID: HOST_BOARD_ID,
      Mode: 'Live',
      AllowSignedFallback: true,
    });
    const itemNoFallback = buildSignedDiagramItem({
      ItemID: 'artifact-slot-b',
      HostArtifactID: HOST_BOARD_ID,
      Mode: 'Live',
      AllowSignedFallback: false,
    });

    const handleA = service.AcquireSubscription({
      HostArtifactID: HOST_BOARD_ID,
      Item: itemWithFallback,
      CurrentUser: user,
      SigningSecret: TEST_SIGNING_SECRET,
      LiveLoader: loader,
    });
    const handleB = service.AcquireSubscription({
      HostArtifactID: HOST_BOARD_ID,
      Item: { ...itemNoFallback, ArtifactID: 'c3000000-0000-4000-8000-000000000099' },
      CurrentUser: user,
      SigningSecret: TEST_SIGNING_SECRET,
      LiveLoader: loader,
    });
    await new Promise<void>((r) => setTimeout(r, 0));
    expect(handleA.Snapshot.Status).toBe('live');

    // Revoking source access drops live subscription; itemA falls back to verified slot-bound snapshot, itemB is denied
    service.NotifyPermissionLost(user.ID, DIAGRAM_ARTIFACT_ID, { HostAccessAllowed: true });
    expect(handleA.Snapshot.Status).toBe('fallback');
    expect(handleA.Snapshot.SvgMarkup).toContain('<svg');

    service.NotifyPermissionLost(user.ID, 'c3000000-0000-4000-8000-000000000099', { HostAccessAllowed: true });
    expect(handleB.Snapshot.Status).toBe('denied');
    expect(handleB.Snapshot.SvgMarkup).toBeNull();
    expect(handleB.Snapshot.ControlsEnabled).toBe(false);

    // Export recheck returns verified fallback SVG for slot A, masked for revoked slot B, and masked for ALL if host denied
    const exportAuth = service.BuildAuthorizedExportVisuals([itemWithFallback, { ...itemNoFallback, ArtifactID: 'c3000000-0000-4000-8000-000000000099' }], {
      HostArtifactID: HOST_BOARD_ID,
      CurrentUser: user,
      HostAccessAllowed: true,
      SigningSecret: TEST_SIGNING_SECRET,
    });
    expect(exportAuth['artifact-slot-a'].Masked).toBe(false);
    expect(exportAuth['artifact-slot-a'].SvgMarkup).toContain('<svg');
    expect(exportAuth['artifact-slot-b'].Masked).toBe(true);

    // Host denial ALWAYS suppresses signed fallback (§2.7.3)
    service.NotifyPermissionLost(user.ID, DIAGRAM_ARTIFACT_ID, { HostAccessAllowed: false });
    expect(handleA.Snapshot.Status).toBe('denied');
    expect(handleA.Snapshot.SvgMarkup).toBeNull();
    expect(handleA.Snapshot.ControlsEnabled).toBe(false);

    const exportHostDenied = service.BuildAuthorizedExportVisuals([itemWithFallback], {
      HostArtifactID: HOST_BOARD_ID,
      CurrentUser: user,
      HostAccessAllowed: false,
      SigningSecret: TEST_SIGNING_SECRET,
    });
    expect(exportHostDenied['artifact-slot-a'].Masked).toBe(true);
    expect(exportHostDenied['artifact-slot-a'].StatusLabel).toBe(WHITEBOARD_RESTRICTED_CARD_LABEL);

    // Cross-host or cross-slot replay MUST fail verification
    const wrongHost = VerifyWhiteboardSlotFrozenSnapshot({
      HostArtifactID: OTHER_BOARD_ID,
      Item: itemWithFallback,
      SigningSecret: TEST_SIGNING_SECRET,
    });
    expect(wrongHost.Verified).toBe(false);

    const wrongSlot = VerifyWhiteboardSlotFrozenSnapshot({
      HostArtifactID: HOST_BOARD_ID,
      Item: { ...itemWithFallback, ID: 'artifact-slot-spoofed', BlockRef: { ...itemWithFallback.BlockRef!, BlockID: 'artifact-slot-spoofed' } },
      SigningSecret: TEST_SIGNING_SECRET,
    });
    expect(wrongSlot.Verified).toBe(false);

    expect(BuildWhiteboardArtifactSubscriptionKey({
      HostArtifactID: HOST_BOARD_ID,
      ItemID: 'slot-1',
      ArtifactID: DIAGRAM_ARTIFACT_ID,
      ArtifactType: 'Diagram',
      Mode: 'Frozen',
    })).not.toBe(BuildWhiteboardArtifactSubscriptionKey({
      HostArtifactID: HOST_BOARD_ID,
      ItemID: 'slot-2',
      ArtifactID: DIAGRAM_ARTIFACT_ID,
      ArtifactType: 'Diagram',
      Mode: 'Frozen',
    }));

    service.Dispose();
  });

  it('mounts WhiteboardDiagramWidgetComponent only while visible and renders safe Workflow read-only preview', async () => {
    const service = new WhiteboardArtifactSessionService();
    const user = makeUser('33333333-3333-4333-8333-333333333333');
    const loader: WhiteboardArtifactLiveLoader = {
      Load: async () => ({
        Authorized: true,
        VersionID: WORKFLOW_VERSION_ID,
        WorkflowDraft: makeWorkflowDraft(),
      }),
    };

    const wfItem: WhiteboardArtifactItem = {
      ID: 'artifact-wf-1',
      Kind: 'artifact',
      Author: 'user',
      Z: 1,
      ArtifactID: WORKFLOW_ARTIFACT_ID,
      ArtifactType: 'Workflow',
      Mode: 'Live',
      Title: 'ICF Cup Judging Review',
      X: 40,
      Y: 40,
      W: 480,
      H: 320,
    };

    const intents: WhiteboardDiagramWidgetIntent[] = [];
    const fix = renderComponentFixture(WhiteboardDiagramWidgetComponent, {
      inputs: {
        Item: wfItem,
        HostArtifactID: HOST_BOARD_ID,
        Visible: false,
        CurrentUser: user,
        SessionService: service,
        LiveLoader: loader,
      },
    });
    fix.componentInstance.Intent.subscribe((evt: WhiteboardDiagramWidgetIntent) => intents.push(evt));
    fix.detectChanges();

    // Offscreen card acquires zero subscriptions
    expect(service.ActiveSubscriptionCount).toBe(0);

    // Becoming visible acquires 1 subscription and renders safe Workflow preview (zero prompt/condition leakage)
    fix.componentInstance.Visible = true;
    fix.detectChanges();
    await new Promise<void>((r) => setTimeout(r, 0));
    fix.detectChanges();

    expect(service.ActiveSubscriptionCount).toBe(1);
    const html = fix.nativeElement.innerHTML;
    expect(html).toContain('Open in Studio');
    expect(html).toContain('Flight Intake');
    expect(html).not.toContain('SECRET-PROMPT-MUST-NOT-APPEAR');
    expect(html).not.toContain('secretInternalFlag');

    const openBtn = fix.nativeElement.querySelector('.wb-native-widget__btn--open') as HTMLButtonElement;
    openBtn.click();
    expect(intents).toHaveLength(1);
    expect(intents[0]).toMatchObject({ ArtifactID: WORKFLOW_ARTIFACT_ID, ArtifactType: 'Workflow', Action: 'open' });

    // Hiding releases subscription cleanly
    fix.componentInstance.Visible = false;
    fix.detectChanges();
    expect(service.ActiveSubscriptionCount).toBe(0);
    service.Dispose();
  });

  it('isolates slot-bound signed fallback between two cards sharing the SAME live artifact subscription', async () => {
    const service = new WhiteboardArtifactSessionService();
    const user = makeUser('55555555-5555-4555-8555-555555555555');
    const loader: WhiteboardArtifactLiveLoader = {
      Load: async () => ({
        Authorized: true,
        VersionID: DIAGRAM_VERSION_ID,
        DiagramJson: JSON.stringify(makeDiagramDoc()),
      }),
    };

    const slotWithFallback = buildSignedDiagramItem({
      ItemID: 'slot-signed-ok',
      HostArtifactID: HOST_BOARD_ID,
      Mode: 'Live',
      AllowSignedFallback: true,
    });
    const slotWithoutFallback = buildSignedDiagramItem({
      ItemID: 'slot-no-fallback',
      HostArtifactID: HOST_BOARD_ID,
      Mode: 'Live',
      AllowSignedFallback: false,
    });

    const handleSigned = service.AcquireSubscription({
      HostArtifactID: HOST_BOARD_ID,
      Item: slotWithFallback,
      CurrentUser: user,
      SigningSecret: TEST_SIGNING_SECRET,
      LiveLoader: loader,
    });
    const handleDenied = service.AcquireSubscription({
      HostArtifactID: HOST_BOARD_ID,
      Item: slotWithoutFallback,
      CurrentUser: user,
      SigningSecret: TEST_SIGNING_SECRET,
      LiveLoader: loader,
    });

    // Both live handles share the same deduplicated live entry (refcount 2)
    expect(handleSigned.Key).toBe(handleDenied.Key);
    expect(service.GetRefCount(handleSigned.Key)).toBe(2);
    await new Promise<void>((r) => setTimeout(r, 0));
    expect(handleSigned.Snapshot.Status).toBe('live');
    expect(handleDenied.Snapshot.Status).toBe('live');

    // On permission loss, slot-signed-ok gets ITS OWN verified fallback while slot-no-fallback is strictly denied
    service.NotifyPermissionLost(user.ID, DIAGRAM_ARTIFACT_ID, { HostAccessAllowed: true });
    expect(handleSigned.Snapshot.Status).toBe('fallback');
    expect(handleSigned.Snapshot.SvgMarkup).toContain('<svg');
    expect(handleDenied.Snapshot.Status).toBe('denied');
    expect(handleDenied.Snapshot.SvgMarkup).toBeNull();
    expect(handleDenied.Snapshot.ControlsEnabled).toBe(false);

    handleSigned.Release();
    handleDenied.Release();
    expect(service.ActiveSubscriptionCount).toBe(0);
    service.Dispose();
  });

  it('composes ExecuteDocumentLiveBlock GraphQL provider and DocumentCollaborationService for live updates and revocation', async () => {
    const projectedV1 = ProjectDiagramForFreeze(makeDiagramDoc(), {
      SourceType: 'Diagram',
      SourceArtifactID: DIAGRAM_ARTIFACT_ID,
      SourceVersionID: DIAGRAM_VERSION_ID,
      PageID: 'page-1',
      Title: 'ICF Live GraphQL Map',
    });
    let currentScene = projectedV1;
    const executeGqlSpy = vi.fn(async () => ({
      ExecuteDocumentLiveBlock: {
        Success: true,
        AccessDenied: false,
        ResultJSON: JSON.stringify({
          Success: true,
          ArtifactName: currentScene.Title,
          ArtifactContent: JSON.stringify(currentScene),
        }),
      },
    }));
    const gqlProvider = { ExecuteGQL: executeGqlSpy } as unknown as IMetadataProvider;

    const status$ = new Subject<'connected' | 'revoked'>();
    const remoteContent$ = new Subject<string>();
    const versionSaved$ = new Subject<{ versionId: string; versionNumber: number }>();
    const destroySpy = vi.fn();
    const collabService = {
      HasCollaborationBackend: () => true,
      CreateSession: vi.fn(() => ({
        StatusChanged$: status$.asObservable(),
        RemoteContent$: remoteContent$.asObservable(),
        VersionSaved$: versionSaved$.asObservable(),
        Connect: vi.fn(async () => {}),
        Destroy: destroySpy,
      })),
    } as unknown as DocumentCollaborationService;

    const service = new WhiteboardArtifactSessionService(collabService);
    const user = makeUser('66666666-6666-4666-8666-666666666666');
    const liveItem: WhiteboardArtifactItem = {
      ID: 'slot-gql-live',
      Kind: 'artifact',
      Author: 'user',
      Z: 1,
      ArtifactID: DIAGRAM_ARTIFACT_ID,
      ArtifactType: 'Diagram',
      Mode: 'Live',
      VersionID: null,
      PageID: 'page-1',
      Title: 'ICF Live GraphQL Map',
      X: 20,
      Y: 20,
      W: 480,
      H: 320,
    };

    const handle = service.AcquireSubscription({
      HostArtifactID: HOST_BOARD_ID,
      Item: liveItem,
      Provider: gqlProvider,
      CurrentUser: user,
    });
    await new Promise<void>((r) => setTimeout(r, 0));

    expect(executeGqlSpy).toHaveBeenCalledTimes(1);
    expect(handle.Snapshot.Status).toBe('live');
    expect(handle.Snapshot.Title).toBe('ICF Live GraphQL Map');

    // Async export recheck confirms authorized live SVG
    const exportMap = await service.BuildAuthorizedExportVisualsAsync([liveItem], {
      HostArtifactID: HOST_BOARD_ID,
      Provider: gqlProvider,
      CurrentUser: user,
    });
    expect(exportMap[liveItem.ID].Masked).toBe(false);
    expect(exportMap[liveItem.ID].SvgMarkup).toContain('<svg');

    // Remote collaboration update refreshes projected scene cleanly
    currentScene = { ...projectedV1, Title: 'ICF Updated Via Collab' };
    remoteContent$.next('remote-delta');
    await new Promise<void>((r) => setTimeout(r, 0));
    expect(handle.Snapshot.Title).toBe('ICF Updated Via Collab');

    // Collaboration 'revoked' status tears down session and clears live SVG/controls immediately
    status$.next('revoked');
    expect(handle.Snapshot.Status).toBe('denied');
    expect(handle.Snapshot.SvgMarkup).toBeNull();
    expect(handle.Snapshot.ControlsEnabled).toBe(false);
    expect(destroySpy).toHaveBeenCalledTimes(1);

    handle.Release();
    service.Dispose();
  });

  it('pushes live broker actions on load, persists viewport state, and clears actions on permission revocation', async () => {
    const states = new Map<string, string>();
    const brokerHost: WhiteboardWidgetBrokerHost = {
      RequestMount: () => {},
      ReleaseMount: () => {},
      GetRestoreState: (id) => states.get(id) ?? null,
      StateChanged: (id, json) => {
        states.set(id, json);
      },
    };
    const broker = new WhiteboardWidgetBroker(brokerHost);
    const service = new WhiteboardArtifactSessionService();
    const user = makeUser('77777777-7777-4777-8777-777777777777');
    const loader: WhiteboardArtifactLiveLoader = {
      Load: async () => ({
        Authorized: true,
        VersionID: DIAGRAM_VERSION_ID,
        DiagramJson: JSON.stringify(makeDiagramDoc()),
      }),
    };
    const item = buildSignedDiagramItem({
      ItemID: 'artifact-broker-sync',
      HostArtifactID: HOST_BOARD_ID,
      Mode: 'Live',
      AllowSignedFallback: false,
    });

    const fix = renderComponentFixture(WhiteboardDiagramWidgetComponent, {
      inputs: {
        Item: item,
        HostArtifactID: HOST_BOARD_ID,
        Visible: true,
        CurrentUser: user,
        SessionService: service,
        LiveLoader: loader,
        RegisterNativeHandler: (handler: WhiteboardNativeWidgetHandler) => {
          const target = broker.MountNativeHandler(handler);
          return () => {
            if (target && broker.GetNativeTarget(item.ID) === target) {
              broker.UnmountNativeWidget(item.ID);
            }
          };
        },
      },
    });
    fix.detectChanges();
    await new Promise<void>((r) => setTimeout(r, 0));
    fix.detectChanges();

    // After load completes, broker advertises live Diagram actions dynamically
    expect(broker.GetActions(item.ID).map((a) => a.Name)).toContain('goToPage');
    expect(broker.GetActions(item.ID).map((a) => a.Name)).toContain('fit');

    // Selecting page-2 persists sanitized local viewport/page state to the broker
    fix.componentInstance.OnSelectPage('page-2');
    await new Promise<void>((r) => setTimeout(r, 0));
    expect(states.get(item.ID)).toContain('"PageID":"page-2"');

    // Revoking permission clears broker actions back to []
    service.NotifyPermissionLost(user.ID, DIAGRAM_ARTIFACT_ID, { HostAccessAllowed: true });
    fix.detectChanges();
    expect(broker.GetActions(item.ID)).toEqual([]);

    fix.destroy();
    broker.Dispose();
    service.Dispose();
  });

  it('H2: verifies Frozen cards via VerifyFrozenSnapshotOnServer with NO SigningSecret, stays loading until resolved, ignores stale results, and reuses verified visuals in exports', async () => {
    const provider = { ProviderName: 'BrowserGqlProvider' } as unknown as IMetadataProvider;
    const user = makeUser('88888888-8888-4888-8888-888888888888');
    const frozenItem = buildSignedDiagramItem({
      ItemID: 'slot-server-verified',
      HostArtifactID: HOST_BOARD_ID,
      Mode: 'Frozen',
    });

    // Deferred server response so we can assert 'loading' before resolve and stale-result suppression
    let resolveVerify!: (v: boolean) => void;
    const verifySpy = vi.fn(
      () => new Promise<boolean>((resolve) => {
        resolveVerify = resolve;
      }),
    );
    const collabService = {
      VerifyFrozenSnapshotOnServer: verifySpy,
    } as unknown as DocumentCollaborationService;

    const service = new WhiteboardArtifactSessionService(collabService);

    // 1. Acquire WITHOUT SigningSecret and WITHOUT PreVerifiedFrozenSnapshots
    const handle = service.AcquireSubscription({
      HostArtifactID: HOST_BOARD_ID,
      Item: frozenItem,
      Provider: provider,
      CurrentUser: user,
    });
    expect(handle.Snapshot.Status).toBe('loading');
    expect(handle.Snapshot.SvgMarkup).toBeNull();
    expect(verifySpy).toHaveBeenCalledTimes(1);

    // Resolve true -> validates projected scene & renders SVG
    resolveVerify(true);
    await new Promise<void>((r) => setTimeout(r, 0));
    expect(handle.Snapshot.Status).toBe('frozen');
    expect(handle.Snapshot.ControlsEnabled).toBe(true);
    expect(handle.Snapshot.SvgMarkup).toContain('<svg');
    expect(handle.Snapshot.SvgMarkup).toContain('Claire Dubois Intake');

    // Export reuses the server-verified visual WITHOUT issuing a second server verification call
    const syncExport = service.BuildAuthorizedExportVisuals([frozenItem], {
      HostArtifactID: HOST_BOARD_ID,
      Provider: provider,
      CurrentUser: user,
    });
    expect(syncExport[frozenItem.ID].Masked).toBe(false);
    expect(syncExport[frozenItem.ID].SvgMarkup).toContain('Claire Dubois Intake');

    const asyncExport = await service.BuildAuthorizedExportVisualsAsync([frozenItem], {
      HostArtifactID: HOST_BOARD_ID,
      Provider: provider,
      CurrentUser: user,
      CollaborationService: collabService,
    });
    expect(asyncExport[frozenItem.ID].Masked).toBe(false);
    expect(asyncExport[frozenItem.ID].SvgMarkup).toContain('Claire Dubois Intake');
    expect(verifySpy).toHaveBeenCalledTimes(1);
    handle.Release();

    // 2. When server returns false -> card stays strictly denied
    const denySpy = vi.fn(async () => false);
    const denyCollab = { VerifyFrozenSnapshotOnServer: denySpy } as unknown as DocumentCollaborationService;
    const denyService = new WhiteboardArtifactSessionService(denyCollab);
    const deniedHandle = denyService.AcquireSubscription({
      HostArtifactID: HOST_BOARD_ID,
      Item: frozenItem,
      Provider: provider,
      CurrentUser: user,
    });
    expect(deniedHandle.Snapshot.Status).toBe('loading');
    await new Promise<void>((r) => setTimeout(r, 0));
    expect(deniedHandle.Snapshot.Status).toBe('denied');
    expect(deniedHandle.Snapshot.SvgMarkup).toBeNull();
    expect(deniedHandle.Snapshot.ControlsEnabled).toBe(false);
    deniedHandle.Release();
    denyService.Dispose();

    // 3. Stale async verification resolving AFTER host revocation is strictly ignored
    let resolveStale!: (v: boolean) => void;
    const staleCollab = {
      VerifyFrozenSnapshotOnServer: vi.fn(
        () => new Promise<boolean>((resolve) => {
          resolveStale = resolve;
        }),
      ),
    } as unknown as DocumentCollaborationService;
    const staleService = new WhiteboardArtifactSessionService(staleCollab);
    const staleHandle = staleService.AcquireSubscription({
      HostArtifactID: HOST_BOARD_ID,
      Item: frozenItem,
      Provider: provider,
      CurrentUser: user,
    });
    expect(staleHandle.Snapshot.Status).toBe('loading');
    staleService.NotifyPermissionLost(user.ID, DIAGRAM_ARTIFACT_ID, { HostAccessAllowed: false });
    expect(staleHandle.Snapshot.Status).toBe('denied');
    resolveStale(true);
    await new Promise<void>((r) => setTimeout(r, 0));
    expect(staleHandle.Snapshot.Status).toBe('denied');
    expect(staleHandle.Snapshot.SvgMarkup).toBeNull();
    staleHandle.Release();
    staleService.Dispose();

    service.Dispose();
  });

  it('M5: BuildAuthorizedExportVisualsAsync returns masked visuals when LiveLoader throws instead of returning cached live content', async () => {
    const service = new WhiteboardArtifactSessionService();
    const user = makeUser('99999999-9999-4999-8999-999999999999');
    let failLoad = false;
    const loader: WhiteboardArtifactLiveLoader = {
      Load: async () => {
        if (failLoad) {
          throw new Error('Network error during export recheck');
        }
        return {
          Authorized: true,
          VersionID: DIAGRAM_VERSION_ID,
          DiagramJson: JSON.stringify(makeDiagramDoc()),
        };
      },
    };
    const liveItem = buildSignedDiagramItem({
      ItemID: 'slot-m5-throw',
      HostArtifactID: HOST_BOARD_ID,
      Mode: 'Live',
      AllowSignedFallback: false,
    });

    const handle = service.AcquireSubscription({
      HostArtifactID: HOST_BOARD_ID,
      Item: liveItem,
      CurrentUser: user,
      LiveLoader: loader,
    });
    await new Promise<void>((r) => setTimeout(r, 0));
    expect(handle.Snapshot.Status).toBe('live');
    expect(handle.Snapshot.SvgMarkup).toContain('Claire Dubois Intake');

    failLoad = true;
    const visuals = await service.BuildAuthorizedExportVisualsAsync([liveItem], {
      HostArtifactID: HOST_BOARD_ID,
      CurrentUser: user,
      LiveLoader: loader,
    });
    expect(visuals[liveItem.ID].Masked).toBe(true);
    expect(visuals[liveItem.ID].SvgMarkup).toBeUndefined();
    expect(visuals[liveItem.ID].StatusLabel).toBe(WHITEBOARD_RESTRICTED_CARD_LABEL);

    handle.Release();
    service.Dispose();
  });

  it('M6: WhiteboardDiagramWidgetComponent detects BlockRef changes via saved identity key and rebinds subscription', async () => {
    const service = new WhiteboardArtifactSessionService();
    const acquireSpy = vi.spyOn(service, 'AcquireSubscription');
    const user = makeUser('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');

    const frozenV1 = buildSignedDiagramItem({
      ItemID: 'slot-m6-rebind',
      HostArtifactID: HOST_BOARD_ID,
      Mode: 'Frozen',
    });

    const fix = renderComponentFixture(WhiteboardDiagramWidgetComponent, {
      inputs: {
        Item: frozenV1,
        HostArtifactID: HOST_BOARD_ID,
        Visible: true,
        CurrentUser: user,
        SigningSecret: TEST_SIGNING_SECRET,
        SessionService: service,
      },
    });
    fix.detectChanges();
    expect(acquireSpy).toHaveBeenCalledTimes(1);
    expect(fix.nativeElement.innerHTML).toContain('Claire Dubois Intake');

    // Reassign a new Item with ONLY BlockRef.FrozenSnapshot tampered -> saved identity key detects change and rebinds
    const tamperedV2: WhiteboardArtifactItem = {
      ...frozenV1,
      BlockRef: {
        ...frozenV1.BlockRef!,
        FrozenSnapshot: {
          ...frozenV1.BlockRef!.FrozenSnapshot!,
          SnapshotContentHash: 'hmac-sha256:0000000000000000',
        },
      },
    };
    fix.componentInstance.Item = tamperedV2;
    fix.detectChanges();

    expect(acquireSpy).toHaveBeenCalledTimes(2);
    expect(fix.componentInstance.ViewState?.Status).toBe('denied');
    expect(fix.componentInstance.ViewState?.SvgMarkup).toBeNull();
    expect(fix.nativeElement.innerHTML).not.toContain('Claire Dubois Intake');
    expect(fix.nativeElement.querySelector('.wb-native-widget')?.getAttribute('data-status')).toBe('denied');
    expect(fix.nativeElement.textContent).toMatch(/HMAC verification failed|Restricted card/i);

    fix.destroy();
    service.Dispose();
  });

  it('H4: allows empty HostArtifactID only for PreVerified=true after ValidateProjectedFrozenDiagramScene passes, while keeping non-empty HostArtifactID mandatory for local HMAC and VerifyFrozenSnapshotOnServer', async () => {
    const provider = { ProviderName: 'BrowserGqlProvider' } as unknown as IMetadataProvider;
    const user = makeUser('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');
    const frozenItem = buildSignedDiagramItem({
      ItemID: 'slot-h4-guest',
      HostArtifactID: HOST_BOARD_ID,
      Mode: 'Frozen',
    });

    // 1. PreVerified=true + empty HostArtifactID succeeds ONLY when pinned ArtifactID/VersionID/PageID match scene
    const verifiedMap = { 'slot-h4-guest': { Verified: true } };
    const okPreVerified = VerifyWhiteboardSlotFrozenSnapshot({
      HostArtifactID: '',
      Item: frozenItem,
      PreVerifiedFrozenSnapshots: verifiedMap,
    });
    expect(okPreVerified.Verified).toBe(true);
    expect(okPreVerified.SvgMarkup).toContain('Claire Dubois Intake');

    // Tampered pinned PageID fails ValidateProjectedFrozenDiagramScene even with PreVerified=true
    const badPage = VerifyWhiteboardSlotFrozenSnapshot({
      HostArtifactID: '',
      Item: {
        ...frozenItem,
        PageID: 'page-2',
        BlockRef: { ...frozenItem.BlockRef!, PageID: 'page-2' },
      },
      PreVerifiedFrozenSnapshots: verifiedMap,
    });
    expect(badPage.Verified).toBe(false);

    // Tampered pinned VersionID fails ValidateProjectedFrozenDiagramScene even with PreVerified=true
    const badVersion = VerifyWhiteboardSlotFrozenSnapshot({
      HostArtifactID: '',
      Item: {
        ...frozenItem,
        VersionID: 'f9000000-0000-4000-8000-000000000099',
        BlockRef: { ...frozenItem.BlockRef!, VersionID: 'f9000000-0000-4000-8000-000000000099' },
      },
      PreVerifiedFrozenSnapshots: verifiedMap,
    });
    expect(badVersion.Verified).toBe(false);

    // 2. Local HMAC path STILL requires non-empty HostArtifactID even with valid SigningSecret
    const localHmacNoHost = VerifyWhiteboardSlotFrozenSnapshot({
      HostArtifactID: '',
      Item: frozenItem,
      SigningSecret: TEST_SIGNING_SECRET,
    });
    expect(localHmacNoHost.Verified).toBe(false);

    // 3. VerifyFrozenSnapshotOnServer path STILL requires non-empty HostArtifactID (display + export)
    const verifyServerSpy = vi.fn(async () => true);
    const collab = { VerifyFrozenSnapshotOnServer: verifyServerSpy } as unknown as DocumentCollaborationService;
    const service = new WhiteboardArtifactSessionService(collab);
    const handle = service.AcquireSubscription({
      HostArtifactID: '',
      Item: frozenItem,
      Provider: provider,
      CurrentUser: user,
    });
    await new Promise<void>((r) => setTimeout(r, 0));
    expect(handle.Snapshot.Status).toBe('denied');
    expect(handle.Snapshot.SvgMarkup).toBeNull();
    expect(verifyServerSpy).not.toHaveBeenCalled();

    const syncExportNoHost = service.BuildAuthorizedExportVisuals([frozenItem], {
      HostArtifactID: '',
      Provider: provider,
      CurrentUser: user,
      SigningSecret: TEST_SIGNING_SECRET,
    });
    expect(syncExportNoHost[frozenItem.ID].Masked).toBe(true);

    const asyncExportNoHost = await service.BuildAuthorizedExportVisualsAsync([frozenItem], {
      HostArtifactID: '',
      Provider: provider,
      CurrentUser: user,
      CollaborationService: collab,
    });
    expect(asyncExportNoHost[frozenItem.ID].Masked).toBe(true);
    expect(verifyServerSpy).not.toHaveBeenCalled();

    // Sync and async export succeed with PreVerified=true and empty HostArtifactID
    const syncExportPreVerified = service.BuildAuthorizedExportVisuals([frozenItem], {
      HostArtifactID: '',
      PreVerifiedFrozenSnapshots: verifiedMap,
    });
    expect(syncExportPreVerified[frozenItem.ID].Masked).toBe(false);
    expect(syncExportPreVerified[frozenItem.ID].SvgMarkup).toContain('Claire Dubois Intake');

    const asyncExportPreVerified = await service.BuildAuthorizedExportVisualsAsync([frozenItem], {
      HostArtifactID: '',
      PreVerifiedFrozenSnapshots: verifiedMap,
    });
    expect(asyncExportPreVerified[frozenItem.ID].Masked).toBe(false);
    expect(asyncExportPreVerified[frozenItem.ID].SvgMarkup).toContain('Claire Dubois Intake');

    handle.Release();
    service.Dispose();
  });
});
