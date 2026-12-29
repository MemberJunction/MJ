/**
 * @vitest-environment jsdom
 */
import '@angular/compiler';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { Injector, runInInjectionContext, ChangeDetectorRef, ElementRef } from '@angular/core';
import { type IMetadataProvider, UserInfo } from '@memberjunction/core';
import { MJArtifactVersionEntity, SlideDeckEngine } from '@memberjunction/core-entities';

const captureHook: {
  impl: (() => Promise<{ Policy: { Enabled: boolean; Mode: 'None' | 'Rendered' | 'Synthetic'; MaskLiveDataBlocks: boolean }; CapturedThumbnailDataUrl: string | null }>) | null;
} = { impl: null };

vi.mock('../lib/utils/artifact-dom-capture', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/utils/artifact-dom-capture')>();
  return {
    ...actual,
    CaptureThumbnailForDriverIfAllowed: vi.fn(async (...args: Parameters<typeof actual.CaptureThumbnailForDriverIfAllowed>) => {
      if (captureHook.impl) {
        return await captureHook.impl();
      }
      return await actual.CaptureThumbnailForDriverIfAllowed(...args);
    }),
  };
});

import { SlideDeckArtifactViewerComponent } from '../lib/components/plugins/slide-deck-artifact-viewer.component';
import { SlideDeckExportService } from '../lib/services/slide-deck-export.service';
import { DocumentCollaborationService } from '../lib/services/document-collaboration.service';

function makeArtifactVersion(artifactId: string, title: string, versionNumber = 1): MJArtifactVersionEntity {
  const deck = SlideDeckEngine.Instance.CreateDefaultDeck(title, `deck-${artifactId}`);
  const content = SlideDeckEngine.Instance.SerializeDeckSpec(deck);
  const entity = Object.create(MJArtifactVersionEntity.prototype) as MJArtifactVersionEntity;
  Object.defineProperties(entity, {
    ID: { value: `ver-${artifactId}-${versionNumber}`, enumerable: true },
    ArtifactID: { value: artifactId, enumerable: true },
    VersionNumber: { value: versionNumber, enumerable: true },
    Name: { value: title, enumerable: true },
    Content: { value: content, enumerable: true },
    Configuration: { value: null, writable: true, enumerable: true },
  });
  return entity;
}

