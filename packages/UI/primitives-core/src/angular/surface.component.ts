import {
  ChangeDetectionStrategy,
  Component,
  Directive,
  DOCUMENT,
  ViewEncapsulation,
  booleanAttribute,
  computed,
  inject,
  input,
} from '@angular/core'; // mj-ui-layers-allow: optional ./angular tracer subpath binding isolated from L0 ./core
import {
  ComputeSurfaceProps,
  ResolveDocument,
  type StructuralDocument,
} from '../core/index.js';

function readOwnCssVar(vars: Readonly<Record<string, string>>, key: string): string | null {
  return Object.prototype.hasOwnProperty.call(vars, key) ? (vars[key] ?? null) : null;
}

/** Named header part directive for `mj-surface`. */
@Directive({
  selector: '[mjSurfaceHeader]',
  standalone: true,
  host: { class: 'mj-surface-header' },
})
export class MJSurfaceHeaderDirective {}

/** Named body part directive for `mj-surface`. */
@Directive({
  selector: '[mjSurfaceBody]',
  standalone: true,
  host: { class: 'mj-surface-body' },
})
export class MJSurfaceBodyDirective {}

/** Named footer part directive for `mj-surface`. */
@Directive({
  selector: '[mjSurfaceFooter]',
  standalone: true,
  host: { class: 'mj-surface-footer' },
})
export class MJSurfaceFooterDirective {}

/**
 * Angular 21 tracer binding for the shared MJ UI Primitives `surface` primitive.
 * Thin signal adapter delegating all state, sunken guards, and `--_mj-*` fallback computation to `ComputeSurfaceProps`.
 */
@Component({
  selector: 'mj-surface',
  standalone: true,
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<ng-content />`,
  host: {
    '[class]': 'computedProps().ClassName',
    '[style.--_mj-surface-level-bg]': 'cssVar("--_mj-surface-level-bg")',
    '[style.--_mj-surface-level-border]': 'cssVar("--_mj-surface-level-border")',
    '[style.--_mj-surface-level-shadow]': 'cssVar("--_mj-surface-level-shadow")',
    '[style.--_mj-surface-elevation-shadow]': 'cssVar("--_mj-surface-elevation-shadow")',
    '[style.--_mj-surface-explicit-padding]': 'cssVar("--_mj-surface-explicit-padding")',
    '[style.--_mj-surface-explicit-radius]': 'cssVar("--_mj-surface-explicit-radius")',
    '[style.--_mj-tone-text]': 'cssVar("--_mj-tone-text")',
    '[style.--_mj-tone-border]': 'cssVar("--_mj-tone-border")',
    '[style.--_mj-tone-bg]': 'cssVar("--_mj-tone-bg")',
    '[style.--_mj-visual-role-bg]': 'cssVar("--_mj-visual-role-bg")',
    '[style.--_mj-visual-role-border]': 'cssVar("--_mj-visual-role-border")',
    '[style.--_mj-visual-role-radius]': 'cssVar("--_mj-visual-role-radius")',
    '[style.--_mj-visual-role-padding]': 'cssVar("--_mj-visual-role-padding")',
  },
})
export class MJSurfaceComponent {
  private readonly injectedDoc = inject(DOCUMENT, { optional: true });

  public readonly Level = input<string>('base');
  public readonly Elevation = input<string>('none');
  public readonly Interactive = input(false, { transform: booleanAttribute });
  public readonly Selected = input(false, { transform: booleanAttribute });
  public readonly Hovered = input(false, { transform: booleanAttribute });
  public readonly Frameless = input(false, { transform: booleanAttribute });
  public readonly Padding = input<string>('md');
  public readonly Radius = input<string>('surface');
  public readonly Tone = input<string>('neutral');
  public readonly VisualRole = input<string>('surface');

  protected readonly computedProps = computed(() =>
    ComputeSurfaceProps({
      Level: this.Level(),
      Elevation: this.Elevation(),
      Interactive: this.Interactive(),
      Selected: this.Selected(),
      Hovered: this.Hovered(),
      Frameless: this.Frameless(),
      Padding: this.Padding(),
      Radius: this.Radius(),
      Tone: this.Tone(),
      VisualRole: this.VisualRole(),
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
