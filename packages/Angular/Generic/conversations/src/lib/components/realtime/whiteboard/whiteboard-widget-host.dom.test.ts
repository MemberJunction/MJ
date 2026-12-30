import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderComponentFixture } from '@memberjunction/ng-test-utils';
import { Metadata, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { MapGuestSnapshotDecisions, type GuestFrozenProvenanceItem, type MJArtifactVersionEntity } from '@memberjunction/core-entities';
import {
  BuildBlockIdentityBinding,
  ComputeFrozenSnapshotHash,
  ProjectDiagramForFreeze,
  type DocumentBlockSpec,
  type FrozenBlockSnapshot,
} from '@memberjunction/artifacts-core';
import { DIAGRAM_SCHEMA_VERSION, type DiagramDocument } from '@memberjunction/diagram-core';
import {
  DocumentCollaborationService,
  type NavigationRequest,
} from '@memberjunction/ng-artifacts';
import { WhiteboardState } from '@memberjunction/ng-whiteboard';
import { WHITEBOARD_RESTRICTED_CARD_LABEL } from '@memberjunction/whiteboard-core';
import { WhiteboardArtifactViewerComponent } from './whiteboard-artifact-viewer.component';
import {
  WhiteboardArtifactSessionService,
  type WhiteboardArtifactLiveLoader,
  type WhiteboardArtifactLiveLoadResult,
} from './native/whiteboard-artifact-session.service';

const HOST_BOARD_ID = '91000000-0000-4000-8000-000000000001';
const DIAGRAM_ID = 'a1000000-0000-4000-8000-000000000055';
const VERSION_ID = 'a2000000-0000-4000-8000-000000000066';
const TEST_FROZEN_SIGNING_SECRET = 'icf-host-dom-test-signing-secret-32-bytes-min!';

function makeDiagramDoc(label: string): DiagramDocument {
  return {
    SchemaVersion: DIAGRAM_SCHEMA_VERSION,
    ID: DIAGRAM_ID,
    Title: 'ICF Board Embedded Map',
    Direction: 'horizontal',
    DefaultRouting: 'orthogonal',
    GridSize: 16,
    Pages: [{ ID: 'page-1', Name: 'Overview', Order: 0 }],
    Layers: [{ ID: 'layer-1', PageID: 'page-1', Name: 'Main', Order: 0, Visible: true, Locked: false }],
    Nodes: [
      {
        ID: 'n-1',
        Kind: 'process',
        Label: label,
        PageID: 'page-1',
        LayerID: 'layer-1',
        Position: { X: 40, Y: 40 },
        Size: { Width: 220, Height: 80 },
        Ports: [],
      },
    ],
    Edges: [],
    Groups: [],
    Annotations: [],
  };
}

describe('PR3-S03: WhiteboardArtifactViewerComponent native widget host integration (DOM)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('remains bare-constructible for ClassFactory and mounts live native Diagram widgets with live updates and navigation intents', async () => {
    // ClassFactory constructs plugin once outside Angular injection context
    expect(() => new WhiteboardArtifactViewerComponent()).not.toThrow();

    const boardState = new WhiteboardState();
    boardState.AddItem({
      Kind: 'artifact',
      ArtifactID: DIAGRAM_ID,
      ArtifactType: 'Diagram',
      Mode: 'Live',
      VersionID: VERSION_ID,
      PageID: 'page-1',
      Title: 'ICF Board Embedded Map',
      X: 60,
      Y: 60,
      W: 480,
      H: 320,
    }, 'user');

    let emitLiveUpdate: ((update: WhiteboardArtifactLiveLoadResult) => void) | null = null;
    const loader: WhiteboardArtifactLiveLoader = {
      Load: async () => ({
        Authorized: true,
        VersionID: VERSION_ID,
        DiagramJson: JSON.stringify(makeDiagramDoc('Initial ICF Intake')),
      }),
      Subscribe: (_req, onUpdate) => {
        emitLiveUpdate = onUpdate;
        return () => {
          emitLiveUpdate = null;
        };
      },
    };

    const sessionService = new WhiteboardArtifactSessionService();
    const user = { ID: '44444444-4444-4444-8444-444444444444', Name: 'ICF Editor' } as UserInfo;
    const version = {
      ID: 'v-board-1',
      ArtifactID: HOST_BOARD_ID,
      Name: 'ICF Review Board',
      Content: boardState.ToJSON(),
    } as unknown as MJArtifactVersionEntity;

    const navEvents: NavigationRequest[] = [];
    const fix = renderComponentFixture(WhiteboardArtifactViewerComponent, {
      inputs: {
        artifactVersion: version,
        readonly: false,
        SessionService: sessionService,
        NativeWidgetLiveLoader: loader,
        CurrentUser: user,
      },
    });
    fix.componentInstance.navigationRequest.subscribe((req: NavigationRequest) => navEvents.push(req));
    fix.detectChanges();
    await new Promise<void>((r) => setTimeout(r, 0));
    fix.detectChanges();

    // Native widget mounts inside the whiteboard artifact card (never an HTML iframe)
    const widgetHost = fix.nativeElement.querySelector('mj-whiteboard-diagram-widget') as HTMLElement | null;
    expect(widgetHost).not.toBeNull();
    expect(widgetHost!.querySelector('iframe')).toBeNull();
    expect(widgetHost!.innerHTML).toContain('Initial ICF Intake');

    // Live update propagates seamlessly through WhiteboardArtifactSessionService
    expect(emitLiveUpdate).not.toBeNull();
    emitLiveUpdate!({
      Authorized: true,
      VersionID: VERSION_ID,
      DiagramJson: JSON.stringify(makeDiagramDoc('Updated ICF Jury Step')),
    });
    fix.detectChanges();
    expect(widgetHost!.innerHTML).toContain('Updated ICF Jury Step');

    // Clicking "Open" emits navigationRequest to host
    const openBtn = widgetHost!.querySelector('.wb-native-widget__btn--open') as HTMLButtonElement;
    openBtn.click();
    expect(navEvents).toHaveLength(1);
    expect(navEvents[0]).toMatchObject({ navItemName: 'Library', ArtifactID: DIAGRAM_ID });

    // Destroying viewer releases all native subscriptions cleanly
    fix.destroy();
    expect(sessionService.ActiveSubscriptionCount).toBe(0);
    sessionService.Dispose();
  });

  it('H1: resolves and renders live native Diagram cards via Metadata.Provider when neither [Provider] nor [NativeWidgetLiveLoader] is bound, while isolating guest snapshot mode', async () => {
    const projected = ProjectDiagramForFreeze(makeDiagramDoc('ICF Live Node'), {
      SourceType: 'Diagram',
      SourceArtifactID: DIAGRAM_ID,
      SourceVersionID: VERSION_ID,
      PageID: 'page-1',
      Title: 'ICF Board Embedded Map',
    });
    const executeGqlSpy = vi.fn(async () => ({
      ExecuteDocumentLiveBlock: {
        Success: true,
        AccessDenied: false,
        ResultJSON: JSON.stringify({
          Success: true,
          ArtifactName: projected.Title,
          ArtifactContent: JSON.stringify(projected),
        }),
      },
    }));
    const stubProvider = {
      CurrentUser: { ID: '44444444-4444-4444-8444-444444444444', Name: 'ICF Viewer' } as UserInfo,
      ExecuteGQL: executeGqlSpy,
    } as unknown as IMetadataProvider;

    const priorProvider = Metadata.Provider;
    Metadata.Provider = stubProvider;
    try {
      const boardState = new WhiteboardState();
      boardState.AddItem({
        Kind: 'artifact',
        ArtifactID: DIAGRAM_ID,
        ArtifactType: 'Diagram',
        Mode: 'Live',
        VersionID: VERSION_ID,
        PageID: 'page-1',
        Title: 'ICF Board Embedded Map',
        X: 60,
        Y: 60,
        W: 480,
        H: 320,
      }, 'user');

      const version = {
        ID: 'v-board-h1',
        ArtifactID: HOST_BOARD_ID,
        Name: 'ICF H1 Board',
        Content: boardState.ToJSON(),
      } as unknown as MJArtifactVersionEntity;

      // NO [Provider] input and NO [NativeWidgetLiveLoader] input bound
      const fix = renderComponentFixture(WhiteboardArtifactViewerComponent, {
        inputs: {
          artifactVersion: version,
          readonly: true,
        },
      });
      fix.detectChanges();
      await new Promise<void>((r) => setTimeout(r, 0));
      fix.detectChanges();

      expect(fix.componentInstance.NativeWidgetProvider).toBe(stubProvider);
      expect(executeGqlSpy).toHaveBeenCalledTimes(1);
      const widgetHost = fix.nativeElement.querySelector('mj-whiteboard-diagram-widget') as HTMLElement | null;
      expect(widgetHost).not.toBeNull();
      expect(widgetHost!.innerHTML).toContain('ICF Live Node');
      fix.destroy();

      // Guest snapshot mode MUST NEVER use Metadata.Provider or call ExecuteGQL
      executeGqlSpy.mockClear();
      const guestFix = renderComponentFixture(WhiteboardArtifactViewerComponent, {
        inputs: {
          artifactVersion: version,
          readonly: true,
          GuestSnapshotMode: true,
        },
      });
      guestFix.detectChanges();
      await new Promise<void>((r) => setTimeout(r, 0));
      guestFix.detectChanges();

      expect(guestFix.componentInstance.NativeWidgetProvider).toBeNull();
      expect(executeGqlSpy).not.toHaveBeenCalled();
      const guestWidget = guestFix.nativeElement.querySelector('mj-whiteboard-diagram-widget') as HTMLElement | null;
      expect(guestWidget?.textContent).toContain(WHITEBOARD_RESTRICTED_CARD_LABEL);
      guestFix.destroy();
    }
    finally {
      Metadata.Provider = priorProvider;
    }
  });

  it('H2: signed-in viewer with NO SigningSecret verifies Frozen cards via DocumentCollaborationService.VerifyFrozenSnapshotOnServer and stays denied when server returns false', async () => {
    const projected = ProjectDiagramForFreeze(makeDiagramDoc('ICF Frozen Node'), {
      SourceType: 'Diagram',
      SourceArtifactID: DIAGRAM_ID,
      SourceVersionID: VERSION_ID,
      PageID: 'page-1',
      Title: 'ICF Frozen Architecture',
    });
    const baseSpec: DocumentBlockSpec = {
      BlockID: 'artifact-1',
      Kind: 'Artifact',
      ArtifactID: DIAGRAM_ID,
      ArtifactType: 'Diagram',
      VersionID: VERSION_ID,
      PageID: 'page-1',
      Mode: 'Frozen',
    };
    const snap: FrozenBlockSnapshot = {
      FrozenAt: '2026-12-29T12:00:00.000Z',
      FrozenByUserID: 'user-owner',
      FrozenByUserName: 'ICF Owner',
      Columns: [],
      Rows: [],
      TotalRowCount: 0,
      ArtifactContentSnapshot: JSON.stringify(projected),
      ArtifactTypeSnapshot: 'Diagram',
      Binding: BuildBlockIdentityBinding(baseSpec, HOST_BOARD_ID),
      SecurityWarningAcknowledged: true,
    };
    snap.SnapshotContentHash = ComputeFrozenSnapshotHash(snap, TEST_FROZEN_SIGNING_SECRET);

    const boardState = new WhiteboardState();
    boardState.AddItem({
      Kind: 'artifact',
      ArtifactID: DIAGRAM_ID,
      ArtifactType: 'Diagram',
      Mode: 'Frozen',
      VersionID: VERSION_ID,
      PageID: 'page-1',
      Title: 'ICF Frozen Architecture',
      BlockRef: {
        BlockID: 'artifact-1',
        ArtifactID: DIAGRAM_ID,
        ArtifactType: 'Diagram',
        Mode: 'Frozen',
        VersionID: VERSION_ID,
        PageID: 'page-1',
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
    }, 'user');

    const version = {
      ID: 'v-board-h2',
      ArtifactID: HOST_BOARD_ID,
      Name: 'ICF Frozen Board',
      Content: boardState.ToJSON(),
    } as unknown as MJArtifactVersionEntity;
    const stubProvider = {
      CurrentUser: { ID: '44444444-4444-4444-8444-444444444444', Name: 'ICF Viewer' } as UserInfo,
    } as unknown as IMetadataProvider;

    const priorProvider = Metadata.Provider;
    Metadata.Provider = stubProvider;
    try {
      // 1. Server verifies snapshot -> renders SVG cleanly with NO SigningSecret
      const verifySpy = vi
        .spyOn(DocumentCollaborationService.prototype, 'VerifyFrozenSnapshotOnServer')
        .mockResolvedValue(true);

      const fixOk = renderComponentFixture(WhiteboardArtifactViewerComponent, {
        inputs: {
          artifactVersion: version,
          readonly: true,
        },
      });
      fixOk.detectChanges();
      await new Promise<void>((r) => setTimeout(r, 0));
      fixOk.detectChanges();

      expect(verifySpy).toHaveBeenCalledTimes(1);
      const okWidget = fixOk.nativeElement.querySelector('mj-whiteboard-diagram-widget') as HTMLElement | null;
      expect(okWidget?.innerHTML).toContain('ICF Frozen Node');
      fixOk.destroy();

      // 2. Server returns false -> card remains strictly denied
      verifySpy.mockReset();
      verifySpy.mockResolvedValue(false);

      const fixDenied = renderComponentFixture(WhiteboardArtifactViewerComponent, {
        inputs: {
          artifactVersion: version,
          readonly: true,
        },
      });
      fixDenied.detectChanges();
      await new Promise<void>((r) => setTimeout(r, 0));
      fixDenied.detectChanges();

      expect(verifySpy).toHaveBeenCalledTimes(1);
      const deniedWidget = fixDenied.nativeElement.querySelector('mj-whiteboard-diagram-widget') as HTMLElement | null;
      expect(deniedWidget?.innerHTML).not.toContain('ICF Frozen Node');
      expect(deniedWidget?.textContent).toContain(WHITEBOARD_RESTRICTED_CARD_LABEL);
      fixDenied.destroy();
    }
    finally {
      Metadata.Provider = priorProvider;
    }
  });

  it('M5: export and print handlers await live authorization recheck and emit masked visuals (never cached live content) when recheck throws', async () => {
    const boardState = new WhiteboardState();
    boardState.AddItem({
      Kind: 'artifact',
      ArtifactID: DIAGRAM_ID,
      ArtifactType: 'Diagram',
      Mode: 'Live',
      VersionID: VERSION_ID,
      PageID: 'page-1',
      Title: 'ICF Live Export Map',
      X: 40,
      Y: 40,
      W: 480,
      H: 320,
    }, 'user');

    let shouldThrow = false;
    const loader: WhiteboardArtifactLiveLoader = {
      Load: async () => {
        if (shouldThrow) {
          throw new Error('Live recheck transport failure');
        }
        return {
          Authorized: true,
          VersionID: VERSION_ID,
          DiagramJson: JSON.stringify(makeDiagramDoc('CACHED_LIVE_SECRET')),
        };
      },
    };

    const sessionService = new WhiteboardArtifactSessionService();
    const user = { ID: '44444444-4444-4444-8444-444444444444', Name: 'ICF Editor' } as UserInfo;
    const version = {
      ID: 'v-board-m5',
      ArtifactID: HOST_BOARD_ID,
      Name: 'ICF Export Board',
      Content: boardState.ToJSON(),
    } as unknown as MJArtifactVersionEntity;

    const fix = renderComponentFixture(WhiteboardArtifactViewerComponent, {
      inputs: {
        artifactVersion: version,
        readonly: true,
        SessionService: sessionService,
        NativeWidgetLiveLoader: loader,
        CurrentUser: user,
      },
    });
    fix.detectChanges();
    await new Promise<void>((r) => setTimeout(r, 0));
    fix.detectChanges();

    // Confirm live content is rendered & cached in the session service
    expect(fix.nativeElement.innerHTML).toContain('CACHED_LIVE_SECRET');

    const capturedBlobs: Blob[] = [];
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn((blob: Blob) => {
      capturedBlobs.push(blob);
      return 'blob:mock-export';
    });
    URL.revokeObjectURL = vi.fn();
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    const readBlobAsText = (blob: Blob): Promise<string> =>
      new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ''));
        reader.onerror = () => reject(reader.error ?? new Error('FileReader failed'));
        reader.readAsText(blob);
      });

    try {
      // Now force live recheck to throw during export/print -> MUST mask, NEVER leak cached live content
      shouldThrow = true;
      await fix.componentInstance.OnDownloadSvg();
      await fix.componentInstance.OnDownloadHtml();
      await fix.componentInstance.OnPrint();

      expect(capturedBlobs).toHaveLength(2);
      for (const blob of capturedBlobs) {
        const content = await readBlobAsText(blob);
        expect(content).toContain(WHITEBOARD_RESTRICTED_CARD_LABEL);
        expect(content).not.toContain('CACHED_LIVE_SECRET');
      }
      expect(clickSpy).toHaveBeenCalledTimes(2);
      const printFrame = document.querySelector('iframe[srcdoc]') as HTMLIFrameElement | null;
      if (printFrame) {
        expect(printFrame.srcdoc).toContain(WHITEBOARD_RESTRICTED_CARD_LABEL);
        expect(printFrame.srcdoc).not.toContain('CACHED_LIVE_SECRET');
      }
    }
    finally {
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
      fix.destroy();
      sessionService.Dispose();
    }
  });

  it('H4: external guest share (GuestSnapshotMode=true, artifactVersion.ArtifactID="") renders and exports pre-verified Frozen cards via MapGuestSnapshotDecisions while denying missing and Verified=false entries', async () => {
    const projected = ProjectDiagramForFreeze(makeDiagramDoc('ICF Guest Frozen Node'), {
      SourceType: 'Diagram',
      SourceArtifactID: DIAGRAM_ID,
      SourceVersionID: VERSION_ID,
      PageID: 'page-1',
      Title: 'ICF Guest Frozen Architecture',
    });
    const baseSpec: DocumentBlockSpec = {
      BlockID: 'artifact-1',
      Kind: 'Artifact',
      ArtifactID: DIAGRAM_ID,
      ArtifactType: 'Diagram',
      VersionID: VERSION_ID,
      PageID: 'page-1',
      Mode: 'Frozen',
    };
    const snap: FrozenBlockSnapshot = {
      FrozenAt: '2026-12-29T12:00:00.000Z',
      FrozenByUserID: 'user-owner',
      FrozenByUserName: 'ICF Owner',
      Columns: [],
      Rows: [],
      TotalRowCount: 0,
      ArtifactContentSnapshot: JSON.stringify(projected),
      ArtifactTypeSnapshot: 'Diagram',
      Binding: BuildBlockIdentityBinding(baseSpec, HOST_BOARD_ID),
      SecurityWarningAcknowledged: true,
    };
    snap.SnapshotContentHash = ComputeFrozenSnapshotHash(snap, TEST_FROZEN_SIGNING_SECRET);

    const boardState = new WhiteboardState();
    boardState.AddItem({
      Kind: 'artifact',
      ArtifactID: DIAGRAM_ID,
      ArtifactType: 'Diagram',
      Mode: 'Frozen',
      VersionID: VERSION_ID,
      PageID: 'page-1',
      Title: 'ICF Guest Frozen Architecture',
      BlockRef: {
        BlockID: 'artifact-1',
        ArtifactID: DIAGRAM_ID,
        ArtifactType: 'Diagram',
        Mode: 'Frozen',
        VersionID: VERSION_ID,
        PageID: 'page-1',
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
    }, 'user');

    // Mirrors PublicArtifactGuestComponent.buildReadOnlyArtifactVersion which hardcodes ArtifactID = ''.
    const guestVersion = {
      ID: 'guest-snapshot-version',
      ArtifactID: '',
      Name: 'ICF Shared Guest Board',
      Content: boardState.ToJSON(),
    } as unknown as MJArtifactVersionEntity;

    const verifyServerSpy = vi
      .spyOn(DocumentCollaborationService.prototype, 'VerifyFrozenSnapshotOnServer')
      .mockResolvedValue(true);

    const capturedBlobs: Blob[] = [];
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn((blob: Blob) => {
      capturedBlobs.push(blob);
      return 'blob:mock-guest-export';
    });
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    const readBlobAsText = (blob: Blob): Promise<string> =>
      new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ''));
        reader.onerror = () => reject(reader.error ?? new Error('FileReader failed'));
        reader.readAsText(blob);
      });

    try {
      // 1. Positive case: server pre-verified provenance mapped by MapGuestSnapshotDecisions renders AND exports
      const verifiedProvenance: GuestFrozenProvenanceItem[] = [
        {
          TargetType: 'DocumentBlock',
          TargetID: 'artifact-1',
          BlockID: 'artifact-1',
          ArtifactID: DIAGRAM_ID,
          SnapshotVerified: true,
          FrozenByUserName: 'ICF Owner',
          FrozenAt: '2026-12-29T12:00:00.000Z',
        },
      ];
      const verifiedMap = MapGuestSnapshotDecisions(verifiedProvenance);
      expect(verifiedMap).not.toBeNull();

      const fixVerified = renderComponentFixture(WhiteboardArtifactViewerComponent, {
        inputs: {
          artifactVersion: guestVersion,
          readonly: true,
          GuestSnapshotMode: true,
          PreVerifiedFrozenSnapshots: verifiedMap,
        },
      });
      fixVerified.detectChanges();
      await new Promise<void>((r) => setTimeout(r, 0));
      fixVerified.detectChanges();

      expect(fixVerified.componentInstance.HostWhiteboardArtifactID).toBe('');
      expect(fixVerified.componentInstance.NativeWidgetProvider).toBeNull();
      const verifiedWidget = fixVerified.nativeElement.querySelector('mj-whiteboard-diagram-widget') as HTMLElement | null;
      expect(verifiedWidget).not.toBeNull();
      expect(verifiedWidget!.querySelector('.wb-native-widget')?.getAttribute('data-status')).toBe('frozen');
      expect(verifiedWidget!.querySelector('.wb-native-widget__svg svg')).not.toBeNull();
      expect(verifiedWidget!.innerHTML).toContain('ICF Guest Frozen Node');

      capturedBlobs.length = 0;
      await fixVerified.componentInstance.OnDownloadSvg();
      await fixVerified.componentInstance.OnDownloadHtml();
      expect(capturedBlobs).toHaveLength(2);
      for (const blob of capturedBlobs) {
        const exported = await readBlobAsText(blob);
        expect(exported).toContain('ICF Guest Frozen Node');
        expect(exported).not.toContain(WHITEBOARD_RESTRICTED_CARD_LABEL);
      }
      fixVerified.destroy();

      // 2. Negative case: missing pre-verified entry in guest mode -> strictly denied in display AND export
      const missingEntryMap = MapGuestSnapshotDecisions([
        {
          TargetType: 'DocumentBlock',
          TargetID: 'unrelated-slot-99',
          BlockID: 'unrelated-slot-99',
          ArtifactID: DIAGRAM_ID,
          SnapshotVerified: true,
          FrozenByUserName: 'ICF Owner',
          FrozenAt: '2026-12-29T12:00:00.000Z',
        },
      ]);
      const fixMissing = renderComponentFixture(WhiteboardArtifactViewerComponent, {
        inputs: {
          artifactVersion: guestVersion,
          readonly: true,
          GuestSnapshotMode: true,
          PreVerifiedFrozenSnapshots: missingEntryMap,
        },
      });
      fixMissing.detectChanges();
      await new Promise<void>((r) => setTimeout(r, 0));
      fixMissing.detectChanges();

      const missingWidget = fixMissing.nativeElement.querySelector('mj-whiteboard-diagram-widget') as HTMLElement | null;
      expect(missingWidget).not.toBeNull();
      expect(missingWidget!.querySelector('.wb-native-widget')?.getAttribute('data-status')).toBe('denied');
      expect(missingWidget!.querySelector('.wb-native-widget__svg')).toBeNull();
      expect(missingWidget!.innerHTML).not.toContain('ICF Guest Frozen Node');

      capturedBlobs.length = 0;
      await fixMissing.componentInstance.OnDownloadSvg();
      await fixMissing.componentInstance.OnDownloadHtml();
      expect(capturedBlobs).toHaveLength(2);
      for (const blob of capturedBlobs) {
        const exported = await readBlobAsText(blob);
        expect(exported).toContain(WHITEBOARD_RESTRICTED_CARD_LABEL);
        expect(exported).not.toContain('ICF Guest Frozen Node');
      }
      fixMissing.destroy();

      // 3. Negative case: Verified=false entry in guest mode -> strictly denied in display AND export
      const deniedMap = MapGuestSnapshotDecisions([
        {
          TargetType: 'DocumentBlock',
          TargetID: 'artifact-1',
          BlockID: 'artifact-1',
          ArtifactID: DIAGRAM_ID,
          SnapshotVerified: false,
          FrozenByUserName: 'ICF Owner',
          FrozenAt: '2026-12-29T12:00:00.000Z',
        },
      ]);
      const fixDenied = renderComponentFixture(WhiteboardArtifactViewerComponent, {
        inputs: {
          artifactVersion: guestVersion,
          readonly: true,
          GuestSnapshotMode: true,
          PreVerifiedFrozenSnapshots: deniedMap,
        },
      });
      fixDenied.detectChanges();
      await new Promise<void>((r) => setTimeout(r, 0));
      fixDenied.detectChanges();

      const deniedWidget = fixDenied.nativeElement.querySelector('mj-whiteboard-diagram-widget') as HTMLElement | null;
      expect(deniedWidget).not.toBeNull();
      expect(deniedWidget!.querySelector('.wb-native-widget')?.getAttribute('data-status')).toBe('denied');
      expect(deniedWidget!.querySelector('.wb-native-widget__svg')).toBeNull();
      expect(deniedWidget!.innerHTML).not.toContain('ICF Guest Frozen Node');

      capturedBlobs.length = 0;
      await fixDenied.componentInstance.OnDownloadSvg();
      await fixDenied.componentInstance.OnDownloadHtml();
      expect(capturedBlobs).toHaveLength(2);
      for (const blob of capturedBlobs) {
        const exported = await readBlobAsText(blob);
        expect(exported).toContain(WHITEBOARD_RESTRICTED_CARD_LABEL);
        expect(exported).not.toContain('ICF Guest Frozen Node');
      }
      fixDenied.destroy();

      // Server verification must NEVER be invoked in guest mode
      expect(verifyServerSpy).not.toHaveBeenCalled();
    }
    finally {
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
    }
  });
});
