import {
  AfterViewInit,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ElementRef,
  EventEmitter,
  Input,
  OnChanges,
  OnDestroy,
  Output,
  SimpleChanges,
  ViewEncapsulation,
  inject,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import {
  AngularSplitModule,
  SplitDirection,
  SplitGutterInteractionEvent,
  SplitUnit,
} from 'angular-split';

/** Small keyboard step (px/%) for WAI-ARIA window splitter Arrow keys. */
const KEYBOARD_STEP = 16;

/** Coarse keyboard step (px/%) when Shift is held with Arrow keys. */
const KEYBOARD_LARGE_STEP = 48;

/** Default primary pane size in pixels when no initial size is supplied. */
const DEFAULT_PRIMARY_SIZE = 280;

/** Default minimum pane size (px) preventing navigation/drawer collapse below usable width. */
const DEFAULT_MIN_SIZE = 160;

/** Default maximum pane size (px) reserving space for the complementary flexible pane. */
const DEFAULT_MAX_SIZE = 640;

/** Default visual gutter hit-target thickness in pixels. */
const DEFAULT_GUTTER_SIZE = 6;

/**
 * Accessible two-pane resizable split container wrapping `angular-split`.
 *
 * Enforces WAI-ARIA `role="separator"` semantics (`aria-orientation`, `aria-valuenow`,
 * `aria-valuemin`, `aria-valuemax`, `aria-label`), keyboard resizing (`Arrow` +/-16,
 * `Shift+Arrow` +/-48, `Home`/`End`, `Enter`/`Space` collapse toggle), double-click
 * reset to `DefaultSize`, and semantic `--mj-*` styling.
 */
@Component({
  selector: 'mj-split-pane',
  standalone: true,
  imports: [CommonModule, AngularSplitModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  template: `
    <div
      class="mj-split-pane"
      [class.mj-split-pane--vertical]="Direction === 'vertical'"
      [class.mj-split-pane--collapsed]="Collapsible && Collapsed"
      [attr.data-primary-pane]="PrimaryPane">
      <as-split
        [direction]="Direction"
        [unit]="Unit"
        [gutterSize]="GutterSize"
        [gutterAriaLabel]="AriaLabel"
        [disabled]="Disabled || (Collapsible && Collapsed)"
        [useTransition]="false"
        (dragStart)="onSplitDragStart()"
        (dragEnd)="onSplitDragEnd($event)">
        <as-split-area
          [size]="PrimaryPane === 'first' ? EffectivePrimarySize : '*'"
          [minSize]="PrimaryPane === 'first' ? ClampedMinSize : '*'"
          [maxSize]="PrimaryPane === 'first' ? ClampedMaxSize : '*'"
          [visible]="PrimaryPane === 'first' ? !(Collapsible && Collapsed) : true">
          <ng-content select="[paneFirst]"></ng-content>
        </as-split-area>
        <as-split-area
          [size]="PrimaryPane === 'second' ? EffectivePrimarySize : '*'"
          [minSize]="PrimaryPane === 'second' ? ClampedMinSize : '*'"
          [maxSize]="PrimaryPane === 'second' ? ClampedMaxSize : '*'"
          [visible]="PrimaryPane === 'second' ? !(Collapsible && Collapsed) : true">
          <ng-content select="[paneSecond]"></ng-content>
        </as-split-area>
      </as-split>
    </div>
  `,
  styles: [`
    mj-split-pane {
      display: block;
      width: 100%;
      height: 100%;
      min-width: 0;
      min-height: 0;
    }

    .mj-split-pane {
      width: 100%;
      height: 100%;
      min-width: 0;
      min-height: 0;
    }

    .mj-split-pane as-split {
      width: 100%;
      height: 100%;
    }

    .mj-split-pane as-split-area {
      min-width: 0;
      min-height: 0;
    }

    .mj-split-pane .as-split-gutter {
      background-color: var(--mj-border-subtle);
      transition: background-color 150ms ease;
      position: relative;
      display: flex;
      align-items: center;
      justify-content: center;
    }

    .mj-split-pane .as-split-gutter:hover,
    .mj-split-pane .as-split-gutter.as-dragged {
      background-color: var(--mj-brand-primary);
    }

    .mj-split-pane .as-split-gutter:focus-visible {
      outline: none;
      box-shadow: var(--mj-focus-ring);
      background-color: var(--mj-brand-primary);
    }

    .mj-split-pane .as-split-gutter-icon {
      background-image: none !important;
      background-color: var(--mj-border-strong);
      border-radius: 999px;
      width: 2px;
      height: 24px;
      transition: background-color 150ms ease;
    }

    .mj-split-pane.mj-split-pane--vertical .as-split-gutter-icon {
      width: 24px;
      height: 2px;
    }

    .mj-split-pane .as-split-gutter:hover .as-split-gutter-icon,
    .mj-split-pane .as-split-gutter:focus-visible .as-split-gutter-icon {
      background-color: var(--mj-bg-surface);
    }

    /* Stack non-collapsed horizontal split panes vertically on mobile viewports so
       side-by-side fixed primary panes never crush or overlap the sibling pane. */
    @media (max-width: 768px) {
      .mj-split-pane:not(.mj-split-pane--vertical):not(.mj-split-pane--collapsed) {
        height: 100%;
        max-height: 100%;
        overflow-y: auto;
        -webkit-overflow-scrolling: touch;
      }

      .mj-split-pane:not(.mj-split-pane--vertical):not(.mj-split-pane--collapsed) > as-split {
        display: flex !important;
        flex-direction: column !important;
        grid-template-columns: minmax(0, 1fr) !important;
        height: auto !important;
        overflow: visible !important;
      }

      .mj-split-pane:not(.mj-split-pane--vertical):not(.mj-split-pane--collapsed) > as-split > as-split-area {
        flex: 0 0 auto !important;
        width: 100% !important;
        min-width: 0 !important;
        max-width: 100% !important;
        height: auto !important;
        overflow: visible !important;
      }

      .mj-split-pane:not(.mj-split-pane--vertical):not(.mj-split-pane--collapsed) > as-split > .as-split-gutter {
        display: none !important;
      }
    }
  `],
})
export class MJSplitPaneComponent implements AfterViewInit, OnChanges, OnDestroy {
  private readonly hostRef = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly cdr = inject(ChangeDetectorRef);

  /** Split axis direction: `'horizontal'` (left/right panes) or `'vertical'` (top/bottom panes). */
  @Input() Direction: SplitDirection = 'horizontal';

  /** Size unit passed to `angular-split`: `'pixel'` (default) or `'percent'`. */
  @Input() Unit: SplitUnit = 'pixel';

  /** Identifies which projected pane (`[paneFirst]` or `[paneSecond]`) holds the explicit size. */
  @Input() PrimaryPane: 'first' | 'second' = 'first';

  /** Current size of the primary pane in `Unit` units. */
  @Input() PrimarySize: number = DEFAULT_PRIMARY_SIZE;

  /** Default size restored when double-clicking the separator gutter. */
  @Input() DefaultSize: number = DEFAULT_PRIMARY_SIZE;

  /** Minimum allowed size of the primary pane. */
  @Input() MinSize: number = DEFAULT_MIN_SIZE;

  /** Maximum allowed size of the primary pane. */
  @Input() MaxSize: number = DEFAULT_MAX_SIZE;

  /** Visual gutter thickness in pixels. */
  @Input() GutterSize: number = DEFAULT_GUTTER_SIZE;

  /** Accessible label applied to the `role="separator"` element. */
  @Input() AriaLabel = 'Resize pane';

  /** Enables collapsing/expanding the primary pane via Enter/Space or `[Collapsed]`. */
  @Input() Collapsible = true;

  /** Whether the primary pane is currently collapsed. */
  @Input() Collapsed = false;

  /** Disables pointer and keyboard resizing when true. */
  @Input() Disabled = false;

  /** Emitted continuously during keyboard/reset resize operations and on drag completion. */
  @Output() PrimarySizeChange = new EventEmitter<number>();

  /** Emitted once when a resize interaction finishes (dragEnd, keyboard resize, or double-click reset). */
  @Output() ResizeEnd = new EventEmitter<number>();

  /** Emitted when collapsed state toggles via keyboard Enter/Space. */
  @Output() CollapsedChange = new EventEmitter<boolean>();

  private attachedGutter: HTMLElement | null = null;
  private isDragging = false;

  private readonly handleKeyDownBound = (event: KeyboardEvent) => this.onGutterKeyDown(event);
  private readonly handleDblClickBound = (event: MouseEvent) => {
    event.preventDefault();
    this.ResetToDefaultSize();
  };

  /** Clamped minimum boundary guarding inverted min/max inputs. */
  get ClampedMinSize(): number {
    return Math.min(this.MinSize, this.MaxSize);
  }

  /** Clamped maximum boundary guarding inverted min/max inputs. */
  get ClampedMaxSize(): number {
    return Math.max(this.MinSize, this.MaxSize);
  }

  /** Effective primary pane size clamped to `[ClampedMinSize, ClampedMaxSize]`. */
  get EffectivePrimarySize(): number {
    return this.clampSize(this.PrimarySize);
  }

  ngAfterViewInit(): void {
    this.syncGutterAccessibility();
  }

  ngOnChanges(_changes: SimpleChanges): void {
    Promise.resolve().then(() => this.syncGutterAccessibility());
  }

  ngOnDestroy(): void {
    this.detachGutterListener();
  }

  /** Resets the primary pane size to `DefaultSize` and notifies listeners. */
  public ResetToDefaultSize(): void {
    if (this.Disabled) {
      return;
    }
    this.commitNewSize(this.DefaultSize);
  }

  /** Toggles collapsed state when `Collapsible` is enabled. */
  public ToggleCollapse(): void {
    if (!this.Collapsible || this.Disabled) {
      return;
    }
    this.Collapsed = !this.Collapsed;
    this.CollapsedChange.emit(this.Collapsed);
    this.cdr.markForCheck();
    Promise.resolve().then(() => this.syncGutterAccessibility());
  }

  protected onSplitDragStart(): void {
    this.isDragging = true;
  }

  protected onSplitDragEnd(event: SplitGutterInteractionEvent): void {
    this.isDragging = false;
    const targetIndex = this.PrimaryPane === 'second' ? 1 : 0;
    const rawSize = event.sizes[targetIndex];
    if (typeof rawSize === 'number' && !Number.isNaN(rawSize)) {
      this.commitNewSize(rawSize);
    }
  }

  protected onSplitGutterDblClick(): void {
    this.ResetToDefaultSize();
  }

  private onGutterKeyDown(event: KeyboardEvent): void {
    if (this.Disabled) {
      return;
    }

    if (this.Collapsible && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      event.stopPropagation();
      this.ToggleCollapse();
      return;
    }

    const nextSize = this.computeKeyboardTargetSize(event.key, event.shiftKey);
    if (nextSize == null) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    this.commitNewSize(nextSize);
  }

  private computeKeyboardTargetSize(key: string, shiftKey: boolean): number | null {
    if (key === 'Home') {
      return this.ClampedMinSize;
    }
    if (key === 'End') {
      return this.ClampedMaxSize;
    }

    const step = shiftKey ? KEYBOARD_LARGE_STEP : KEYBOARD_STEP;
    const paneSign = this.PrimaryPane === 'second' ? -1 : 1;

    if (this.Direction === 'horizontal') {
      if (key === 'ArrowRight') {
        return this.EffectivePrimarySize + step * paneSign;
      }
      if (key === 'ArrowLeft') {
        return this.EffectivePrimarySize - step * paneSign;
      }
    } else {
      if (key === 'ArrowDown') {
        return this.EffectivePrimarySize + step * paneSign;
      }
      if (key === 'ArrowUp') {
        return this.EffectivePrimarySize - step * paneSign;
      }
    }

    return null;
  }

  private commitNewSize(rawSize: number): void {
    const clamped = this.clampSize(Math.round(rawSize));
    this.PrimarySize = clamped;
    this.PrimarySizeChange.emit(clamped);
    this.ResizeEnd.emit(clamped);
    this.cdr.markForCheck();
    this.syncGutterAccessibility();
  }

  private clampSize(size: number): number {
    const numeric = Number.isFinite(size) ? size : this.DefaultSize;
    return Math.min(this.ClampedMaxSize, Math.max(this.ClampedMinSize, numeric));
  }

  private syncGutterAccessibility(): void {
    const gutter: HTMLElement | null = this.hostRef.nativeElement.querySelector('.as-split-gutter');
    if (gutter !== this.attachedGutter) {
      this.detachGutterListener();
      if (gutter) {
        gutter.addEventListener('keydown', this.handleKeyDownBound, { capture: true });
        gutter.addEventListener('dblclick', this.handleDblClickBound);
        this.attachedGutter = gutter;
      }
    }

    if (!gutter) {
      return;
    }

    // WAI-ARIA Window Splitter: horizontal split (left/right panes) has a vertical separator bar.
    const ariaOrientation = this.Direction === 'horizontal' ? 'vertical' : 'horizontal';
    gutter.setAttribute('role', 'separator');
    gutter.setAttribute('tabindex', this.Disabled ? '-1' : '0');
    gutter.setAttribute('aria-orientation', ariaOrientation);
    gutter.setAttribute('aria-label', this.AriaLabel);
    gutter.setAttribute('aria-valuemin', String(this.ClampedMinSize));
    gutter.setAttribute('aria-valuemax', String(this.ClampedMaxSize));
    gutter.setAttribute('aria-valuenow', String(this.EffectivePrimarySize));
  }

  private detachGutterListener(): void {
    if (this.attachedGutter) {
      this.attachedGutter.removeEventListener('keydown', this.handleKeyDownBound, { capture: true });
      this.attachedGutter.removeEventListener('dblclick', this.handleDblClickBound);
      this.attachedGutter = null;
    }
  }
}
