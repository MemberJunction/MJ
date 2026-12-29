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
  ComputeIconProps,
  ResolveDocument,
  ResolveIconSvgPaths,
  type StructuralDocument,
} from '../core/index.js';

type BooleanInputValue = boolean | string | null | undefined;

function optionalBooleanAttribute(value: BooleanInputValue): boolean | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  if (typeof value === 'boolean') {
    return value;
  }
  return value !== 'false';
}

function readOwnCssVar(vars: Readonly<Record<string, string>>, key: string): string | null {
  return Object.prototype.hasOwnProperty.call(vars, key) ? (vars[key] ?? null) : null;
}

/**
 * Angular 21 binding for the shared MJ UI Primitives `icon` primitive.
 * Delegates sizing, tone tokens, and WCAG decorative vs labelled ARIA attributes to `ComputeIconProps`.
 */
@Component({
  selector: 'mj-icon',
  standalone: true,
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      @for (pathData of svgPaths(); track pathData) {
        <path [attr.d]="pathData" />
      }
    </svg>
  `,
  host: {
    '[class]': 'computedProps().ClassName',
    '[attr.role]': 'computedProps().AriaRole',
    '[attr.aria-hidden]': 'computedProps().AriaHidden',
    '[attr.aria-label]': 'computedProps().AriaLabel',
    '[attr.data-icon-name]': 'computedProps().SafeName',
    '[style.--_mj-icon-size]': 'cssVar("--_mj-icon-size")',
    '[style.--_mj-tone-text]': 'cssVar("--_mj-tone-text")',
    '[style.--_mj-visual-role-text]': 'cssVar("--_mj-visual-role-text")',
  },
})
export class MJIconComponent {
  private readonly injectedDoc = inject(DOCUMENT, { optional: true });

  public readonly Name = input<string>('circle');
  public readonly Size = input<string>('md');
  public readonly Tone = input<string>('neutral');
  public readonly Decorative = input<boolean | null, BooleanInputValue>(null, {
    transform: optionalBooleanAttribute,
  });
  public readonly AriaLabel = input<string | null>(null);
  public readonly VisualRole = input<string>('icon');

  protected readonly computedProps = computed(() =>
    ComputeIconProps({
      Name: this.Name(),
      Size: this.Size(),
      Tone: this.Tone(),
      Decorative: this.Decorative(),
      AriaLabel: this.AriaLabel(),
      VisualRole: this.VisualRole(),
    }),
  );

  protected readonly svgPaths = computed(() => ResolveIconSvgPaths(this.computedProps().SafeName));

  /** Exposes the DI-injected document via the framework-free DOCUMENT seam. */
  public GetResolvedDocument(): StructuralDocument | null {
    return ResolveDocument(this.injectedDoc as StructuralDocument | null);
  }

  protected cssVar(name: string): string | null {
    return readOwnCssVar(this.computedProps().CssVars, name);
  }
}
