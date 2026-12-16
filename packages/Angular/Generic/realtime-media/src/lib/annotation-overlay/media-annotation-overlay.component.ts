import {
  AfterViewInit,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
  EventEmitter,
  Input,
  NgZone,
  OnDestroy,
  Output,
  ViewChild,
  inject,
} from '@angular/core';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import {
  BuildAnnotationSvgPath,
  ClientPointToNormalized,
  ComputeAnnotationArrowHeadPoints,
  ComputeAnnotationBoxSvgRect,
  ComputeContainedMediaRect,
  DEFAULT_MEDIA_LASER_FADE_MS,
  MEDIA_ANNOTATION_COLOR_OPTIONS,
  MEDIA_ANNOTATION_VIEWBOX_SIZE,
  type MediaAnnotationPoint,
  type MediaAnnotationStroke,
  type MediaAnnotationTool,
  type MediaAnnotationViewportRect,
} from './annotation-models';

interface ToolButtonOption {
  Tool: MediaAnnotationTool;
  Label: string;
  Icon: string;
}

const TOOL_OPTIONS: readonly ToolButtonOption[] = [
  { Tool: 'pen', Label: 'Pen', Icon: 'fa-solid fa-pen' },
  { Tool: 'highlighter', Label: 'Highlighter', Icon: 'fa-solid fa-highlighter' },
  { Tool: 'arrow', Label: 'Arrow', Icon: 'fa-solid fa-arrow-up-right-from-square' },
  { Tool: 'box', Label: 'Box', Icon: 'fa-regular fa-square' },
  { Tool: 'laser', Label: 'Laser', Icon: 'fa-solid fa-wand-magic-sparkles' },
];

/**
 * L1 presentational SVG annotation overlay (`<mj-media-annotation-overlay>`).
 * Projects normalized `0..1` coordinates cleanly onto the fitted video rectangle across arbitrary aspect ratios,
 * supporting pen, highlighter, arrow, box, auto-fading laser pointer, undo, clear mine / clear all, and host
 * `AllowAnnotations` lock state.
 */