describe('SlideDeckArtifactViewerComponent — OnSaveVersionCheckpoint async races', () => {
  let collabService: DocumentCollaborationService;
  let exportService: SlideDeckExportService;

  beforeEach(() => {
    captureHook.impl = null;
    collabService = new DocumentCollaborationService();
    exportService = new SlideDeckExportService();
  });

  function createViewer(provider: IMetadataProvider): SlideDeckArtifactViewerComponent {
    const injector = Injector.create({
      providers: [
        { provide: ChangeDetectorRef, useValue: { detectChanges: () => {}, markForCheck: () => {} } },
        { provide: ElementRef, useValue: new ElementRef(document.createElement('div')) },
        { provide: SlideDeckExportService, useValue: exportService },
        { provide: DocumentCollaborationService, useValue: collabService },
      ],
    });
    const comp = runInInjectionContext(injector, () => new SlideDeckArtifactViewerComponent());
    comp.Provider = provider;
    comp.readonly = false;
    return comp;
  }

  function makeEditableProvider(): { provider: IMetadataProvider; commitSpy: ReturnType<typeof vi.spyOn> } {
    const user = new UserInfo(undefined, {
      ID: '10000000-0000-4000-8000-000000000001',
      Name: 'Slide Editor',
      Email: 'editor@example.com',
    });
    const provider = {
      CurrentUser: user,
      Entities: [],
      EntityByName: () => undefined,
      GetEntityObject: vi.fn(),
    } as unknown as IMetadataProvider;
    const commitSpy = vi.spyOn(collabService, 'CommitInlineEditOnServer').mockResolvedValue({
      HandledByServer: true,
      Success: true,
      VersionNumber: 2,
    });
    vi.spyOn(collabService, 'HasCollaborationBackend').mockReturnValue(false);
    vi.spyOn(collabService, 'ResolvePermissionsFromServer').mockImplementation(async (artifactId: string) => ({
      ArtifactID: artifactId,
      CanRead: true,
      CanEdit: true,
      CanDelete: false,
      CanShare: false,
      Source: 'Owner',
      Reason: 'Owner',
    }));
    return { provider, commitSpy };
  }

  it('does not commit Artifact B when switching artifacts while thumbnail capture is in flight', async () => {
    const { provider, commitSpy } = makeEditableProvider();
    const comp = createViewer(provider);
    try {
      comp.artifactVersion = makeArtifactVersion('art-A', 'Deck A');
      comp.ngOnInit();
      await new Promise((r) => setTimeout(r, 20));
      expect(comp.IsEditable).toBe(true);

      // Mutate Deck A so HasUnsavedChanges is true
      comp.Deck = { ...comp.Deck, Title: 'Deck A Edited' };
      expect(comp.HasUnsavedChanges).toBe(true);

      let resolveCapture!: (val: { Policy: { Enabled: boolean; Mode: 'None' | 'Rendered' | 'Synthetic'; MaskLiveDataBlocks: boolean }; CapturedThumbnailDataUrl: string | null }) => void;
      captureHook.impl = () => new Promise((resolve) => { resolveCapture = resolve; });

      const savePromise = comp.OnSaveVersionCheckpoint();
      await Promise.resolve();
      expect(comp.IsSavingVersion).toBe(true);

      // Host switches to Artifact B while Artifact A's thumbnail capture is in flight
      comp.artifactVersion = makeArtifactVersion('art-B', 'Deck B');
      await new Promise((r) => setTimeout(r, 20));
      expect(comp.IsEditable).toBe(true);

      const sessionB = (comp as unknown as { session: { RequestSaveVersion: (thumb?: string | null) => boolean } | null }).session;
      const wsSaveSpyB = sessionB ? vi.spyOn(sessionB, 'RequestSaveVersion') : null;

      resolveCapture({
        Policy: { Enabled: true, Mode: 'Rendered', MaskLiveDataBlocks: false },
        CapturedThumbnailDataUrl: 'data:image/png;base64,ART_A_THUMB',
      });
      await savePromise;

      expect(wsSaveSpyB?.mock.calls.length ?? 0).toBe(0);
      expect(commitSpy).not.toHaveBeenCalled();
      expect(comp.IsSavingVersion).toBe(false);
    } finally {
      comp.ngOnDestroy();
    }
  });

  it('does not persist via provider when component is destroyed or permission is revoked during thumbnail capture', async () => {
    const { provider, commitSpy } = makeEditableProvider();

    // Case 1: ngOnDestroy during thumbnail capture
    const compDestroy = createViewer(provider);
    compDestroy.artifactVersion = makeArtifactVersion('art-destroy', 'Deck Destroy');
    compDestroy.ngOnInit();
    await new Promise((r) => setTimeout(r, 20));
    expect(compDestroy.IsEditable).toBe(true);
    compDestroy.Deck = { ...compDestroy.Deck, Title: 'Deck Destroy Edited' };

    let resolveDestroyCapture!: (val: { Policy: { Enabled: boolean; Mode: 'None' | 'Rendered' | 'Synthetic'; MaskLiveDataBlocks: boolean }; CapturedThumbnailDataUrl: string | null }) => void;
    captureHook.impl = () => new Promise((resolve) => { resolveDestroyCapture = resolve; });

    const destroySavePromise = compDestroy.OnSaveVersionCheckpoint();
    await Promise.resolve();
    expect(compDestroy.IsSavingVersion).toBe(true);
    compDestroy.ngOnDestroy();

    resolveDestroyCapture({
      Policy: { Enabled: false, Mode: 'None', MaskLiveDataBlocks: false },
      CapturedThumbnailDataUrl: null,
    });
    await destroySavePromise;
    expect(commitSpy).not.toHaveBeenCalled();

    // Case 2: permission revoked during thumbnail capture
    const compRevoke = createViewer(provider);
    try {
      compRevoke.artifactVersion = makeArtifactVersion('art-revoke', 'Deck Revoke');
      compRevoke.ngOnInit();
      await new Promise((r) => setTimeout(r, 20));
      expect(compRevoke.IsEditable).toBe(true);
      compRevoke.Deck = { ...compRevoke.Deck, Title: 'Deck Revoke Edited' };

      let resolveRevokeCapture!: (val: { Policy: { Enabled: boolean; Mode: 'None' | 'Rendered' | 'Synthetic'; MaskLiveDataBlocks: boolean }; CapturedThumbnailDataUrl: string | null }) => void;
      captureHook.impl = () => new Promise((resolve) => { resolveRevokeCapture = resolve; });

      const revokeSavePromise = compRevoke.OnSaveVersionCheckpoint();
      await Promise.resolve();
      expect(compRevoke.IsSavingVersion).toBe(true);
      compRevoke.ConnectionStatus = 'revoked';

      resolveRevokeCapture({
        Policy: { Enabled: false, Mode: 'None', MaskLiveDataBlocks: false },
        CapturedThumbnailDataUrl: null,
      });
      await revokeSavePromise;
      expect(commitSpy).not.toHaveBeenCalled();
      expect(compRevoke.IsSavingVersion).toBe(false);
    } finally {
      compRevoke.ngOnDestroy();
    }
  });

  it('resets IsSavingVersion and clears pendingVersionSaveTimer when session status changes to revoked/readonly/error/disconnected', async () => {
    const { provider } = makeEditableProvider();
    const comp = createViewer(provider);
    try {
      comp.artifactVersion = makeArtifactVersion('art-status', 'Deck Status');
      comp.ngOnInit();
      await new Promise((r) => setTimeout(r, 20));
      expect(comp.IsEditable).toBe(true);
      comp.Deck = { ...comp.Deck, Title: 'Deck Status Edited' };

      const internal = comp as unknown as {
        session: {
          RequestSaveVersion: (thumb?: string | null) => boolean;
          SetCanEdit: (canEdit: boolean) => void;
        } | null;
        pendingVersionSaveTimer: ReturnType<typeof setTimeout> | null;
      };
      vi.spyOn(internal.session!, 'RequestSaveVersion').mockReturnValue(true);
      captureHook.impl = async () => ({
        Policy: { Enabled: false, Mode: 'None', MaskLiveDataBlocks: false },
        CapturedThumbnailDataUrl: null,
      });

      await comp.OnSaveVersionCheckpoint();
      expect(comp.IsSavingVersion).toBe(true);
      expect(internal.pendingVersionSaveTimer).not.toBeNull();

      internal.session!.SetCanEdit(false);
      expect(comp.ConnectionStatus).toBe('readonly');
      expect(comp.IsSavingVersion).toBe(false);
      expect(internal.pendingVersionSaveTimer).toBeNull();
    } finally {
      comp.ngOnDestroy();
    }
  });
});
