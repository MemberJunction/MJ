import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderComponentFixture } from '@memberjunction/ng-test-utils';
import type { UserInfo } from '@memberjunction/core';
import type { MJArtifactVersionEntity } from '@memberjunction/core-entities';
import { DIAGRAM_SCHEMA_VERSION, type DiagramDocument } from '@memberjunction/diagram-core';
import type { NavigationRequest } from '@memberjunction/ng-artifacts';
import { WhiteboardState } from '@memberjunction/ng-whiteboard';
import { WhiteboardArtifactViewerComponent } from './whiteboard-artifact-viewer.component';
import {
  WhiteboardArtifactSessionService,
  type WhiteboardArtifactLiveLoader,
  type WhiteboardArtifactLiveLoadResult,
} from './native/whiteboard-artifact-session.service';

const HOST_BOARD_ID = '91000000-0000-4000-8000-000000000001';
const DIAGRAM_ID = 'a1000000-0000-4000-8000-000000000055';
const VERSION_ID = 'a2000000-0000-4000-8000-000000000066';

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
});
