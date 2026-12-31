import { MapGuestSnapshotDecisions, ArtifactPermissionEngine, DocumentLiveBlockEngine, type DocumentBlockExecutionResult } from '@memberjunction/core-entities';
import { GetSlideRegionBlocks, SerializeDocumentBlock } from '@memberjunction/artifacts-core';
import { SlideMiniatureComponent } from '../slides/slide-miniature.component';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { ChangeDetectorRef, Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { TestBed } from '@angular/core/testing';
import { type CompositeKey, EntityInfo, type IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
  MJArtifactVersionEntity,
  SlideDeckEngine,
  type DocumentBlockSpec,
  type SlideDeckSpec,
} from '@memberjunction/core-entities';
import {
  CommentComposerComponent,
  CommentMentionTextComponent,
  type CommentComposerSubmitEvent,
} from '@memberjunction/ng-base-forms';
import { Subject } from 'rxjs';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { renderComponentFixture, query, capture } from '@memberjunction/ng-test-utils';
import { SlideDeckArtifactViewerComponent } from './slide-deck-artifact-viewer.component';
import * as Y from 'yjs';
import { DocumentCollaborationSession, DocumentCollaborationService } from '../../services/document-collaboration.service';
import { type NavigationRequest } from '../base-artifact-viewer.component';
import { ArtifactAgentPresenceBarComponent } from '../presence/artifact-agent-presence-bar.component';
import { ArtifactCommandPaletteComponent } from './artifact-command-palette.component';
import { ArtifactAgentRegionIndicatorComponent } from '../presence/artifact-agent-region-indicator.component';
import { MjContextMenuComponent } from '../context-menu/mj-context-menu.component';
import {
  StubArtifactEmbedFrameComponent as BaseStubArtifactEmbedFrameComponent,
  StubUniversalEmbedPickerComponent,
} from '../artifact-embed-frame/embed-test-stubs';

@Component({
  standalone: true,
  selector: 'mj-artifact-embed-frame',
  template: `<div
    class="stub-artifact-embed-frame"
    data-testid="stub-artifact-embed-frame"
    [attr.data-source-kind]="Spec?.SourceKind || ''"
    [attr.data-display-mode]="PresentationMode ? 'snapshot' : Spec?.DisplayMode || ''"
    [attr.data-presentation-mode]="PresentationMode"
  ></div>`,
})
class StubArtifactEmbedFrameComponent extends BaseStubArtifactEmbedFrameComponent {
  @Input() HostArtifactID: string | null = null;
  @Input() PageID: string | null = null;
}

@Component({
  standalone: true,
  selector: 'mj-artifact-type-plugin-viewer',
  template: '<div data-testid="slide-plugin-viewer-stub"></div>',
})
class SlidePluginViewerStubComponent {
  @Input() Provider: IMetadataProvider | null = null;
  @Input() artifactVersion: MJArtifactVersionEntity | null = null;
  @Input() artifactTypeName = '';
  @Input() ArtifactTypeName = '';
  @Input() AncestorArtifactIDs: ReadonlySet<string> | null = null;
  @Input() readonly = true;
  @Output() ContentCommitted = new EventEmitter<string>();
  @Output() OpenEntityRecord = new EventEmitter<{ entityName: string; compositeKey: CompositeKey }>();
  @Output() navigationRequest = new EventEmitter<NavigationRequest>();
}

afterEach(() => {
  vi.restoreAllMocks();
  TestBed.resetTestingModule();
  vi.unstubAllGlobals();
});

function makeSlideVersion(customDeck?: SlideDeckSpec, artifactId = 'art-slide-dom-1', versionNumber = 1): MJArtifactVersionEntity {
  const deck = customDeck ?? SlideDeckEngine.Instance.CreateDefaultDeck('Board Deck', 'deck-dom-1');
  const ver = Object.create(MJArtifactVersionEntity.prototype) as MJArtifactVersionEntity;
  Object.defineProperties(ver, {
    ID: { value: `sv-dom-${versionNumber}`, enumerable: true },
    ArtifactID: { value: artifactId, enumerable: true },
    Name: { value: 'Board Deck', enumerable: true },
    VersionNumber: { value: versionNumber, enumerable: true },
    ContentMode: { value: 'Text', enumerable: true },
    Configuration: { value: null, enumerable: true },
    Content: { value: SlideDeckEngine.Instance.SerializeDeckSpec(deck), enumerable: true },
  });
  return ver;
}

function makeDeckFixture(options: { readonly?: boolean; version?: number; customDeck?: SlideDeckSpec; provider?: IMetadataProvider | null } = {}) {
  const isReadonly = options.readonly ?? false;
  const f = renderComponentFixture(SlideDeckArtifactViewerComponent, {
    imports: [
      FormsModule,
      CommentComposerComponent,
      CommentMentionTextComponent,
      SlidePluginViewerStubComponent,
      StubArtifactEmbedFrameComponent,
      StubUniversalEmbedPickerComponent,
      ArtifactAgentPresenceBarComponent,
      ArtifactCommandPaletteComponent,
      ArtifactAgentRegionIndicatorComponent,
    ],
    declarations: [SlideDeckArtifactViewerComponent, SlideMiniatureComponent, MjContextMenuComponent],
    providers: [{ provide: MJNotificationService, useValue: { CreateSimpleNotification: vi.fn() } }],
    inputs: {
      artifactVersion: makeSlideVersion(options.customDeck, isReadonly ? 'art-slide-dom-1' : '', options.version),
      readonly: isReadonly,
      ...(options.provider ? { Provider: options.provider } : {}),
    },
    setup: (inst) => {
      inst.ShowFilmstrip = true;
    },
  });
  f.detectChanges();
  return f;
}

function makeThreeSlideDeck(): SlideDeckSpec {
  const base = SlideDeckEngine.Instance.CreateDefaultDeck('Three Slide Deck', 'deck-three');
  const added1 = SlideDeckEngine.Instance.AddSlide(base, {
    Layout: 'TitleAndBody',
    Title: 'Second Slide',
    Subtitle: 'Middle narrative',
  });
  const added2 = SlideDeckEngine.Instance.AddSlide(added1.Deck, {
    Layout: 'TwoColumn',
    Title: 'Third Slide',
    Subtitle: 'Two column comparison',
  });
  return added2.Deck;
}

function dispatchContextMenu(
  el: Element,
  init: { clientX?: number; clientY?: number; shiftKey?: boolean } = {},
): MouseEvent {
  const event = new MouseEvent('contextmenu', {
    bubbles: true,
    cancelable: true,
    clientX: init.clientX ?? 120,
    clientY: init.clientY ?? 140,
    shiftKey: init.shiftKey ?? false,
  });
  el.dispatchEvent(event);
  return event;
}

function queryMenuItem(itemId: string): HTMLButtonElement | null {
  return document.querySelector<HTMLButtonElement>(`[data-testid="mj-context-menu-item-${itemId}"]`);
}

describe('SlideDeckArtifactViewerComponent DOM', () => {
  it('mounts read-only by default (B3) and renders the slide deck workspace', () => {
    const f = makeDeckFixture({ readonly: true });
    expect(f.componentInstance.IsEditable).toBe(false);
    expect(query(f, '.mj-slides-shell')).not.toBeNull();
  });

  it('keeps saved slides outside the live session and rejoins on return to the latest version', async () => {
    const createSession = vi.spyOn(DocumentCollaborationService.prototype, 'CreateSession');
    const permissions = vi.spyOn(DocumentCollaborationService.prototype, 'ResolvePermissionsFromServer')
      .mockImplementation(async (artifactId) => ({
        ArtifactID: artifactId, CanRead: true, CanEdit: true, CanShare: true, CanDelete: true,
        Source: 'Owner', Reason: 'Owner',
      }));
    const provider = {
      CurrentUser: new UserInfo(undefined, { ID: 'viewer' }),
      EntityByName: vi.fn(),
    } as Partial<IMetadataProvider> as IMetadataProvider;
    const f = makeDeckFixture({ readonly: true, provider, version: 2 });
    await f.whenStable();
    const viewer = f.componentInstance;
    const latest = viewer.artifactVersion;
    const originalSession = viewer.CollaborationSession;
    expect(originalSession).not.toBeNull();
    permissions.mockClear();

    f.componentRef.setInput('IsHistoricalVersion', true);
    f.componentRef.setInput('artifactVersion', makeSlideVersion(makeThreeSlideDeck()));
    await f.whenStable();
    f.detectChanges();
    expect(permissions).toHaveBeenCalledWith(latest.ArtifactID, provider);
    expect(viewer.CollaborationSession).toBeNull();
    expect(viewer.HasUnsavedChanges).toBe(false);
    expect(createSession).toHaveBeenCalledTimes(1);
    expect(viewer.IsEditable).toBe(false);
    expect((f.nativeElement as HTMLElement).textContent).toContain('Second Slide');

    f.componentRef.setInput('IsHistoricalVersion', false);
    f.componentRef.setInput('artifactVersion', latest);
    await f.whenStable();
    f.detectChanges();
    expect(viewer.CollaborationSession).not.toBeNull();
    expect(viewer.CollaborationSession).not.toBe(originalSession);
    expect((f.nativeElement as HTMLElement).textContent).not.toContain('Second Slide');
  });

  it('toggles filmstrip rail visibility via ToggleFilmstrip', () => {
    const f = renderComponentFixture(SlideDeckArtifactViewerComponent, {
      imports: [
        FormsModule,
        CommentComposerComponent,
        CommentMentionTextComponent,
        SlidePluginViewerStubComponent,
      StubArtifactEmbedFrameComponent,
      StubUniversalEmbedPickerComponent,
        ArtifactAgentPresenceBarComponent,
        ArtifactCommandPaletteComponent,
        ArtifactAgentRegionIndicatorComponent,
      ],
      declarations: [SlideDeckArtifactViewerComponent, SlideMiniatureComponent, MjContextMenuComponent],
      providers: [{ provide: MJNotificationService, useValue: { CreateSimpleNotification: vi.fn() } }],
      inputs: {
        artifactVersion: makeSlideVersion(),
        readonly: true,
      },
      setup: (inst) => {
        inst.ToggleFilmstrip();
      },
    });
    f.detectChanges();
    expect(f.componentInstance.ShowFilmstrip).toBe(false);
  });

  it('wires ContentCommitted output on base viewer contract', () => {
    const f = makeDeckFixture({ readonly: true });
    const committed = capture(f.componentInstance.ContentCommitted);
    f.componentInstance.ContentCommitted.emit('{}');
    expect(committed).toEqual(['{}']);
  });

  it('enforces single-slide guarded delete and duplicates slide from filmstrip context menu', () => {
    const singleDeck = SlideDeckEngine.Instance.CreateDefaultDeck('Solo Deck', 'deck-solo');
    const singleSlideDeck: SlideDeckSpec = {
      ...singleDeck,
      Slides: [singleDeck.Slides[0]],
    };
    const f = makeDeckFixture({ readonly: false, customDeck: singleSlideDeck });
    const soleSlide = f.componentInstance.Deck.Slides[0];
    const thumb = query(f, `[data-testid="filmstrip-slide-${soleSlide.SlideID}"]`);
    expect(thumb).not.toBeNull();

    dispatchContextMenu(thumb!);
    f.detectChanges();

    expect(f.componentInstance.ContextMenuOpen).toBe(true);
    const deleteBtn = queryMenuItem('delete-slide');
    expect(deleteBtn).not.toBeNull();
    expect(deleteBtn?.getAttribute('aria-disabled')).toBe('true');

    // Clicking disabled delete must keep the sole slide intact
    deleteBtn!.click();
    f.detectChanges();
    expect(f.componentInstance.Deck.Slides).toHaveLength(1);

    // Duplicate works from the same menu
    const dupBtn = queryMenuItem('duplicate-slide');
    expect(dupBtn).not.toBeNull();
    dupBtn!.click();
    f.detectChanges();
    expect(f.componentInstance.Deck.Slides).toHaveLength(2);
  });

  it('toggles Hidden slide badge via filmstrip menu and skips hidden slides in presentation mode while keeping them selectable in Studio', () => {
    const deck = makeThreeSlideDeck();
    const f = makeDeckFixture({ readonly: false, customDeck: deck });
    const slide1 = f.componentInstance.Deck.Slides[0];
    const slide2 = f.componentInstance.Deck.Slides[1];
    const slide3 = f.componentInstance.Deck.Slides[2];

    const thumb2 = query(f, `[data-testid="filmstrip-slide-${slide2.SlideID}"]`);
    expect(thumb2).not.toBeNull();
    dispatchContextMenu(thumb2!);
    f.detectChanges();

    const hideBtn = queryMenuItem('toggle-slide-hidden');
    expect(hideBtn).not.toBeNull();
    hideBtn!.click();
    f.detectChanges();

    expect(f.componentInstance.Deck.Slides[1].Hidden).toBe(true);
    expect(query(f, `[data-testid="filmstrip-hidden-badge-${slide2.SlideID}"]`)).not.toBeNull();

    // Still selectable in Studio editor
    f.componentInstance.SelectSlide(slide2.SlideID);
    expect(f.componentInstance.ActiveSlideID).toBe(slide2.SlideID);

    // Entering Presentation Mode skips hidden Slide 2 on NextSlide and PrevSlide
    f.componentInstance.SelectSlide(slide1.SlideID);
    f.componentInstance.EnterPresentationMode('present');
    f.detectChanges();

    f.componentInstance.NextSlide();
    expect(f.componentInstance.ActiveSlideID).toBe(slide3.SlideID);

    f.componentInstance.PrevSlide();
    expect(f.componentInstance.ActiveSlideID).toBe(slide1.SlideID);
  });

  it('moves slide to deck edge and changes slide transition from filmstrip menu', () => {
    const deck = makeThreeSlideDeck();
    const f = makeDeckFixture({ readonly: false, customDeck: deck });
    const slide3 = f.componentInstance.Deck.Slides[2];

    const thumb3 = query(f, `[data-testid="filmstrip-slide-${slide3.SlideID}"]`);
    dispatchContextMenu(thumb3!);
    f.detectChanges();

    const moveStartBtn = queryMenuItem('move-slide-start');
    expect(moveStartBtn).not.toBeNull();
    moveStartBtn!.click();
    f.detectChanges();
    expect(f.componentInstance.Deck.Slides[0].SlideID).toBe(slide3.SlideID);

    // Reopen menu and change transition via submenu
    const movedThumb = query(f, `[data-testid="filmstrip-slide-${slide3.SlideID}"]`);
    dispatchContextMenu(movedThumb!);
    f.detectChanges();

    const transitionSubmenuBtn = queryMenuItem('slide-transition');
    expect(transitionSubmenuBtn).not.toBeNull();
    transitionSubmenuBtn!.click();
    f.detectChanges();

    const slideTransitionBtn = queryMenuItem('transition-slide');
    expect(slideTransitionBtn).not.toBeNull();
    slideTransitionBtn!.click();
    f.detectChanges();
    expect(f.componentInstance.Deck.Slides[0].Transition).toBe('slide');
  });

  it('opens stage background menu and executes Add Text on stage', () => {
    const f = makeDeckFixture({ readonly: false });
    const stage = query(f, '.mj-slide-canvas-stage');
    expect(stage).not.toBeNull();

    dispatchContextMenu(stage!);
    f.detectChanges();

    expect(f.componentInstance.ContextMenuOpen).toBe(true);
    const addTextBtn = queryMenuItem('stage-add-text');
    expect(addTextBtn).not.toBeNull();
    addTextBtn!.click();
    f.detectChanges();

    expect(f.componentInstance.ContextMenuOpen).toBe(false);
    expect(f.componentInstance.ActiveSlide.Regions[0].MarkdownContent).toContain('New section narrative');
  });

  it('swaps TwoColumn regions earlier/later, copies/pastes region specs, clears region, and opens source artifact', () => {
    const deck = makeThreeSlideDeck();
    const twoColSlide = deck.Slides[2];
    twoColSlide.Regions[0].MarkdownContent = 'Left narrative block';
    twoColSlide.Regions[1].MarkdownContent = 'Right narrative block';

    const f = makeDeckFixture({ readonly: false, customDeck: deck });
    f.componentInstance.SelectSlide(twoColSlide.SlideID);
    f.detectChanges();

    const firstRegionId = f.componentInstance.ActiveSlide.Regions[0].RegionID;
    const secondRegionId = f.componentInstance.ActiveSlide.Regions[1].RegionID;

    const firstCard = query(f, `[data-testid="slide-region-${firstRegionId}"]`);
    expect(firstCard).not.toBeNull();
    dispatchContextMenu(firstCard!);
    f.detectChanges();

    expect(queryMenuItem('swap-region-earlier')?.getAttribute('aria-disabled')).toBe('true');
    const swapLaterBtn = queryMenuItem('swap-region-later');
    expect(swapLaterBtn).not.toBeNull();
    swapLaterBtn!.click();
    f.detectChanges();

    expect(f.componentInstance.ActiveSlide.Regions[0].RegionID).toBe(secondRegionId);
    expect(f.componentInstance.ActiveSlide.Regions[1].RegionID).toBe(firstRegionId);

    // Copy region 0 (secondRegionId) and paste into region 1 (firstRegionId)
    const sourceCard = query(f, `[data-testid="slide-region-${secondRegionId}"]`);
    dispatchContextMenu(sourceCard!);
    f.detectChanges();
    queryMenuItem('copy-region')!.click();
    f.detectChanges();
    expect(f.componentInstance.StatusBannerMessage).toContain('Copied region');

    const destCard = query(f, `[data-testid="slide-region-${firstRegionId}"]`);
    dispatchContextMenu(destCard!);
    f.detectChanges();
    expect(queryMenuItem('paste-region')?.getAttribute('aria-disabled')).toBeNull();
    queryMenuItem('paste-region')!.click();
    f.detectChanges();
    expect(f.componentInstance.ActiveSlide.Regions[1].MarkdownContent).toBe('Right narrative block');

    // Clear region 1
    const clearTarget = query(f, `[data-testid="slide-region-${firstRegionId}"]`);
    dispatchContextMenu(clearTarget!);
    f.detectChanges();
    queryMenuItem('clear-region')!.click();
    f.detectChanges();
    expect(f.componentInstance.ActiveSlide.Regions[1].MarkdownContent).toBe('');

    // Embedded source artifact opens entity record via OpenEntityRecord output
    const opened = capture(f.componentInstance.OpenEntityRecord);
    f.componentInstance.OnSlidesContextMenuCommand({
      Type: 'open-source-artifact',
      ArtifactID: '11111111-1111-1111-1111-111111111111',
    });
    expect(opened).toHaveLength(1);
    expect(opened[0].entityName).toBe('MJ: Artifacts');
    expect(opened[0].compositeKey.GetValueByFieldName('ID')).toBe(
      '11111111-1111-1111-1111-111111111111',
    );
  });

  it('closes open context menu on first Escape without exiting presentation mode, then exits on second Escape', () => {
    const f = makeDeckFixture({ readonly: false });
    f.componentInstance.EnterPresentationMode('present');
    f.detectChanges();

    const stage = query(f, '.mj-slide-canvas-stage');
    expect(stage).not.toBeNull();
    dispatchContextMenu(stage!);
    f.detectChanges();

    expect(f.componentInstance.ContextMenuOpen).toBe(true);
    expect(f.componentInstance.WorkspaceMode).toBe('present');

    // First Escape closes only the context menu
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
    f.detectChanges();
    expect(f.componentInstance.ContextMenuOpen).toBe(false);
    expect(f.componentInstance.WorkspaceMode).toBe('present');
    expect(f.componentInstance.IsPresentationActive).toBe(true);

    // Second Escape exits presentation mode
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
    f.detectChanges();
    expect(f.componentInstance.WorkspaceMode).toBe('edit');
    expect(f.componentInstance.IsPresentationActive).toBe(false);
  });

  it('bypasses custom menu for Shift+Right-Click, pre-prevented child events, and native textareas, while handling presenter notes and Shift+F10', () => {
    const f = makeDeckFixture({ readonly: false });
    const slide1 = f.componentInstance.Deck.Slides[0];
    const thumb = query(f, `[data-testid="filmstrip-slide-${slide1.SlideID}"]`);
    expect(thumb).not.toBeNull();

    // 1) Shift + Right-Click -> native bypass
    const shiftEvent = dispatchContextMenu(thumb!, { shiftKey: true });
    f.detectChanges();
    expect(shiftEvent.defaultPrevented).toBe(false);
    expect(f.componentInstance.ContextMenuOpen).toBe(false);

    // 2) Pre-prevented child event (e.g. inline Whiteboard) -> stage must not open menu
    const stage = query(f, '.mj-slide-canvas-stage');
    const prePrevented = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    prePrevented.preventDefault();
    stage!.dispatchEvent(prePrevented);
    f.detectChanges();
    expect(f.componentInstance.ContextMenuOpen).toBe(false);

    // 3) Native <textarea> speaker-notes-input -> bypasses custom menu
    const notesTextarea = query(f, '[data-testid="speaker-notes-input"]');
    expect(notesTextarea).not.toBeNull();
    const notesEvent = dispatchContextMenu(notesTextarea!);
    f.detectChanges();
    expect(notesEvent.defaultPrevented).toBe(false);
    expect(f.componentInstance.ContextMenuOpen).toBe(false);

    // 4) Shift+F10 keyboard shortcut on filmstrip thumbnail opens menu
    thumb!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }),
    );
    f.detectChanges();
    expect(f.componentInstance.ContextMenuOpen).toBe(true);
    f.componentInstance.CloseContextMenu();
    f.detectChanges();

    // 5) Read-only presenter notes card opens speaker-notes menu
    f.componentInstance.EnterPresentationMode('presenter');
    f.detectChanges();
    const presenterNotesCard = query(f, '[data-testid="presenter-speaker-notes-card"]');
    expect(presenterNotesCard).not.toBeNull();
    dispatchContextMenu(presenterNotesCard!);
    f.detectChanges();
    expect(f.componentInstance.ContextMenuOpen).toBe(true);
    expect(queryMenuItem('copy-speaker-notes')).not.toBeNull();
    expect(queryMenuItem('reset-presenter-timer')).not.toBeNull();
  });

  it('prevents non-owner CanShare collaborators from unlocking or mutating owner-locked slides and regions', () => {
    const ownerUserId = '11111111-1111-4111-8111-111111111111';
    const collaboratorUserId = '22222222-2222-4222-8222-222222222222';
    const baseDeck = SlideDeckEngine.Instance.CreateDefaultDeck('Lock Regression', 'deck-lock-reg');
    const twoCol = SlideDeckEngine.Instance.AddSlide(baseDeck, {
      Layout: 'TwoColumn',
      Title: 'Mixed Locks',
    });
    const slide1 = twoCol.Deck.Slides[0];
    const slide2 = twoCol.Deck.Slides[1];

    // Lock slide 1 (slide-level owner lock) and lock region 1 of slide 2 (region-level owner lock)
    const ownerLockedDeck = SlideDeckEngine.Instance.SetSlideLock(
      twoCol.Deck,
      slide1.SlideID,
      true,
      ownerUserId,
      false,
      ownerUserId,
    ).Deck;
    const lockedRegDeck = SlideDeckEngine.Instance.SetRegionLock(
      ownerLockedDeck,
      slide2.SlideID,
      slide2.Regions[1].RegionID,
      true,
      ownerUserId,
      false,
      ownerUserId,
    ).Deck;

    const collaboratorUser: UserInfo = Object.create(UserInfo.prototype);
    Object.defineProperties(collaboratorUser, {
      ID: { value: collaboratorUserId, enumerable: true },
      Name: { value: 'Share Collaborator', enumerable: true },
      Email: { value: 'collab@example.com', enumerable: true },
    });
    const provider: IMetadataProvider = Object.create(Object.prototype);
    Object.defineProperties(provider, {
      CurrentUser: { value: collaboratorUser, enumerable: true },
      Entities: { value: [], enumerable: true },
    });

    const f = makeDeckFixture({ customDeck: lockedRegDeck, readonly: false });
    f.componentInstance.Provider = provider;
    f.componentInstance.ResolvedPermissions = {
      ArtifactID: 'art-slide-dom-1',
      CanRead: true,
      CanEdit: true,
      CanDelete: false,
      CanShare: true,
      Source: 'ArtifactPermission',
      Reason: 'Collaborator with edit + share only (not owner)',
    };
    f.detectChanges();

    // Slide 1 is owner-locked: CanShare collaborator must NOT be able to unlock, edit, or delete it
    f.componentInstance.SelectSlide(slide1.SlideID);
    expect(f.componentInstance.CanEditSlideElements).toBe(false);
    expect(f.componentInstance.CanEditRegion(f.componentInstance.ActiveSlide.Regions[0])).toBe(false);

    f.componentInstance.ToggleCurrentSlideLock();
    expect(f.componentInstance.Deck.Slides[0].Locked).toBe(true);
    expect(f.componentInstance.StatusBannerMessage).toContain('locked');

    f.componentInstance.DeleteSlideById(slide1.SlideID);
    expect(f.componentInstance.Deck.Slides.length).toBe(lockedRegDeck.Slides.length);

    // Slide 2 is unlocked, but Region 1 is owner-locked
    f.componentInstance.SelectSlide(slide2.SlideID);
    f.detectChanges();
    const unlockedReg = f.componentInstance.ActiveSlide.Regions[0];
    const ownerLockedReg = f.componentInstance.ActiveSlide.Regions[1];
    expect(f.componentInstance.CanEditRegion(unlockedReg)).toBe(true);
    expect(f.componentInstance.CanEditRegion(ownerLockedReg)).toBe(false);

    f.componentInstance.ToggleRegionLock(ownerLockedReg);
    expect(f.componentInstance.ActiveSlide.Regions[1].Locked).toBe(true);

    const originalLockedMarkdown = ownerLockedReg.MarkdownContent;
    f.componentInstance.CutSlideRegion(slide2.SlideID, ownerLockedReg.RegionID);
    expect(f.componentInstance.ActiveSlide.Regions[1].MarkdownContent).toBe(originalLockedMarkdown);

    // Swapping an unlocked region with a locked neighbor (or vice versa) must be rejected
    f.componentInstance.SwapSlideRegion(slide2.SlideID, unlockedReg.RegionID, 1);
    expect(f.componentInstance.ActiveSlide.Regions[0].RegionID).toBe(unlockedReg.RegionID);
    expect(f.componentInstance.ActiveSlide.Regions[1].RegionID).toBe(ownerLockedReg.RegionID);

    // Context menu on unlocked region disables swap-region-later because neighbor is owner-locked
    const unlockedCard = query(f, `[data-testid="slide-region-${unlockedReg.RegionID}"]`);
    dispatchContextMenu(unlockedCard!);
    f.detectChanges();
    expect(queryMenuItem('swap-region-later')?.getAttribute('aria-disabled')).toBe('true');

    // Context menu on locked region disables cut & swap
    const lockedCard = query(f, `[data-testid="slide-region-${ownerLockedReg.RegionID}"]`);
    dispatchContextMenu(lockedCard!);
    f.detectChanges();
    expect(queryMenuItem('cut-region')?.getAttribute('aria-disabled')).toBe('true');
    expect(queryMenuItem('swap-region-earlier')?.getAttribute('aria-disabled')).toBe('true');
  });

  it('routes OnSlideDrop through SlideDeckEngine.ReorderSlides and keeps active selection on moved slide', () => {
    const f = makeDeckFixture({ customDeck: makeThreeSlideDeck(), readonly: false });
    const s0 = f.componentInstance.Deck.Slides[0].SlideID;
    const s2 = f.componentInstance.Deck.Slides[2].SlideID;
    const reorderSpy = vi.spyOn(SlideDeckEngine.Instance, 'ReorderSlides');

    f.componentInstance.SelectSlide(s0);
    expect(f.componentInstance.ActiveSlideIndex).toBe(0);

    const dragData = new Map<string, string>();
    const dragTransfer = {
      effectAllowed: 'move',
      dropEffect: 'move',
      setData: (format: string, value: string) => {
        dragData.set(format, value);
      },
      getData: (format: string) => dragData.get(format) ?? '',
    };
    const dragStartEvent: DragEvent = Object.create(Event.prototype);
    Object.defineProperties(dragStartEvent, {
      dataTransfer: { value: dragTransfer, enumerable: true },
    });
    const dropEvent: DragEvent = Object.create(Event.prototype);
    Object.defineProperties(dropEvent, {
      preventDefault: { value: vi.fn(), enumerable: true },
      dataTransfer: { value: dragTransfer, enumerable: true },
    });

    f.componentInstance.OnSlideDragStart(s0, dragStartEvent);
    f.componentInstance.OnSlideDrop(s2, dropEvent);

    const slideCount = f.componentInstance.Deck.Slides.length;
    expect(reorderSpy).toHaveBeenCalledTimes(1);
    expect(f.componentInstance.Deck.Slides.map((s) => s.SlideNumber)).toEqual(
      Array.from({ length: slideCount }, (_, idx) => idx + 1),
    );
    expect(f.componentInstance.Deck.Slides[2].SlideID).toBe(s0);
    expect(f.componentInstance.ActiveSlideID).toBe(s0);
    expect(f.componentInstance.ActiveSlideIndex).toBe(2);

    f.componentInstance.MoveSlideToEdge(s0, 'start');
    expect(f.componentInstance.Deck.Slides[0].SlideID).toBe(s0);
    expect(f.componentInstance.Deck.Slides[0].SlideNumber).toBe(1);
    expect(f.componentInstance.ActiveSlideID).toBe(s0);
    expect(f.componentInstance.ActiveSlideIndex).toBe(0);
  });

  it('deep-clones BlockSpec with a fresh UUID BlockID on Copy/Paste and Duplicate', () => {
    const base = SlideDeckEngine.Instance.CreateDefaultDeck('Block Clone', 'deck-block-clone');
    const twoCol = SlideDeckEngine.Instance.AddSlide(base, {
      Layout: 'TwoColumn',
      Title: 'Live KPIs',
    });
    const sourceBlockId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const sourceBlock: DocumentBlockSpec = {
      BlockID: sourceBlockId,
      Title: 'ARR Metric',
      Kind: 'SavedQuery',
      Mode: 'Live',
      QueryID: 'qry-arr-1',
      Parameters: { fiscalYear: 2026 },
    };
    const slide = twoCol.Deck.Slides[1];
    slide.Regions[0] = {
      ...slide.Regions[0],
      Kind: 'mj-block',
      BlockSpec: sourceBlock,
      MarkdownContent: `:::mj-block\n${JSON.stringify(sourceBlock)}\n:::`,
    };

    const f = makeDeckFixture({ customDeck: twoCol.Deck, readonly: false });
    f.componentInstance.SelectSlide(slide.SlideID);
    f.detectChanges();

    const srcId = slide.Regions[0].RegionID;
    const dstId = slide.Regions[1].RegionID;

    f.componentInstance.CopySlideRegion(slide.SlideID, srcId);
    f.componentInstance.PasteIntoSlideRegion(slide.SlideID, dstId);

    const pastedBlock = f.componentInstance.ActiveSlide.Regions[1].BlockSpec;
    expect(pastedBlock).toBeDefined();
    expect(pastedBlock?.BlockID).toBeTruthy();
    expect(pastedBlock?.BlockID).not.toBe(sourceBlockId);
    expect(f.componentInstance.ActiveSlide.Regions[1].MarkdownContent).toContain(pastedBlock!.BlockID);
    expect(f.componentInstance.ActiveSlide.Regions[1].MarkdownContent).not.toContain(sourceBlockId);

    // Mutating pasted BlockSpec.Parameters must not affect the source region's BlockSpec
    if (pastedBlock?.Parameters) {
      pastedBlock.Parameters['fiscalYear'] = 2030;
    }
    expect(f.componentInstance.ActiveSlide.Regions[0].BlockSpec?.Parameters?.['fiscalYear']).toBe(2026);

    f.componentInstance.DuplicateSlideRegion(slide.SlideID, srcId);
    // DuplicateSlideRegion splices the clone at idx + 1 (index 1), shifting pasted dstId to index 2
    const duplicatedBlock = f.componentInstance.ActiveSlide.Regions[1]?.BlockSpec;
    expect(duplicatedBlock).toBeDefined();
    expect(duplicatedBlock?.BlockID).not.toBe(sourceBlockId);
    expect(duplicatedBlock?.BlockID).not.toBe(pastedBlock?.BlockID);
    expect(f.componentInstance.ActiveSlide.Regions[2]?.BlockSpec?.BlockID).toBe(pastedBlock?.BlockID);
  });

  it('preserves headings, strong, em, code, and list items in OnInlineRegionContentBlur', () => {
    const f = makeDeckFixture({ readonly: false });
    const slide = f.componentInstance.ActiveSlide;
    const region = slide.Regions[0];

    const editorEl = document.createElement('div');
    editorEl.innerHTML =
      '<h1>Title</h1><h2>Section</h2><h3>Detail</h3>' +
      '<p>Has <strong>bold</strong>, <em>italic</em>, and <code>code()</code>.</p>' +
      '<ul><li>Alpha</li><li>Beta</li></ul>';
    const blurEvent = new FocusEvent('blur');
    Object.defineProperty(blurEvent, 'target', { value: editorEl, enumerable: true });

    f.componentInstance.OnSlideContentEditableInput(new Event('input'), region.RegionID);
    f.componentInstance.OnInlineRegionContentBlur(region, blurEvent);

    const saved = f.componentInstance.ActiveSlide.Regions[0].MarkdownContent;
    expect(saved).toContain('# Title');
    expect(saved).toContain('## Section');
    expect(saved).toContain('### Detail');
    expect(saved).toContain('**bold**');
    expect(saved).toContain('*italic*');
    expect(saved).toContain('`code()`');
    expect(saved).toContain('- Alpha');
    expect(saved).toContain('- Beta');
  });

  it('calls cdr.detectChanges in FocusRegionInlineEditor, suppresses post-long-press clicks via click.capture, and orders modal Primary left / Cancel right', () => {
    const f = makeDeckFixture({ readonly: false });
    const targetSlide = f.componentInstance.Deck.Slides[1];
    const targetRegion = targetSlide.Regions[0];

    const componentCdr = f.debugElement.injector.get(ChangeDetectorRef);
    const cdrProto = Object.getPrototypeOf(componentCdr);
    const detectSpy = vi.spyOn(cdrProto, 'detectChanges');
    f.componentInstance.FocusRegionInlineEditor(targetSlide.SlideID, targetRegion.RegionID);
    expect(detectSpy).toHaveBeenCalled();
    expect(query(f, `[data-testid="slide-region-${targetRegion.RegionID}"]`)).not.toBeNull();
    const region = targetRegion;

    // Suppress click after touch long-press via (click.capture) on .mj-slides-shell
    const shell = query(f, '.mj-slides-shell') as HTMLElement;
    const childBtn = document.createElement('button');
    const childClickSpy = vi.fn();
    childBtn.addEventListener('click', childClickSpy);
    shell.appendChild(childBtn);

    try {
      vi.useFakeTimers();
      const pointerDown = new Event('pointerdown', { bubbles: true });
      Object.defineProperties(pointerDown, {
        pointerType: { value: 'touch' },
        clientX: { value: 48 },
        clientY: { value: 48 },
      });
      shell.dispatchEvent(pointerDown);
      vi.advanceTimersByTime(550);
    } finally {
      vi.useRealTimers();
    }

    expect(f.componentInstance.ContextMenuOpen).toBe(true);
    childBtn.click();
    expect(childClickSpy).not.toHaveBeenCalled();

    // Verify all 3 confirmation modals render Primary LEFT, Cancel RIGHT
    f.componentInstance.PendingFreezeBlock = {
      BlockID: 'blk-freeze-1',
      Title: 'Pipeline',
      Kind: 'SavedQuery',
      Mode: 'Live',
      QueryID: 'q-1',
    };
    f.componentInstance.PendingFreezeRegion = region;
    componentCdr.markForCheck();
    f.detectChanges();
    const freezeActions = query(f, '[data-testid="slides-freeze-warning-modal"] .mj-slides-modal-actions');
    const freezeBtns = freezeActions?.querySelectorAll('button') ?? [];
    expect(freezeBtns.length).toBe(2);
    expect(freezeBtns[0].classList.contains('primary')).toBe(true);
    expect(freezeBtns[1].textContent?.trim()).toBe('Cancel');
    f.componentInstance.CancelFreezeSlideBlock();

    f.componentInstance.ShowMarkdownToDeckModal = true;
    componentCdr.markForCheck();
    f.detectChanges();
    const mdActions = query(f, '[data-testid="markdown-to-deck-modal"] .mj-slides-modal-actions');
    const mdBtns = mdActions?.querySelectorAll('button') ?? [];
    expect(mdBtns.length).toBe(2);
    expect(mdBtns[0].classList.contains('primary')).toBe(true);
    expect(mdBtns[1].textContent?.trim()).toBe('Cancel');
    f.componentInstance.ShowMarkdownToDeckModal = false;

    f.componentInstance.ShowSheetEmbedModal = true;
    componentCdr.markForCheck();
    f.detectChanges();
    const sheetActions = query(f, '[data-testid="slides-sheet-embed-modal"] .mj-slides-modal-actions');
    const sheetBtns = sheetActions?.querySelectorAll('button') ?? [];
    expect(sheetBtns.length).toBe(2);
    expect(sheetBtns[0].classList.contains('primary')).toBe(true);
    expect(sheetBtns[1].textContent?.trim()).toBe('Cancel');
  });

  it('renders 4:3 stage aspect-ratio, real SVG chart bars, sanitized image/table regions, and empty CSS placeholders without fake defaults', () => {
    const { customDeck, chartProvider } = chartFixture();
    vi.spyOn(DocumentCollaborationService.prototype, 'IsFrozenSnapshotVerified').mockReturnValue(true);
    const f = makeDeckFixture({ readonly: false, customDeck, provider: chartProvider });
    const stage = query(f, '.mj-slide-canvas-stage') as HTMLElement | null;
    expect(stage?.getAttribute('data-aspect-ratio')).toBe('4:3');
    expect(stage?.style.aspectRatio).toBe('4 / 3');

    // CSS data-placeholder instead of literal fake default text when Title is blank
    f.componentInstance.ActiveSlide.Title = '';
    f.debugElement.injector.get(ChangeDetectorRef).markForCheck();
    f.detectChanges();
    const titleEl = query(f, '[data-testid="editable-slide-title"]') as HTMLElement | null;
    expect(titleEl?.textContent?.trim()).toBe('');
    expect(titleEl?.getAttribute('data-placeholder')).toBe('Slide Title');

    // Real SVG chart rendered on stage
    const chartSvg = query(f, '[data-testid="slide-block-chart-reg-chart-1"] svg.mj-slide-chart-svg');
    expect(chartSvg).not.toBeNull();
    expect(chartSvg?.querySelectorAll('rect').length).toBe(2);

    // Sanitized image and markdown pipe table rendered
    const imgEl = query(f, '[data-testid="slide-image-region-reg-img-1"] img') as HTMLImageElement | null;
    expect(imgEl?.getAttribute('src')).toBe('https://cdn.example.com/diagram.png');
    const mdTbl = query(f, '[data-testid="slide-markdown-table-reg-tbl-1"] table');
    expect(mdTbl?.textContent).toContain('Auth');
  });

  it('renders NW-1 Drift banner & compare popover and NW-3 filter, reply box, and suggestion Accept/Reject cards in DOM', () => {
    const f = makeDeckFixture({ readonly: false });
    const slideId = f.componentInstance.ActiveSlide.SlideID;
    const regionId = f.componentInstance.ActiveSlide.Regions[0].RegionID;
    const cdr = f.debugElement.injector.get(ChangeDetectorRef);

    // NW-1 Drift banner + popover
    f.componentInstance.ActiveSlideDriftSummaries = [
      {
        RegionID: regionId,
        BlockID: 'blk-drift-1',
        BlockTitle: 'Pipeline Telemetry',
        FrozenAt: '2026-11-15T10:00:00.000Z',
        FrozenByUserName: 'Alice',
        SignatureVerified: true,
        FrozenRowCount: 4,
        LiveRowCount: 5,
        HasDrift: true,
        AddedRowCount: 1,
        RemovedRowCount: 0,
        ChangedRowCount: 1,
      },
    ];
    f.componentInstance.ShowDriftComparePopover = true;

    // Reset conflict banner
    f.componentInstance.HasPendingResetConflict = true;

    // NW-3 Comments + Suggestions drawer
    f.componentInstance.RightDrawerTab = 'comments';
    f.componentInstance.AnchoredThreads = [
      {
        ConversationID: 'conv-dom-1',
        AnchorKey: `${slideId}::${regionId}`,
        AnchorLabel: `Slide 1 · Main`,
        QuotedText: '',
        Status: 'Open',
        AgentMode: 'edit',
        CreatedAt: '2026-11-15T10:00:00.000Z',
        Messages: [
          {
            DetailID: 'm-1',
            UserName: 'Alice',
            Role: 'User',
            Message: 'Please tighten the executive hook.',
            CreatedAt: '2026-11-15T10:00:00.000Z',
            Mentions: [],
          },
        ],
      },
    ];
    f.componentInstance.SharedSuggestions = [
      {
        SuggestionID: 'sug-dom-1',
        SlideID: slideId,
        Field: 'slide-title',
        AuthorID: 'agent-1',
        AuthorName: 'DeckAgent',
        OriginalText: f.componentInstance.ActiveSlide.Title,
        SuggestedText: 'Board Strategy Q4',
        Status: 'Pending',
        CreatedAt: '2026-11-15T10:05:00.000Z',
      },
    ];

    cdr.markForCheck();
    f.detectChanges();

    expect(query(f, '[data-testid="slides-nw1-drift-banner"]')).not.toBeNull();
    expect(query(f, '[data-testid="slides-nw1-drift-popover"]')?.textContent).toContain('+1 added');
    expect(query(f, '[data-testid="slides-nw1-hmac-verified"]')?.textContent).toContain('Signed by Alice');
    expect(query(f, '[data-testid="slides-room-reset-conflict-banner"]')).not.toBeNull();
    expect(query(f, '[data-testid="slides-comment-filter-slide-btn"]')).not.toBeNull();
    expect(query(f, '[data-testid="reply-input-slide-thread-conv-dom-1"]')).not.toBeNull();

    // Accept suggestion button updates active slide title
    const acceptBtn = query(f, '[data-testid="slides-accept-suggestion-sug-dom-1"]') as HTMLButtonElement | null;
    expect(acceptBtn).not.toBeNull();
    acceptBtn?.click();
    f.detectChanges();
    expect(f.componentInstance.ActiveSlide.Title).toBe('Board Strategy Q4');
  });

  it('isolates GuestSnapshotMode in Slides (P0-P3-4): skips Yjs connect & server permission/snapshot RPCs', async () => {
    const hasBackendSpy = vi.spyOn(DocumentCollaborationService.prototype, 'HasCollaborationBackend').mockReturnValue(true);
    const verifyServerSpy = vi.spyOn(DocumentCollaborationService.prototype, 'VerifyFrozenSnapshotOnServer');
    const resolvePermSpy = vi.spyOn(DocumentCollaborationService.prototype, 'ResolvePermissionsFromServer');
    const runViewSpy = vi.fn(async () => ({ Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '' }));
    const fakeProvider = {
      CurrentUser: new UserInfo(undefined, { ID: 'u-guest-1', Name: 'Signed In Visitor' }),
      RunView: runViewSpy,
    } as Partial<IMetadataProvider> as IMetadataProvider;

    const f = renderComponentFixture(SlideDeckArtifactViewerComponent, {
      imports: [
        FormsModule,
        CommentComposerComponent,
        CommentMentionTextComponent,
        SlidePluginViewerStubComponent,
      StubArtifactEmbedFrameComponent,
      StubUniversalEmbedPickerComponent,
        ArtifactAgentPresenceBarComponent,
        ArtifactCommandPaletteComponent,
        ArtifactAgentRegionIndicatorComponent,
      ],
      declarations: [SlideDeckArtifactViewerComponent, SlideMiniatureComponent, MjContextMenuComponent],
      providers: [{ provide: MJNotificationService, useValue: { CreateSimpleNotification: vi.fn() } }],
      inputs: {
        Provider: fakeProvider,
        GuestSnapshotMode: true,
        artifactVersion: makeSlideVersion(makeThreeSlideDeck(), 'art-slide-guest-1'),
        readonly: false,
      },
    });
    await f.whenStable();
    f.detectChanges();

    expect(f.componentInstance.AccessRevoked).toBe(false);
    expect(f.componentInstance.ConnectionStatus).toBe('local');
    expect(f.componentInstance.ResolvedPermissions).toBeNull();
    expect((f.nativeElement as HTMLElement).textContent ?? '').not.toContain('Access Revoked');
    expect(hasBackendSpy).not.toHaveBeenCalled();
    expect(verifyServerSpy).not.toHaveBeenCalled();
    expect(resolvePermSpy).not.toHaveBeenCalled();
    expect(runViewSpy).not.toHaveBeenCalled();
  });

  it('re-applies pre-init ViewMode/NavigationAnchor on deck init (NW-6) and replaces only OriginalText slice (NW-3)', () => {
    const deck = makeThreeSlideDeck();
    const slide2 = deck.Slides[1];
    const bodyRegion = slide2.Regions.find((r) => r.Label.toLowerCase().includes('body')) ?? slide2.Regions[0];
    bodyRegion.MarkdownContent = 'Keep bullet A\nbullet B\nKeep bullet C';

    const f = renderComponentFixture(SlideDeckArtifactViewerComponent, {
      imports: [
        FormsModule,
        CommentComposerComponent,
        CommentMentionTextComponent,
        SlidePluginViewerStubComponent,
      StubArtifactEmbedFrameComponent,
      StubUniversalEmbedPickerComponent,
        ArtifactAgentPresenceBarComponent,
        ArtifactCommandPaletteComponent,
        ArtifactAgentRegionIndicatorComponent,
      ],
      declarations: [SlideDeckArtifactViewerComponent, SlideMiniatureComponent, MjContextMenuComponent],
      providers: [{ provide: MJNotificationService, useValue: { CreateSimpleNotification: vi.fn() } }],
      inputs: {
        ViewMode: 'diff',
        NavigationAnchor: { SlideNumber: 2 },
        artifactVersion: makeSlideVersion(deck, ''),
        readonly: false,
      },
    });
    f.detectChanges();

    expect(f.componentInstance.WorkspaceMode).toBe('diff');
    expect(f.componentInstance.ActiveSlideIndex).toBe(1);

    // NW-3: SlideNumber fallback + slice-only replacement when OriginalText is present in MarkdownContent
    f.componentInstance.SharedSuggestions = [
      {
        SuggestionID: 'sug-slice-2',
        SlideID: '',
        SlideNumber: 2,
        RegionID: bodyRegion.RegionID,
        Field: 'region-markdown',
        AuthorID: 'agent-1',
        AuthorName: 'DeckAgent',
        OriginalText: 'bullet B',
        SuggestedText: 'bullet B revised',
        Status: 'Pending',
        CreatedAt: '2026-11-15T10:05:00.000Z',
      },
    ];
    f.componentInstance.AcceptSlideSuggestion(f.componentInstance.SharedSuggestions[0]);
    expect(f.componentInstance.ActiveSlide.Regions.find((r) => r.RegionID === bodyRegion.RegionID)?.MarkdownContent).toBe(
      'Keep bullet A\nbullet B revised\nKeep bullet C',
    );
  });

  it('renders the Option A floating slide design pill, layout/theme popover, and Cmd+K palette in DOM', () => {
    const f = makeDeckFixture({ readonly: false });
    f.componentInstance.ResolvedPermissions = {
      ArtifactID: 'art-slide-dom-1',
      CanRead: true,
      CanEdit: true,
      CanDelete: true,
      CanShare: false,
      Source: 'Owner',
      Reason: 'Owner access',
    };
    f.detectChanges();

    expect(query(f, '[data-testid="slides-floating-design-pill"]')).not.toBeNull();
    expect(query(f, '[data-testid="slides-design-popover"]')).toBeNull();

    (query(f, '[data-testid="slides-floating-layout-btn"]') as HTMLButtonElement).click();
    f.detectChanges();
    expect(query(f, '[data-testid="slides-design-popover"]')).not.toBeNull();

    (query(f, '[data-testid="slide-layout-opt-KpiStrip"]') as HTMLButtonElement).click();
    f.detectChanges();
    expect(f.componentInstance.ActiveSlide.Layout).toBe('KpiStrip');

    (query(f, '[data-testid="slides-cmdk-btn"]') as HTMLButtonElement).click();
    f.detectChanges();
    expect(query(f, '[data-testid="artifact-cmdk-dialog"]')).not.toBeNull();
  });

  it('P0 #1: projects frozen slide snapshots through viewer FLS in GetFrozenSnapshotForSlideBlock, GetDisplayRowsForBlock, and ExecuteSlideRegionBlock, failing closed when unresolved', async () => {
    const restrictedUser = new UserInfo();
    restrictedUser.ID = 'u-restricted-slide';
    restrictedUser.Name = 'Restricted Bob';

    const ordersEntity = {
      ID: 'e-orders-slide',
      Name: 'Orders',
      DisplayNameOrName: 'Orders',
      Fields: [
        { Name: 'OrderName', DisplayNameOrName: 'Order Name' },
        { Name: 'TotalAmount', DisplayNameOrName: 'Total Amount' },
        { Name: 'InternalMargin', DisplayNameOrName: 'Internal Margin' },
      ],
      FieldLevelSecurityApplies: true,
      EffectiveReadFieldSecurityApplies: true,
      GetDeniedReadFields: () => new Set(['internalmargin']),
      GetEffectiveDeniedReadFields: () => new Set(['internalmargin']),
    } as unknown as EntityInfo;

    const flsProvider = {
      CurrentUser: restrictedUser,
      Entities: [ordersEntity],
      EntityByName: (name: string) => (name === 'Orders' ? ordersEntity : undefined),
    } as unknown as IMetadataProvider;

    const frozenBlock: DocumentBlockSpec = {
      BlockID: 'blk-slide-fls-1',
      Kind: 'EntityView',
      Mode: 'Frozen',
      EntityName: 'Orders',
      FrozenSnapshot: {
        EntityName: 'Orders',
        FrozenAt: '2026-12-12T10:00:00.000Z',
        FrozenByUserID: 'u-admin',
        FrozenByUserName: 'Admin Alice',
        Columns: [
          { Name: 'OrderName', DisplayName: 'Order Name', Type: 'string' },
          { Name: 'TotalAmount', DisplayName: 'Total Amount', Type: 'number' },
          { Name: 'InternalMargin', DisplayName: 'Internal Margin', Type: 'number' },
        ],
        Rows: [{ OrderName: 'Acme Q4', TotalAmount: 95000, InternalMargin: 0.48 }],
        TotalRowCount: 1,
        SecurityWarningAcknowledged: true,
      },
    };

    const customDeck = SlideDeckEngine.Instance.CreateDefaultDeck('FLS Slide Deck', 'deck-fls-1');
    customDeck.Slides[0].Regions = [
      {
        RegionID: 'reg-fls-1',
        Label: 'Frozen Orders',
        Kind: 'mj-block',
        MarkdownContent: '',
        BlockSpec: frozenBlock,
      },
    ];

    // This case exercises field projection after provenance succeeds. C01 covers a denied signature.
    vi.spyOn(DocumentCollaborationService.prototype, 'IsFrozenSnapshotVerified').mockReturnValue(true);
    const f = makeDeckFixture({ readonly: false, customDeck, provider: flsProvider });
    const comp = f.componentInstance;

    const projectedSnap = comp.GetFrozenSnapshotForSlideBlock(frozenBlock);
    expect(projectedSnap?.Columns.map((c) => c.Name)).toEqual(['OrderName', 'TotalAmount']);
    expect(Object.prototype.hasOwnProperty.call(projectedSnap?.Rows[0] ?? {}, 'InternalMargin')).toBe(false);

    const displayRows = comp.GetDisplayRowsForBlock(frozenBlock);
    expect(displayRows.Columns.map((c) => c.Name)).toEqual(['OrderName', 'TotalAmount']);
    expect(Object.prototype.hasOwnProperty.call(displayRows.Rows[0] ?? {}, 'InternalMargin')).toBe(false);

    await comp.ExecuteSlideRegionBlock(customDeck.Slides[0].Regions[0], frozenBlock);
    const execState = comp.GetDisplayRowsForBlock(frozenBlock);
    expect(Object.prototype.hasOwnProperty.call(execState.Rows[0] ?? {}, 'InternalMargin')).toBe(false);

    // Unresolved entity metadata MUST fail closed (empty rows & columns)
    const unknownBlock: DocumentBlockSpec = {
      ...frozenBlock,
      BlockID: 'blk-slide-fls-unknown',
      EntityName: 'UnknownEntity',
      FrozenSnapshot: { ...frozenBlock.FrozenSnapshot!, EntityName: 'UnknownEntity' },
    };
    const blockedRows = comp.GetDisplayRowsForBlock(unknownBlock);
    expect(blockedRows.Columns).toEqual([]);
    expect(blockedRows.Rows).toEqual([]);
  });

  it('renders in-place WYSIWYG <del>/<ins> redlines on slide title and region, toggles Clean Preview, and supports manual Suggest Edit composer', () => {
    const deck = makeThreeSlideDeck();
    const slide1 = deck.Slides[0];
    slide1.Title = 'Sovereign AI Strategy 2026';
    const region = slide1.Regions[0];
    region.Kind = 'rich-text';
    region.MarkdownContent = 'Keep intro sentence. Swap models without rewrites.';

    const f = makeDeckFixture({ readonly: false, customDeck: deck });
    const comp = f.componentInstance;
    const cdr = f.debugElement.injector.get(ChangeDetectorRef);

    const initialTitleSug = {
      SuggestionID: 'sug-title-1',
      SlideID: slide1.SlideID,
      Field: 'slide-title' as const,
      AuthorID: 'agent-deck',
      AuthorName: 'DeckDesigner',
      OriginalText: 'Sovereign AI Strategy 2026',
      SuggestedText: 'Sovereign AI Strategy',
      Status: 'Pending' as const,
      CreatedAt: '2026-12-19T12:00:00.000Z',
    };
    const initialRegSug = {
      SuggestionID: 'sug-reg-1',
      SlideID: slide1.SlideID,
      RegionID: region.RegionID,
      Field: 'region-markdown' as const,
      AuthorID: 'agent-deck',
      AuthorName: 'DeckDesigner',
      OriginalText: 'Swap models without rewrites.',
      SuggestedText: 'Swap frontier models with zero lock-in.',
      Rationale: 'Punchier keynote framing.',
      Status: 'Pending' as const,
      CreatedAt: '2026-12-19T12:01:00.000Z',
    };
    comp.SharedSuggestions = [initialTitleSug, initialRegSug];
    comp.CollaborationSession?.SetSharedSuggestionRaw(
      initialTitleSug.SuggestionID,
      JSON.stringify(initialTitleSug),
    );
    comp.CollaborationSession?.SetSharedSuggestionRaw(
      initialRegSug.SuggestionID,
      JSON.stringify(initialRegSug),
    );
    comp.RightDrawerTab = 'comments';
    cdr.markForCheck();
    f.detectChanges();

    // Default is Suggesting View (ShowInlineRedlines = true)
    expect(comp.ShowInlineRedlines).toBe(true);
    expect(comp.GetPendingTitleSuggestion(slide1.SlideID)?.SuggestionID).toBe('sug-title-1');
    expect(comp.GetPendingRegionSuggestions(slide1.SlideID, region.RegionID)).toHaveLength(1);

    const titleRedline = query(f, '[data-testid="slide-title-inline-redline"]');
    expect(titleRedline).not.toBeNull();
    expect(titleRedline?.querySelector('del.mj-wysiwyg-del')?.textContent).toContain('2026');

    const regionRedline = query(f, `[data-testid="region-inline-redline-${region.RegionID}"]`);
    expect(regionRedline).not.toBeNull();
    expect(regionRedline?.textContent).toContain('Keep intro sentence.');
    expect(regionRedline?.querySelector('del.mj-wysiwyg-del')).not.toBeNull();
    expect(regionRedline?.querySelector('ins.mj-wysiwyg-ins')).not.toBeNull();

    const regionCard = query(f, `[data-testid="slide-region-${region.RegionID}"]`);
    expect(regionCard?.classList.contains('mj-slide-region--has-suggestion')).toBe(true);

    // Toggle to Clean Preview hides inline redlines on canvas stage
    const toggleBtn = query(f, '[data-testid="slides-redlines-toggle"]') as HTMLButtonElement;
    expect(toggleBtn).not.toBeNull();
    expect(toggleBtn.textContent).toContain('Suggesting View');
    toggleBtn.click();
    f.detectChanges();

    expect(comp.ShowInlineRedlines).toBe(false);
    expect(toggleBtn.textContent).toContain('Clean Preview');
    expect(query(f, '[data-testid="slide-title-inline-redline"]')).toBeNull();
    expect(query(f, `[data-testid="editable-slide-title"]`)).not.toBeNull();
    expect(query(f, `[data-testid="region-inline-redline-${region.RegionID}"]`)).toBeNull();

    // Open manual Suggest Edit composer on region and submit a human suggestion
    comp.OpenSuggestEditForRegion(slide1.SlideID, region.RegionID, region.MarkdownContent);
    f.detectChanges();
    expect(query(f, `[data-testid="region-suggest-composer-${region.RegionID}"]`)).not.toBeNull();
    comp.SuggestEditDraftText = 'Updated crisp keynote message.';
    comp.SuggestEditRationale = 'Shortened for board readability.';
    comp.SubmitSuggestEditForRegion();
    f.detectChanges();

    expect(comp.ShowInlineRedlines).toBe(true);
    expect(comp.GetPendingRegionSuggestions(slide1.SlideID, region.RegionID)).toHaveLength(2);
    expect(comp.SuggestEditTarget).toBeNull();
  });

  it('renders <mj-comment-composer>, <mj-comment-mention-text>, and status filter pills in comments drawer', () => {
    const f = makeDeckFixture({ readonly: false });
    const comp = f.componentInstance;
    const slideId = comp.ActiveSlide.SlideID;
    const regionId = comp.ActiveSlide.Regions[0].RegionID;
    const cdr = f.debugElement.injector.get(ChangeDetectorRef);

    comp.RightDrawerTab = 'comments';
    comp.AnchoredThreads = [
      {
        ConversationID: '11111111-1111-4111-8111-111111111101',
        AnchorKey: `${slideId}:${regionId}`,
        AnchorLabel: 'Slide 1 · Main',
        QuotedText: 'Slide 1',
        Status: 'Open',
        AgentMode: 'suggest',
        CreatedAt: '2026-12-19T12:00:00.000Z',
        Messages: [
          {
            DetailID: 'd-1',
            UserName: 'Sarah',
            Role: 'User',
            Message:
              '@{"type":"agent","id":"22222222-2222-4222-8222-222222222201","name":"DeckDesigner"} tighten this cc @{"type":"user","id":"33333333-3333-4333-8333-333333333301","name":"Alice"}',
            CreatedAt: '2026-12-19T12:00:00.000Z',
            Mentions: ['DeckDesigner'],
          },
        ],
      },
      {
        ConversationID: '11111111-1111-4111-8111-111111111102',
        AnchorKey: `${slideId}:${regionId}`,
        AnchorLabel: 'Slide 1 · Main',
        QuotedText: 'Slide 1',
        Status: 'Resolved',
        AgentMode: 'suggest',
        CreatedAt: '2026-12-19T11:00:00.000Z',
        Messages: [
          {
            DetailID: 'd-2',
            UserName: 'Bob',
            Role: 'User',
            Message: 'Already addressed.',
            CreatedAt: '2026-12-19T11:00:00.000Z',
            Mentions: [],
          },
        ],
      },
    ];
    cdr.markForCheck();
    f.detectChanges();

    // Unified composer and mention text pills render inside drawer
    expect(query(f, '[data-testid="slide-comments-drawer"] mj-comment-composer')).not.toBeNull();
    const mentionPills = (f.nativeElement as HTMLElement).querySelectorAll(
      '[data-testid="slide-comments-drawer"] mj-comment-mention-text .mj-comment-mention-pill',
    );
    expect(mentionPills.length).toBe(2);
    expect(mentionPills[0].textContent).toContain('@DeckDesigner');
    expect(mentionPills[1].textContent).toContain('@Alice');

    // Status filter pills: All (2), Open (1), Resolved (1)
    expect(comp.FilteredAnchoredThreads).toHaveLength(2);
    (query(f, '[data-testid="slides-comment-status-open-btn"]') as HTMLButtonElement).click();
    f.detectChanges();
    expect(comp.FilteredAnchoredThreads).toHaveLength(1);
    expect(comp.FilteredAnchoredThreads[0].Status).toBe('Open');

    (query(f, '[data-testid="slides-comment-status-resolved-btn"]') as HTMLButtonElement).click();
    f.detectChanges();
    expect(comp.FilteredAnchoredThreads).toHaveLength(1);
    expect(comp.FilteredAnchoredThreads[0].Status).toBe('Resolved');

    (query(f, '[data-testid="slides-comment-status-all-btn"]') as HTMLButtonElement).click();
    f.detectChanges();
    expect(comp.FilteredAnchoredThreads).toHaveLength(2);
  });

  it('dispatches @Agent (not @User) via InvokeAgentInCommentThread on BOTH initial comment create and reply, shows shimmer pill, and does not overwrite Deck in suggest mode', async () => {
    const convId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const agentId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const userId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const artEntityId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    const status$ = new Subject<string>();

    const convEntity = {
      ID: convId,
      NewRecord: vi.fn(),
      Save: vi.fn().mockResolvedValue(true),
      Delete: vi.fn().mockResolvedValue(true),
      Load: vi.fn().mockResolvedValue(true),
      AnchorMetadata: '',
      IsResolved: false,
      IsArchived: false,
      LatestResult: { Message: '' },
    };
    const detailEntity = {
      ID: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      NewRecord: vi.fn(),
      Save: vi.fn().mockResolvedValue(true),
      LatestResult: { Message: '' },
    };
    const currentUser = new UserInfo(undefined, { ID: userId, Name: 'Sarah Chen' });
    const artEntityInfo = new EntityInfo({
      ID: artEntityId,
      Name: 'MJ: Artifacts',
      DisplayName: 'Artifacts',
      SchemaName: '__mj',
      BaseTable: 'Artifact',
      Fields: [],
    });
    const provider = {
      CurrentUser: currentUser,
      Entities: [artEntityInfo],
      EntityByName: (name: string) => (name === 'MJ: Artifacts' ? artEntityInfo : undefined),
      GetEntityObject: vi.fn(async (name: string) =>
        name === 'MJ: Conversations' ? convEntity : detailEntity,
      ),
      RunView: vi.fn(async () => ({
        Success: true,
        Results: [],
        RowCount: 0,
        TotalRowCount: 0,
        ExecutionTime: 0,
        ErrorMessage: '',
      })),
      PushStatusUpdates: vi.fn(() => status$.asObservable()),
    } as unknown as IMetadataProvider;

    const invokeSpy = vi
      .spyOn(DocumentCollaborationService.prototype, 'InvokeAgentInCommentThread')
      .mockResolvedValue({
        HandledByServer: true,
        Success: true,
        SessionID: 'sess-slide-1',
        ConversationID: convId,
        AgentID: agentId,
        AgentName: 'DeckDesigner',
        Status: 'Started',
      });
    const legacySyncSpy = vi.spyOn(
      DocumentCollaborationService.prototype,
      'ExecuteAnchoredCommentAgentMention',
    );
    vi.spyOn(DocumentCollaborationService.prototype, 'ResolvePermissionsFromServer').mockResolvedValue({
      ArtifactID: '12345678-1234-4234-8234-123456789012',
      CanRead: true,
      CanEdit: true,
      CanDelete: true,
      CanShare: true,
      Source: 'Owner',
      Reason: 'Owner',
    });

    const f = renderComponentFixture(SlideDeckArtifactViewerComponent, {
      imports: [
        FormsModule,
        CommentComposerComponent,
        CommentMentionTextComponent,
        SlidePluginViewerStubComponent,
        StubArtifactEmbedFrameComponent,
        StubUniversalEmbedPickerComponent,
        ArtifactAgentPresenceBarComponent,
        ArtifactCommandPaletteComponent,
        ArtifactAgentRegionIndicatorComponent,
      ],
      declarations: [SlideDeckArtifactViewerComponent, SlideMiniatureComponent, MjContextMenuComponent],
      providers: [{ provide: MJNotificationService, useValue: { CreateSimpleNotification: vi.fn() } }],
      inputs: {
        Provider: provider,
        artifactVersion: makeSlideVersion(makeThreeSlideDeck(), '12345678-1234-4234-8234-123456789012'),
        readonly: false,
      },
    });
    const comp = f.componentInstance;
    const cdr = f.debugElement.injector.get(ChangeDetectorRef);
    f.detectChanges();
    comp.ResolvedPermissions = {
      ArtifactID: '12345678-1234-4234-8234-123456789012',
      CanRead: true,
      CanEdit: true,
      CanDelete: true,
      CanShare: true,
      Source: 'Owner',
      Reason: 'Owner',
    };
    comp.RightDrawerTab = 'comments';
    comp.WorkspaceMode = 'edit';
    const originalTitle = comp.ActiveSlide.Title;
    cdr.markForCheck();
    f.detectChanges();

    // 1) Initial comment with ONLY @User mention must NOT invoke agent
    const userOnlyEvent: CommentComposerSubmitEvent = {
      WireText: '@{"type":"user","id":"99999999-9999-4999-8999-999999999999","name":"Alice"} please review',
      PlainText: '@Alice please review',
      UserMentions: [{ Type: 'user', ID: '99999999-9999-4999-8999-999999999999', Name: 'Alice' }],
      AgentMentions: [],
      AgentMode: 'suggest',
    };
    await comp.SubmitSlideRegionComment(userOnlyEvent);
    expect(invokeSpy).not.toHaveBeenCalled();
    expect(legacySyncSpy).not.toHaveBeenCalled();

    // 2) Initial comment with @Agent + @User MUST dispatch ONLY @Agent via InvokeAgentInCommentThread
    const initialAgentEvent: CommentComposerSubmitEvent = {
      WireText:
        `@{"type":"agent","id":"${agentId}","name":"DeckDesigner"} tighten copy cc @{"type":"user","id":"99999999-9999-4999-8999-999999999999","name":"Alice"}`,
      PlainText: '@DeckDesigner tighten copy cc @Alice',
      UserMentions: [{ Type: 'user', ID: '99999999-9999-4999-8999-999999999999', Name: 'Alice' }],
      AgentMentions: [{ Type: 'agent', ID: agentId, Name: 'DeckDesigner' }],
      AgentMode: 'suggest',
    };
    await comp.SubmitSlideRegionComment(initialAgentEvent);
    f.detectChanges();

    expect(invokeSpy).toHaveBeenCalledTimes(1);
    expect(invokeSpy.mock.calls[0][0]).toMatchObject({
      ConversationID: convId,
      AgentID: agentId,
      AgentHandle: 'DeckDesigner',
      AgentMode: 'suggest',
      AnchorType: 'SlideRegion',
    });
    expect(legacySyncSpy).not.toHaveBeenCalled();

    // Calm shimmer pill visible while agent is executing
    const workingPill = query(f, `[data-testid="agent-working-pill-${convId}"]`);
    expect(workingPill).not.toBeNull();
    expect(workingPill?.textContent).toContain('DeckDesigner is working');

    // Completing agent run clears shimmer pill and does NOT overwrite Deck in suggest mode
    status$.next(
      JSON.stringify({
        resolver: 'CommentAgentResolver',
        data: { sessionId: 'sess-slide-1', type: 'complete', success: true },
      }),
    );
    await Promise.resolve();
    f.detectChanges();
    expect(query(f, `[data-testid="agent-working-pill-${convId}"]`)).toBeNull();
    expect(comp.ActiveSlide.Title).toBe(originalTitle);

    // 3) Reply with @Agent dispatches InvokeAgentInCommentThread (not ExecuteAnchoredCommentAgentMention)
    invokeSpy.mockClear();
    const createdThread = comp.AnchoredThreads[0];
    await comp.SubmitReplyToAnchoredSlideThread(createdThread, initialAgentEvent);
    expect(invokeSpy).toHaveBeenCalledTimes(1);
    expect(legacySyncSpy).not.toHaveBeenCalled();
    expect(comp.ActiveSlide.Title).toBe(originalTitle);
  });

  it('rolls back conversation via conv.Delete() when initial detail save fails', async () => {
    const convId = '11112222-3333-4444-8555-666677778888';
    const artEntityId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    const convDeleteSpy = vi.fn().mockResolvedValue(true);
    const convEntity = {
      ID: convId,
      NewRecord: vi.fn(),
      Save: vi.fn().mockResolvedValue(true),
      Delete: convDeleteSpy,
      AnchorMetadata: '',
      IsResolved: false,
      LatestResult: { Message: '' },
    };
    const failingDetailEntity = {
      ID: '',
      NewRecord: vi.fn(),
      Save: vi.fn().mockResolvedValue(false),
      LatestResult: { Message: 'Detail save rejected' },
    };
    const currentUser = new UserInfo(undefined, { ID: 'u-rb-1', Name: 'Alice' });
    const artEntityInfo = new EntityInfo({
      ID: artEntityId,
      Name: 'MJ: Artifacts',
      DisplayName: 'Artifacts',
      SchemaName: '__mj',
      BaseTable: 'Artifact',
      Fields: [],
    });
    const provider = {
      CurrentUser: currentUser,
      Entities: [artEntityInfo],
      EntityByName: (name: string) => (name === 'MJ: Artifacts' ? artEntityInfo : undefined),
      GetEntityObject: vi.fn(async (name: string) =>
        name === 'MJ: Conversations' ? convEntity : failingDetailEntity,
      ),
    } as unknown as IMetadataProvider;

    const f = renderComponentFixture(SlideDeckArtifactViewerComponent, {
      imports: [
        FormsModule,
        CommentComposerComponent,
        CommentMentionTextComponent,
        SlidePluginViewerStubComponent,
        StubArtifactEmbedFrameComponent,
        StubUniversalEmbedPickerComponent,
        ArtifactAgentPresenceBarComponent,
        ArtifactCommandPaletteComponent,
        ArtifactAgentRegionIndicatorComponent,
      ],
      declarations: [SlideDeckArtifactViewerComponent, SlideMiniatureComponent, MjContextMenuComponent],
      providers: [{ provide: MJNotificationService, useValue: { CreateSimpleNotification: vi.fn() } }],
      inputs: {
        Provider: provider,
        artifactVersion: makeSlideVersion(makeThreeSlideDeck(), '12345678-1234-4234-8234-123456789012'),
        readonly: false,
      },
    });
    const comp = f.componentInstance;
    comp.ResolvedPermissions = {
      ArtifactID: '12345678-1234-4234-8234-123456789012',
      CanRead: true,
      CanEdit: true,
      CanDelete: true,
      CanShare: true,
      Source: 'Owner',
      Reason: 'Owner',
    };
    await comp.SubmitSlideRegionComment({
      WireText: 'Hello world',
      PlainText: 'Hello world',
      UserMentions: [],
      AgentMentions: [],
      AgentMode: 'suggest',
    });

    expect(convDeleteSpy).toHaveBeenCalledTimes(1);
    expect(comp.AnchoredThreads).toHaveLength(0);
  });

  it('syncs IsResolved + AnchorMetadata.status while preserving restrictedFields and handles NavigationAnchor deep-links', async () => {
    const convId = '77777777-7777-4777-8777-777777777777';
    const artEntityInfo = new EntityInfo({
      ID: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
      Name: 'MJ: Artifacts',
      DisplayName: 'Artifacts',
      SchemaName: '__mj',
      BaseTable: 'Artifact',
      Fields: [],
    });
    const convEntity = {
      ID: convId,
      IsResolved: false,
      IsArchived: false,
      AnchorMetadata: JSON.stringify({
        slideId: 's-2',
        regionId: 'r-2',
        status: 'Open',
        restrictedFields: ['InternalMargin'],
      }),
      Load: vi.fn().mockResolvedValue(true),
      Save: vi.fn().mockResolvedValue(true),
      LatestResult: { Message: '' },
    };
    const provider = {
      CurrentUser: new UserInfo(undefined, { ID: 'u-sync-1', Name: 'Alice' }),
      Entities: [artEntityInfo],
      EntityByName: (name: string) => (name === 'MJ: Artifacts' ? artEntityInfo : undefined),
      GetEntityObject: vi.fn(async () => convEntity),
      RunView: vi.fn(async () => ({
        Success: true,
        Results: [],
        RowCount: 0,
        TotalRowCount: 0,
        ExecutionTime: 0,
        ErrorMessage: '',
      })),
    } as unknown as IMetadataProvider;
    vi.spyOn(DocumentCollaborationService.prototype, 'ResolvePermissionsFromServer').mockResolvedValue({
      ArtifactID: '12345678-1234-4234-8234-123456789012',
      CanRead: true,
      CanEdit: true,
      CanDelete: true,
      CanShare: true,
      Source: 'Owner',
      Reason: 'Owner',
    });

    const deck = makeThreeSlideDeck();
    const slide2 = deck.Slides[1];
    const slide2Region = slide2.Regions[0];

    const f = renderComponentFixture(SlideDeckArtifactViewerComponent, {
      imports: [
        FormsModule,
        CommentComposerComponent,
        CommentMentionTextComponent,
        SlidePluginViewerStubComponent,
        StubArtifactEmbedFrameComponent,
        StubUniversalEmbedPickerComponent,
        ArtifactAgentPresenceBarComponent,
        ArtifactCommandPaletteComponent,
        ArtifactAgentRegionIndicatorComponent,
      ],
      declarations: [SlideDeckArtifactViewerComponent, SlideMiniatureComponent, MjContextMenuComponent],
      providers: [{ provide: MJNotificationService, useValue: { CreateSimpleNotification: vi.fn() } }],
      inputs: {
        Provider: provider,
        artifactVersion: makeSlideVersion(deck, '12345678-1234-4234-8234-123456789012'),
        readonly: false,
      },
    });
    const comp = f.componentInstance;
    f.detectChanges();
    comp.AnchoredThreads = [
      {
        ConversationID: convId,
        AnchorKey: `${slide2.SlideID}:${slide2Region.RegionID}`,
        AnchorLabel: 'Slide 2 · Main',
        QuotedText: 'Second Slide',
        Status: 'Open',
        AgentMode: 'suggest',
        CreatedAt: '2026-12-19T12:00:00.000Z',
        Messages: [],
      },
    ];

    // Resolve updates IsResolved + AnchorMetadata.status while preserving restrictedFields
    await comp.ToggleResolveSlideThread(comp.AnchoredThreads[0]);
    expect(convEntity.IsResolved).toBe(true);
    expect(convEntity.IsArchived).toBe(false);
    const savedMeta = JSON.parse(convEntity.AnchorMetadata) as Record<string, unknown>;
    expect(savedMeta['status']).toBe('Resolved');
    expect(savedMeta['restrictedFields']).toEqual(['InternalMargin']);

    // Deep-link NavigationAnchor opens drawer, clears restrictive 'open' filter, jumps to Slide 2, focuses thread
    comp.RightDrawerTab = 'none';
    comp.CommentStatusFilter = 'open';
    comp.CommentFilterScope = 'slide';
    comp.SelectSlide(deck.Slides[0].SlideID);

    f.componentRef.setInput('NavigationAnchor', {
      SlideID: slide2.SlideID,
      ElementID: slide2Region.RegionID,
      ConversationID: convId,
      OpenComments: true,
    });
    f.detectChanges();

    expect(comp.RightDrawerTab).toBe('comments');
    expect(comp.ActiveSlideID).toBe(slide2.SlideID);
    expect(comp.CommentStatusFilter).toBe('all');
    expect(comp.FocusedThreadConversationID).toBe(convId);

    const threadCard = query(f, `[data-conversation-id="${convId}"]`);
    expect(threadCard).not.toBeNull();
    expect(threadCard?.classList.contains('active-card')).toBe(true);
    expect(threadCard?.classList.contains('anchor-pulse')).toBe(true);
  });
});

