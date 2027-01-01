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
  ComputeStatTileProps,
  ResolveDocument,
  type MetricTrend,
  type PrimitiveAfterEvent,
  type PrimitiveBeforeEvent,
  type StructuralDocument,
} from '../core/index.js';
import { MJBadgeComponent } from './badge.component.js';
import { MJIconComponent } from './icon.component.js';
import { MJMetricComponent } from './metric.component.js';
import { OptionalBooleanAttribute, type BooleanInputValue } from './optional-boolean-attribute.js';

function readOwnCssVar(vars: Readonly<Record<string, string>>, key: string): string | null {
  return Object.prototype.hasOwnProperty.call(vars, key) ? (vars[key] ?? null) : null;
}

/** Named header part directive for `mj-stat-tile`. */
@Directive({
  selector: '[mjStatTileHeader]',
  standalone: true,
  host: { class: 'mj-stat-tile-header' },
})
export class MJStatTileHeaderDirective {}

/** Named icon part directive for `mj-stat-tile`. */
@Directive({
  selector: '[mjStatTileIcon]',
  standalone: true,
  host: { class: 'mj-stat-tile-icon' },
})
export class MJStatTileIconDirective {}

/** Named badge part directive for `mj-stat-tile`. */
@Directive({
  selector: '[mjStatTileBadge]',
  standalone: true,
  host: { class: 'mj-stat-tile-badge' },
})
export class MJStatTileBadgeDirective {}

/** Named metric part directive for `mj-stat-tile`. */
@Directive({
  selector: '[mjStatTileMetric]',
  standalone: true,
  host: { class: 'mj-stat-tile-metric' },
})
export class MJStatTileMetricDirective {}

/** Named sparkline slot directive for `mj-stat-tile`. */
@Directive({
  selector: '[mjStatTileSparkline]',
  standalone: true,
  host: { class: 'mj-stat-tile-sparkline' },
})
export class MJStatTileSparklineDirective {}

/** Named footer part directive for `mj-stat-tile`. */
@Directive({
  selector: '[mjStatTileFooter]',
  standalone: true,
  host: { class: 'mj-stat-tile-footer' },
})
export class MJStatTileFooterDirective {}

/**
 * Angular 21 binding for the shared MJ UI Primitives `stat-tile` composite primitive.
 * Delegates composed card, metric, badge, icon, and sparkline metadata to `ComputeStatTileProps`.
 */
