import {
  ChangeDetectionStrategy,
  Component,
  DOCUMENT,
  Directive,
  ElementRef,
  type OnDestroy,
  ViewEncapsulation,
  afterNextRender,
  booleanAttribute,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
} from '@angular/core'; // mj-ui-layers-allow: optional ./angular tracer subpath binding isolated from L0 ./core
import {
  ComputeRowProps,
  DispatchPrimitiveElementEvent,
  IsCompositeRowRole,
  ResolveDocument,
  ResolveNextRovingIndex,
  ResolveRowKeyAction,
  ResolveRowKeyUpAction,
  type PrimitiveAfterEvent,
  type PrimitiveBeforeEvent,
  type RowItemRole,
  type StructuralDocument,
  type StructuralElement,
} from '../core/index.js';

type BooleanInputValue = boolean | string | null | undefined;

const CONTAINER_SYNC_CALLBACKS = new WeakMap<HTMLElement, Set<() => void>>();
const PENDING_SYNC_CONTAINERS = new WeakSet<HTMLElement>();

function scheduleContainerRovingSync(container: HTMLElement): void {
  if (PENDING_SYNC_CONTAINERS.has(container)) {
    return;
  }
  PENDING_SYNC_CONTAINERS.add(container);
  queueMicrotask(() => {
    PENDING_SYNC_CONTAINERS.delete(container);
    const callbacks = CONTAINER_SYNC_CALLBACKS.get(container);
    if (!callbacks) {
      return;
    }
    for (const cb of callbacks) {
      cb();
    }
  });
}

function optionalBooleanAttribute(value: BooleanInputValue): boolean | null {
  if (value === null || value === undefined) {
    return null;
  }
  return booleanAttribute(value);
}

function readOwnCssVar(vars: Readonly<Record<string, string>>, key: string): string | null {
  return Object.prototype.hasOwnProperty.call(vars, key) ? (vars[key] ?? null) : null;
}

/** Named leading part directive for `mj-row`. */
@Directive({
  selector: '[mjRowLeading]',
  standalone: true,
  host: { class: 'mj-row-leading' },
})
export class MJRowLeadingDirective {}

/** Named content part directive for `mj-row`. */
@Directive({
  selector: '[mjRowContent]',
  standalone: true,
  host: { class: 'mj-row-content' },
})
export class MJRowContentDirective {}

/** Named trailing part directive for `mj-row`. */
@Directive({
  selector: '[mjRowTrailing]',
  standalone: true,
  host: { class: 'mj-row-trailing' },
})
export class MJRowTrailingDirective {}

/**
 * Angular 21 tracer binding for the shared MJ UI Primitives `row` primitive.
 * Delegates class, `--_mj-*`, ARIA, and roving keyboard semantics to `core`.
 */