describe('Slides Studio logical canvas', () => {
  it.each(['16:9', '4:3'] as const)('scales a fixed %s canvas and keeps notes outside it', aspect => {
    const deck = makeThreeSlideDeck();
    deck.AspectRatio = aspect;
    const f = makeDeckFixture({ customDeck: deck });
    const viewport = query(f, '[data-testid="slide-viewport"]')!;
    const canvas = viewport.querySelector<HTMLElement>('[data-testid="active-slide-canvas"]')!;
    expect(canvas.style.width).toBe(aspect === '4:3' ? '960px' : '1280px');
    expect(canvas.style.height).toBe('720px');
    expect(canvas.querySelector('.mj-stage-motion > .mj-slide-scene')).not.toBeNull();
    const notes = query(f, '[data-testid="speaker-notes-panel"]')!;
    expect(notes.closest('.mj-stage-slot')).toBeNull();
    expect(viewport.contains(notes)).toBe(false);
    const button = query(f, '[data-testid="toggle-speaker-notes"]') as HTMLButtonElement;
    button.click();
    f.detectChanges();
    expect(query(f, '[data-testid="speaker-notes-panel"]')).toBeNull();
    button.click();
    f.detectChanges();
    expect(query(f, '[data-testid="speaker-notes-input"]')).not.toBeNull();
    f.componentInstance.SetWorkspaceMode('source');
    f.detectChanges();
    expect(query(f, '.mj-stage-slot')).toBeNull();
    f.componentInstance.SetWorkspaceMode('edit');
    f.detectChanges();
    expect(query(f, '.mj-stage-slot')).not.toBeNull();
  });

  it('M03 observes scale only for mounted or focused miniatures', () => {
    const observed = new Set<Element>();
    vi.stubGlobal('ResizeObserver', class {
      private slot?: Element;
      observe(slot: Element) { this.slot = slot; observed.add(slot); }
      disconnect() { if (this.slot) observed.delete(this.slot); }
    });
    let notify!: (entries: { target: Element; isIntersecting: boolean }[]) => void;
    const observe = vi.fn();
    const disconnect = vi.fn();
    vi.stubGlobal('IntersectionObserver', function (callback: typeof notify) {
      notify = callback;
      return { observe, unobserve: vi.fn(), disconnect };
    });
    const f = makeDeckFixture({ customDeck: makeThreeSlideDeck() });
    const slots = (f.nativeElement as HTMLElement).querySelectorAll('.mj-slides-filmstrip mj-slide-miniature');
    expect(observe).toHaveBeenCalledTimes(slots.length);
    const watched = () => [...observed].filter(slot => slot.matches('.mj-slide-miniature-frame')).length;
    expect(watched()).toBe(1);
    expect(slots[0].querySelector('.mj-slide-scene')).not.toBeNull();
    expect(slots[1].querySelector('.mj-slide-scene')).toBeNull();
    notify([{ target: slots[1], isIntersecting: true }]);
    f.detectChanges();
    expect(slots[1].querySelector('.mj-slide-scene')).not.toBeNull();
    expect(watched()).toBe(2);
    notify([{ target: slots[1], isIntersecting: false }]);
    f.detectChanges();
    expect(slots[1].querySelector('.mj-slide-scene')).toBeNull();
    expect(watched()).toBe(1);
    slots[2].closest<HTMLElement>('.mj-slides-thumbnail-card')!.focus();
    f.detectChanges();
    expect(watched()).toBe(2);
    f.destroy();
    expect(watched()).toBe(0);
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it('mounts inert real miniatures and flushes only the active editor when switching slides', () => {
    const f = makeDeckFixture();
    const viewer = f.componentInstance;
    const preview = query(f, '.mj-slides-thumbnail-card.active .mj-slide-miniature-frame')!;
    expect(preview.hasAttribute('inert')).toBe(true);
    expect(preview.getAttribute('aria-hidden')).toBe('true');
    expect(preview.querySelector('.mj-slide-scene[data-mode="thumbnail"]')).not.toBeNull();
    expect(preview.querySelector('[contenteditable], mj-artifact-embed-frame')).toBeNull();
    const stage = query(f, '[data-testid="slide-canvas-stage"]')!;
    const title = stage.querySelector<HTMLElement>('[data-testid="editable-slide-title"]')!;
    const editor = stage.querySelector<HTMLElement>('[data-testid^="editable-region-content-"]')!;
    preview.prepend(title.cloneNode(true), editor.cloneNode(true));
    title.innerText = 'Only the active title';
    editor.textContent = 'Only the active body';
    title.dispatchEvent(new Event('input'));
    title.dispatchEvent(new FocusEvent('blur'));
    editor.dispatchEvent(new Event('input'));
    viewer.SelectSlide(viewer.Deck.Slides[1].SlideID);
    expect(viewer.Deck.Slides[0].Title).toBe('Only the active title');
    expect(viewer.Deck.Slides[0].Regions[0].MarkdownContent).toBe('Only the active body');
    expect(document.querySelectorAll('#mj-slide-scene-styles')).toHaveLength(1);
  });

  it.each(['Title', 'SectionHeader'] as const)('renders branded %s art with no studio badge or placeholder logo', layout => {
    const deck = makeThreeSlideDeck();
    deck.Slides[0].Layout = layout;
    deck.Master.OrganizationName = 'Northstar';
    deck.Theme.LogoVariants = { ForDarkSurface: 'https://example.com/logo-on-dark.png' };
    const f = makeDeckFixture({ customDeck: deck });
    const stage = query(f, '.mj-slide-canvas-stage.mj-hero') as HTMLElement;
    expect(stage.style.getPropertyValue('--paper')).toBeTruthy();
    expect(stage.querySelector('img.deck-master-logo')?.getAttribute('src')).toBe(deck.Theme.LogoVariants.ForDarkSurface);
    expect(stage.querySelector('.mj-corner-accent svg')).not.toBeNull();
    expect(stage.querySelector('.fa-layer-group')).toBeNull();
    expect(stage.textContent).not.toContain('Brand Kit');
    if (layout === 'SectionHeader') expect(stage.querySelector('.mj-ordinal')?.textContent).toBe('01');
  });

  it('shows the next real scene and maps laser origin against the scaled canvas', () => {
    const f = makeDeckFixture();
    const viewer = f.componentInstance;
    viewer.EnterPresentationMode('presenter');
    f.detectChanges();
    expect(query(f, '[data-testid="presenter-next-slide-card"] .mj-slide-scene')).not.toBeNull();
    const canvas = query(f, '.mj-stage-canvas')!;
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue(new DOMRect(55, 80, 640, 360));
    viewer.ToggleLaserPointer();
    viewer.OnPresentShellPointerMove(new MouseEvent('mousemove', { clientX: 55, clientY: 80 }));
    f.detectChanges();
    expect([viewer.LaserPointerX, viewer.LaserPointerY]).toEqual([0, 0]);
    const laser = query(f, '.mj-stage-viewport [data-testid="present-laser-dot"]') as HTMLElement;
    expect(laser.style.left).toBe('0%');
    expect(laser.style.top).toBe('0%');
    viewer.EnterPresentationMode('present');
    f.detectChanges();
    expect(query(f, '[data-testid="slides-toolbar"]')).toBeNull();
    expect(query(f, '[data-testid="hud-audience-btn"]')).not.toBeNull();
    viewer.ExitPresentationMode();
  });

  it.each(['spill-notes', 'split', 'locked'])('protects content and slide identity during %s repair', action => {
    const deck = makeThreeSlideDeck();
    const first = deck.Slides[0];
    const narrative = ['First paragraph. '.repeat(60), 'Second paragraph. '.repeat(60)].join('\n\n').trim();
    first.Layout = 'TitleAndBody';
    first.Regions = [{ RegionID: 'detail', Kind: 'rich-text', Label: 'Detail', MarkdownContent: narrative, Locked: action === 'locked' }];
    const f = makeDeckFixture({ customDeck: deck });
    const viewer = f.componentInstance;
    const bar = query(f, '[data-testid="slide-overflow-repair-bar"]')!;
    const split = bar.querySelector<HTMLButtonElement>('[data-testid="slide-split"]')!;
    const spill = bar.querySelector<HTMLButtonElement>('[data-testid="slide-spill-notes"]')!;
    if (action === 'locked') {
      expect(split.disabled && spill.disabled).toBe(true);
      viewer.Repair('split');
      viewer.Repair('spill-to-notes');
      expect(viewer.ActiveSlide.Regions[0].MarkdownContent).toBe(narrative);
      return;
    }
    const count = viewer.Deck.Slides.length;
    const notes = viewer.ActiveSlide.SpeakerNotes;
    (action === 'split' ? split : spill).click();
    f.detectChanges();
    expect(viewer.ActiveSlide.SlideID).toBe(first.SlideID);
    expect(viewer.ActiveSlide.Regions[0].RegionID).toBe('detail');
    expect(viewer.Deck.Slides.length).toBe(count + Number(action === 'split'));
    const tail = action === 'split' ? viewer.Deck.Slides[1].Regions[0].MarkdownContent :
      viewer.ActiveSlide.SpeakerNotes.slice(notes.length + 2);
    expect(viewer.ActiveSlide.Regions[0].MarkdownContent + tail).toBe(narrative);
  });

  it('retains nested lists, links and quotes through editable Markdown', () => {
    const f = makeDeckFixture();
    const viewer = f.componentInstance;
    const region = viewer.ActiveSlide.Regions[0];
    const editor = document.createElement('div');
    editor.innerHTML = viewer.RenderRegionHtml('1. [Plan](https://example.com)\n   - **Nested**\n\n> *Review*');
    const event = new FocusEvent('blur');
    Object.defineProperty(event, 'target', { value: editor });
    viewer.OnSlideContentEditableInput(new Event('input'), region.RegionID);
    viewer.OnInlineRegionContentBlur(region, event);
    const result = viewer.ActiveSlide.Regions[0].MarkdownContent;
    expect(result).toContain('1. [Plan](https://example.com)\n   - **Nested**');
    expect(result).toContain('> *Review*');
  });
});

describe('Slide edit and repair integrity', () => {
  it('rejects duplicate slide IDs before writing to Yjs', () => {
    const v = makeDeckFixture({
      customDeck: makeThreeSlideDeck()
    }).componentInstance;
    const d = structuredClone(v.Deck);
    d.Slides[1].SlideID = d.Slides[0].SlideID;

    v.OnRawDeckJsonTextChange(JSON.stringify(d));

    expect(v.ApplyRawJsonSource()).toBe(false);
    expect(v.Deck.Slides).toHaveLength(d.Slides.length);
  });
  it('rejects normalized duplicate region IDs before writing to Yjs', () => {
    const v = makeDeckFixture({ customDeck: makeThreeSlideDeck() }).componentInstance;
    const d = structuredClone(v.Deck);
    const regions = d.Slides[0].Regions;
    regions.push({ ...regions[0], RegionID: ' ' + regions[0].RegionID.toUpperCase() + ' ' });
    const before = v.CollaborationSession!.GetContent();
    v.OnRawDeckJsonTextChange(JSON.stringify(d));
    expect(v.ApplyRawJsonSource()).toBe(false);
    expect(v.CollaborationSession!.GetContent()).toBe(before);
  });

  function denseDeck(): SlideDeckSpec {
    const deck = makeThreeSlideDeck();
    const source = ['First paragraph. '.repeat(60), 'Second paragraph. '.repeat(60)].join('\n\n').trim();
    deck.Slides[0].Layout = 'TitleAndBody';
    deck.Slides[0].Regions = [{ RegionID: 'detail', Kind: 'rich-text', Label: 'Detail', MarkdownContent: source }];
    return deck;
  }

  it('C02 preserves qualifications when switching back to Live', () => {
    const { customDeck } = chartFixture();
    const r = customDeck.Slides[0].Regions[0];
    r.MarkdownContent = 'Before.\n' + SerializeDocumentBlock(r.BlockSpec!) + '\nAfter.';
    const v = makeDeckFixture({ customDeck }).componentInstance;
    const current = v.ActiveSlide.Regions[0];
    v.UnfreezeSlideRegionBlock(current, current.BlockSpec!);
    expect(v.ActiveSlide.Regions[0].MarkdownContent).toMatch(/Before\.[\s\S]*After\./);
    expect(GetSlideRegionBlocks(v.ActiveSlide.Regions[0])[0].Mode).toBe('Live');
  });

  function annotatedChart() {
    const fixture = chartFixture();
    const region = fixture.customDeck.Slides[0].Regions[0];
    const first = region.BlockSpec!;
    const second = { ...first, BlockID: 'other' };
    region.MarkdownContent = ['Before.', SerializeDocumentBlock(first), 'Between.', SerializeDocumentBlock(second), 'After.'].join('\n');
    return { ...fixture, first, second };
  }

  it('C02 freezes only the targeted directive and keeps the structured mirror in sync', async () => {
    const { customDeck, chartProvider, first, second } = annotatedChart();
    const live: DocumentBlockSpec = { ...second, Mode: 'Live', FrozenSnapshot: undefined };
    const region = customDeck.Slides[0].Regions[0];
    const expected = region.MarkdownContent;
    region.MarkdownContent = expected.replace(SerializeDocumentBlock(second), () => SerializeDocumentBlock(live));
    vi.spyOn(DocumentCollaborationService.prototype, 'FreezeLiveBlockOnServer').mockResolvedValue({ Success: true, UpdatedSpec: second });
    const v = makeDeckFixture({ customDeck, provider: chartProvider }).componentInstance;
    await v.FreezeLiveBlock(v.ActiveSlide.Regions[0], live);
    expect(v.ActiveSlide.Regions[0].MarkdownContent).toBe(expected);
    expect(v.ActiveSlide.Regions[0].BlockSpec?.BlockID).toBe(first.BlockID);
  });

  it('C02 preserves every directive and qualification with fresh IDs on copy, paste and duplication', () => {
    const { customDeck } = annotatedChart();
    const v = makeDeckFixture({ customDeck }).componentInstance;
    const s = v.ActiveSlide;
    const region = s.Regions[0];
    v.CopySlideRegion(s.SlideID, region.RegionID);
    v.PasteIntoSlideRegion(s.SlideID, s.Regions[1].RegionID);
    v.DuplicateSlideRegion(s.SlideID, region.RegionID);
    v.OnDuplicateActiveSlide();
    const copies = [...v.Deck.Slides[0].Regions.slice(0, 3), ...v.ActiveSlide.Regions.slice(0, 3)];
    for (const copy of copies) {
      expect(copy.MarkdownContent).toMatch(/Before\.[\s\S]*Between\.[\s\S]*After\./);
      expect(GetSlideRegionBlocks(copy)).toHaveLength(2);
    }
    expect(new Set(copies.flatMap(GetSlideRegionBlocks).map(block => block.BlockID)).size).toBe(12);
  });

  it('C02 switches all frozen directives without collapsing their surrounding prose', () => {
    const { customDeck } = annotatedChart();
    const v = makeDeckFixture({ customDeck }).componentInstance;
    v.SwitchAllFrozenBlocksOnActiveSlideToLive();
    const result = v.ActiveSlide.Regions[0];
    expect(GetSlideRegionBlocks(result).map(block => block.Mode)).toEqual(['Live', 'Live']);
    expect(result.MarkdownContent).toMatch(/Before\.[\s\S]*Between\.[\s\S]*After\./);
    expect(result.MarkdownContent).not.toContain('FrozenSnapshot');
  });

  it('C02 ignores an in-flight freeze after clearing the target region', async () => {
    const { customDeck, chartProvider, first } = annotatedChart();
    const v = makeDeckFixture({ customDeck, provider: chartProvider }).componentInstance;
    const region = v.ActiveSlide.Regions[0];
    vi.spyOn(DocumentCollaborationService.prototype, 'FreezeLiveBlockOnServer').mockResolvedValue({ Success: true, UpdatedSpec: first });
    const pending = v.FreezeLiveBlock(region, { ...first, Mode: 'Live' });
    v.ClearSlideRegion(v.ActiveSlideID, region.RegionID);
    await pending;
    expect(v.ActiveSlide.Regions[0].BlockSpec).toBeUndefined();
    expect(v.ActiveSlide.Regions[0].MarkdownContent).toBe('');
  });

  it('H01 actually removes a cleared frozen block', () => {
    const { customDeck } = chartFixture();
    const v = makeDeckFixture({ customDeck }).componentInstance;
    const s = v.ActiveSlide;
    v.ClearSlideRegion(s.SlideID, s.Regions[0].RegionID);
    expect(v.ActiveSlide.Regions[0].BlockSpec).toBeUndefined();
    expect(v.ActiveSlide.Regions[0].Kind).toBe('rich-text');
    expect(v.ActiveSlide.Regions[0].MarkdownContent).toBe('');
  });

  it('H01 replaces all previous content fields on paste while retaining slot identity', () => {
    const { customDeck } = chartFixture();
    const v = makeDeckFixture({ customDeck }).componentInstance;
    const s = v.ActiveSlide;
    const [target, image, table] = s.Regions;
    v.CopySlideRegion(s.SlideID, table.RegionID);
    for (const destination of [target, image]) {
      v.PasteIntoSlideRegion(s.SlideID, destination.RegionID);
      const result = v.ActiveSlide.Regions.find(r => r.RegionID === destination.RegionID)!;
      expect(result.BlockSpec).toBeUndefined();
      expect(result.ImageUrl).toBeUndefined();
      expect(result).toMatchObject({ Label: destination.Label, MarkdownContent: table.MarkdownContent, Kind: 'table' });
    }
  });

  it('H02 preserves untouched table-cell link destinations', () => {
    const d = denseDeck();
    d.Slides[0].Regions[0].MarkdownContent =
      '|Claim|Amount|\n|---|---|\n' + '|\\*literal\\* [Market](https://example.org/a(b))|42|';
    const f = makeDeckFixture({ customDeck: d });
    const el = query(f, '[data-testid="editable-region-content-detail"]')!;
    el.querySelector('td:last-child')!.textContent = '43';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new FocusEvent('blur'));
    const v = f.componentInstance;
    const html = v.RenderRegionHtml(v.ActiveSlide.Regions[0].MarkdownContent);
    expect(html).toContain('href="https://example.org/a(b)"');
    expect(html).not.toContain('<em>literal</em>');
    expect(v.ActiveSlide.Regions[0].MarkdownContent).toContain('\\*literal\\* [Market](https://example.org/a(b))');
  });

  it('H02 escapes edited literal cell text and keeps balanced destinations on label edits', () => {
    const d = denseDeck();
    d.Slides[0].Regions[0].MarkdownContent = '|Claim|Amount|\n|---|---|\n|[Market](https://example.org/a(b))|42|';
    const f = makeDeckFixture({ customDeck: d });
    const el = query(f, '[data-testid="editable-region-content-detail"]')!;
    el.querySelector('a')!.textContent = 'Market [today]';
    el.querySelector('td:last-child')!.textContent = '*new* | [not](https://example.org)';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new FocusEvent('blur'));
    const v = f.componentInstance;
    const html = v.RenderRegionHtml(v.ActiveSlide.Regions[0].MarkdownContent);
    expect(html).toContain('href="https://example.org/a(b)"');
    expect(html).toContain('Market [today]');
    expect(html).toContain('*new* | [not](https://example.org)');
  });

  it.each(['', '> ', '- '])('H05 preserves references across mixed table and prose edits with definition prefix "%s"', prefix => {
    const d = denseDeck();
    d.Slides[0].Regions[0].MarkdownContent =
      'Before.\n\n|Claim|Amount|\n|---|---|\n|[Market][url]|42|\n\n' + prefix + '[url]: https://example.org/a(b)';
    const f = makeDeckFixture({ customDeck: d });
    const v = f.componentInstance;
    const el = query(f, '[data-testid="editable-region-content-detail"]')!;
    el.querySelector('p')!.textContent = 'After.';
    el.querySelector('td:last-child')!.textContent = '43';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new FocusEvent('blur'));
    const source = v.ActiveSlide.Regions[0].MarkdownContent;
    expect(source).toContain('After.');
    expect(source).toMatch(/\[Market\]\[url\]\s*\|\s*43/);
    expect(source).toContain('[url]: https://example.org/a(b)');
    expect(v.RenderRegionHtml(source)).toContain('href="https://example.org/a(b)"');
  });

  it.each([
    { title: '  Slide  ', layout: 'Title', input: '  Slide  ', expected: '  Slide  ', changed: false },
    { title: 'Three Slide Deck', layout: 'Title', input: '', expected: 'Three Slide Deck', changed: false },
    { title: 'Clear this', layout: 'Blank', input: '', expected: '', changed: true },
  ] as const)('M08 restores or clears "$title" on $layout slide blur', ({ title, layout, input, expected, changed }) => {
    const d = makeThreeSlideDeck();
    Object.assign(d.Slides[0], { Title: title, Layout: layout });
    const f = makeDeckFixture({ customDeck: d });
    const v = f.componentInstance;
    const el = query(f, '[data-testid="editable-slide-title"]') as HTMLElement;
    for (const value of ['Temporary value', input]) {
      el.textContent = value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
    el.dispatchEvent(new FocusEvent('blur'));
    expect(el.textContent).toBe(expected);
    expect(v.ActiveSlide.Title).toBe(expected);
    expect(v.HasUnsavedChanges).toBe(changed);
  });

  it('M08 immediately reflects the required title back to the rendered editor after clearing it', () => {
    const f = makeDeckFixture({ customDeck: makeThreeSlideDeck() });
    const el = query(f, '[data-testid="editable-slide-title"]') as HTMLElement;
    el.innerText = '';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new FocusEvent('blur'));
    expect(el.innerText).toBe('Three Slide Deck');
    expect(f.componentInstance.HasUnsavedChanges).toBe(false);
  });

  it('H02 edits the actual reference-linked table and leaves an identical fenced example untouched', () => {
    const d = denseDeck();
    const table = '|Claim|Amount|\n|---|---|\n|[Market][url]|42|';
    const example = '~~~\n' + table + '\n~~~';
    d.Slides[0].Regions[0].MarkdownContent = example + '\n\n' + table + '\n\n[url]: https://example.org/a(b)';
    const f = makeDeckFixture({ customDeck: d });
    const el = query(f, '[data-testid="editable-region-content-detail"]')!;
    el.querySelector('td:last-child')!.textContent = '43';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new FocusEvent('blur'));
    const v = f.componentInstance;
    const source = v.ActiveSlide.Regions[0].MarkdownContent;
    expect(source.startsWith(example)).toBe(true);
    expect(source).toMatch(/\[Market\]\[url\]\s*\|\s*43/);
    expect(v.RenderRegionHtml(source)).toContain('href="https://example.org/a(b)"');
  });

  it('H03 rejects deleting a slide with a locked region without publishing or throwing', () => {
    const d = denseDeck();
    Object.assign(d.Slides[0].Regions[0], { Locked: true, LockedByUserID: 'other' });
    const viewer = makeDeckFixture({ customDeck: d }).componentInstance;
    const before = viewer.Deck;
    viewer.DeleteSlideById(viewer.ActiveSlideID);
    expect(viewer.Deck).toBe(before);
    expect(viewer.StatusBannerMessage).toMatch(/lock/i);
  });

  it.each(['insert', 'duplicate'])('M09 publishes the retained blank and %s in one update after concurrent deletion', operation => {
    const deck = makeThreeSlideDeck();
    deck.Slides = deck.Slides.slice(0, 2);
    const viewer = makeDeckFixture({ customDeck: deck }).componentInstance;
    const alice = viewer.CollaborationSession!;
    const bob = new DocumentCollaborationSession('shared', '', { id: 'bob', name: 'Bob' });
    try {
      Y.applyUpdate(bob.Doc, Y.encodeStateAsUpdate(alice.Doc), 'remote');
      alice.DeleteSlideFromDeck(deck.Slides[0].SlideID);
      bob.DeleteSlideFromDeck(deck.Slides[1].SlideID);
      Y.applyUpdate(alice.Doc, Y.encodeStateAsUpdate(bob.Doc), 'remote');
      Y.applyUpdate(bob.Doc, Y.encodeStateAsUpdate(alice.Doc), 'remote');
      expect(alice.Doc.getMap('slidesById').size).toBe(0);
      expect(viewer.ActiveSlideID).toBe('blank-after-delete');

      const updates: Uint8Array[] = [];
      alice.Doc.on('update', update => updates.push(update));
      if (operation === 'insert') viewer.InsertSlideAfter();
      else viewer.DuplicateSlideById(viewer.ActiveSlideID);
      const ids = ['blank-after-delete', viewer.ActiveSlideID];
      expect(viewer.Deck.Slides.map(slide => slide.SlideID)).toEqual(ids);
      for (const update of updates) Y.applyUpdate(bob.Doc, update, 'remote');
      expect(bob.Doc.getArray('slideOrder').toArray()).toEqual(ids);
      expect(new Set(bob.Doc.getMap('slidesById').keys())).toEqual(new Set(ids));
      expect(SlideDeckEngine.Instance.ParseDeckSpec(bob.GetContent()).Slides.map(s => s.SlideID)).toEqual(ids);
      expect(updates).toHaveLength(1);
    } finally {
      bob.Destroy();
    }
  });

  it('H03 keeps downstream locked slides in position on insert', () => {
    const d = makeThreeSlideDeck();
    d.Slides[1].Locked = true;
    d.Slides[1].LockedByUserID = 'other';
    const lockedID = d.Slides[1].SlideID;
    const v = makeDeckFixture({ customDeck: d }).componentInstance;
    v.InsertSlideAfter('TitleAndBody');
    expect(v.Deck.Slides[1].SlideID).toBe(lockedID);
  });

  const structuralCommands: Record<string, (viewer: SlideDeckArtifactViewerComponent) => void> = {
    add: v => v.OnAddSlide(),
    duplicate: v => v.OnDuplicateActiveSlide(),
    delete: v => v.OnDeleteActiveSlide(),
    move: v => v.OnMoveSlide(v.ActiveSlideID, 1),
    edge: v => v.MoveSlideToEdge(v.ActiveSlideID, 'end'),
    drop: v => {
      v.DraggingSlideID = v.ActiveSlideID;
      v.OnSlideDrop(v.Deck.Slides[1].SlideID, new Event('drop') as DragEvent);
    },
  };

  it.each(Object.keys(structuralCommands))('H03 rejects %s before shifting a locked slide or changing focus', command => {
    const deck = makeThreeSlideDeck();
    Object.assign(deck.Slides[1], { Locked: true, LockedByUserID: 'other' });
    const v = makeDeckFixture({ customDeck: deck }).componentInstance;
    const before = v.Deck;
    const active = v.ActiveSlideID;
    structuralCommands[command](v);
    expect(v.ActiveSlideID).toBe(active);
    expect(v.Deck).toBe(before);
    expect(v.StatusBannerMessage).toMatch(/lock/i);
  });

  it('H04 does not relocate a composing title on insert', () => {
    const f = makeDeckFixture({ customDeck: makeThreeSlideDeck() });
    const v = f.componentInstance;
    const first = v.ActiveSlideID;
    const el = query(f, '[data-testid="editable-slide-title"]') as HTMLElement;
    el.focus();
    el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    el.innerText = '東京';
    el.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }));
    v.InsertSlideAfter('TitleAndBody');
    expect(v.ActiveSlideID).toBe(first);
    for (const command of Object.values(structuralCommands)) command(v);
    el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '東京' }));
    el.dispatchEvent(new FocusEvent('blur'));
    expect(v.Deck.Slides[0]).toMatchObject({ Title: '東京', SlideID: first });
    expect(v.Deck.Slides[1].Title).not.toBe('東京');
  });

  it('H04 commits IME to the original field even after blur and a changed selection', () => {
    const f = makeDeckFixture({ customDeck: denseDeck() });
    const v = f.componentInstance;
    const next = v.Deck.Slides[1];
    const el = query(f, '[data-testid="editable-slide-subtitle"]') as HTMLElement;
    el.focus();
    el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    el.innerText = '東京';
    el.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }));
    el.dispatchEvent(new FocusEvent('blur'));
    v.ActiveSlideID = next.SlideID;
    el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '東京' }));
    expect(v.Deck.Slides[0].Subtitle).toBe('東京');
    expect(v.Deck.Slides[1].Subtitle).toBe(next.Subtitle);
  });

  it.each(['.mj-slide-title-editable', '.mj-slide-subtitle-editable', '[data-testid="editable-region-content-detail"]',
    '.mj-slide-big-number-value', '.mj-slide-big-number-label', '.mj-slide-big-number-delta', '.mj-slide-quote-cite'])(
    'M07 clears dirty state after restoring %s on blur', selector => {
      const deck = denseDeck();
      const region = deck.Slides[0].Regions[0];
      region.MarkdownContent = 'Original';
      deck.Slides[0].Subtitle = 'Subtitle';
      if (selector.includes('big-number')) {
        deck.Slides[0].Layout = 'BigNumber';
        Object.assign(region, { Kind: 'big-number', BigNumberLabel: 'Sales', BigNumberValue: '42', BigNumberDelta: '+2' });
      } else if (selector.includes('quote')) {
        deck.Slides[0].Layout = 'Quote';
        Object.assign(region, { Kind: 'quote', QuoteAttribution: 'Sponsor' });
      }
      const f = makeDeckFixture({ customDeck: deck });
      const v = f.componentInstance;
      const el = query(f, selector) as HTMLElement;
      expect(v.HasUnsavedChanges).toBe(false);
      el.focus();
      const text = el.innerText ?? el.textContent ?? '';
      const html = el.innerHTML;
      el.innerText = 'Temporary';
      el.dispatchEvent(new Event('input', { bubbles: true }));
      expect(v.HasUnsavedChanges).toBe(true);
      el.innerText = text;
      el.innerHTML = html;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new FocusEvent('blur'));
      expect(v.HasUnsavedChanges).toBe(false);
    },
  );

  it('C04 preserves an untouched Markdown table on blur', () => {
    const deck = makeThreeSlideDeck();
    const source = '|Q|USD|\n|---|---|\n|Q1|42|';
    deck.Slides[0].Regions = [{ RegionID: 'r', Kind: 'rich-text', Label: '', MarkdownContent: source }];
    const f = makeDeckFixture({ customDeck: deck });
    const el = query(f, '[data-testid="editable-region-content-r"]')!;
    el.dispatchEvent(new FocusEvent('blur'));
    expect(f.componentInstance.ActiveSlide.Regions[0].MarkdownContent).toBe(source);
  });

  it('C04 preserves cell boundaries, escaped pipes and formatting after table edits', () => {
    const deck = denseDeck();
    deck.Slides[0].Regions[0].MarkdownContent = '|Q|USD|\n|---|---:|\n|**Q1**|42|';
    const f = makeDeckFixture({ customDeck: deck });
    const el = query(f, '[data-testid="editable-region-content-detail"]')!;
    el.dispatchEvent(new FocusEvent('focus'));
    el.querySelector('td:last-child')!.textContent = '43 | 44';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new FocusEvent('blur'));
    const source = f.componentInstance.ActiveSlide.Regions[0].MarkdownContent;
    expect(source).toMatch(/\|\s*Q\s*\|\s*USD\s*\|\n\|---\|---:\|/);
    expect(source).toContain('**Q1**');
    expect(source).toContain('43 \\| 44');
    expect(f.componentInstance.RenderRegionHtml(source)).toContain('43 | 44');
  });

  it.each([1, 3])('C08 preserves Bob’s concurrent slide 2 edit when Alice repairs slide 1 (client %i)', aliceID => {
    const f = makeDeckFixture({ customDeck: denseDeck() });
    const viewer = f.componentInstance;
    const alice = viewer.CollaborationSession!;
    const bob = new DocumentCollaborationSession('shared', '', { id: 'bob', name: 'Bob' });
    try {
      alice.Doc.clientID = aliceID;
      bob.Doc.clientID = 2;
      Y.applyUpdate(bob.Doc, Y.encodeStateAsUpdate(alice.Doc), 'remote');
      const original = viewer.Deck;
      const edited = { ...original.Slides[1], Title: 'Bob edited slide 2' };
      const changes: string[] = [];
      alice.Doc.getMap<string>('slidesById').observe(event => changes.push(...event.keysChanged));
      viewer.Repair('split');
      const repaired = viewer.Deck.Slides.slice(0, 2);
      expect(viewer.Deck.Slides.length).toBe(original.Slides.length + 1);
      expect.soft(changes.sort()).toEqual(repaired.map(s => s.SlideID).sort());
      expect.soft(alice.ContentText.toString()).toEqual(alice.GetContent());
      bob.UpdateSlideInDeck(edited);
      const updateA = Y.encodeStateAsUpdate(alice.Doc);
      const updateB = Y.encodeStateAsUpdate(bob.Doc);
      Y.applyUpdate(alice.Doc, updateB, 'remote');
      Y.applyUpdate(bob.Doc, updateA, 'remote');
      expect(alice.ContentText.toString()).toBe(alice.GetContent());
      expect(bob.ContentText.toString()).toBe(bob.GetContent());
      expect(() => JSON.parse(alice.ContentText.toString())).not.toThrow();
      const convergedA = SlideDeckEngine.Instance.ParseDeckSpec(alice.GetContent());
      const convergedB = SlideDeckEngine.Instance.ParseDeckSpec(bob.GetContent());
      expect(convergedA.Slides.find(s => s.SlideID === edited.SlideID)?.Title).toBe(edited.Title);
      expect(convergedB.Slides).toEqual(convergedA.Slides);
      expect(convergedA.Slides[1].SlideID).toBe(repaired[1].SlideID);
    } finally {
      bob.Destroy();
    }
  });

  it('H02 refuses to shift a downstream locked slide during split', () => {
    const deck = denseDeck();
    deck.Slides[1].Locked = true;
    deck.Slides[1].LockedByUserID = 'someone-else';
    const viewer = makeDeckFixture({ customDeck: deck }).componentInstance;
    const before = SlideDeckEngine.Instance.SerializeDeckSpec(viewer.Deck);
    viewer.Repair('split');
    expect(SlideDeckEngine.Instance.SerializeDeckSpec(viewer.Deck)).toBe(before);
    expect(viewer.StatusBannerMessage).toMatch(/locked/i);
  });

  it('H02 isolates a repair from typing on both sides of undo and redo', () => {
    const viewer = makeDeckFixture({ customDeck: denseDeck() }).componentInstance;
    viewer.OnSpeakerNotesChange('Typing immediately before repair');
    const before = viewer.Deck.Slides;
    viewer.Repair('split');
    const after = viewer.Deck.Slides;
    expect(after).toHaveLength(before.length + 1);
    viewer.OnSpeakerNotesChange('Typing immediately after repair');
    viewer.UndoDeck();
    expect(viewer.Deck.Slides).toEqual(after);
    viewer.UndoDeck();
    expect(viewer.Deck.Slides).toEqual(before);
    viewer.RedoDeck();
    expect(viewer.Deck.Slides).toEqual(after);
  });

  it('H03 previews targeted movement before preserving the primary comment anchor', () => {
    const f = makeDeckFixture({ customDeck: denseDeck() });
    const viewer = f.componentInstance;
    const id = viewer.ActiveSlide.SlideID;
    viewer.OnFocusSlideElement(id, 'detail');
    const preview = query(f, '[data-testid="slide-overflow-repair-bar"]')!;
    expect(preview.textContent).toContain('Distribute across 2 slides');
    expect(preview.textContent).toContain('Move supporting detail to speaker notes');
    expect(preview.textContent).toContain('Second paragraph.');
    viewer.Repair('split');
    expect(viewer.ActiveSlide.SlideID).toBe(id);
    expect(viewer.ActiveSlide.Regions[0].RegionID).toBe('detail');
    expect(viewer.PendingAnchorKey).toBe(id + ':detail');
  });

  it('H03 never moves unrelated body text for headline overflow', () => {
    const deck = denseDeck();
    deck.Slides[0].Title = 'A'.repeat(150);
    deck.Slides[0].Regions[0].MarkdownContent = 'Point. Detail.';
    const viewer = makeDeckFixture({ customDeck: deck }).componentInstance;
    const before = viewer.Deck;
    expect(viewer.CanRepair('spill-to-notes')).toBe(false);
    viewer.Repair('split');
    viewer.Repair('spill-to-notes');
    expect(viewer.Deck).toBe(before);
  });

  it('H04 keeps non-Latin composition intact through Enter and attempted navigation', async () => {
    const f = makeDeckFixture({ customDeck: denseDeck() });
    const viewer = f.componentInstance;
    const heading = query(f, '[data-testid="editable-slide-title"]') as HTMLElement;
    const blur = vi.spyOn(heading, 'blur');
    const count = viewer.Deck.Slides.length;
    const [first, next] = viewer.Deck.Slides;
    const earlyEnter = new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, cancelable: true });
    viewer.OnInlineHeadingEnter(earlyEnter);
    expect(earlyEnter.defaultPrevented).toBe(false);
    heading.focus();
    heading.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    heading.innerText = '東京';
    heading.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }));
    const enter = new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, cancelable: true, bubbles: true });
    heading.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(false);
    expect(blur).not.toHaveBeenCalled();
    viewer.SelectSlide(next.SlideID);
    viewer.Repair('split');
    viewer.SetWorkspaceMode('source');
    await viewer.EnterPresentationMode('presenter');
    expect(viewer.ActiveSlideID).toBe(first.SlideID);
    expect(viewer.WorkspaceMode).toBe('edit');
    expect(viewer.Deck.Slides).toHaveLength(count);
    heading.innerText = '東京会議';
    heading.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '東京会議' }));
    viewer.SelectSlide(next.SlideID);
    expect(viewer.ActiveSlideID).toBe(next.SlideID);
    expect(viewer.Deck.Slides[0].Title).toBe('東京会議');
  });

  it('C14 rejects a numeric title without replacing the active deck', () => {
    const viewer = makeDeckFixture().componentInstance;
    viewer.SetWorkspaceMode('source');
    const previous = viewer.Deck;
    viewer.OnRawDeckJsonTextChange('{"Slides":[{"Title":42}]}');
    expect(viewer.ApplyRawJsonSource()).toBe(false);
    expect(viewer.RawJsonErrorMessage).toContain('Slides[0].Title must be a string');
    expect(viewer.Deck).toBe(previous);
    expect(viewer.WorkspaceMode).toBe('source');
  });
});