@Component({
  selector: 'mj-media-annotation-overlay',
  standalone: true,
  imports: [MJButtonDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="mj-annot" [class.mj-annot--disabled]="!CanDraw" data-testid="media-annotation-overlay">
      <svg
        #svgCanvas
        class="mj-annot__svg"
        [class.mj-annot__svg--interactive]="CanDraw && AnnotationEnabled"
        [attr.viewBox]="'0 0 ' + ViewBoxSize + ' ' + ViewBoxSize"
        preserveAspectRatio="none"
        [style.left.px]="ViewportRect.Left"
        [style.top.px]="ViewportRect.Top"
        [style.width.px]="ViewportRect.Width"
        [style.height.px]="ViewportRect.Height"
        [attr.data-viewport-rect]="ViewportRectAttr"
        data-testid="annotation-svg-canvas"
        (pointerdown)="OnPointerDown($event)"
        (pointermove)="OnPointerMove($event)"
        (pointerup)="OnPointerUp($event)"
        (pointercancel)="OnPointerCancel()"
      >
        @for (stroke of RenderedStrokes; track stroke.ID) {
          @if (stroke.Tool === 'pen' || stroke.Tool === 'highlighter') {
            <path
              class="mj-annot__stroke"
              [attr.data-stroke-id]="stroke.ID"
              [attr.data-tool]="stroke.Tool"
              [attr.d]="PathFor(stroke)"
              [attr.stroke]="stroke.Color"
              [attr.stroke-width]="stroke.Tool === 'highlighter' ? stroke.Width * 3 : stroke.Width"
              [attr.stroke-opacity]="stroke.Tool === 'highlighter' ? 0.38 : 1"
              fill="none"
              stroke-linecap="round"
              stroke-linejoin="round"
              vector-effect="non-scaling-stroke"
            />
          } @else if (stroke.Tool === 'box') {
            @if (BoxRectFor(stroke); as box) {
              <rect
                class="mj-annot__stroke"
                [attr.data-stroke-id]="stroke.ID"
                [attr.data-tool]="stroke.Tool"
                [attr.x]="box.X"
                [attr.y]="box.Y"
                [attr.width]="box.Width"
                [attr.height]="box.Height"
                [attr.stroke]="stroke.Color"
                [attr.stroke-width]="stroke.Width"
                fill="none"
                vector-effect="non-scaling-stroke"
              />
            }
          } @else if (stroke.Tool === 'arrow') {
            @if (LineCoordsFor(stroke); as line) {
              <g [attr.data-stroke-id]="stroke.ID" [attr.data-tool]="stroke.Tool">
                <line
                  class="mj-annot__stroke"
                  [attr.x1]="line.X1"
                  [attr.y1]="line.Y1"
                  [attr.x2]="line.X2"
                  [attr.y2]="line.Y2"
                  [attr.stroke]="stroke.Color"
                  [attr.stroke-width]="stroke.Width"
                  stroke-linecap="round"
                  vector-effect="non-scaling-stroke"
                />
                @if (ArrowHeadFor(stroke); as head) {
                  <polygon [attr.points]="head" [attr.fill]="stroke.Color" />
                }
              </g>
            }
          }
        }

        @for (laser of ActiveLaserStrokes; track laser.ID) {
          <g class="mj-annot__laser" [attr.data-laser-id]="laser.ID" data-tool="laser">
            <path
              [attr.d]="PathFor(laser)"
              [attr.stroke]="laser.Color"
              [attr.stroke-width]="laser.Width * 1.4"
              stroke-opacity="0.7"
              fill="none"
              stroke-linecap="round"
              stroke-linejoin="round"
              vector-effect="non-scaling-stroke"
            />
            @if (LastPointScaled(laser); as tip) {
              <circle
                [attr.cx]="tip.X"
                [attr.cy]="tip.Y"
                r="10"
                [attr.fill]="laser.Color"
                fill-opacity="0.88"
              />
            }
          </g>
        }
      </svg>

      @if (ShowToolbar) {
        <div class="mj-annot__toolbar" role="toolbar" aria-label="Annotation tools" data-testid="annotation-toolbar">
          <button
            type="button"
            mjButton
            [Variant]="AnnotationEnabled ? 'primary' : 'outline'"
            Size="sm"
            data-testid="annotate-toggle-draw"
            [disabled]="!CanDraw"
            [attr.aria-pressed]="AnnotationEnabled"
            (click)="OnToggleDrawing()"
          >
            <i class="fa-solid fa-pencil" aria-hidden="true"></i>
            <span>{{ AnnotationEnabled ? 'Annotating' : 'Annotate' }}</span>
          </button>

          @if (CanDraw && AnnotationEnabled) {
            <div class="mj-annot__tools">
              @for (item of ToolOptions; track item.Tool) {
                <button
                  type="button"
                  mjButton
                  [Variant]="ActiveTool === item.Tool ? 'primary' : 'outline'"
                  Size="sm"
                  [attr.data-testid]="'annotate-tool-' + item.Tool"
                  [attr.aria-pressed]="ActiveTool === item.Tool"
                  [title]="item.Label"
                  (click)="OnSelectTool(item.Tool)"
                >
                  <i [class]="item.Icon" aria-hidden="true"></i>
                  <span>{{ item.Label }}</span>
                </button>
              }
            </div>

            <div class="mj-annot__colors" role="group" aria-label="Annotation color">
              @for (swatch of ColorOptions; track swatch.Label) {
                <button
                  type="button"
                  class="mj-annot__swatch"
                  [class.mj-annot__swatch--active]="ActiveColor === swatch.Value"
                  [style.background]="swatch.Value"
                  [attr.data-testid]="'annotate-color-' + swatch.Label.toLowerCase()"
                  [attr.aria-label]="swatch.Label"
                  [attr.aria-pressed]="ActiveColor === swatch.Value"
                  (click)="OnSelectColor(swatch.Value)"
                ></button>
              }
            </div>

            <button
              type="button"
              mjButton
              Variant="outline"
              Size="sm"
              data-testid="annotate-undo"
              [disabled]="!HasMyStrokes"
              (click)="OnUndo()"
            >
              <i class="fa-solid fa-rotate-left" aria-hidden="true"></i>
              <span>Undo</span>
            </button>

            <button
              type="button"
              mjButton
              Variant="outline"
              Size="sm"
              data-testid="annotate-clear-mine"
              [disabled]="!HasMyStrokes"
              (click)="OnClearMine()"
            >
              <span>Clear mine</span>
            </button>
          }

          @if (IsHost) {
            <button
              type="button"
              mjButton
              Variant="outline"
              Size="sm"
              data-testid="annotate-clear-all"
              [disabled]="Strokes.length === 0"
              (click)="OnClearAll()"
            >
              <span>Clear all</span>
            </button>

            <button
              type="button"
              mjButton
              [Variant]="AllowAnnotations ? 'outline' : 'warning'"
              Size="sm"
              data-testid="annotate-lock-toggle"
              [attr.aria-pressed]="!AllowAnnotations"
              (click)="OnToggleLock()"
            >
              <i class="fa-solid" [class.fa-unlock]="AllowAnnotations" [class.fa-lock]="!AllowAnnotations" aria-hidden="true"></i>
              <span>{{ AllowAnnotations ? 'Lock annotations' : 'Unlock annotations' }}</span>
            </button>
          }

          @if (!AllowAnnotations && !IsHost) {
            <span class="mj-annot__locked" data-testid="annotate-locked-badge">
              <i class="fa-solid fa-lock" aria-hidden="true"></i>
              <span>Annotations locked by host</span>
            </span>
          }
        </div>
      }
    </div>
  `,
  styles: [
    `
      :host {
        position: absolute;
        inset: 0;
        pointer-events: none;
        display: block;
      }
      .mj-annot {
        position: relative;
        width: 100%;
        height: 100%;
        pointer-events: none;
      }
      .mj-annot__svg {
        position: absolute;
        pointer-events: none;
        overflow: visible;
      }
      .mj-annot__svg--interactive {
        pointer-events: auto;
        cursor: crosshair;
        touch-action: none;
      }
      .mj-annot__toolbar {
        position: absolute;
        left: 50%;
        bottom: 12px;
        transform: translateX(-50%);
        z-index: 6;
        display: inline-flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
        padding: 6px 10px;
        border-radius: var(--mj-radius-md);
        background: var(--mj-bg-surface-elevated);
        border: 1px solid var(--mj-border-default);
        box-shadow: var(--mj-shadow-md);
        pointer-events: auto;
        max-width: calc(100% - 24px);
      }
      .mj-annot__tools,
      .mj-annot__colors {
        display: inline-flex;
        align-items: center;
        gap: 4px;
      }
      .mj-annot__swatch {
        width: 18px;
        height: 18px;
        padding: 0;
        border-radius: var(--mj-radius-full);
        border: 2px solid var(--mj-border-strong);
        cursor: pointer;
      }
      .mj-annot__swatch--active {
        border-color: var(--mj-text-primary);
        box-shadow: 0 0 0 2px var(--mj-border-focus);
      }
      .mj-annot__swatch:focus-visible {
        outline: none;
        box-shadow: var(--mj-focus-ring);
      }
      .mj-annot__locked {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 3px 8px;
        border-radius: var(--mj-radius-full);
        background: var(--mj-status-warning-bg);
        color: var(--mj-status-warning-text);
        border: 1px solid var(--mj-status-warning-border);
        font-size: var(--mj-text-xs);
        font-weight: var(--mj-font-semibold);
      }
      .mj-annot__laser {
        animation: mj-annot-laser-fade 1500ms ease-out forwards;
      }
      @keyframes mj-annot-laser-fade {
        0% {
          opacity: 1;
        }
        75% {
          opacity: 0.85;
        }
        100% {
          opacity: 0;
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .mj-annot__laser {
          animation: none;
        }
      }
    `,
  ],
})
export class MediaAnnotationOverlayComponent implements AfterViewInit, OnDestroy {
  private static readonly DEFAULT_STROKE_WIDTH = 4; // Default stroke width in 1000x1000 SVG units
  private static readonly DEFAULT_CONTAINER_WIDTH = 1280; // Fallback container width when layout metrics are unavailable
  private static readonly DEFAULT_CONTAINER_HEIGHT = 720; // Fallback container height when layout metrics are unavailable

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly zone = inject(NgZone);

  @ViewChild('svgCanvas') private svgCanvasRef?: ElementRef<SVGSVGElement>;

  public readonly ViewBoxSize = MEDIA_ANNOTATION_VIEWBOX_SIZE;
  public readonly ToolOptions = TOOL_OPTIONS;
  public readonly ColorOptions = MEDIA_ANNOTATION_COLOR_OPTIONS;

  /** Committed strokes to display on the overlay. */
  @Input() public Strokes: readonly MediaAnnotationStroke[] = [];
  /** Ephemeral laser-pointer strokes received or drawn locally. */
  @Input()
  public set LaserStrokes(value: readonly MediaAnnotationStroke[]) {
    this.laserStrokes = [...value];
    this.scheduleLaserCleanup();
  }
  public get LaserStrokes(): readonly MediaAnnotationStroke[] {
    return this.laserStrokes;
  }
  /** Local participant identity used for stroke attribution, undo, and Clear mine. */
  @Input() public LocalIdentity = 'local';
  /** Optional display name stamped on newly created strokes. */
  @Input() public LocalDisplayName?: string;
  /** Whether non-host participants are allowed to draw annotations (`mj.roomState.allowAnnotations`). */
  @Input() public AllowAnnotations = true;
  /** True when the local user is host and may clear all annotations or lock/unlock annotations. */
  @Input() public IsHost = false;
  /** Intrinsic width of the underlying shared video frame (for exact letterboxed SVG projection). */
  @Input() public MediaWidth = 0;
  /** Intrinsic height of the underlying shared video frame (for exact letterboxed SVG projection). */
  @Input() public MediaHeight = 0;
  /** Shows the floating annotation toolbar. */
  @Input() public ShowToolbar = true;
  /** Whether drawing mode starts active. */
  @Input() public AnnotationEnabled = false;
  /** Auto-fade duration in milliseconds for laser-pointer trails. */
  @Input() public LaserFadeMs = DEFAULT_MEDIA_LASER_FADE_MS;

  /** Active drawing tool (`pen` | `highlighter` | `arrow` | `box` | `laser`). */
  @Input() public ActiveTool: MediaAnnotationTool = 'pen';
  /** Active semantic stroke color. */
  @Input() public ActiveColor = MEDIA_ANNOTATION_COLOR_OPTIONS[0].Value;
  /** Base stroke width in SVG viewBox units. */
  @Input() public StrokeWidth = MediaAnnotationOverlayComponent.DEFAULT_STROKE_WIDTH;

  /** Emitted when a non-laser stroke finishes drawing. */
  @Output() public StrokeCommitted = new EventEmitter<MediaAnnotationStroke>();
  /** Emitted when a laser-pointer trail updates or completes. */
  @Output() public LaserPointerMoved = new EventEmitter<MediaAnnotationStroke>();
  /** Emitted when the user clicks Undo. */
  @Output() public UndoRequested = new EventEmitter<void>();
  /** Emitted when the user clicks Clear mine. */
  @Output() public ClearMineRequested = new EventEmitter<void>();
  /** Emitted when the host clicks Clear all. */
  @Output() public ClearAllRequested = new EventEmitter<void>();
  /** Emitted when the host toggles the `AllowAnnotations` lock. */
  @Output() public AllowAnnotationsChange = new EventEmitter<boolean>();
  /** Emitted when drawing mode toggles on/off. */
  @Output() public AnnotationEnabledChange = new EventEmitter<boolean>();

  private laserStrokes: MediaAnnotationStroke[] = [];
  private activeDraftStroke: MediaAnnotationStroke | null = null;
  private activePointerId: number | null = null;
  private containerWidth = 0;
  private containerHeight = 0;
  private resizeObserver: ResizeObserver | null = null;
  private laserCleanupTimer: ReturnType<typeof setTimeout> | null = null;
  private nextStrokeSeq = 0;

  /** Whether the local user is currently permitted to draw annotations. */
  public get CanDraw(): boolean {
    return this.AllowAnnotations || this.IsHost;
  }

  /** Whether the current user has at least one committed stroke to undo or clear. */
  public get HasMyStrokes(): boolean {
    return this.Strokes.some((s) => s.AuthorIdentity === this.LocalIdentity);
  }

  /** Combined committed strokes plus any in-progress draft stroke. */
  public get RenderedStrokes(): readonly MediaAnnotationStroke[] {
    if (!this.activeDraftStroke || this.activeDraftStroke.Tool === 'laser') {
      return this.Strokes;
    }
    return [...this.Strokes, this.activeDraftStroke];
  }

  /** Active non-expired laser trails plus an in-progress laser stroke. */
  public get ActiveLaserStrokes(): readonly MediaAnnotationStroke[] {
    const now = Date.now();
    const live = this.laserStrokes.filter((l) => now - l.CreatedAt < this.LaserFadeMs);
    if (this.activeDraftStroke && this.activeDraftStroke.Tool === 'laser') {
      return [...live, this.activeDraftStroke];
    }
    return live;
  }

  /** Computed letterboxed SVG viewport rectangle matching the rendered shared video frame. */
  public get ViewportRect(): MediaAnnotationViewportRect {
    const w = this.containerWidth > 0 ? this.containerWidth : MediaAnnotationOverlayComponent.DEFAULT_CONTAINER_WIDTH;
    const h = this.containerHeight > 0 ? this.containerHeight : MediaAnnotationOverlayComponent.DEFAULT_CONTAINER_HEIGHT;
    return ComputeContainedMediaRect(w, h, this.MediaWidth, this.MediaHeight);
  }

  /** Serialized viewport rectangle attribute for deterministic DOM & Playwright verification. */
  public get ViewportRectAttr(): string {
    const r = this.ViewportRect;
    return `${Math.round(r.Left)},${Math.round(r.Top)},${Math.round(r.Width)},${Math.round(r.Height)}`;
  }

  public ngAfterViewInit(): void {
    this.measureContainer();
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        this.zone.run(() => {
          this.measureContainer();
          this.cdr.markForCheck();
        });
      });
      this.resizeObserver.observe(this.host.nativeElement);
    }
  }

  public ngOnDestroy(): void {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    if (this.laserCleanupTimer) {
      clearTimeout(this.laserCleanupTimer);
      this.laserCleanupTimer = null;
    }
  }

  /** Updates container dimensions manually (helpful in headless/unit tests without ResizeObserver ticks). */
  public RefreshViewportRect(): void {
    this.measureContainer();
    this.cdr.markForCheck();
  }

  /** Toggles interactive annotation drawing mode on or off. */
  public OnToggleDrawing(): void {
    if (!this.CanDraw) {
      return;
    }
    this.AnnotationEnabled = !this.AnnotationEnabled;
    this.AnnotationEnabledChange.emit(this.AnnotationEnabled);
    this.cdr.markForCheck();
  }

  /** Selects the active vector annotation tool. */
  public OnSelectTool(tool: MediaAnnotationTool): void {
    this.ActiveTool = tool;
    this.cdr.markForCheck();
  }

  /** Selects the active stroke color. */
  public OnSelectColor(color: string): void {
    this.ActiveColor = color;
    this.cdr.markForCheck();
  }

  /** Emits an undo request. */
  public OnUndo(): void {
    if (!this.CanDraw) {
      return;
    }
    this.UndoRequested.emit();
  }

  /** Emits a clear-mine request. */
  public OnClearMine(): void {
    if (!this.CanDraw) {
      return;
    }
    this.ClearMineRequested.emit();
  }

  /** Emits a host clear-all request. */
  public OnClearAll(): void {
    if (!this.IsHost) {
      return;
    }
    this.ClearAllRequested.emit();
  }

  /** Toggles the host `AllowAnnotations` lock and emits {@link AllowAnnotationsChange}. */
  public OnToggleLock(): void {
    if (!this.IsHost) {
      return;
    }
    this.AllowAnnotations = !this.AllowAnnotations;
    this.AllowAnnotationsChange.emit(this.AllowAnnotations);
    this.cdr.markForCheck();
  }

  /** Starts a normalized SVG stroke on pointer down when drawing is enabled and permitted. */
  public OnPointerDown(event: PointerEvent): void {
    if (!this.CanDraw || !this.AnnotationEnabled || event.button !== 0) {
      return;
    }
    const point = this.pointFromEvent(event);
    if (!point) {
      return;
    }
    const pointerId = event.pointerId ?? 0;
    this.activePointerId = pointerId;
    this.svgCanvasRef?.nativeElement.setPointerCapture?.(pointerId);
    this.activeDraftStroke = {
      ID: `${this.LocalIdentity}-${Date.now()}-${++this.nextStrokeSeq}`,
      AuthorIdentity: this.LocalIdentity,
      ...(this.LocalDisplayName ? { AuthorDisplayName: this.LocalDisplayName } : {}),
      Tool: this.ActiveTool,
      Color: this.ActiveColor,
      Width: this.StrokeWidth,
      Points: [point],
      CreatedAt: Date.now(),
    };
    this.cdr.markForCheck();
  }

  /** Appends or updates normalized coordinates while dragging. */
  public OnPointerMove(event: PointerEvent): void {
    const pointerId = event.pointerId ?? 0;
    if (!this.activeDraftStroke || (this.activePointerId !== null && pointerId !== this.activePointerId)) {
      return;
    }
    if (!this.CanDraw) {
      this.OnPointerCancel();
      return;
    }
    const point = this.pointFromEvent(event);
    if (!point) {
      return;
    }
    if (this.activeDraftStroke.Tool === 'arrow' || this.activeDraftStroke.Tool === 'box') {
      const origin = this.activeDraftStroke.Points[0];
      this.activeDraftStroke = {
        ...this.activeDraftStroke,
        Points: [origin, point],
      };
    } else {
      this.activeDraftStroke = {
        ...this.activeDraftStroke,
        Points: [...this.activeDraftStroke.Points, point],
      };
    }
    if (this.activeDraftStroke.Tool === 'laser') {
      this.LaserPointerMoved.emit(this.activeDraftStroke);
    }
    this.cdr.markForCheck();
  }

  /** Finalizes the active stroke and emits {@link StrokeCommitted} (or records laser fade). */
  public OnPointerUp(event: PointerEvent): void {
    const pointerId = event.pointerId ?? 0;
    if (!this.activeDraftStroke || (this.activePointerId !== null && pointerId !== this.activePointerId)) {
      return;
    }
    const finalStroke = this.activeDraftStroke;
    this.activeDraftStroke = null;
    this.activePointerId = null;
    if (!this.CanDraw) {
      this.cdr.markForCheck();
      return;
    }
    if (finalStroke.Tool === 'laser') {
      const stamped: MediaAnnotationStroke = { ...finalStroke, CreatedAt: Date.now() };
      const stampedKey = stamped.ID.trim().toLowerCase();
      this.laserStrokes = [
        ...this.laserStrokes.filter((l) => l.ID.trim().toLowerCase() !== stampedKey),
        stamped,
      ];
      this.scheduleLaserCleanup();
      this.LaserPointerMoved.emit(stamped);
    } else {
      this.StrokeCommitted.emit(finalStroke);
    }
    this.cdr.markForCheck();
  }

  /** Cancels an in-progress draft stroke without committing it. */
  public OnPointerCancel(): void {
    this.activeDraftStroke = null;
    this.activePointerId = null;
    this.cdr.markForCheck();
  }

  /** Computes the SVG path string for a stroke. */
  public PathFor(stroke: MediaAnnotationStroke): string {
    return BuildAnnotationSvgPath(stroke.Points);
  }

  /** Computes the SVG bounding box for a `box` stroke. */
  public BoxRectFor(stroke: MediaAnnotationStroke): { X: number; Y: number; Width: number; Height: number } | null {
    if (stroke.Points.length < 2) {
      return null;
    }
    return ComputeAnnotationBoxSvgRect(stroke.Points);
  }

  /** Computes start/end SVG line coordinates for an `arrow` stroke. */
  public LineCoordsFor(stroke: MediaAnnotationStroke): { X1: number; Y1: number; X2: number; Y2: number } | null {
    if (stroke.Points.length < 2) {
      return null;
    }
    const start = stroke.Points[0];
    const end = stroke.Points[stroke.Points.length - 1];
    return {
      X1: start.X * MEDIA_ANNOTATION_VIEWBOX_SIZE,
      Y1: start.Y * MEDIA_ANNOTATION_VIEWBOX_SIZE,
      X2: end.X * MEDIA_ANNOTATION_VIEWBOX_SIZE,
      Y2: end.Y * MEDIA_ANNOTATION_VIEWBOX_SIZE,
    };
  }

  /** Computes arrowhead polygon points for an `arrow` stroke. */
  public ArrowHeadFor(stroke: MediaAnnotationStroke): string {
    return ComputeAnnotationArrowHeadPoints(stroke.Points);
  }

  /** Computes the tip coordinate in SVG viewBox space for a laser-pointer stroke. */
  public LastPointScaled(stroke: MediaAnnotationStroke): { X: number; Y: number } | null {
    if (stroke.Points.length === 0) {
      return null;
    }
    const last = stroke.Points[stroke.Points.length - 1];
    return {
      X: last.X * MEDIA_ANNOTATION_VIEWBOX_SIZE,
      Y: last.Y * MEDIA_ANNOTATION_VIEWBOX_SIZE,
    };
  }

  private pointFromEvent(event: PointerEvent): MediaAnnotationPoint | null {
    const svg = this.svgCanvasRef?.nativeElement;
    if (!svg) {
      return null;
    }
    const rect = svg.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      return ClientPointToNormalized(event.clientX, event.clientY, rect);
    }
    const vp = this.ViewportRect;
    return ClientPointToNormalized(event.clientX, event.clientY, {
      left: vp.Left,
      top: vp.Top,
      width: vp.Width,
      height: vp.Height,
    });
  }

  private measureContainer(): void {
    const box = this.host.nativeElement.getBoundingClientRect();
    if (box.width > 0 && box.height > 0) {
      this.containerWidth = box.width;
      this.containerHeight = box.height;
    }
  }

  private scheduleLaserCleanup(): void {
    if (this.laserCleanupTimer) {
      clearTimeout(this.laserCleanupTimer);
      this.laserCleanupTimer = null;
    }
    const now = Date.now();
    const active = this.laserStrokes.filter((l) => now - l.CreatedAt < this.LaserFadeMs);
    this.laserStrokes = active;
    if (active.length === 0) {
      return;
    }
    const earliestExpiry = Math.min(...active.map((l) => l.CreatedAt + this.LaserFadeMs - now));
    const delayMs = Math.max(20, earliestExpiry);
    this.laserCleanupTimer = setTimeout(() => {
      this.zone.run(() => {
        const currentNow = Date.now();
        this.laserStrokes = this.laserStrokes.filter((l) => currentNow - l.CreatedAt < this.LaserFadeMs);
        this.scheduleLaserCleanup();
        this.cdr.markForCheck();
      });
    }, delayMs);
  }
}
