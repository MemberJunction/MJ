import '@angular/compiler';
import { EventEmitter } from '@angular/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UserInfo } from '@memberjunction/core';
import {
  MJArtifactEntity,
  MJArtifactTypeEntity,
  MJArtifactVersionEntity,
} from '@memberjunction/core-entities';
import {
  CreatedLibraryArtifactResult,
  LibraryCreationService,
} from '../lib/services/library-creation.service';
import { LibraryCreateDialogComponent } from '../lib/components/library/library-create-dialog.component';

const TEST_USER = {
  ID: '11111111-1111-4111-8111-111111111111',
  Name: 'Jordan Rivera',
  Email: 'jordan.rivera@example.com',
} as UserInfo;

function createDialogInstance(overrides: Partial<Record<string, unknown>> = {}): {
  dialog: LibraryCreateDialogComponent;
  createBlankMock: ReturnType<typeof vi.fn>;
  notifyMock: ReturnType<typeof vi.fn>;
  createdEvents: CreatedLibraryArtifactResult[];
} {
  const createBlankMock = vi.fn(async () => ({
    Artifact: { ID: 'art-new-1', Name: 'Untitled Video Production' } as MJArtifactEntity,
    Version: { ID: 'ver-new-1', VersionNumber: 1 } as MJArtifactVersionEntity,
    ArtifactType: { ID: 'type-vid-1', Name: 'Video Production' } as MJArtifactTypeEntity,
    CollectionLink: null,
  }));
  const notifyMock = vi.fn();
  const createdEvents: CreatedLibraryArtifactResult[] = [];
  const createdEmitter = new EventEmitter<CreatedLibraryArtifactResult>();
  createdEmitter.subscribe((ev) => createdEvents.push(ev));

  const dialog = Object.create(LibraryCreateDialogComponent.prototype) as LibraryCreateDialogComponent;
  Object.assign(dialog as object, {
    _isOpen: false,
    _initialTab: 'blank',
    _initialStarterKind: 'document',
    DefaultCollectionId: null,
    Collections: [],
    AvailableItems: [],
    DefaultSelectedArtifactIds: [],
    EnvironmentId: 'env-1',
    CurrentUser: TEST_USER,
    Created: createdEmitter,
    Synthesized: new EventEmitter(),
    Cancelled: new EventEmitter(),
    ActiveTab: 'blank',
    SelectedKind: 'document',
    Title: 'Untitled Document',
    Description: '',
    TargetCollectionId: '',
    SelectedFile: null,
    ConvertToEditable: true,
    IsDragOver: false,
    SynthesisTargetKind: 'presentation',
    SynthesisGoal: '',
    SelectedSourceIds: new Set<string>(),
    SourceSearchQuery: '',
    LinkChartsAndRanges: true,
    ArtifactTypes: [],
    SelectedCustomTypeId: '',
    CustomContent: '',
    MediaPrompt: '',
    MediaAudience: '',
    MediaBrandKitId: '',
    MediaVideoFormat: '16:9',
    MediaVideoDurationSeconds: 30,
    MediaVideoArchetypeId: '',
    MediaAudioFormatStyle: 'briefing',
    MediaAudioOutputFormat: 'mp3',
    MediaImageStylePreset: 'editorial',
    MediaImageAspectRatio: '16:9',
    MediaImageOutputFormat: 'png',
    MediaNarrationSettings: null,
    AvailableBrandKits: [],
    AvailableVideoArchetypes: [],
    IsSubmitting: false,
    SynthesisProgressMessage: '',
    ErrorMessage: '',
    lastBlankKind: 'document',
    lastMediaKind: 'video_production',
    creationService: {
      CreateBlankArtifact: createBlankMock,
    } as Partial<LibraryCreationService>,
    notifications: { CreateSimpleNotification: notifyMock },
    cdr: { detectChanges: vi.fn() },
    ensureArtifactTypesLoaded: vi.fn(async () => {}),
    ensureMediaOptionsLoaded: vi.fn(async () => {}),
    restoreSynthesisTargetPreference: vi.fn(),
    ...overrides,
  });

  // Wire readonly starter lists as Angular field initializers normally would
  const tmpInstance = Object.getOwnPropertyDescriptor(dialog, 'StarterTiles');
  if (!tmpInstance) {
    // Access static defaults through a fresh prototype open check via SwitchTab/SelectStarterKind
  }

  return { dialog, createBlankMock, notifyMock, createdEvents };
}