function chartFixture() {
    const customDeck = SlideDeckEngine.Instance.CreateDefaultDeck('Visual Fidelity Deck', 'deck-dom-vis');
    customDeck.AspectRatio = '4:3';
    customDeck.Slides[0].Title = '';
    customDeck.Slides[0].Subtitle = '';
    customDeck.Slides[0].Regions = [
      {
        RegionID: 'reg-chart-1',
        Label: 'Quarterly Chart',
        Kind: 'mj-block',
        MarkdownContent: '',
        BlockSpec: {
          BlockID: 'blk-svg-chart',
          Kind: 'EntityView',
          Mode: 'Frozen',
          Title: 'Revenue Bar Chart',
          EntityName: 'MJ: Artifacts',
          DisplayMode: 'chart',
          ChartType: 'bar',
          FrozenSnapshot: {
            EntityName: 'MJ: Artifacts',
            Columns: [
              { Name: 'Quarter', DisplayName: 'Quarter', Type: 'nvarchar' },
              { Name: 'ARR', DisplayName: 'ARR', Type: 'decimal' },
            ],
            Rows: [
              { Quarter: 'Q1', ARR: 120 },
              { Quarter: 'Q2', ARR: 185 },
            ],
            TotalRowCount: 2,
            FrozenAt: '2026-11-15T10:00:00.000Z',
            FrozenByUserID: 'u-1',
            FrozenByUserName: 'Alice',
            SecurityWarningAcknowledged: true,
          },
        },
      },
      {
        RegionID: 'reg-img-1',
        Label: 'Safe Image',
        Kind: 'image',
        MarkdownContent: '',
        ImageUrl: 'https://cdn.example.com/diagram.png',
        ImageAlt: 'Architecture Diagram',
      },
      {
        RegionID: 'reg-tbl-1',
        Label: 'Pipe Table',
        Kind: 'table',
        MarkdownContent: '| Item | Status |\n|---|---|\n| Auth | Complete |',
      },
    ];

    const chartUser = new UserInfo();
    chartUser.ID = 'u-1';
    chartUser.Name = 'Alice';
    const artifactsEntity = new EntityInfo({
      ID: 'e-art-1',
      Name: 'MJ: Artifacts',
      DisplayName: 'Artifacts',
      SchemaName: '__mj',
      BaseTable: 'Artifact',
      Fields: [
        { Name: 'Quarter', DisplayName: 'Quarter', Type: 'nvarchar' },
        { Name: 'ARR', DisplayName: 'ARR', Type: 'decimal' },
      ],
    });
    const chartProvider = {
      CurrentUser: chartUser,
      Entities: [artifactsEntity],
      EntityByName: (n: string) => (n === 'MJ: Artifacts' ? artifactsEntity : undefined),
    } as Partial<IMetadataProvider> as IMetadataProvider;

    return { customDeck, chartProvider };
}