@Component({
  selector: 'mj-row',
  standalone: true,
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<ng-content />`,
  host: {
    '[class]': 'computedProps().ClassName',
    '[style.--_mj-row-explicit-min-height]': 'cssVar("--_mj-row-explicit-min-height")',
    '[style.--_mj-row-explicit-padding-block]': 'cssVar("--_mj-row-explicit-padding-block")',
    '[style.--_mj-row-explicit-padding-inline]': 'cssVar("--_mj-row-explicit-padding-inline")',
    '[style.--_mj-tone-text]': 'cssVar("--_mj-tone-text")',
    '[style.--_mj-tone-border]': 'cssVar("--_mj-tone-border")',
    '[style.--_mj-tone-bg]': 'cssVar("--_mj-tone-bg")',
    '[style.--_mj-visual-role-bg]': 'cssVar("--_mj-visual-role-bg")',
    '[style.--_mj-visual-role-border]': 'cssVar("--_mj-visual-role-border")',
    '[style.--_mj-visual-role-radius]': 'cssVar("--_mj-visual-role-radius")',
    '[style.--_mj-visual-role-padding-block]': 'cssVar("--_mj-visual-role-padding-block")',
    '[style.--_mj-visual-role-padding-inline]': 'cssVar("--_mj-visual-role-padding-inline")',
    '[attr.role]': 'computedProps().AriaRole',
    '[attr.tabindex]': 'computedProps().TabIndex',
    '[attr.aria-selected]': 'computedProps().AriaSelected',
    '[attr.aria-checked]': 'computedProps().AriaChecked',
    '[attr.aria-pressed]': 'computedProps().AriaPressed',
    '[attr.aria-disabled]': 'computedProps().AriaDisabled',
    '(click)': 'OnActivate($event)',
    '(keydown)': 'OnKeyDown($event)',
    '(keyup)': 'OnKeyUp($event)',
  },
})
export class MJRowComponent implements OnDestroy {
  private readonly hostEl = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injectedDoc = inject(DOCUMENT, { optional: true });
  private readonly fallbackTabStop = signal(false);
  private registeredContainer: HTMLElement | null = null;
  private readonly syncSelfCallback = (): void => this.recomputeFallbackTabStop();

  public readonly Density = input<string>('md');
  public readonly Interactive = input(false, { transform: booleanAttribute });
  public readonly Selected = input(false, { transform: booleanAttribute });
  public readonly Hovered = input(false, { transform: booleanAttribute });
  public readonly Pressed = input<boolean | null, BooleanInputValue>(null, {
    transform: optionalBooleanAttribute,
  });
  public readonly Disabled = input(false, { transform: booleanAttribute });
  public readonly Tone = input<string>('neutral');
  public readonly VisualRole = input<string>('row');
  public readonly ItemRole = input<RowItemRole | string>('button');

  public readonly BeforeSelect = output<PrimitiveBeforeEvent<'user'>>();
  public readonly AfterSelect = output<PrimitiveAfterEvent<'user'>>();

  protected readonly computedProps = computed(() =>
    ComputeRowProps({
      Density: this.Density(),
      Interactive: this.Interactive(),
      Selected: this.Selected(),
      Hovered: this.Hovered(),
      Pressed: this.Pressed(),
      Disabled: this.Disabled(),
      Tone: this.Tone(),
      VisualRole: this.VisualRole(),
      ItemRole: this.ItemRole(),
      RovingTabStop: this.fallbackTabStop(),
    }),
  );

  constructor() {
    afterNextRender(() => {
      this.auditRowSemantics();
      this.registerAndSyncContainer();
    });

    effect(() => {
      // Track input signals only (never computedProps/fallbackTabStop) so roving sync never self-triggers
      this.Interactive();
      this.Selected();
      this.Disabled();
      this.ItemRole();

      if (this.registeredContainer) {
        scheduleContainerRovingSync(this.registeredContainer);
      } else {
        this.registerAndSyncContainer();
      }
    });
  }

  public ngOnDestroy(): void {
    this.unregisterContainer();
  }

  /** Exposes the DI-injected document via the framework-free DOCUMENT seam. */
  public GetResolvedDocument(): StructuralDocument | null {
    return ResolveDocument(this.injectedDoc as StructuralDocument | null);
  }

  protected cssVar(name: string): string | null {
    return readOwnCssVar(this.computedProps().CssVars, name);
  }

  // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
  protected OnKeyDown(event: KeyboardEvent): void {
    const state = this.computedProps();
    const container = this.findCompositeContainer(state.SafeItemRole);
    const orientation =
      container?.getAttribute('role') === 'menubar' ||
      container?.getAttribute('aria-orientation') === 'horizontal'
        ? 'horizontal'
        : 'vertical';

    const action = ResolveRowKeyAction({
      Key: event.key,
      Interactive: state.IsInteractive,
      Disabled: state.IsDisabled,
      ItemRole: state.SafeItemRole,
      Orientation: orientation,
    });

    if (action === 'none') {
      return;
    }
    if (action === 'activate') {
      event.preventDefault();
      this.OnActivate(event);
      return;
    }
    if (action === 'defer-space') {
      event.preventDefault();
      return;
    }

    if (!container) {
      return;
    }
    const itemSelector =
      state.SafeItemRole === 'option'
        ? '[role="option"]:not([aria-disabled="true"])'
        : '[role="menuitem"]:not([aria-disabled="true"]), [role="menuitemradio"]:not([aria-disabled="true"])';
    const items = Array.from(container.querySelectorAll<HTMLElement>(itemSelector));
    const currentIndex = items.indexOf(this.hostEl.nativeElement);
    const nextIndex = ResolveNextRovingIndex({
      Action: action,
      CurrentIndex: currentIndex,
      ItemCount: items.length,
    });
    if (nextIndex === null) {
      return;
    }
    event.preventDefault();
    const target = items[nextIndex] ?? null;
    target?.focus();
    if (state.SafeItemRole === 'option' && target && target !== this.hostEl.nativeElement) {
      target.click();
    }
  }

  // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
  protected OnKeyUp(event: KeyboardEvent): void {
    const state = this.computedProps();
    const action = ResolveRowKeyUpAction({
      Key: event.key,
      Interactive: state.IsInteractive,
      Disabled: state.IsDisabled,
    });
    if (action === 'activate') {
      event.preventDefault();
      this.OnActivate(event);
    }
  }

  protected OnActivate(event?: Event): void {
    const state = this.computedProps();
    if (!state.IsInteractive || state.IsDisabled) {
      return;
    }
    if (typeof KeyboardEvent !== 'undefined' && event instanceof KeyboardEvent) {
      event.preventDefault();
    }

    const before: PrimitiveBeforeEvent<'user'> = { Cancel: false, Reason: 'user' };
    this.BeforeSelect.emit(before);
    const dispatcher: StructuralElement = {
      tagName: this.hostEl.nativeElement.tagName,
      dispatchEvent: (ev: object) => this.hostEl.nativeElement.dispatchEvent(ev as CustomEvent),
    };
    DispatchPrimitiveElementEvent(dispatcher, 'mj-before-select', before);
    if (before.Cancel) {
      return;
    }

    const after: PrimitiveAfterEvent<'user'> = { Reason: 'user' };
    this.AfterSelect.emit(after);
    DispatchPrimitiveElementEvent(dispatcher, 'mj-after-select', after);
  }

  private findCompositeContainer(role: RowItemRole): HTMLElement | null {
    if (!IsCompositeRowRole(role)) {
      return null;
    }
    const selector = role === 'option' ? '[role="listbox"]' : '[role="menu"], [role="menubar"]';
    return this.hostEl.nativeElement.closest<HTMLElement>(selector);
  }

  private auditRowSemantics(): void {
    const state = this.computedProps();
    if (!state.IsInteractive) {
      return;
    }
    const el = this.hostEl.nativeElement;
    if (el.querySelector('button, a[href], input, select, textarea')) {
      console.error(
        '[mj-row] WCAG 4.1.2 violation: interactive mj-row must not contain nested interactive controls.',
      );
    }
    if (state.SafeItemRole === 'option' && !el.closest('[role="listbox"]')) {
      console.error(
        '[mj-row] WCAG 4.1.2 violation: ItemRole="option" requires an ancestor [role="listbox"].',
      );
    }
  }

  private registerAndSyncContainer(): void {
    const el = this.hostEl.nativeElement;
    if (!el.isConnected) {
      return;
    }
    const state = this.computedProps();
    const nextContainer = state.IsInteractive ? this.findCompositeContainer(state.SafeItemRole) : null;

    if (nextContainer !== this.registeredContainer) {
      this.unregisterContainer();
      if (nextContainer) {
        let callbacks = CONTAINER_SYNC_CALLBACKS.get(nextContainer);
        if (!callbacks) {
          callbacks = new Set();
          CONTAINER_SYNC_CALLBACKS.set(nextContainer, callbacks);
        }
        callbacks.add(this.syncSelfCallback);
        this.registeredContainer = nextContainer;
      }
    }

    if (this.registeredContainer) {
      scheduleContainerRovingSync(this.registeredContainer);
    } else {
      this.fallbackTabStop.set(false);
    }
  }

  private unregisterContainer(): void {
    if (!this.registeredContainer) {
      return;
    }
    const prev = this.registeredContainer;
    this.registeredContainer = null;
    CONTAINER_SYNC_CALLBACKS.get(prev)?.delete(this.syncSelfCallback);
    scheduleContainerRovingSync(prev);
  }

  private recomputeFallbackTabStop(): void {
    const state = this.computedProps();
    if (!state.IsInteractive || state.IsDisabled || !this.registeredContainer) {
      this.fallbackTabStop.set(false);
      return;
    }
    const el = this.hostEl.nativeElement;
    const role = state.SafeItemRole;
    if (role === 'option') {
      const hasSelected = Boolean(
        this.registeredContainer.querySelector('[role="option"].is-selected, [role="option"][aria-selected="true"]'),
      );
      if (hasSelected) {
        this.fallbackTabStop.set(false);
        return;
      }
      const firstOption = this.registeredContainer.querySelector<HTMLElement>(
        '[role="option"]:not([aria-disabled="true"])',
      );
      this.fallbackTabStop.set(firstOption === el);
      return;
    }

    const hasSelected = Boolean(
      this.registeredContainer.querySelector('.mj-row.is-selected, [aria-checked="true"]'),
    );
    if (hasSelected) {
      this.fallbackTabStop.set(false);
      return;
    }
    const firstItem = this.registeredContainer.querySelector<HTMLElement>(
      '[role="menuitem"]:not([aria-disabled="true"]), [role="menuitemradio"]:not([aria-disabled="true"])',
    );
    this.fallbackTabStop.set(firstItem === el);
  }
}