describe('LibraryCreateDialogComponent decluttered starters & media production picker', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('opens directly on the Media tab with Video/Audio/Image picker and submits Media Production seamlessly', async () => {
    const { dialog, createBlankMock, createdEvents } = createDialogInstance({
      InitialTab: 'media',
      InitialStarterKind: 'video_production',
    });

    dialog.IsOpen = true;

    expect(dialog.ActiveTab).toBe('media');
    expect(dialog.DialogTitle).toBe('Create Media Production');
    expect(dialog.SelectedKind).toBe('video_production');
    expect(dialog.IsMediaStarterSelected).toBe(true);
    expect(dialog.Title).toBe('Untitled Video Production');
    expect(dialog.CanSubmit).toBe(true);

    // Switch to Audio Production — updates untouched default title & placeholder
    dialog.SelectStarterKind({
      Kind: 'audio_production',
      Title: 'Audio Production',
      Subtitle: 'Briefings, waveform & WebVTT transcript',
      Icon: 'fa-solid fa-microphone-lines',
      AccentClass: 'accent-diagram',
      DefaultName: 'Untitled Audio Production',
    });
    expect(dialog.SelectedKind).toBe('audio_production');
    expect(dialog.Title).toBe('Untitled Audio Production');
    expect(dialog.MediaPromptPlaceholder).toContain('briefing topic');

    // Switch to Image Production — updates untouched default title & placeholder
    dialog.SelectStarterKind({
      Kind: 'image_production',
      Title: 'Image Production',
      Subtitle: 'Frontier variants, Brand Kits & region pins',
      Icon: 'fa-solid fa-wand-magic-sparkles',
      AccentClass: 'accent-slide',
      DefaultName: 'Untitled Image Production',
    });
    expect(dialog.SelectedKind).toBe('image_production');
    expect(dialog.Title).toBe('Untitled Image Production');
    expect(dialog.MediaPromptPlaceholder).toContain('scene, subject');

    // Custom title is preserved when switching tabs or media kinds
    dialog.Title = 'Q4 Launch Sizzle';
    dialog.SwitchTab('blank');
    expect(dialog.ActiveTab).toBe('blank');
    expect(dialog.SelectedKind).toBe('document');
    expect(dialog.Title).toBe('Q4 Launch Sizzle');

    // Switching back to media restores last selected media kind
    dialog.SwitchTab('media');
    expect(dialog.ActiveTab).toBe('media');
    expect(dialog.SelectedKind).toBe('image_production');
    expect(dialog.Title).toBe('Q4 Launch Sizzle');

    // Submitting with openInVideoStudio=true creates the media artifact and sets OpenInVideoStudio
    await dialog.Submit(true);
    expect(createBlankMock).toHaveBeenCalledTimes(1);
    expect(createBlankMock).toHaveBeenCalledWith(
      expect.objectContaining({
        Kind: 'image_production',
        Title: 'Q4 Launch Sizzle',
      }),
    );
    expect(createdEvents).toHaveLength(1);
    expect(createdEvents[0].OpenInVideoStudio).toBe(true);
  });

  it('routes legacy blank-tab media starter kinds to the Media tab and normalizes removed query starter to document', () => {
    const { dialog } = createDialogInstance({
      InitialTab: 'blank',
      InitialStarterKind: 'audio_production',
    });

    dialog.IsOpen = true;
    expect(dialog.ActiveTab).toBe('media');
    expect(dialog.SelectedKind).toBe('audio_production');
    expect(dialog.Title).toBe('Untitled Audio Production');

    // Reopen with removed 'query' starter kind falls back cleanly to 'document'
    dialog.IsOpen = false;
    dialog.InitialTab = 'blank';
    dialog.InitialStarterKind = 'query';
    dialog.IsOpen = true;
    expect(dialog.ActiveTab).toBe('blank');
    expect(dialog.SelectedKind).toBe('document');
    expect(dialog.Title).toBe('Untitled Document');
  });

  it('syncs Media tab and starter kind even when Angular binds IsOpen before InitialTab and InitialStarterKind', () => {
    const { dialog } = createDialogInstance();
    dialog.IsOpen = true;
    dialog.InitialTab = 'media';
    dialog.InitialStarterKind = 'video_production';

    expect(dialog.ActiveTab).toBe('media');
    expect(dialog.DialogTitle).toBe('Create Media Production');
    expect(dialog.SelectedKind).toBe('video_production');
    expect(dialog.Title).toBe('Untitled Video Production');
  });
});