@Component({
  selector: 'mj-stat-tile',
  standalone: true,
  imports: [MJBadgeComponent, MJIconComponent, MJMetricComponent],
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (computedProps().Icon || computedProps().Badge) {
      <div class="mj-stat-tile-header">
        @if (computedProps().Icon; as icon) {
          <span class="mj-stat-tile-icon">
            <mj-icon [Name]="icon.SafeName" [Size]="icon.SafeSize" [Tone]="icon.SafeTone" [Decorative]="true" />
          </span>
        }
        @if (computedProps().Badge; as badge) {
          <span class="mj-stat-tile-badge">
            <mj-badge [Tone]="badge.SafeTone" [Variant]="badge.SafeVariant" [Size]="badge.SafeSize" [Pill]="badge.IsPill">
              {{ computedProps().BadgeText }}
            </mj-badge>
          </span>
        }
      </div>
    }
    <div class="mj-stat-tile-metric">
      <mj-metric
        [Label]="computedProps().Metric.SafeLabel"
        [Value]="computedProps().Metric.FormattedValue"
        [FormattedDelta]="computedProps().Metric.FormattedDelta"
        [Trend]="computedProps().Metric.SafeTrend"
        [Unit]="computedProps().Metric.SafeUnit"
        [Size]="computedProps().Metric.SafeSize"
        [Density]="computedProps().Metric.SafeDensity"
        [Tone]="computedProps().Metric.SafeTone"
      />
    </div>
    @if (computedProps().Sparkline.Enabled) {
      <div class="mj-stat-tile-sparkline" aria-hidden="true">
        @if (computedProps().Sparkline.SvgPolylinePoints; as pts) {
          <svg viewBox="0 0 100 24" preserveAspectRatio="none" width="100%" height="24">
            <polyline fill="none" stroke="currentColor" stroke-width="2" [attr.points]="pts" />
          </svg>
        }
        <ng-content select="[mjStatTileSparkline]" />
      </div>
    }
    <ng-content select="[mjStatTileFooter]" />
  `,
  host: {
    '[class]': 'computedProps().ClassName',
    '[attr.role]': 'computedProps().AriaRole',
    '[attr.tabindex]': 'computedProps().TabIndex',
    '[attr.aria-pressed]': 'computedProps().AriaPressed',
    '[attr.aria-disabled]': 'computedProps().AriaDisabled',
    '[attr.aria-label]': 'computedProps().AriaLabel',
    '[style.--_mj-card-level-bg]': 'cssVar("--_mj-card-level-bg")',
    '[style.--_mj-card-level-border]': 'cssVar("--_mj-card-level-border")',
    '[style.--_mj-card-level-shadow]': 'cssVar("--_mj-card-level-shadow")',
    '[style.--_mj-card-elevation-shadow]': 'cssVar("--_mj-card-elevation-shadow")',
    '[style.--_mj-stat-tile-padding]': 'cssVar("--_mj-stat-tile-padding")',
    '[style.--_mj-stat-tile-gap]': 'cssVar("--_mj-stat-tile-gap")',
    '[style.--_mj-stat-tile-min-height]': 'cssVar("--_mj-stat-tile-min-height")',
    '[style.--_mj-tone-text]': 'cssVar("--_mj-tone-text")',
    '[style.--_mj-tone-border]': 'cssVar("--_mj-tone-border")',
    '[style.--_mj-tone-bg]': 'cssVar("--_mj-tone-bg")',
    '[style.--_mj-visual-role-bg]': 'cssVar("--_mj-visual-role-bg")',
    '[style.--_mj-visual-role-border]': 'cssVar("--_mj-visual-role-border")',
    '(click)': 'OnActivate()',
    '(keydown.enter)': 'OnKeyActivate($event)',
    '(keydown.space)': 'OnSpaceKeyDown($event)',
    '(keyup.space)': 'OnKeyActivate($event)',
  },
})
export class MJStatTileComponent {
  private readonly injectedDoc = inject(DOCUMENT, { optional: true });

  public readonly Level = input<string>('elevated');
  public readonly Elevation = input<string>('sm');
  public readonly Interactive = input(false, { transform: booleanAttribute });
  public readonly Selected = input(false, { transform: booleanAttribute });
  public readonly Hovered = input(false, { transform: booleanAttribute });
  /** Toggle state for `aria-pressed`. Leave unset when activation navigates or opens something. */
  public readonly Pressed = input<boolean | null, BooleanInputValue>(null, {
    transform: OptionalBooleanAttribute,
  });
  public readonly Disabled = input(false, { transform: booleanAttribute });
  public readonly Size = input<string>('md');
  public readonly Tone = input<string>('neutral');
  public readonly VisualRole = input<string>('stat-tile');
  public readonly AriaLabel = input<string | null>(null);
  public readonly Label = input<string>('');
  public readonly Value = input<string | number | null>(null);
  public readonly FormattedDelta = input<string | null>(null);
  public readonly Trend = input<MetricTrend | string>('flat');
  public readonly Unit = input<string | null>(null);
  public readonly BadgeText = input<string | null>(null);
  public readonly BadgeTone = input<string | null>(null);
  public readonly BadgeVariant = input<string | null>(null);
  public readonly IconName = input<string | null>(null);
  public readonly IconTone = input<string | null>(null);
  public readonly HasSparkline = input(false, { transform: booleanAttribute });
  public readonly SparklineValues = input<readonly number[] | null>(null);

  public readonly BeforeActivate = output<PrimitiveBeforeEvent<'user'>>();
  public readonly AfterActivate = output<PrimitiveAfterEvent<'user'>>();

  protected readonly computedProps = computed(() =>
    ComputeStatTileProps({
      Level: this.Level(),
      Elevation: this.Elevation(),
      Interactive: this.Interactive(),
      Selected: this.Selected(),
      Hovered: this.Hovered(),
      Pressed: this.Pressed(),
      Disabled: this.Disabled(),
      Size: this.Size(),
      Tone: this.Tone(),
      VisualRole: this.VisualRole(),
      AriaLabel: this.AriaLabel(),
      Label: this.Label(),
      Value: this.Value(),
      FormattedDelta: this.FormattedDelta(),
      Trend: this.Trend(),
      Unit: this.Unit(),
      BadgeText: this.BadgeText(),
      BadgeTone: this.BadgeTone(),
      BadgeVariant: this.BadgeVariant(),
      IconName: this.IconName(),
      IconTone: this.IconTone(),
      HasSparkline: this.HasSparkline(),
      SparklineValues: this.SparklineValues(),
    }),
  );

  /** Exposes the DI-injected document via the framework-free DOCUMENT seam. */
  public GetResolvedDocument(): StructuralDocument | null {
    return ResolveDocument(this.injectedDoc as StructuralDocument | null);
  }

  protected cssVar(name: string): string | null {
    return readOwnCssVar(this.computedProps().CssVars, name);
  }

  protected OnActivate(): void {
    const state = this.computedProps();
    if (!state.IsInteractive || state.IsDisabled) {
      return;
    }
    const before: PrimitiveBeforeEvent<'user'> = { Cancel: false, Reason: 'user' };
    this.BeforeActivate.emit(before);
    if (before.Cancel) {
      return;
    }
    this.AfterActivate.emit({ Reason: 'user' });
  }

  /** Stops the browser scrolling the page on Space; activation waits for keyup, as native buttons do. */
  protected OnSpaceKeyDown(event: Event): void {
    if (this.isOwnKeyEvent(event)) {
      event.preventDefault();
    }
  }

  protected OnKeyActivate(event: Event): void {
    if (!this.isOwnKeyEvent(event)) {
      return;
    }
    event.preventDefault();
    this.OnActivate();
  }

  /** True when this host is operable and focused itself, so keys pressed on nested controls stay theirs. */
  private isOwnKeyEvent(event: Event): boolean {
    const state = this.computedProps();
    return state.IsInteractive && !state.IsDisabled && event.target === event.currentTarget;
  }
}
