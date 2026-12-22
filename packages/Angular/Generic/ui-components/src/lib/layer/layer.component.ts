import {
  ChangeDetectionStrategy,
  Component,
  Directive,
  ElementRef,
  OnDestroy,
  ViewEncapsulation,
  afterNextRender,
  booleanAttribute,
  computed,
  contentChild,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import {
  MJAfterLayerCloseEventArgs,
  MJAfterLayerOpenEventArgs,
  MJBeforeLayerCloseEventArgs,
  MJBeforeLayerOpenEventArgs,
  MJLayerCloseReason,
  SanitizeLayerSlug,
} from './layer-events';
import { MJLayerService } from './layer.service';
import { MJLayerPhoneMode, MJPhonePresentation } from './phone-presentation';

let nextLayerId = 0;
let nextLayerTitleId = 0;

type BooleanInputValue = boolean | string | null | undefined;

function optionalModalBoolean(value: BooleanInputValue): boolean | undefined {
  if (value === null || value === undefined) {
    return undefined;
  }
  return booleanAttribute(value);
}

/** `Closeable` defaults to true, so removing its attribute restores true rather than reading as false. */
function closeableBoolean(value: BooleanInputValue): boolean {
  return value === null || value === undefined ? true : booleanAttribute(value);
}

/** Named header slot directive for `<mj-layer>`. */
@Directive({
  selector: '[mjLayerHeader]',
  standalone: true,
  host: { class: 'mj-layer-header' },
})
export class MJLayerHeaderDirective {}

/** Named title directive for `<mj-layer>`, automatically wiring `aria-labelledby`. */
@Directive({
  selector: '[mjLayerTitle]',
  standalone: true,
  host: {
    class: 'mj-layer-title',
    '[attr.id]': 'TitleId',
  },
})
export class MJLayerTitleDirective {
  private readonly el = inject<ElementRef<HTMLElement>>(ElementRef);
  public readonly TitleId =
    this.el.nativeElement.getAttribute('id') || `mj-layer-title-${++nextLayerTitleId}`;
}

/**
 * Marks the consumer's own close control. Clicking it requests a close, and a phone sheet that has
 * one does not generate a fallback Close button.
 */
@Directive({
  selector: '[mjLayerClose]',
  standalone: true,
  host: { class: 'mj-layer-close' },
})
export class MJLayerCloseDirective {}

const LAYER_CLOSE_SELECTOR = '.mj-layer-close, [mj-layer-close], [mjlayerclose]';

/** Named body slot directive for `<mj-layer>`. */
@Directive({
  selector: '[mjLayerBody]',
  standalone: true,
  host: { class: 'mj-layer-body' },
})
export class MJLayerBodyDirective {}

/** Named footer slot directive for `<mj-layer>`. */
@Directive({
  selector: '[mjLayerFooter]',
  standalone: true,
  host: { class: 'mj-layer-footer' },
})
export class MJLayerFooterDirective {}

/**
 * Coordinated overlay primitive (`sheet`, `popover`, `menu`, `dialog`, `tooltip`, `toast`) backed
 * by {@link MJLayerService} (CDK `Overlay` + `DomPortal`), with cancelable `Before*`/`After*`
 * events, phone-sheet adaptation, and LIFO topmost Escape/backdrop coordination.
 *
 * `<mj-dialog>` stays the standard modal dialog. Use `<mj-layer>` for sheets, popovers and menus, and
 * for overlays that open over one another. Do not open an `mj-dialog` over a layer yet: it is not
 * registered with {@link MJLayerService}, so it draws underneath and Escape closes the layer first.
 */
@Component({
  selector: 'mj-layer',
  standalone: true,
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrls: ['./layer.component.css'],
  template: `
    <div class="mj-layer-staging" aria-hidden="true">
      <div
        #layerPanel
        [class]="PanelClasses()"
        tabindex="-1"
        [attr.role]="AriaRole()"
        [attr.aria-modal]="AriaModal()"
        [attr.aria-label]="AriaLabel()"
        [attr.aria-labelledby]="AriaLabelledBy()"
        (click)="OnPanelClick($event)"
      >
        @if (ShowGeneratedTitle()) {
          <div class="mj-layer-sheet-title" aria-hidden="true">{{ SheetTitleText() }}</div>
        }
        <ng-content />
        @if (ShowGeneratedClose()) {
          <button
            type="button"
            class="mj-layer-sheet-close mj-layer-close"
            [attr.role]="SafeKind() === 'menu' ? 'menuitem' : null"
            [attr.tabindex]="SafeKind() === 'menu' ? -1 : null"
          >
            {{ CloseLabel() }}
          </button>
        }
      </div>
    </div>
  `,
})
export class MJLayerComponent implements OnDestroy {
  private readonly layerService = inject(MJLayerService);
  private readonly layerId = `mj-layer-${++nextLayerId}`;

  private readonly layerPanel = viewChild<ElementRef<HTMLElement>>('layerPanel');
  private readonly titleDirective = contentChild(MJLayerTitleDirective);
  private readonly lightDomTitleId = signal<string | null>(null);

  public readonly Kind = input<string>('dialog');
  public readonly Placement = input<string>('center');
  public readonly Modal = input<boolean | undefined, BooleanInputValue>(undefined, {
    transform: optionalModalBoolean,
  });
  public readonly Closeable = input<boolean, BooleanInputValue>(true, { transform: closeableBoolean });
  public readonly Size = input<string>('md');
  public readonly Open = input(false, { transform: booleanAttribute });
  /**
   * How the layer presents on a phone viewport. When unset, defaults by `Kind`: `dialog`, `menu`,
   * and `popover` open as a bottom sheet, a side `sheet` fills an upright phone, and `tooltip`
   * and `toast` stay anchored.
   */
  public readonly PhonePresentation = input<MJPhonePresentation | undefined>(undefined);
  public readonly Anchor = input<string | HTMLElement | null>(null);
  public readonly Label = input<string>('');
  /** Text of the Close button a phone sheet generates when the consumer provides no close control. */
  public readonly CloseLabel = input<string>('Close');

  public readonly BeforeOpen = output<MJBeforeLayerOpenEventArgs>();
  /** A user or `RequestClose` asked to close. Not raised when the parent sets `Open` to false. */
  public readonly BeforeClose = output<MJBeforeLayerCloseEventArgs>();
  public readonly AfterOpen = output<MJAfterLayerOpenEventArgs>();
  /** The layer closed, by any route including the parent setting `Open` to false. */
  public readonly AfterClose = output<MJAfterLayerCloseEventArgs>();

  private readonly isOpenState = signal(false);
  private isCurrentlyOpen = false;
  private readonly activePhoneMode = signal<MJLayerPhoneMode | null>(null);
  private readonly hasConsumerClose = signal(false);

  protected readonly SheetTitleText = signal('');
  protected readonly SafeKind = computed(() => SanitizeLayerSlug(this.Kind(), 'dialog'));
  protected readonly SafePlacement = computed(() => SanitizeLayerSlug(this.Placement(), 'center'));
  protected readonly SafeSize = computed(() => SanitizeLayerSlug(this.Size(), 'md'));

  protected readonly EffectiveModal = computed(() => {
    const explicit = this.Modal();
    if (explicit !== undefined) {
      return explicit;
    }
    // A layer presented as a phone sheet or full screen becomes modal regardless of its desktop kind.
    if (this.activePhoneMode() !== null) {
      return true;
    }
    const kind = this.SafeKind();
    return kind !== 'popover' && kind !== 'menu' && kind !== 'tooltip' && kind !== 'toast';
  });

  protected readonly PanelClasses = computed(() =>
    [
      'mj-layer-panel',
      'mj-surface-overlay',
      `mj-layer-kind-${this.SafeKind()}`,
      `mj-layer-placement-${this.SafePlacement()}`,
      `mj-layer-size-${this.SafeSize()}`,
    ].join(' ')
  );

  private readonly hasConsumerTitle = computed(
    () => this.titleDirective() !== undefined || this.lightDomTitleId() !== null
  );

  protected readonly ShowGeneratedTitle = computed(
    () => this.activePhoneMode() !== null && !this.hasConsumerTitle() && this.SheetTitleText() !== ''
  );

  protected readonly ShowGeneratedClose = computed(
    () => this.activePhoneMode() !== null && this.Closeable() && !this.hasConsumerClose()
  );

  protected readonly AriaLabel = computed(() => {
    if (this.Label()) {
      return this.Label();
    }
    return this.ShowGeneratedTitle() ? this.SheetTitleText() : null;
  });

  protected readonly AriaRole = computed(() => {
    const kind = this.SafeKind();
    if (kind === 'menu') {
      return 'menu';
    }
    if (kind === 'toast') {
      return 'status';
    }
    if (kind === 'tooltip') {
      return 'tooltip';
    }
    return 'dialog';
  });

  protected readonly AriaModal = computed(() => {
    const kind = this.SafeKind();
    if (kind === 'menu' || kind === 'toast' || kind === 'tooltip') {
      return null;
    }
    return this.EffectiveModal() ? 'true' : null;
  });

  protected readonly AriaLabelledBy = computed(() => {
    if (this.Label()) {
      return null;
    }
    return this.titleDirective()?.TitleId ?? this.lightDomTitleId();
  });

  constructor() {
    afterNextRender(() => {
      const panelEl = this.layerPanel()?.nativeElement;
      if (panelEl) {
        this.syncLightDomTitleId(panelEl);
      }
    });

    effect(() => {
      this.isOpenState.set(this.Open());
    });

    effect(() => {
      const shouldBeOpen = this.isOpenState();
      const panelEl = this.layerPanel()?.nativeElement;

      if (shouldBeOpen && panelEl && !this.isCurrentlyOpen) {
        untracked(() => this.openLayer(panelEl));
      } else if (!shouldBeOpen && this.isCurrentlyOpen) {
        untracked(() => this.finishClose('programmatic'));
      }
    });
  }

  /** Requests closing the layer, honoring cancelable `BeforeClose` guards. */
  public RequestClose(reason: MJLayerCloseReason = 'programmatic'): void {
    const before = new MJBeforeLayerCloseEventArgs(reason);
    this.BeforeClose.emit(before);
    if (before.Cancel) {
      return;
    }

    this.isOpenState.set(false);
    this.finishClose(reason);
  }

  public ngOnDestroy(): void {
    this.isCurrentlyOpen = false;
    this.layerService.Close(this.layerId);
  }

  private finishClose(reason: MJLayerCloseReason): void {
    this.isCurrentlyOpen = false;
    this.layerService.Close(this.layerId);
    this.activePhoneMode.set(null);
    this.AfterClose.emit(new MJAfterLayerCloseEventArgs(reason));
  }

  protected OnPanelClick(event: MouseEvent): void {
    const target = event.target;
    if (target instanceof Element && target.closest(LAYER_CLOSE_SELECTOR) && this.Closeable()) {
      this.RequestClose('programmatic');
    }
  }

  private openLayer(panelEl: HTMLElement): void {
    const before = new MJBeforeLayerOpenEventArgs('open');
    this.BeforeOpen.emit(before);
    if (before.Cancel) {
      this.isCurrentlyOpen = false;
      this.isOpenState.set(false);
      return;
    }

    this.isCurrentlyOpen = true;
    this.syncLightDomTitleId(panelEl);
    this.activePhoneMode.set(
      this.layerService.ResolvePhoneMode(this.SafeKind(), this.PhonePresentation(), this.SafePlacement())
    );
    this.SheetTitleText.set(this.Label() || this.layerService.AccessibleNameOf(this.Anchor()));
    this.hasConsumerClose.set(
      panelEl.querySelector(`:is(${LAYER_CLOSE_SELECTOR}):not(.mj-layer-sheet-close)`) !== null
    );

    this.layerService.Open({
      Id: this.layerId,
      PanelElement: panelEl,
      Kind: this.SafeKind(),
      Placement: this.SafePlacement(),
      Modal: this.EffectiveModal(),
      Closeable: this.Closeable(),
      PhoneMode: this.activePhoneMode(),
      Title: this.resolveLayerName(panelEl),
      Anchor: this.Anchor(),
      OnRequestClose: (reason) => this.RequestClose(reason),
    });
    this.AfterOpen.emit(new MJAfterLayerOpenEventArgs('open'));
  }

  private resolveLayerName(panelEl: HTMLElement): string {
    const consumerTitle = panelEl
      .querySelector<HTMLElement>('.mj-layer-title, [mj-layer-title], [mjlayertitle]')
      ?.textContent?.trim();
    return this.Label() || consumerTitle || this.layerService.AccessibleNameOf(this.Anchor());
  }

  private syncLightDomTitleId(panelEl: HTMLElement): void {
    const titleEl = panelEl.querySelector<HTMLElement>(
      '.mj-layer-title, [mj-layer-title], [mjlayertitle]'
    );
    if (titleEl) {
      if (!titleEl.id) {
        titleEl.id = `${this.layerId}-title`;
      }
      this.lightDomTitleId.set(titleEl.id);
    } else {
      this.lightDomTitleId.set(null);
    }
  }
}
