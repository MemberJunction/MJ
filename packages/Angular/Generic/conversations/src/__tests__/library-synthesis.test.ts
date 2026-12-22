import '@angular/compiler';
import { EventEmitter } from '@angular/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IMetadataProvider, IRemoteOperationProvider, RemoteOpInvokeOptions, RemoteOpProgress, UserInfo } from '@memberjunction/core';
import { MJArtifactEntity, MJArtifactTypeEntity, ARTIFACT_SYNTHESIZE_FROM_SOURCES_KEY, UserInfoEngine } from '@memberjunction/core-entities';
import {
  LibraryCreationService,
  SynthesizeArtifactFromSourcesResult,
} from '../lib/services/library-creation.service';
import { LibraryCreateDialogComponent } from '../lib/components/library/library-create-dialog.component';
import { LibraryWorkspaceComponent } from '../lib/components/library/library-workspace.component';
import { LibraryItemSummary } from '../lib/components/library/library.models';

const TEST_USER = {
  ID: '11111111-1111-4111-8111-111111111111',
  Name: 'Amith Nagarajan',
  Email: 'amith@example.com',
} as UserInfo;

function makeItem(id: string, name: string, typeName: string, collectionIds: string[] = []): LibraryItemSummary {
  return {
    Id: id,
    Name: name,
    Description: `${name} summary`,
    TypeName: typeName,
    TypeId: 'type-1',
    DriverClass: 'MarkdownArtifactViewerPlugin',
    Category: typeName.includes('Spreadsheet') ? 'spreadsheets' : 'documents',
    CategoryBadge: typeName.includes('Spreadsheet') ? 'Sheet' : 'Doc',
    Icon: 'fa-solid fa-file-lines',
    LatestVersionNumber: 1,
    LatestVersionId: `ver-${id}`,
    VersionCount: 1,
    ContentMode: 'Text',
    MimeType: null,
    FileName: null,
    ContentSnippet: '',
    UpdatedAt: new Date(),
    OwnerUserId: TEST_USER.ID,
    OwnerName: TEST_USER.Name,
    CollectionIds: collectionIds,
    CollectionNames: [],
    CanEdit: true,
    CanDelete: false,
    CanShare: false,
    IsOwnedByCurrentUser: true,
    IsSharedWithMe: false,
    IsStarred: false,
    ArtifactEntity: { ID: id, Name: name } as MJArtifactEntity,
  };
}