function popup(viewer: SlideDeckArtifactViewerComponent) {
  const frame = document.createElement('iframe');
  document.body.append(frame);
  Object.defineProperty(frame.contentWindow, 'ResizeObserver', {
    value: class { observe() {} disconnect() {} },
  });
  vi.spyOn(window, 'open').mockReturnValue(frame.contentWindow);
  viewer.OpenAudienceStageWindow();
  return frame;
}

describe('Slides display boundaries', () => {
  it('C01 withholds denied SVG on stage, miniature, Present and Audience', async () => {
    const { customDeck, chartProvider } = chartFixture();
    const f = makeDeckFixture({ customDeck, provider: chartProvider });
    const viewer = f.componentInstance;
    const region = viewer.ActiveSlide.Regions[0];
    const decision = vi.spyOn(viewer, 'IsSnapshotVerified').mockReturnValue(true);
    expect(viewer.ChartHtml(region.BlockSpec!, region)).not.toBe('');
    decision.mockReturnValue(false);
    expect.soft(viewer.ChartHtml(region.BlockSpec!, region)).toBe('');
    viewer.PreVerifiedFrozenSnapshots = { [region.BlockSpec!.BlockID]: { Verified: false } };
    f.detectChanges();
    expect.soft(query(f, 'svg.mj-slide-chart-svg')).toBeNull();
    await viewer.EnterPresentationMode('present');
    f.detectChanges();
    const frame = popup(viewer);
    try {
      expect(query(f, '.mj-slide-canvas-stage svg.mj-slide-chart-svg')).toBeNull();
      expect(query(f, '.mj-slide-canvas-stage')?.textContent).toMatch(/unverified|restricted/i);
      expect(frame.contentDocument?.querySelector('svg.mj-slide-chart-svg')).toBeNull();
    } finally { frame.remove(); }
  });

  it('M01 maps public guest provenance to two independent approvals in one region', () => {
    const { customDeck, chartProvider } = chartFixture();
    const first = customDeck.Slides[0];
    const region = first.Regions[0];
    const blocks = [region.BlockSpec!, { ...region.BlockSpec!, BlockID: 'extra' }];
    region.MarkdownContent = blocks.map(block => SerializeDocumentBlock(block)).join('\n');
    const f = makeDeckFixture({ customDeck, provider: chartProvider });
    const viewer = f.componentInstance;
    viewer.GuestSnapshotMode = true;
    const provenance = blocks.map(block => ({
      TargetType: 'SlideRegion' as const, TargetID: region.RegionID, BlockID: block.BlockID,
      SlideID: first.SlideID, RegionID: region.RegionID, SnapshotVerified: true,
      FrozenByUserName: 'Alice', FrozenAt: '2026-01-01',
    }));
    const keys = blocks.map(block => [first.SlideID, region.RegionID, block.BlockID].join(':'));
    viewer.PreVerifiedFrozenSnapshots = MapGuestSnapshotDecisions(provenance);
    const context = () => viewer['collectExportVerificationContext'](viewer.Deck);
    expect(context().VerifiedBlockIds).toEqual(new Set(keys));
    viewer.PreVerifiedFrozenSnapshots = MapGuestSnapshotDecisions([...provenance, { ...provenance[1], SnapshotVerified: false }]);
    expect(context().VerifiedBlockIds).toEqual(new Set([keys[0]]));
    expect(context().DeniedBlockIds.has(keys[1])).toBe(true);
    viewer.PreVerifiedFrozenSnapshots = { [first.SlideID + ':' + region.RegionID]: { Verified: true } };
    expect(context().VerifiedBlockIds.size).toBe(0);
  });

  it('C02 confines guest decisions to the approved occurrence and checks all directives', async () => {
    const { customDeck, chartProvider } = chartFixture();
    const first = customDeck.Slides[0];
    first.Layout = 'TitleAndBody';
    first.Regions = [first.Regions[0]];
    const region = first.Regions[0];
    const second = structuredClone(first);
    second.SlideID = 'other';
    second.Regions[0].BlockSpec!.FrozenSnapshot!.Rows[0].Quarter = 'Withheld';
    const extra = { ...second.Regions[0].BlockSpec!, BlockID: 'extra' };
    second.Regions[0].MarkdownContent = SerializeDocumentBlock(extra);
    customDeck.Slides = [first, second];
    const f = makeDeckFixture({ customDeck, provider: chartProvider });
    const viewer = f.componentInstance;
    const key = first.SlideID + ':' + region.RegionID + ':' + region.BlockSpec!.BlockID;
    viewer.PreVerifiedFrozenSnapshots = {
      [key]: { Verified: true },
      ['other:' + region.RegionID + ':extra']: { Verified: false },
    };
    const context = viewer['collectExportVerificationContext'](viewer.Deck);
    expect(context.VerifiedBlockIds).toEqual(new Set([key]));
    expect(context.DeniedBlockIds.has('other:' + region.RegionID + ':extra')).toBe(true);
    await viewer.EnterPresentationMode('presenter');
    const frame = popup(viewer);
    try {
      f.detectChanges();
      expect(query(f, '.mj-slide-canvas-stage svg.mj-slide-chart-svg')).toBeTruthy();
      expect(frame.contentDocument?.querySelector('.mj-slide-chart-svg')).toBeTruthy();
      viewer.SelectSlide(second.SlideID);
      f.detectChanges();
      expect(query(f, '.mj-slide-canvas-stage svg.mj-slide-chart-svg')).toBeNull();
      expect(frame.contentDocument?.body.textContent).not.toContain('Withheld');
    } finally { frame.remove(); }
  });

  it.each(['denial', 'failure'])('C03 clears stage, audience and cached rows on permission %s', async reason => {
    const { customDeck, chartProvider } = chartFixture();
    const perms = { ArtifactID: 'art-slide-dom-1', CanRead: true, CanEdit: true, CanShare: true,
      CanDelete: true, Source: 'Owner' as const, Reason: 'Owner' };
    const check = vi.spyOn(DocumentCollaborationService.prototype, 'ResolvePermissionsFromServer').mockResolvedValue(perms);
    const f = makeDeckFixture({ customDeck, readonly: true, provider: chartProvider });
    await f.whenStable();
    const viewer = f.componentInstance;
    await viewer.EnterPresentationMode('presenter');
    f.detectChanges();
    const frame = popup(viewer);
    try {
      const title = viewer.DisplayedSlide.Title;
      expect(frame.contentDocument?.querySelector('.mj-slide-scene')).toBeTruthy();
      expect(frame.contentDocument?.body.textContent).toContain(title);
      if (reason === 'failure') check.mockRejectedValueOnce(new Error('offline'));
      else check.mockResolvedValueOnce({ ...perms, CanRead: false });
      await ArtifactPermissionEngine.Instance.NotifyPermissionsChanged({ ArtifactID: perms.ArtifactID });
      f.detectChanges();
      expect.soft(viewer['blockResultsByBlockId'].size).toBe(0);
      expect.soft(viewer.PresentationFrozenDeck).toBeNull();
      expect.soft(query(f, '.mj-slide-scene')).toBeNull();
      expect.soft(frame.contentDocument?.querySelector('.mj-slide-scene')).toBeNull();
      const freeze = vi.spyOn(SlideDeckEngine.Instance, 'FreezeDeckLiveBlocksForPresentation');
      await viewer.EnterPresentationMode('present');
      expect(viewer.IsPresentationActive).toBe(false);
      expect(freeze).not.toHaveBeenCalled();
      expect(() => viewer.OnExportPdf()).toThrow(/access/i);
    } finally { frame.remove(); }
  });

  it('C07 keeps block qualifications, ordered directives and photo captions', () => {
    const { customDeck } = chartFixture();
    const [region, image, other] = customDeck.Slides[0].Regions;
    region.MarkdownContent = 'Totals exclude returns.';
    image.MarkdownContent = 'Photo caption';
    other.Kind = 'rich-text';
    other.MarkdownContent = 'Before\n\n' + SerializeDocumentBlock({ ...region.BlockSpec!, BlockID: 'embedded' }) + '\n\nAfter';
    const f = makeDeckFixture({ customDeck });
    const stage = query(f, '.mj-slide-canvas-stage')!;
    expect(stage.querySelector('.mj-slide-live-block-box')).toBeTruthy();
    expect(stage.textContent).toContain('Totals exclude returns.');
    expect(stage.querySelector('.mj-photo-caption')?.textContent).toContain('Photo caption');
    const body = stage.querySelector('[data-region-id="reg-tbl-1"]')!;
    expect(body.querySelector('.mj-slide-live-block-box')).toBeTruthy();
    expect(body.textContent).toMatch(/Before[\s\S]*After/);
  });

  it('C09 paginates locked tables in Present without changing the editor', async () => {
    const deck = makeThreeSlideDeck();
    const first = deck.Slides[0];
    first.Layout = 'TitleAndBody';
    first.Locked = true;
    first.Regions = [{ RegionID: 'r', Label: '', Kind: 'table',
      MarkdownContent: '|Q|USD|\n|---|---|\n' + Array.from({ length: 100 }, (_, i) => '|Row' + i + '|42|').join('\n') }];
    const f = makeDeckFixture({ customDeck: deck });
    const viewer = f.componentInstance;
    const original = JSON.stringify(viewer.Deck);
    expect(query(f, '[data-testid="slide-overflow-repair-bar"]')?.textContent).toMatch(/continuation/i);
    await viewer.EnterPresentationMode('presenter');
    expect(viewer.ActiveDeckForDisplay.Slides.length).toBeGreaterThan(deck.Slides.length);
    const last = viewer.ActiveDeckForDisplay.Slides.find(s => s.Regions[0].MarkdownContent.includes('Row99'))!;
    viewer.SelectSlide(last.SlideID);
    f.detectChanges();
    expect(query(f, '.mj-slide-canvas-stage')?.textContent).toContain('Row99');
    viewer.ExitPresentationMode();
    expect(JSON.stringify(viewer.Deck)).toEqual(original);
  });

  it('H01 rejects reverse-resolution A to B to A requests', async () => {
    const { customDeck, chartProvider } = chartFixture();
    const region = customDeck.Slides[0].Regions[0];
    const block = region.BlockSpec!;
    block.Mode = 'Live';
    delete block.FrozenSnapshot;
    block.ExtraFilter = 'A';
    const completions: Array<(result: DocumentBlockExecutionResult) => void> = [];
    vi.spyOn(DocumentLiveBlockEngine.Instance, 'ExecuteBlock').mockImplementation(() =>
      new Promise(resolve => completions.push(resolve)));
    const f = makeDeckFixture({ customDeck, provider: chartProvider });
    const viewer = f.componentInstance;
    const slide = viewer.ActiveSlide;
    const live = slide.Regions[0].BlockSpec!;
    for (const filter of ['B', 'A']) {
      live.ExtraFilter = filter;
      viewer.SelectSlide(slide.SlideID);
    }
    expect(completions).toHaveLength(3);
    for (const [i, complete] of Array.from(completions.entries()).reverse()) {
      complete({ BlockID: live.BlockID, Kind: live.Kind, Mode: 'Live', Success: true,
        Columns: [{ Name: 'ARR', DisplayName: 'ARR', Type: 'decimal' }], Rows: [{ ARR: i }], TotalRowCount: 1 });
      await Promise.resolve();
      await Promise.resolve();
    }
    expect(viewer.GetDisplayRowsForBlock(live).Rows).toEqual([{ ARR: 2 }]);
    expect(viewer.PreviewPlan(slide, viewer.Deck).Slide.Regions[0].BlockSpec?.FrozenSnapshot?.Rows).toEqual([{ ARR: 2 }]);
  });

  it('H01 discards changed offscreen results without invalidating unrelated miniatures', async () => {
    const { customDeck, chartProvider } = chartFixture();
    const first = customDeck.Slides[0];
    const live = first.Regions[0].BlockSpec!;
    live.Mode = 'Live';
    delete live.FrozenSnapshot;
    vi.spyOn(DocumentLiveBlockEngine.Instance, 'ExecuteBlock').mockResolvedValue({
      BlockID: live.BlockID, Kind: live.Kind, Mode: 'Live', Success: true, TotalRowCount: 1,
      Columns: [{ Name: 'ARR', DisplayName: 'ARR', Type: 'decimal' }], Rows: [{ ARR: 125 }],
    });
    const f = makeDeckFixture({ customDeck, provider: chartProvider });
    const viewer = f.componentInstance;
    await f.whenStable();
    viewer.SelectSlide(viewer.Deck.Slides[2].SlideID);
    const revision = viewer.SlideRevision(viewer.ActiveSlide);
    const next = structuredClone(viewer.Deck);
    next.Slides[0].Regions[0].BlockSpec!.ExtraFilter = 'other';
    viewer['receiveSessionContent'](SlideDeckEngine.Instance.SerializeDeckSpec(next));
    const plan = viewer.PreviewPlan(viewer.Deck.Slides[0], viewer.Deck);
    expect(plan.Slide.Regions[0].BlockSpec?.FrozenSnapshot).toBeUndefined();
    expect(viewer.SlideRevision(viewer.ActiveSlide)).toBe(revision);
  });

  it('C03 cancels pending presentation when read access disappears mid-query', async () => {
    const { customDeck, chartProvider } = chartFixture();
    const live = customDeck.Slides[0].Regions[0].BlockSpec!;
    live.Mode = 'Live';
    delete live.FrozenSnapshot;
    const perms = { ArtifactID: 'art-slide-dom-1', CanRead: true, CanEdit: true, CanShare: true,
      CanDelete: true, Source: 'Owner' as const, Reason: 'Owner' };
    const check = vi.spyOn(DocumentCollaborationService.prototype, 'ResolvePermissionsFromServer').mockResolvedValue(perms);
    let finish!: (result: DocumentBlockExecutionResult) => void;
    vi.spyOn(DocumentLiveBlockEngine.Instance, 'ExecuteBlock').mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const f = makeDeckFixture({ customDeck, readonly: true, provider: chartProvider });
    await f.whenStable();
    const viewer = f.componentInstance;
    const presenting = viewer.EnterPresentationMode('presenter');
    check.mockResolvedValue({ ...perms, CanRead: false });
    await ArtifactPermissionEngine.Instance.NotifyPermissionsChanged({ ArtifactID: perms.ArtifactID });
    await presenting;
    finish({ BlockID: live.BlockID, Kind: live.Kind, Mode: 'Live', Success: true,
      Columns: [], Rows: [{ ARR: 99 }], TotalRowCount: 1 });
    await Promise.resolve();
    expect(viewer['blockResultsByBlockId'].size).toBe(0);
    expect(viewer.IsPresentationActive).toBe(false);
  });

  it('H14 keeps unfinished edits private until returning to Edit', async () => {
    const f = makeDeckFixture();
    const viewer = f.componentInstance;
    const slide = viewer.ActiveSlide;
    viewer.OpenSuggestEditForRegion(slide.SlideID, slide.Regions[0].RegionID, 'Private review');
    viewer.SuggestEditDraftText = 'Unpublished';
    expect(viewer.SuggestEditTarget).toBeTruthy();
    await viewer.EnterPresentationMode('presenter');
    const frame = popup(viewer);
    try {
      for (const mode of ['presenter', 'present'] as const) {
        await viewer.EnterPresentationMode(mode);
        f.detectChanges();
        expect(query(f, '.mj-slide-suggest-composer')).toBeNull();
        expect(frame.contentDocument?.body.textContent).not.toContain('Unpublished');
      }
      viewer.ExitPresentationMode();
      f.detectChanges();
      expect(query(f, '.mj-slide-suggest-composer')).toBeTruthy();
      expect(viewer.SuggestEditDraftText).toBe('Unpublished');
    } finally { frame.remove(); }
  });
});

