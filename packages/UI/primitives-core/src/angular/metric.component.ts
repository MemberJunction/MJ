import {
  ChangeDetectionStrategy,
  Component,
  DOCUMENT,
  ViewEncapsulation,
  computed,
  inject,
  input,
} from '@angular/core'; // mj-ui-layers-allow: optional ./angular tracer subpath binding isolated from L0 ./core
import {
  ComputeMetricProps,
  ResolveDocument,
  type MetricTrend,
  type StructuralDocument,
} from '../core/index.js';
import { MJIconComponent } from './icon.component.js';

function readOwnCssVar(vars: Readonly<Record<string, string>>, key: string): string | null {
  return Object.prototype.hasOwnProperty.call(vars, key) ? (vars[key] ?? null) : null;
}

/**
 * Angular 21 binding for the shared MJ UI Primitives `metric` primitive.
 * Delegates value/delta/trend/unit formatting and compact `xs` density tokens to `ComputeMetricProps`.
 */
@Component({
  selector: 'mj-metric',
  standalone: true,
  imports: [MJIconComponent],
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (computedProps().SafeLabel) {
      <span class="mj-metric-label">{{ computedProps().SafeLabel }}</span>
    }
    <div class="mj-metric-value">
      <span>{{ computedProps().FormattedValue }}</span>
      @if (computedProps().SafeUnit; as unit) {
        <span class="mj-metric-unit">{{ unit }}</span>
      }
    </div>
    @if (computedProps().FormattedDelta; as delta) {
      <span class="mj-metric-delta">
        <mj-icon [Name]="computedProps().TrendIconName" Size="xs" [Decorative]="true" />
        <span>{{ delta }}</span>
      </span>
    }
  `,
  host: {
    '[class]': 'computedProps().ClassName',
    '[attr.aria-label]': 'computedProps().AriaLabel',
    '[style.--_mj-metric-value-size]': 'cssVar("--_mj-metric-value-size")',
    '[style.--_mj-metric-min-height]': 'cssVar("--_mj-metric-min-height")',
    '[style.--_mj-metric-gap]': 'cssVar("--_mj-metric-gap")',
    '[style.--_mj-metric-delta-color]': 'cssVar("--_mj-metric-delta-color")',
    '[style.--_mj-tone-text]': 'cssVar("--_mj-tone-text")',
    '[style.--_mj-tone-border]': 'cssVar("--_mj-tone-border")',
    '[style.--_mj-tone-bg]': 'cssVar("--_mj-tone-bg")',
    '[style.--_mj-visual-role-text]': 'cssVar("--_mj-visual-role-text")',
    '[style.--_mj-visual-role-bg]': 'cssVar("--_mj-visual-role-bg")',
  },
})
export class MJMetricComponent {
  private readonly injectedDoc = inject(DOCUMENT, { optional: true });

  public readonly Label = input<string>('');
  public readonly Value = input<string | number | null>(null);
  public readonly FormattedDelta = input<string | null>(null);
  public readonly Trend = input<MetricTrend | string>('flat');
  public readonly Unit = input<string | null>(null);
  public readonly Size = input<string>('md');
  public readonly Density = input<string>('md');
  public readonly Tone = input<string>('neutral');
  public readonly VisualRole = input<string>('metric');
  public readonly AriaLabel = input<string | null>(null);

  protected readonly computedProps = computed(() =>
    ComputeMetricProps({
      Label: this.Label(),
      Value: this.Value(),
      FormattedDelta: this.FormattedDelta(),
      Trend: this.Trend(),
      Unit: this.Unit(),
      Size: this.Size(),
      Density: this.Density(),
      Tone: this.Tone(),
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
}
