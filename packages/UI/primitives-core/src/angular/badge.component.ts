import {
  ChangeDetectionStrategy,
  Component,
  DOCUMENT,
  Directive,
  ViewEncapsulation,
  booleanAttribute,
  computed,
  inject,
  input,
  output,
} from '@angular/core'; // mj-ui-layers-allow: optional ./angular tracer subpath binding isolated from L0 ./core
import {
  ComputeBadgeProps,
  ResolveDocument,
  type PrimitiveAfterEvent,
  type StructuralDocument,
} from '../core/index.js';
import { MJIconComponent } from './icon.component.js';

function readOwnCssVar(vars: Readonly<Record<string, string>>, key: string): string | null {
  return Object.prototype.hasOwnProperty.call(vars, key) ? (vars[key] ?? null) : null;
}

/** Named indicator part directive for `mj-badge`. */
@Directive({
  selector: '[mjBadgeIndicator]',
  standalone: true,
  host: { class: 'mj-badge-indicator' },
})
export class MJBadgeIndicatorDirective {}

/** Named icon part directive for `mj-badge`. */
@Directive({
  selector: '[mjBadgeIcon]',
  standalone: true,
  host: { class: 'mj-badge-icon' },
})
export class MJBadgeIconDirective {}

/** Named label part directive for `mj-badge`. */
@Directive({
  selector: '[mjBadgeLabel]',
  standalone: true,
  host: { class: 'mj-badge-label' },
})
export class MJBadgeLabelDirective {}

/**
 * Angular 21 binding for the shared MJ UI Primitives `badge` primitive.
 * Delegates variant, size, dot/icon flags, interactive no-drag, and ARIA attributes to `ComputeBadgeProps`.
 */
@Component({
  selector: 'mj-badge',
  standalone: true,
  imports: [MJIconComponent],
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (computedProps().HasDot) {
      <span class="mj-badge-indicator" aria-hidden="true"></span>
    }
    @if (computedProps().SafeIcon; as iconName) {
      <span class="mj-badge-icon" aria-hidden="true">
        <mj-icon [Name]="iconName" Size="xs" [Decorative]="true" />
      </span>
    }
    <span class="mj-badge-label"><ng-content /></span>
  `,
  host: {
    '[class]': 'computedProps().ClassName',
    '[attr.role]': 'computedProps().AriaRole',
    '[attr.tabindex]': 'computedProps().TabIndex',
    '[attr.aria-label]': 'computedProps().AriaLabel',
    '[style.--_mj-badge-min-height]': 'cssVar("--_mj-badge-min-height")',
    '[style.--_mj-badge-font-size]': 'cssVar("--_mj-badge-font-size")',
    '[style.--_mj-badge-padding-inline]': 'cssVar("--_mj-badge-padding-inline")',
    '[style.--_mj-tone-text]': 'cssVar("--_mj-tone-text")',
    '[style.--_mj-tone-border]': 'cssVar("--_mj-tone-border")',
    '[style.--_mj-tone-bg]': 'cssVar("--_mj-tone-bg")',
    '[style.--_mj-visual-role-bg]': 'cssVar("--_mj-visual-role-bg")',
    '[style.--_mj-visual-role-border]': 'cssVar("--_mj-visual-role-border")',
    '[style.--_mj-visual-role-text]': 'cssVar("--_mj-visual-role-text")',
    '[style.--_mj-visual-role-radius]': 'cssVar("--_mj-visual-role-radius")',
    '(click)': 'OnActivate()',
    '(keydown.enter)': 'OnKeyActivate($event)',
    '(keyup.space)': 'OnKeyActivate($event)',
  },
})
export class MJBadgeComponent {
  private readonly injectedDoc = inject(DOCUMENT, { optional: true });

  public readonly Tone = input<string>('neutral');
  public readonly Variant = input<string>('subtle');
  public readonly Size = input<string>('sm');
  public readonly Dot = input(false, { transform: booleanAttribute });
  public readonly Icon = input<string | null>(null);
  public readonly Pill = input(false, { transform: booleanAttribute });
  public readonly Interactive = input(false, { transform: booleanAttribute });
  public readonly VisualRole = input<string>('badge');
  public readonly AriaLabel = input<string | null>(null);

  public readonly Activated = output<PrimitiveAfterEvent<'user'>>();

  protected readonly computedProps = computed(() =>
    ComputeBadgeProps({
      Tone: this.Tone(),
      Variant: this.Variant(),
      Size: this.Size(),
      Dot: this.Dot(),
      Icon: this.Icon(),
      Pill: this.Pill(),
      Interactive: this.Interactive(),
      VisualRole: this.VisualRole(),
      AriaLabel: this.AriaLabel(),
    }),
  );

  /** Exposes the DI-injected document via the framework-free DOCUMENT seam. */
  public GetResolvedDocument(): StructuralDocument | null {
    return ResolveDocument(this.injectedDoc as StructuralDocument | null);
  }

  protected cssVar(name: string): string | null {
    return readOwnCssVar(this.computedProps().CssVars, name);
  }

  // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
  protected OnActivate(): void {
    if (!this.computedProps().IsInteractive) {
      return;
    }
    this.Activated.emit({ Reason: 'user' });
  }

  // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
  protected OnKeyActivate(event: Event): void {
    if (!this.computedProps().IsInteractive) {
      return;
    }
    event.preventDefault();
    this.OnActivate();
  }
}