describe('Library Multi-Artifact Synthesis UI & Service', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('LibraryCreationService.SynthesizeArtifactFromSources routes via SynthesizeArtifactFromSourcesOperation, streams progress, and handles errors', async () => {
    const service = Object.create(LibraryCreationService.prototype) as LibraryCreationService;
    const routeOperation = vi.fn(
      async (
        _operationKey: string,
        _input: Record<string, string | number | boolean | object | null | undefined>,
        options?: RemoteOpInvokeOptions,
      ) => {
        options?.onProgress?.({
          OperationKey: ARTIFACT_SYNTHESIZE_FROM_SOURCES_KEY,
          Status: 'Synthesizing',
          Processed: 2,
          Total: 4,
          Message: 'Synthesizing presentation from 3 source(s)...',
        });
        return {
          Success: true,
          ResultCode: 'SUCCESS',
          Output: {
            ArtifactID: 'new-synth-art-1',
            VersionID: 'new-synth-ver-1',
            VersionNumber: 1,
            Title: 'Executive Synthesis',
            ArtifactTypeName: 'Presentation',
            LinkedChartCount: 2,
            SourceCount: 3,
            Warnings: [],
            UsedFallback: false,
            AgentRunID: null,
            AgentName: null,
          },
        };
      },
    );

    const providerStub = {
      RouteOperation: routeOperation,
    } as Partial<IMetadataProvider & IRemoteOperationProvider> as IMetadataProvider & IRemoteOperationProvider;
    const receivedProgress: RemoteOpProgress[] = [];

    const result = await service.SynthesizeArtifactFromSources({
      TargetKind: 'presentation',
      Goal: 'Synthesize board KPIs',
      SourceArtifactIds: ['a1', 'a2', 'a3'],
      CollectionID: 'col-1',
      Title: 'Executive Synthesis',
      LinkChartsAndRanges: true,
      CurrentUser: TEST_USER,
      Provider: providerStub,
      OnProgress: (p) => receivedProgress.push(p),
    });

    expect(routeOperation).toHaveBeenCalledTimes(1);
    const [opKey, opInput, invokeOpts] = routeOperation.mock.calls[0];
    expect(opKey).toBe(ARTIFACT_SYNTHESIZE_FROM_SOURCES_KEY);
    expect(opInput).toEqual({
      TargetKind: 'presentation',
      Goal: 'Synthesize board KPIs',
      SourceArtifactIds: ['a1', 'a2', 'a3'],
      CollectionId: 'col-1',
      Title: 'Executive Synthesis',
      AgentHandle: null,
      LinkChartsAndRanges: true,
    });
    expect(invokeOpts).toEqual(
      expect.objectContaining({
        mode: 'attached',
        provider: providerStub,
      }),
    );
    expect(receivedProgress).toHaveLength(1);
    expect(receivedProgress[0].Message).toBe('Synthesizing presentation from 3 source(s)...');
    expect(result.ArtifactID).toBe('new-synth-art-1');
    expect(result.LinkedChartCount).toBe(2);

    const denyProvider = {
      RouteOperation: vi.fn(async () => ({
        Success: false,
        ResultCode: 'ACCESS_DENIED',
        ErrorMessage: 'Permission denied on restricted source',
      })),
    } as Partial<IMetadataProvider & IRemoteOperationProvider> as IMetadataProvider & IRemoteOperationProvider;

    await expect(
      service.SynthesizeArtifactFromSources({
        TargetKind: 'document',
        Goal: 'Summary',
        SourceArtifactIds: ['restricted-id'],
        CurrentUser: TEST_USER,
        Provider: denyProvider,
      }),
    ).rejects.toThrow('Permission denied on restricted source');
  });

  it('LibraryCreateDialogComponent manages synthesize tab state, UserInfoEngine target preference, and submits SynthesizeArtifactFromSources', async () => {
    const dialog = Object.create(LibraryCreateDialogComponent.prototype) as LibraryCreateDialogComponent;
    Object.assign(dialog, {
      StarterTiles: [],
      SynthesisTargetOptions: [
        { Kind: 'presentation', Label: 'Presentation', Icon: 'fa-solid fa-person-chalkboard' },
        { Kind: 'document', Label: 'Markdown Document', Icon: 'fa-solid fa-file-lines' },
        { Kind: 'spreadsheet', Label: 'Excel Spreadsheet', Icon: 'fa-solid fa-table-cells' },
      ],
      SynthesisGoalPresets: [],
    });
    dialog.SynthesisTargetKind = 'presentation';
    dialog.SynthesisGoal = 'Synthesize board KPIs';
    dialog.LinkChartsAndRanges = true;
    dialog.Collections = [];
    dialog.ArtifactTypes = [];
    dialog.Synthesized = new EventEmitter<SynthesizeArtifactFromSourcesResult>();
    dialog.Created = new EventEmitter();
    dialog.Cancelled = new EventEmitter();

    const getSettingSpy = vi
      .spyOn(UserInfoEngine.Instance, 'GetSetting')
      .mockReturnValue('document');
    const setSettingSpy = vi
      .spyOn(UserInfoEngine.Instance, 'SetSettingDebounced')
      .mockImplementation(() => undefined);

    const synthesizeSpy = vi.fn(async () => ({
      Success: true,
      ArtifactID: 'synth-art-99',
      VersionID: 'synth-ver-1',
      VersionNumber: 1,
      Title: 'Q1 Executive Memo',
      ArtifactTypeName: 'Markdown Document',
      LinkedChartCount: 1,
      SourceCount: 2,
      Warnings: [],
      UsedFallback: false,
    }));

    Object.assign(dialog as object, {
      creationService: {
        SynthesizeArtifactFromSources: synthesizeSpy,
        LoadEnabledArtifactTypes: vi.fn(async (): Promise<ReadonlyArray<MJArtifactTypeEntity>> => []),
      },
      notifications: { CreateSimpleNotification: vi.fn() },
      cdr: { detectChanges: vi.fn() },
    });

    const items = [
      makeItem('art-1', 'Q1 Strategy Brief', 'Markdown Document', ['col-board']),
      makeItem('art-2', 'Revenue Workbook', 'Excel Spreadsheet', ['col-board']),
      makeItem('art-3', 'Unrelated Notes', 'Markdown Document', []),
    ];
    dialog.AvailableItems = items;
    dialog.DefaultSelectedArtifactIds = ['art-1', 'art-2'];
    dialog.DefaultCollectionId = 'col-board';
    dialog.InitialTab = 'synthesize';
    dialog.CurrentUser = TEST_USER;
    dialog.IsOpen = true;

    expect(getSettingSpy).toHaveBeenCalledWith('Library/LastSynthesisTargetKind');
    expect(dialog.SynthesisTargetKind).toBe('document');
    expect(dialog.SelectedSourceIds.has('art-1')).toBe(true);
    expect(dialog.SelectedSourceIds.has('art-2')).toBe(true);
    expect(dialog.SelectedSourceIds.has('art-3')).toBe(false);
    expect(dialog.CanSubmit).toBe(true);

    dialog.SelectSynthesisTarget('presentation');
    expect(setSettingSpy).toHaveBeenCalledWith('Library/LastSynthesisTargetKind', 'presentation');

    const emitted: SynthesizeArtifactFromSourcesResult[] = [];
    dialog.Synthesized.subscribe((res) => emitted.push(res));

    dialog.Title = 'Board Deck';
    await dialog.Submit();

    expect(synthesizeSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        TargetKind: 'presentation',
        SourceArtifactIds: ['art-1', 'art-2'],
        CollectionID: 'col-board',
        Title: 'Board Deck',
      }),
    );
    expect(emitted).toHaveLength(1);
    expect(emitted[0].ArtifactID).toBe('synth-art-99');
  });

  it('LibraryWorkspaceComponent OpenSynthesizeDialog pre-selects collection items and opens Studio on completion', async () => {
    const workspace = Object.create(LibraryWorkspaceComponent.prototype) as LibraryWorkspaceComponent;
    workspace.SelectedCollectionId = 'col-board';
    workspace.CategoryFilter = 'all';
    workspace.OwnershipFilter = 'all';
    workspace.SearchQuery = '';
    workspace.UnifiedScope;
    workspace.AllItems = [
      makeItem('art-1', 'Board Memo', 'Markdown Document', ['col-board']),
      makeItem('art-2', 'ARR Forecast', 'Excel Spreadsheet', ['col-board']),
      makeItem('art-3', 'Other Item', 'Markdown Document', ['col-other']),
    ];

    const reloadWorkspaceSpy = vi.fn(async () => undefined);
    const openStudioSpy = vi.fn();
    Object.assign(workspace as object, {
      cdr: { detectChanges: vi.fn() },
      ReloadWorkspaceData: reloadWorkspaceSpy,
      OpenArtifactStudio: openStudioSpy,
    });

    Object.defineProperty(workspace, 'UnifiedScope', { get: () => 'collection' });
    Object.defineProperty(workspace, 'SelectedDrive', { get: () => null });

    workspace.OpenSynthesizeDialog();
    expect(workspace.CreateDialogTab).toBe('synthesize');
    expect(workspace.IsCreateDialogOpen).toBe(true);
    expect(workspace.DefaultSynthesisArtifactIds).toEqual(['art-1', 'art-2']);

    await workspace.OnArtifactSynthesized({
      Success: true,
      ArtifactID: 'synth-deck-1',
      VersionID: 'synth-ver-1',
      VersionNumber: 1,
      Title: 'Synthesized Deck',
      ArtifactTypeName: 'Presentation',
      LinkedChartCount: 1,
      SourceCount: 2,
      Warnings: [],
      UsedFallback: false,
    });

    expect(workspace.IsCreateDialogOpen).toBe(false);
    expect(reloadWorkspaceSpy).toHaveBeenCalledTimes(1);
    expect(openStudioSpy).toHaveBeenCalledWith('synth-deck-1', { fullCanvas: true });
  });

  it('OnArtifactCreated opens the new artifact studio immediately before ReloadWorkspaceData completes', async () => {
    const workspace = Object.create(LibraryWorkspaceComponent.prototype) as LibraryWorkspaceComponent;
    const callOrder: string[] = [];
    const deferred: { resolve: (() => void) | null } = { resolve: null };
    const reloadWorkspaceSpy = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          callOrder.push('reload-start');
          deferred.resolve = () => {
            callOrder.push('reload-end');
            resolve();
          };
        }),
    );
    const openStudioSpy = vi.fn(() => {
      callOrder.push('open-studio');
    });
    Object.assign(workspace as object, {
      IsCreateDialogOpen: true,
      ReloadWorkspaceData: reloadWorkspaceSpy,
      OpenArtifactStudio: openStudioSpy,
    });

    const createdStub = {
      Artifact: { ID: 'imported-doc-1', Name: 'Imported Spec' },
      Version: { ID: 'ver-1', VersionNumber: 1 },
      ArtifactType: { ID: 'type-1', Name: 'Document' },
      CollectionLink: null,
    } as unknown as Parameters<LibraryWorkspaceComponent['OnArtifactCreated']>[0];
    const pending = workspace.OnArtifactCreated(createdStub);

    expect(workspace.IsCreateDialogOpen).toBe(false);
    expect(openStudioSpy).toHaveBeenCalledWith('imported-doc-1', { fullCanvas: true });
    expect(callOrder).toEqual(['open-studio', 'reload-start']);

    deferred.resolve?.();
    await pending;
    expect(callOrder).toEqual(['open-studio', 'reload-start', 'reload-end']);
  });
});
