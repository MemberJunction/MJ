import {
  AfterViewInit,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ContentChild,
  Directive,
  ElementRef,
  EventEmitter,
  Input,
  NgZone,
  OnDestroy,
  Output,
  TemplateRef,
  inject,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { NgTemplateOutlet } from '@angular/common';
import type { MediaParticipant, MediaPipRect, MediaPlacement } from '@memberjunction/ai-realtime-client/media';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import {
  DEFAULT_MEDIA_STAGE_GALLERY_PAGE_SIZE,
  MEDIA_STAGE_GALLERY_PAGE_SIZES,
  SortAndPaginateMediaStageSurfaces,
  type MediaStageGalleryPageSize,
  type MediaStageGallerySortResult,
} from '../gallery-pagination';
import {
  DefaultPipBox,
  MovePipBox,
  PipBoxToRect,
  PipRectToBox,
  ResizePipBox,
  PIP_KEY_STEP,
  type MediaStageBox,
  type MediaStageSize,
} from '../pip-geometry';

/** Where `mj-media-stage` shows a surface: filling the stage (or over the host's stage slot), in a picture-in-picture
 * box over it, over the tab slot while the surface's tab is the active one, or out of sight.
 */
export type MediaStagePlacement = MediaPlacement;

/** Viewport zoom mode for an active screen-share surface on `<mj-media-stage>`. */
export type MediaStageScreenShareZoomMode = 'fit' | '100%';

/** One surface on the stage. */
export interface MediaStageSurface {
  /** Stable key (a channel key). The surface's content is created once per key and kept while the key is listed. */
  Key: string;
  Placement: MediaStagePlacement;
  /** The surface's name, shown on its picture-in-picture bar. Defaults to the key. */
  Label?: string;
  /**
   * Where a picture-in-picture box stacks until the user moves it: 0, the newest, sits in the stage's bottom-right
   * corner (above {@link MediaStageComponent.PipKeepClear} when that is in the way) and the others stack upward.
   */
  PipIndex?: number;
  /** Optional participant metadata for gallery pagination, active-speaker page-1 bubbling, and view filters. */
  Participant?: MediaParticipant;
  /** Optional explicit self-view marker when {@link Participant} is omitted. */
  IsSelf?: boolean;
  /** Optional explicit active-video marker when {@link Participant} is omitted. */
  HasVideo?: boolean;
  /** Optional explicit speaking marker when {@link Participant} is omitted. */
  IsSpeaking?: boolean;
  /** True when this surface hosts an active screen share supporting Fit / 100% pan viewport controls. */
  IsScreenShare?: boolean;
}

/** A picture-in-picture box the user moved or resized, as fractions of the stage. */
export interface MediaStagePipRectChange {
  Key: string;
  Rect: MediaPipRect;
}

/** What the picture-in-picture bar's actions template receives: the surface's key, as `let-key`. */
export interface MediaStagePipActionsContext {
  $implicit: string;
}

/**
 * What a surface template receives: its key, as `let-key`; whether it is on screen, as `let-visible="Visible"`; and
 * its placement, as `let-placement="Placement"`.
 */
export interface MediaStageSurfaceContext {
  $implicit: string;
  /** Whether the surface is on screen now: its placement shows it and the stage itself is on screen. */
  Visible: boolean;
  /** Where the surface is placed. */
  Placement: MediaStagePlacement;
}

/** Marks the host's template for a surface's content: `<ng-template mjMediaStageSurface let-key>`. */
@Directive({
  selector: 'ng-template[mjMediaStageSurface]',
  standalone: true,
})
export class MediaStageSurfaceDirective {
  public readonly Template = inject<TemplateRef<MediaStageSurfaceContext>>(TemplateRef);

  public static ngTemplateContextGuard(_directive: MediaStageSurfaceDirective, context: unknown): context is MediaStageSurfaceContext {
    return true;
  }
}

/**
 * Marks the host's template for the buttons on a picture-in-picture box's bar, such as a "Move to…" menu:
 * `<ng-template mjMediaStagePipActions let-key>`.
 */
@Directive({
  selector: 'ng-template[mjMediaStagePipActions]',
  standalone: true,
})
export class MediaStagePipActionsDirective {
  public readonly Template = inject<TemplateRef<MediaStagePipActionsContext>>(TemplateRef);

  public static ngTemplateContextGuard(_directive: MediaStagePipActionsDirective, context: unknown): context is MediaStagePipActionsContext {
    return true;
  }
}

/** How long to follow the tab slot frame by frame after it changes, to ride out the panel's slide-in. */
const SETTLE_MS = 600;

/** The arrow keys, as a direction to move or resize a picture-in-picture box in. */
const ARROW_DIRECTIONS: Readonly<Record<string, readonly [number, number]>> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

/** A drag or a resize of a picture-in-picture box, from the pointer going down until it comes up. */
interface PipGesture {
  Key: string;
  Kind: 'move' | 'resize';
  StartX: number;
  StartY: number;
  StartBox: MediaStageBox;
  Box: MediaStageBox;
  /** The element that holds the pointer and its listeners. */
  Handle: HTMLElement;
  /** The surface's box element, styled directly while the pointer moves. */
  Surface: HTMLElement;
}

/** An active pointer pan gesture on a zoomed (100%) screen-share surface. */
interface SharePanGesture {
  StartX: number;
  StartY: number;
  OriginPanX: number;
  OriginPanY: number;
  MaxPanX: number;
  MaxPanY: number;
  Scale: number;
  Viewport: HTMLElement;
}

let nextStageId = 0;

/**
 * `mj-media-stage`: shows each surface where its placement says, without ever moving it in the DOM. Every surface's
 * content is created once, in this layer, and a change of placement only changes where and how big it is, so a
 * whiteboard keeps its view, a stream keeps playing and nothing reloads.
 *
 * The host positions the stage over the area it covers (it fills its positioned parent). A `stage` surface fills
 * it, or covers {@link StageSlot} when the host gives one (such as the agent's place in a call); a `tab` surface
 * covers {@link TabSlot}, an element the host's tab panel keeps for the active tab. Both slots are followed as they
 * resize or slide; a `pip` surface floats in a box the user drags by its bar, resizes from
 * its corner, or moves with the arrow keys, stacked in the bottom-right corner until moved ({@link PipRects},
 * {@link PipRectChange}), above the host's controls when they are in that corner ({@link PipKeepClear}); any other
 * surface stays alive, out of sight. So does every surface while the stage itself has no size (a hidden ancestor).
 * Each surface's template learns whether it is on screen (`Visible`), so the host can tell the surface to pause work
 * nobody sees.
 */
@Component({
  selector: 'mj-media-stage',
  standalone: true,
  imports: [NgTemplateOutlet, FormsModule, MJButtonDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (GalleryMode) {
      <div class="stage-gallery" data-testid="media-stage-gallery">
        @if (ShowGalleryToolbar) {
          <div class="stage-gallery__toolbar" data-testid="gallery-toolbar">
            <div class="stage-gallery__filters">
              <label class="stage-gallery__size-label">
                <span>Tiles per page</span>
                <select
                  class="stage-gallery__size-select"
                  data-testid="gallery-page-size"
                  [ngModel]="GalleryPageSize"
                  (ngModelChange)="OnGalleryPageSizeSelected($event)"
                >
                  @for (size of GalleryPageSizeOptions; track size) {
                    <option [ngValue]="size">{{ size }} tiles</option>
                  }
                </select>
              </label>

              <button
                type="button"
                mjButton
                [Variant]="HideSelfView ? 'primary' : 'outline'"
                Size="sm"
                data-testid="filter-hide-self"
                [attr.aria-pressed]="HideSelfView"
                (click)="OnToggleHideSelfView()"
              >
                <i class="fa-solid fa-user-slash" aria-hidden="true"></i>
                <span>{{ HideSelfView ? 'Show self-view' : 'Hide self-view' }}</span>
              </button>

              <button
                type="button"
                mjButton
                [Variant]="HideNonVideo ? 'primary' : 'outline'"
                Size="sm"
                data-testid="filter-hide-non-video"
                [attr.aria-pressed]="HideNonVideo"
                (click)="OnToggleHideNonVideo()"
              >
                <i class="fa-solid fa-video-slash" aria-hidden="true"></i>
                <span>{{ HideNonVideo ? 'Show audio-only' : 'Hide non-video' }}</span>
              </button>
            </div>

            <div class="stage-gallery__meta">
              @if (GalleryResult.SpotlightKey) {
                <span class="stage-gallery__spotlight-chip" data-testid="host-spotlight-badge">
                  <i class="fa-solid fa-star" aria-hidden="true"></i>
                  <span>Spotlight: {{ GalleryResult.SpotlightKey }}</span>
                  @if (IsHost && HostSpotlightIdentity) {
                    <button
                      type="button"
                      mjButton
                      Variant="flat"
                      Size="sm"
                      data-testid="clear-host-spotlight"
                      (click)="OnRequestHostSpotlight(null)"
                    >
                      Clear
                    </button>
                  }
                </span>
              }

              <div class="stage-gallery__pager" data-testid="gallery-pagination">
                <button
                  type="button"
                  mjButton
                  Variant="outline"
                  Size="sm"
                  data-testid="gallery-prev"
                  [disabled]="!GalleryResult.HasPrev"
                  (click)="OnGalleryPrevPage()"
                >
                  <i class="fa-solid fa-chevron-left" aria-hidden="true"></i>
                  <span>Prev</span>
                </button>
                <span class="stage-gallery__page-label" data-testid="gallery-page-indicator">
                  Page {{ GalleryResult.PageIndex + 1 }} / {{ GalleryResult.TotalPages }}
                </span>
                <button
                  type="button"
                  mjButton
                  Variant="outline"
                  Size="sm"
                  data-testid="gallery-next"
                  [disabled]="!GalleryResult.HasNext"
                  (click)="OnGalleryNextPage()"
                >
                  <span>Next</span>
                  <i class="fa-solid fa-chevron-right" aria-hidden="true"></i>
                </button>
              </div>
            </div>
          </div>
        }

        <div
          class="stage-gallery__grid"
          [attr.data-page-size]="GalleryResult.PageSize"
          [attr.data-count]="GalleryResult.PageSurfaces.length"
        >
          @for (surface of GalleryResult.PageSurfaces; track surface.Key) {
            <div
              class="stage-gallery__tile"
              [class.stage-gallery__tile--spotlight]="IsSpotlightSurface(surface)"
              [attr.data-surface]="surface.Key"
              [attr.data-spotlight]="IsSpotlightSurface(surface)"
            >
              @if (IsHost) {
                <button
                  type="button"
                  mjButton
                  Variant="outline"
                  Size="sm"
                  class="stage-gallery__spotlight-btn"
                  [attr.data-testid]="'spotlight-btn-' + surface.Key"
                  [title]="IsSpotlightSurface(surface) ? 'Remove Host Spotlight' : 'Spotlight for everyone'"
                  (click)="OnRequestHostSpotlight(IsSpotlightSurface(surface) ? null : (surface.Participant?.Identity ?? surface.Key))"
                >
                  <i class="fa-solid fa-star" aria-hidden="true"></i>
                </button>
              }
              @if (SurfaceTemplate) {
                <ng-container
                  [ngTemplateOutlet]="SurfaceTemplate.Template"
                  [ngTemplateOutletContext]="{ $implicit: surface.Key, Visible: true, Placement: surface.Placement }"
                ></ng-container>
              }
            </div>
          }
        </div>
      </div>
    } @else {
    <span class="stage-pip-hint" [id]="PipHintId">Drag to move. Arrow keys move it; Shift and the arrow keys resize it.</span>
    @for (surface of Surfaces; track surface.Key) {
      <div
        class="stage-surface"
        [attr.data-surface]="surface.Key"
        [class.stage-surface--stage]="surface.Placement === 'stage'"
        [class.stage-surface--in-slot]="surface.Placement === 'stage' && StageSlot !== null"
        [class.stage-surface--pip]="surface.Placement === 'pip'"
        [class.stage-surface--top]="surface.Key === TopPipKey"
        [class.stage-surface--hidden]="!IsShown(surface)"
        [style.left.px]="BoxFor(surface)?.Left ?? null"
        [style.top.px]="BoxFor(surface)?.Top ?? null"
        [style.width.px]="BoxFor(surface)?.Width ?? null"
        [style.height.px]="BoxFor(surface)?.Height ?? null"
      >
        @if (surface.Placement === 'pip') {
          <div
            class="stage-pip-bar"
            tabindex="0"
            role="group"
            [attr.aria-label]="(surface.Label || surface.Key) + ', picture-in-picture'"
            [attr.aria-describedby]="PipHintId"
            (pointerdown)="StartPipGesture(surface, 'move', $event)"
            (keydown)="OnPipKey(surface, $event)"
          >
            <span class="stage-pip-title">{{ surface.Label || surface.Key }}</span>
            @if (PipActions) {
              <ng-container [ngTemplateOutlet]="PipActions.Template" [ngTemplateOutletContext]="{ $implicit: surface.Key }"></ng-container>
            }
          </div>
        }
        @if (surface.IsScreenShare && ShowScreenShareZoomControls) {
          <div class="stage-share-zoom" data-testid="share-zoom-pan-toolbar">
            <button
              type="button"
              mjButton
              [Variant]="ScreenShareZoomMode === 'fit' ? 'primary' : 'outline'"
              Size="sm"
              data-testid="share-zoom-fit"
              [attr.aria-pressed]="ScreenShareZoomMode === 'fit'"
              (click)="SetScreenShareZoomMode('fit')"
            >
              <i class="fa-solid fa-compress" aria-hidden="true"></i>
              <span>Fit</span>
            </button>
            <button
              type="button"
              mjButton
              [Variant]="ScreenShareZoomMode === '100%' ? 'primary' : 'outline'"
              Size="sm"
              data-testid="share-zoom-100"
              [attr.aria-pressed]="ScreenShareZoomMode === '100%'"
              (click)="SetScreenShareZoomMode('100%')"
            >
              <i class="fa-solid fa-magnifying-glass-plus" aria-hidden="true"></i>
              <span>100%</span>
            </button>
            @if (ScreenShareZoomMode === '100%' && (SharePanX !== 0 || SharePanY !== 0)) {
              <button
                type="button"
                mjButton
                Variant="flat"
                Size="sm"
                data-testid="share-zoom-reset-pan"
                (click)="ResetSharePan()"
              >
                <span>Center</span>
              </button>
            }
          </div>
        }
        <div
          class="stage-surface__viewport"
          [class.stage-surface__viewport--share-zoom]="surface.IsScreenShare && ScreenShareZoomMode === '100%'"
          [attr.data-zoom-mode]="surface.IsScreenShare ? ScreenShareZoomMode : null"
          [attr.data-testid]="surface.IsScreenShare ? 'share-zoom-pan-viewport' : null"
          [style.transform]="ShareViewportTransformFor(surface)"
          (pointerdown)="StartSharePanGesture(surface, $event)"
        >
          @if (SurfaceTemplate) {
            <ng-container
              [ngTemplateOutlet]="SurfaceTemplate.Template"
              [ngTemplateOutletContext]="{ $implicit: surface.Key, Visible: IsShown(surface), Placement: surface.Placement }"
            ></ng-container>
          }
        </div>
        @if (surface.Placement === 'pip') {
          <div class="stage-pip-resize" aria-hidden="true" (pointerdown)="StartPipGesture(surface, 'resize', $event)"></div>
        }
      </div>
    }
    }
  `,
  styleUrls: ['./media-stage.component.css'],
})
export class MediaStageComponent implements AfterViewInit, OnDestroy {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly zone = inject(NgZone);
  private tabSlot: HTMLElement | null = null;
  private slotRect: MediaStageBox | null = null;
  private stageSlot: HTMLElement | null = null;
  private stageSlotRect: MediaStageBox | null = null;
  private keepClear: HTMLElement | null = null;
  /** {@link PipKeepClear}'s box relative to the stage, or `null` while there is none or it has no size. */
  private keepClearRect: MediaStageBox | null = null;
  /** The stage's size, once measured; picture-in-picture boxes are placed in it. */
  private stageSize: MediaStageSize | null = null;
  /** Whether the stage itself has a size; a hidden ancestor (a minimized call) puts every surface out of sight. */
  private stageShown = true;
  /** Where the user put each picture-in-picture box, as fractions of the stage. */
  private pipRects = new Map<string, MediaPipRect>();
  private gesture: PipGesture | null = null;
  private sharePanGesture: SharePanGesture | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private settleFrame: number | null = null;
  private settleUntil = 0;
  private viewReady = false;
  private destroyed = false;

  /** The surfaces, each with its placement. */
  @Input() public Surfaces: readonly MediaStageSurface[] = [];

  /** The key of the surface whose tab is active; only it shows over {@link TabSlot}. */
  @Input() public ActiveTabKey: string | null = null;

  /** The element the active tab's surface covers, or `null` when no tab is showing. */
  @Input()
  public set TabSlot(value: HTMLElement | null) {
    if (value === this.tabSlot) {
      return;
    }
    this.unobserve(this.tabSlot);
    this.tabSlot = value;
    this.observe(value);
    if (this.viewReady) {
      this.settle();
    }
  }
  public get TabSlot(): HTMLElement | null {
    return this.tabSlot;
  }

  /**
   * The element a `stage` surface covers instead of filling the stage, or `null` (the default) to fill it. It is followed
   * like {@link TabSlot}, and while it has no size the stage surface is out of sight.
   */
  @Input()
  public set StageSlot(value: HTMLElement | null) {
    if (value === this.stageSlot) {
      return;
    }
    this.unobserve(this.stageSlot);
    this.stageSlot = value;
    this.observe(value);
    if (this.viewReady) {
      this.settle();
    }
  }
  public get StageSlot(): HTMLElement | null {
    return this.stageSlot;
  }

  /**
   * An element along the stage's foot that picture-in-picture boxes start clear of, such as the host's call controls,
   * or `null` (the default) for none. While the box in the stage's bottom-right corner would cover any of it, the boxes
   * the user has not moved stack upward from just above it instead; a box the user put somewhere stays there
   * ({@link PipRects}). It is followed like {@link TabSlot}, and while it has no size it counts as none.
   */
  @Input()
  public set PipKeepClear(value: HTMLElement | null) {
    if (value === this.keepClear) {
      return;
    }
    this.unobserve(this.keepClear);
    this.keepClear = value;
    this.observe(value);
    if (this.viewReady) {
      this.settle();
    }
  }
  public get PipKeepClear(): HTMLElement | null {
    return this.keepClear;
  }

  /**
   * Where the user put picture-in-picture boxes, by key, as fractions of the stage (what the host saved). A box with
   * no entry stacks in the corner by its {@link MediaStageSurface.PipIndex}. Setting this replaces every box.
   */
  @Input()
  public set PipRects(value: ReadonlyMap<string, MediaPipRect>) {
    this.pipRects = new Map(value);
  }
  public get PipRects(): ReadonlyMap<string, MediaPipRect> {
    return this.pipRects;
  }

  /** The user moved or resized a picture-in-picture box: the host saves it. */
  @Output() public PipRectChange = new EventEmitter<MediaStagePipRectChange>();

  // ── Screen-share Zoom & Pan inputs/outputs ──────────────────────────────────────
  private static readonly DEFAULT_SHARE_ZOOM_SCALE = 2; // 2x magnification fallback when intrinsic media size matches or is unknown
  private screenShareZoomMode: MediaStageScreenShareZoomMode = 'fit';

  /** Viewport zoom mode (`'fit'` or `'100%'` pan) applied to surfaces marked `IsScreenShare`. */
  @Input()
  public set ScreenShareZoomMode(value: MediaStageScreenShareZoomMode) {
    if (value !== this.screenShareZoomMode) {
      this.screenShareZoomMode = value;
      if (value === 'fit') {
        this.SharePanX = 0;
        this.SharePanY = 0;
      }
    }
  }
  public get ScreenShareZoomMode(): MediaStageScreenShareZoomMode {
    return this.screenShareZoomMode;
  }

  /** Shows Fit / 100% pan controls over surfaces marked `IsScreenShare`. */
  @Input() public ShowScreenShareZoomControls = true;
  /** Fallback magnification factor in `'100%'` zoom mode when intrinsic video dimensions are unavailable. */
  @Input() public ScreenShareZoomScale = MediaStageComponent.DEFAULT_SHARE_ZOOM_SCALE;
  /** Optional intrinsic pixel width of the shared video stream for accurate 100% pixel zoom. */
  @Input() public ScreenShareMediaWidth = 0;
  /** Optional intrinsic pixel height of the shared video stream for accurate 100% pixel zoom. */
  @Input() public ScreenShareMediaHeight = 0;

  /** Emitted when the user switches screen-share zoom between `'fit'` and `'100%'`. */
  @Output() public ScreenShareZoomModeChange = new EventEmitter<MediaStageScreenShareZoomMode>();
  /** Emitted when a pan gesture finishes in `'100%'` mode. */
  @Output() public ScreenSharePanChange = new EventEmitter<{ X: number; Y: number }>();

  /** Current horizontal pan offset (px) in `'100%'` screen-share mode. */
  public SharePanX = 0;
  /** Current vertical pan offset (px) in `'100%'` screen-share mode. */
  public SharePanY = 0;

  // ── Paginated Gallery & Host Spotlight inputs/outputs ───────────────────────────
  /** Enables paginated gallery grid mode with active-speaker page-1 bubbling, view filters, and Host Spotlight. */
  @Input() public GalleryMode = false;
  /** Number of tiles rendered per gallery page (`9`, `16`, or `25`). */
  @Input() public GalleryPageSize: MediaStageGalleryPageSize = DEFAULT_MEDIA_STAGE_GALLERY_PAGE_SIZE;
  /** Zero-based current gallery page index. */
  @Input() public GalleryPageIndex = 0;
  /** Active speaker identities, most recent first (drives page-1 bubbling in gallery mode). */
  @Input() public ActiveSpeakerIdentities: readonly string[] = [];
  /** Epoch-ms timestamps of last speech per identity for speaker recency sorting. */
  @Input() public LastSpokeAtByIdentity: ReadonlyMap<string, number> = new Map();
  /** Participant identity pinned by the host via `mj.roomState` (takes precedence over local pin). */
  @Input() public HostSpotlightIdentity: string | null = null;
  /** Participant identity pinned locally by the viewer. */
  @Input() public LocalPinnedIdentity: string | null = null;
  /** True when the current user acts as host and may set/clear Host Spotlight. */
  @Input() public IsHost = false;
  /** Hides the local user's self-view tile in gallery mode. */
  @Input() public HideSelfView = false;
  /** Hides participants without active video in gallery mode. */
  @Input() public HideNonVideo = false;
  /** Shows the gallery pagination/filter toolbar in {@link GalleryMode}. */
  @Input() public ShowGalleryToolbar = true;

  /** Emitted when the user picks a gallery page size (`9 | 16 | 25`). */
  @Output() public GalleryPageSizeChange = new EventEmitter<MediaStageGalleryPageSize>();
  /** Emitted when the user navigates between gallery pages (`Prev`/`Next`). */
  @Output() public GalleryPageIndexChange = new EventEmitter<number>();
  /** Emitted when the user toggles Hide Self-View. */
  @Output() public HideSelfViewChange = new EventEmitter<boolean>();
  /** Emitted when the user toggles Hide Non-Video. */
  @Output() public HideNonVideoChange = new EventEmitter<boolean>();
  /** Emitted when the host pins or clears Host Spotlight (host syncs via `mj.roomState`). */
  @Output() public HostSpotlightRequested = new EventEmitter<string | null>();

  /** Available gallery page sizes (`9`, `16`, `25`). */
  public readonly GalleryPageSizeOptions = MEDIA_STAGE_GALLERY_PAGE_SIZES;

  /** Resolved gallery sort & pagination result for the current inputs. */
  public get GalleryResult(): MediaStageGallerySortResult {
    return SortAndPaginateMediaStageSurfaces({
      Surfaces: this.Surfaces,
      ActiveSpeakerIdentities: this.ActiveSpeakerIdentities,
      LastSpokeAtByIdentity: this.LastSpokeAtByIdentity,
      HostSpotlightIdentity: this.HostSpotlightIdentity,
      LocalPinnedIdentity: this.LocalPinnedIdentity,
      HideSelfView: this.HideSelfView,
      HideNonVideo: this.HideNonVideo,
      PageSize: this.GalleryPageSize,
      PageIndex: this.GalleryPageIndex,
    });
  }

  /** True when `surface` holds the resolved Host Spotlight or local pin. */
  public IsSpotlightSurface(surface: MediaStageSurface): boolean {
    const spotlight = this.GalleryResult.SpotlightKey;
    if (!spotlight) {
      return false;
    }
    return (surface.Participant?.Identity ?? surface.Key) === spotlight;
  }

  /** Updates gallery page size (`9 | 16 | 25`) and resets to page 1 (`0`). */
  public OnGalleryPageSizeSelected(size: MediaStageGalleryPageSize): void {
    this.GalleryPageSize = size;
    this.GalleryPageIndex = 0;
    this.GalleryPageSizeChange.emit(size);
    this.GalleryPageIndexChange.emit(0);
    this.cdr.markForCheck();
  }

  /** Navigates to the previous gallery page when available. */
  public OnGalleryPrevPage(): void {
    const res = this.GalleryResult;
    if (!res.HasPrev) {
      return;
    }
    this.GalleryPageIndex = res.PageIndex - 1;
    this.GalleryPageIndexChange.emit(this.GalleryPageIndex);
    this.cdr.markForCheck();
  }

  /** Navigates to the next gallery page when available. */
  public OnGalleryNextPage(): void {
    const res = this.GalleryResult;
    if (!res.HasNext) {
      return;
    }
    this.GalleryPageIndex = res.PageIndex + 1;
    this.GalleryPageIndexChange.emit(this.GalleryPageIndex);
    this.cdr.markForCheck();
  }

  /** Toggles Hide Self-View filter and resets to page 1 (`0`). */
  public OnToggleHideSelfView(): void {
    this.HideSelfView = !this.HideSelfView;
    this.GalleryPageIndex = 0;
    this.HideSelfViewChange.emit(this.HideSelfView);
    this.GalleryPageIndexChange.emit(0);
    this.cdr.markForCheck();
  }

  /** Toggles Hide Non-Video filter and resets to page 1 (`0`). */
  public OnToggleHideNonVideo(): void {
    this.HideNonVideo = !this.HideNonVideo;
    this.GalleryPageIndex = 0;
    this.HideNonVideoChange.emit(this.HideNonVideo);
    this.GalleryPageIndexChange.emit(0);
    this.cdr.markForCheck();
  }

  /** Requests setting or clearing Host Spotlight (`null` clears). */
  public OnRequestHostSpotlight(identity: string | null): void {
    this.HostSpotlightRequested.emit(identity);
  }

  /** The host's template for a surface's content. */
  @ContentChild(MediaStageSurfaceDirective) public SurfaceTemplate?: MediaStageSurfaceDirective;

  /** The host's template for the buttons on a picture-in-picture bar. */
  @ContentChild(MediaStagePipActionsDirective) public PipActions?: MediaStagePipActionsDirective;

  /** The picture-in-picture box the user touched last; it sits above the others. */
  public TopPipKey: string | null = null;

  /** The id of the hint that tells a keyboard user how to move and resize a picture-in-picture box. */
  public readonly PipHintId = `mj-media-stage-pip-hint-${++nextStageId}`;

  public ngAfterViewInit(): void {
    this.viewReady = true;
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.measure());
      this.resizeObserver.observe(this.host.nativeElement);
      this.observe(this.tabSlot);
      this.observe(this.stageSlot);
      this.observe(this.keepClear);
    }
    // The view was just checked; measuring now would change it inside the same pass.
    queueMicrotask(() => this.settle());
  }

  public ngOnDestroy(): void {
    this.destroyed = true;
    this.endGesture();
    this.endSharePanGesture();
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    if (this.settleFrame !== null) {
      cancelAnimationFrame(this.settleFrame);
      this.settleFrame = null;
    }
  }

  /** Whether a surface is on screen. */
  public IsShown(surface: MediaStageSurface): boolean {
    if (!this.stageShown) {
      return false;
    }
    if (surface.Placement === 'stage') {
      return this.stageSlot === null || this.stageSlotRect !== null;
    }
    return surface.Placement === 'pip' || this.TabRectFor(surface) !== null;
  }

  /**
   * The box of a surface placed by geometry (over the stage slot or the tab slot, or picture-in-picture), or `null` when
   * it has none (a stage surface with no slot fills the stage).
   */
  public BoxFor(surface: MediaStageSurface): MediaStageBox | null {
    if (surface.Placement === 'pip') {
      return this.pipBoxFor(surface);
    }
    if (surface.Placement === 'stage') {
      return this.stageSlotRect;
    }
    return this.TabRectFor(surface);
  }

  /** The box of a surface shown over the tab slot, or `null` when it isn't. */
  public TabRectFor(surface: MediaStageSurface): MediaStageBox | null {
    return surface.Placement === 'tab' && surface.Key === this.ActiveTabKey ? this.slotRect : null;
  }

  /**
   * The pointer went down on a picture-in-picture bar (`move`) or its corner (`resize`). The box follows the pointer
   * outside Angular and is committed once, when the pointer comes up. A press on a button in the bar is not a drag.
   */
  public StartPipGesture(surface: MediaStageSurface, kind: 'move' | 'resize', event: PointerEvent): void {
    const handle = event.currentTarget;
    const box = this.pipBoxFor(surface);
    if (event.button !== 0 || !box || !(handle instanceof HTMLElement) || !(handle.parentElement instanceof HTMLElement)) {
      return;
    }
    if (kind === 'move' && event.target instanceof Element && event.target.closest('button, a, input, [role="menuitem"]')) {
      return;
    }
    event.preventDefault();
    this.endGesture();
    this.TopPipKey = surface.Key;
    this.gesture = {
      Key: surface.Key,
      Kind: kind,
      StartX: event.clientX,
      StartY: event.clientY,
      StartBox: box,
      Box: box,
      Handle: handle,
      Surface: handle.parentElement,
    };
    handle.setPointerCapture?.(event.pointerId);
    this.zone.runOutsideAngular(() => {
      handle.addEventListener('pointermove', this.onPointerMove);
      handle.addEventListener('pointerup', this.onPointerUp);
      handle.addEventListener('pointercancel', this.onPointerUp);
    });
  }

  /** The arrow keys move a focused picture-in-picture bar's box; with Shift they resize it. */
  public OnPipKey(surface: MediaStageSurface, event: KeyboardEvent): void {
    const direction = ARROW_DIRECTIONS[event.key];
    const box = this.pipBoxFor(surface);
    if (!direction || !box || !this.stageSize || event.target !== event.currentTarget) {
      return;
    }
    event.preventDefault();
    const [dx, dy] = [direction[0] * PIP_KEY_STEP, direction[1] * PIP_KEY_STEP];
    const next = event.shiftKey ? ResizePipBox(box, dx, dy, this.stageSize) : MovePipBox(box, dx, dy, this.stageSize);
    this.TopPipKey = surface.Key;
    this.commitPip(surface.Key, next);
  }

  /** Sets the screen-share viewport zoom mode (`'fit'` or `'100%'`) and resets pan when returning to `'fit'`. */
  public SetScreenShareZoomMode(mode: MediaStageScreenShareZoomMode): void {
    this.ScreenShareZoomMode = mode;
    if (mode === 'fit') {
      this.SharePanX = 0;
      this.SharePanY = 0;
      this.ScreenSharePanChange.emit({ X: 0, Y: 0 });
    }
    this.ScreenShareZoomModeChange.emit(mode);
    this.cdr.markForCheck();
  }

  /** Re-centers the panned screen-share viewport in `'100%'` mode. */
  public ResetSharePan(): void {
    this.SharePanX = 0;
    this.SharePanY = 0;
    this.ScreenSharePanChange.emit({ X: 0, Y: 0 });
    this.cdr.markForCheck();
  }

  /** Computes the resolved CSS transform scale factor for an active screen-share surface. */
  public ResolvedShareZoomScale(surface: MediaStageSurface): number {
    if (!surface.IsScreenShare || this.ScreenShareZoomMode !== '100%') {
      return 1;
    }
    const box = this.BoxFor(surface) ?? (this.stageSize ? { Left: 0, Top: 0, Width: this.stageSize.Width, Height: this.stageSize.Height } : null);
    if (box && box.Width > 0 && box.Height > 0 && this.ScreenShareMediaWidth > 0 && this.ScreenShareMediaHeight > 0) {
      const ratio = Math.max(this.ScreenShareMediaWidth / box.Width, this.ScreenShareMediaHeight / box.Height);
      if (ratio > 1) {
        return ratio;
      }
    }
    return Math.max(1, this.ScreenShareZoomScale);
  }

  /** Returns the CSS transform string for a surface viewport, or `null` when unzoomed. */
  public ShareViewportTransformFor(surface: MediaStageSurface): string | null {
    if (!surface.IsScreenShare || this.ScreenShareZoomMode !== '100%') {
      return null;
    }
    const scale = this.ResolvedShareZoomScale(surface);
    return `translate3d(${this.SharePanX}px, ${this.SharePanY}px, 0) scale(${scale})`;
  }

  /** Begins a pointer pan drag on a zoomed (`100%`) screen-share surface outside Angular's zone. */
  public StartSharePanGesture(surface: MediaStageSurface, event: PointerEvent): void {
    const viewport = event.currentTarget;
    if (
      !surface.IsScreenShare ||
      this.ScreenShareZoomMode !== '100%' ||
      event.button !== 0 ||
      !(viewport instanceof HTMLElement)
    ) {
      return;
    }
    if (
      event.target instanceof Element &&
      event.target.closest('button, a, input, select, [role="menuitem"], .mj-annot__svg--interactive, .mj-annot__toolbar')
    ) {
      return;
    }
    event.preventDefault();
    this.endSharePanGesture();
    const scale = this.ResolvedShareZoomScale(surface);
    const box = this.BoxFor(surface) ?? (this.stageSize ? { Left: 0, Top: 0, Width: this.stageSize.Width, Height: this.stageSize.Height } : { Left: 0, Top: 0, Width: 800, Height: 600 });
    const maxPanX = Math.max(0, ((scale - 1) * box.Width) / 2);
    const maxPanY = Math.max(0, ((scale - 1) * box.Height) / 2);
    this.sharePanGesture = {
      StartX: event.clientX,
      StartY: event.clientY,
      OriginPanX: this.SharePanX,
      OriginPanY: this.SharePanY,
      MaxPanX: maxPanX,
      MaxPanY: maxPanY,
      Scale: scale,
      Viewport: viewport,
    };
    viewport.setPointerCapture?.(event.pointerId);
    this.zone.runOutsideAngular(() => {
      viewport.addEventListener('pointermove', this.onSharePanMove);
      viewport.addEventListener('pointerup', this.onSharePanUp);
      viewport.addEventListener('pointercancel', this.onSharePanUp);
    });
  }

  private readonly onSharePanMove = (event: PointerEvent): void => {
    const g = this.sharePanGesture;
    if (!g) {
      return;
    }
    const nextX = clampPanOffset(g.OriginPanX + (event.clientX - g.StartX), g.MaxPanX);
    const nextY = clampPanOffset(g.OriginPanY + (event.clientY - g.StartY), g.MaxPanY);
    this.SharePanX = nextX;
    this.SharePanY = nextY;
    g.Viewport.style.transform = `translate3d(${nextX}px, ${nextY}px, 0) scale(${g.Scale})`;
  };

  private readonly onSharePanUp = (): void => {
    const hadGesture = this.sharePanGesture !== null;
    this.endSharePanGesture();
    if (hadGesture) {
      this.zone.run(() => {
        this.ScreenSharePanChange.emit({ X: this.SharePanX, Y: this.SharePanY });
        this.cdr.markForCheck();
      });
    }
  };

  private endSharePanGesture(): void {
    const g = this.sharePanGesture;
    if (!g) {
      return;
    }
    this.sharePanGesture = null;
    g.Viewport.removeEventListener('pointermove', this.onSharePanMove);
    g.Viewport.removeEventListener('pointerup', this.onSharePanUp);
    g.Viewport.removeEventListener('pointercancel', this.onSharePanUp);
  }

  /** Where a picture-in-picture box is: mid-drag, where the user put it, or stacked in the corner, clear of {@link PipKeepClear}. */
  private pipBoxFor(surface: MediaStageSurface): MediaStageBox | null {
    if (!this.stageSize) {
      return null;
    }
    if (this.gesture?.Key === surface.Key) {
      return this.gesture.Box;
    }
    const rect = this.pipRects.get(surface.Key);
    return rect ? PipRectToBox(rect, this.stageSize) : DefaultPipBox(surface.PipIndex ?? 0, this.stageSize, this.keepClearRect);
  }

  private readonly onPointerMove = (event: PointerEvent): void => {
    const gesture = this.gesture;
    if (!gesture || !this.stageSize) {
      return;
    }
    const dx = event.clientX - gesture.StartX;
    const dy = event.clientY - gesture.StartY;
    gesture.Box = gesture.Kind === 'move' ? MovePipBox(gesture.StartBox, dx, dy, this.stageSize) : ResizePipBox(gesture.StartBox, dx, dy, this.stageSize);
    applyBox(gesture.Surface, gesture.Box);
  };

  private readonly onPointerUp = (): void => {
    const gesture = this.gesture;
    this.endGesture();
    if (gesture) {
      this.zone.run(() => this.commitPip(gesture.Key, gesture.Box, gesture.StartBox));
    }
  };

  /** Keeps a box where the user put it and tells the host, unless it did not move. Always re-renders. */
  private commitPip(key: string, box: MediaStageBox, from?: MediaStageBox): void {
    if (this.stageSize && (!from || !sameRect(box, from))) {
      const rect = PipBoxToRect(box, this.stageSize);
      this.pipRects.set(key, rect);
      this.PipRectChange.emit({ Key: key, Rect: rect });
    }
    this.cdr.markForCheck();
  }

  private endGesture(): void {
    const gesture = this.gesture;
    if (!gesture) {
      return;
    }
    this.gesture = null;
    gesture.Handle.removeEventListener('pointermove', this.onPointerMove);
    gesture.Handle.removeEventListener('pointerup', this.onPointerUp);
    gesture.Handle.removeEventListener('pointercancel', this.onPointerUp);
  }

  /**
   * Measures now and again once the current change detection pass is over (a slot's own bindings, such as the class that
   * gives it its size, can update after the stage's inputs in the same pass), then follows the slot frame by frame for a
   * moment, so a sliding panel is tracked.
   */
  private settle(): void {
    this.measure();
    queueMicrotask(() => {
      if (!this.destroyed) {
        this.measure();
      }
    });
    this.settleUntil = performance.now() + SETTLE_MS;
    if (this.settleFrame !== null || typeof requestAnimationFrame === 'undefined') {
      return;
    }
    this.zone.runOutsideAngular(() => {
      const follow = (): void => {
        this.settleFrame = null;
        this.measure();
        if (performance.now() < this.settleUntil) {
          this.settleFrame = requestAnimationFrame(follow);
        }
      };
      this.settleFrame = requestAnimationFrame(follow);
    });
  }

  /**
   * Reads whether the stage is on screen, and the boxes of the slots and of {@link PipKeepClear} relative to it; an
   * element with no size (hidden) counts as none. Runs outside Angular while following the slot, and enters it only
   * when something changed.
   */
  private measure(): void {
    const stage = this.host.nativeElement.getBoundingClientRect();
    const shown = stage.width > 0 && stage.height > 0;
    const size = shown ? { Width: stage.width, Height: stage.height } : this.stageSize;
    const next = readSlotRect(this.tabSlot, stage);
    const nextStageSlot = readSlotRect(this.stageSlot, stage);
    const nextKeepClear = readSlotRect(this.keepClear, stage);
    if (
      shown === this.stageShown &&
      sameRect(next, this.slotRect) &&
      sameRect(nextStageSlot, this.stageSlotRect) &&
      sameRect(nextKeepClear, this.keepClearRect) &&
      sameSize(size, this.stageSize)
    ) {
      return;
    }
    this.zone.run(() => {
      this.stageShown = shown;
      this.slotRect = next;
      this.stageSlotRect = nextStageSlot;
      this.keepClearRect = nextKeepClear;
      this.stageSize = size;
      this.cdr.markForCheck();
    });
  }

  private observe(element: HTMLElement | null): void {
    if (element && this.resizeObserver) {
      this.resizeObserver.observe(element);
    }
  }

  private unobserve(element: HTMLElement | null): void {
    if (element && this.resizeObserver) {
      this.resizeObserver.unobserve(element);
    }
  }
}

/**
 * A slot's box (or {@link MediaStageComponent.PipKeepClear}'s) relative to the stage, or `null` for none, or one with no
 * size (hidden).
 */
function readSlotRect(slot: HTMLElement | null, stage: DOMRect): MediaStageBox | null {
  if (!slot) {
    return null;
  }
  const box = slot.getBoundingClientRect();
  if (box.width <= 0 || box.height <= 0) {
    return null;
  }
  return { Left: box.left - stage.left, Top: box.top - stage.top, Width: box.width, Height: box.height };
}

function sameRect(a: MediaStageBox | null, b: MediaStageBox | null): boolean {
  if (a === null || b === null) {
    return a === b;
  }
  return a.Left === b.Left && a.Top === b.Top && a.Width === b.Width && a.Height === b.Height;
}

function sameSize(a: MediaStageSize | null, b: MediaStageSize | null): boolean {
  if (a === null || b === null) {
    return a === b;
  }
  return a.Width === b.Width && a.Height === b.Height;
}

/** Styles a surface's box directly, while a gesture moves it outside Angular. */
function applyBox(element: HTMLElement, box: MediaStageBox): void {
  element.style.left = `${box.Left}px`;
  element.style.top = `${box.Top}px`;
  element.style.width = `${box.Width}px`;
  element.style.height = `${box.Height}px`;
}

function clampPanOffset(value: number, maxAbs: number): number {
  if (!Number.isFinite(value) || maxAbs <= 0) {
    return 0;
  }
  return Math.min(maxAbs, Math.max(-maxAbs, value));
}