describe('Slide scene parity', () => {
  it.each(['auto','fixed'] as const)('H05 shares measured group steps under %s typography', async policy => {
    const deck = makeThreeSlideDeck();
    deck.Slides[0].Visual = { FitPolicy: policy };
    const f = makeDeckFixture({ customDeck: deck });
    const viewer = f.componentInstance;
    const stage = query(f, '.mj-slide-canvas-stage')!;
    const owner = stage.querySelector<HTMLElement>('[data-fit-group]')!;
    const region = owner.querySelector<HTMLElement>('[data-fit-box]') ?? owner;
    const group = owner.dataset.fitGroup!;
    for (const box of Array.from(stage.querySelectorAll<HTMLElement>('*'))) {
      Object.defineProperties(box, {
        clientWidth: { value: 100 }, clientHeight: { value: 100 },
        scrollHeight: { get: () => box === region && Number(owner.style.getPropertyValue('--fit') || 1) > 0.85 ? 101 : 80 },
      });
    }
    viewer.AutoFit();
    f.detectChanges();
    const expected = policy === 'fixed' ? '1' : '0.85';
    expect(owner.style.getPropertyValue('--fit')).toBe(expected);
    const selector = '[data-fit-group="' + group + '"]';
    expect(query(f, 'mj-slide-miniature ' + selector)?.getAttribute('style')).toContain('--fit:' + expected);
    await viewer.EnterPresentationMode('presenter');
    f.detectChanges();
    const frame = popup(viewer);
    try {
      expect(frame.contentDocument?.querySelector<HTMLElement>(selector)?.style.getPropertyValue('--fit')).toBe(expected);
    } finally { frame.remove(); }
  });

  it('H06 uses accessible foreground tokens for fit telemetry', () => {
    makeDeckFixture();
    const styles = document.head.textContent!;
    expect(styles).toMatch(/\.mj-fit-status[^{}]*\{\s*color:\s*var\(--mj-status-success-text\)/);
    expect(styles).toMatch(/\.mj-fit-status\.risk[^{}]*\{[^}]*var\(--mj-status-warning-text\)/);
  });

  it('H07 shows named Quadrant axes and separates Blank subtitle from master', () => {
    const deck = makeThreeSlideDeck();
    deck.Slides[0].Layout = 'Quadrant';
    deck.Slides[0].Visual = { AxisLabels: { Vertical: 'Impact', Horizontal: 'Time' } };
    Object.assign(deck.Slides[1], { Layout: 'Blank', Title: '', Subtitle: 'Supporting detail' });
    const f = makeDeckFixture({ customDeck: deck });
    expect(query(f, '.mj-slide-canvas-stage .mj-vertical')?.textContent).toContain('Impact');
    expect(query(f, '.mj-slide-canvas-stage .mj-axis:not(.mj-vertical)')?.textContent).toContain('Time');
    f.componentInstance.SelectSlide(deck.Slides[1].SlideID);
    f.detectChanges();
    const geometry = f.componentInstance.ActiveRenderPlan.Geometry;
    expect(geometry.Subtitle!.Y).toBeGreaterThanOrEqual(geometry.Master!.Y + geometry.Master!.Height);
    expect(query(f, '.mj-slide-canvas-stage .mj-premise')?.getAttribute('style')).toContain(geometry.Subtitle!.Y + 'px');
  });

  it('M01 leaves nested keys alone and reorders focused cards', () => {
    const f = makeDeckFixture({ customDeck: makeThreeSlideDeck() });
    const viewer = f.componentInstance;
    const id = viewer.Deck.Slides[1].SlideID;
    const card = query(f, '[data-testid="filmstrip-slide-' + id + '"]') as HTMLElement;
    const space = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
    card.querySelector('button')!.dispatchEvent(space);
    expect(space.defaultPrevented).toBe(false);
    card.scrollIntoView = vi.fn();
    card.focus();
    card.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', altKey: true, bubbles: true }));
    f.detectChanges();
    expect(viewer.Deck.Slides[0].SlideID).toBe(id);
    expect(card.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' });
  });

  it('M02 replays identical motion without changing canvas scale and honors reduced motion', () => {
    const deck = makeThreeSlideDeck();
    for (const slide of deck.Slides) slide.Transition = 'slide';
    const f = makeDeckFixture({ customDeck: deck });
    const motion = query(f, '.mj-stage-motion') as HTMLElement;
    const canvas = motion.parentElement!;
    canvas.style.transform = 'scale(2)';
    motion.animate = vi.fn();
    for (const slide of deck.Slides.slice(1, 3)) {
      f.componentInstance.SelectSlide(slide.SlideID);
      f.detectChanges();
    }
    expect(motion.animate).toHaveBeenCalledTimes(2);
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    f.componentInstance.SelectSlide(deck.Slides[0].SlideID);
    f.detectChanges();
    expect(motion.animate).toHaveBeenCalledTimes(2);
    expect(canvas.style.transform).toBe('scale(2)');
  });

  it('L01 describes polish without promising motion', () => {
    const f = makeDeckFixture();
    expect(query(f, '[data-testid="polish-slide-btn"]')?.getAttribute('title')).toMatch(/layout and typography/i);
  });

  it('shows Optimal when measured DOM and output preflight fit cleanly, and Overflow Risk on genuine overflow', () => {
    const deck = makeThreeSlideDeck();
    deck.Slides[0].Layout = 'KpiStrip';
    deck.Slides[0].Title = 'FY2026 Financial Performance Snapshot';
    deck.Slides[0].Regions = Array.from({ length: 4 }, (_, i) => ({
      RegionID: `kpi-${i + 1}`,
      Kind: 'big-number' as const,
      Label: `KPI ${i + 1}`,
      BigNumberLabel: `Consolidated Operating Metric Label Number ${i + 1}`, // 44 chars (>28 editorial target) but fits cleanly!
      BigNumberValue: '$6.85M',
      BigNumberDelta: '+10.6% YoY',
      MarkdownContent: 'Revenue outperformed budget across core programs.'
    }));
    const f = makeDeckFixture({ customDeck: deck });
    const viewer = f.componentInstance;
    const stage = query(f, '.mj-slide-canvas-stage')!;
    let overflowing = false;
    for (const box of Array.from(stage.querySelectorAll<HTMLElement>('*'))) {
      Object.defineProperties(box, {
        clientWidth: { value: 240, configurable: true },
        clientHeight: { value: 140, configurable: true },
        scrollWidth: { value: 240, configurable: true },
        scrollHeight: { get: () => (overflowing ? 180 : 110), configurable: true },
      });
    }
    viewer.AutoFit();
    f.detectChanges();
    expect(viewer.OutputAdvisory).toBe('');
    expect(viewer.HasOverflowRisk).toBe(false);
    expect(viewer.FitLabel).toBe('✓ Optimal · 0 Overflow');
    expect(query(f, '[data-testid="slide-overflow-repair-bar"]')).toBeNull();

    // Genuine measured DOM overflow still triggers Overflow Risk and displays the repair bar.
    overflowing = true;
    viewer.AutoFit();
    f.detectChanges();
    expect(viewer.HasOverflowRisk).toBe(true);
    expect(viewer.FitLabel).toBe('⚠ Overflow Risk');
    expect(query(f, '[data-testid="slide-overflow-repair-bar"]')).not.toBeNull();
  });

  it.each([
    { label: 'light theme on dark cover', bg: '#FFFFFF', expectPlate: true },
    { label: 'dark theme on dark cover', bg: '#0E1A2B', expectPlate: false },
  ])('applies light logo backing plate accurately for $label', ({ bg, expectPlate }) => {
    const logoUri = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const customDeck = makeThreeSlideDeck();
    customDeck.Theme = { ...customDeck.Theme, BackgroundColor: bg, LogoDataUri: logoUri, LogoVariants: undefined };
    const f = makeDeckFixture({ customDeck });
    if (expectPlate) {
      expect(query(f, '.mj-slide-canvas-stage .mj-logo-plate.mj-logo-plate-light img.deck-master-logo')).not.toBeNull();
    } else {
      expect(query(f, '.mj-slide-canvas-stage .mj-logo-plate')).toBeNull();
      expect(query(f, '.mj-slide-canvas-stage img.deck-master-logo')).not.toBeNull();
    }
  });
});
