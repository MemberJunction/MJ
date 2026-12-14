import { Component, Input } from '@angular/core';
import { PillColorUtil } from '@memberjunction/viewing-core';
import { PillColorType } from '../types';

/**
 * PillComponent - displays categorical values as colored pills
 *
 * Automatically determines color based on semantic meaning of the value.
 * Works for status, type, category, priority, or any enum-like field.
 *
 * @example
 * ```html
 * <!-- Auto-color based on value semantics -->
 * <mj-pill [value]="record.Status"></mj-pill>
 *
 * <!-- Force a specific color -->
 * <mj-pill [value]="record.Type" color="info"></mj-pill>
 * ```
 */
@Component({
  standalone: false,
  selector: 'mj-pill',
  template: `
    <span class="pill" [class]="'pill-' + effectiveColorType">
      {{ displayValue }}
    </span>
  `,
  styles: [`
    .pill {
      display: inline-flex;
      align-items: center;
      padding: 3px 10px;
      border-radius: 12px;
      font-size: 12px;
      font-weight: 500;
      white-space: nowrap;
      text-transform: capitalize;
    }

    .pill-success {
      background-color: var(--mj-status-success-bg);
      color: var(--mj-status-success);
    }

    .pill-warning {
      background-color: var(--mj-status-warning-bg);
      color: var(--mj-status-warning);
    }

    .pill-danger {
      background-color: var(--mj-status-error-bg);
      color: var(--mj-status-error);
    }

    .pill-info {
      background-color: color-mix(in srgb, var(--mj-brand-primary) 10%, var(--mj-bg-surface));
      color: var(--mj-brand-primary);
    }

    .pill-neutral {
      background-color: var(--mj-bg-surface-sunken);
      color: var(--mj-text-secondary);
    }
  `]
})
export class PillComponent {
  /**
   * The value to display in the pill
   */
  @Input() Value: string | null | undefined = '';

  /** @deprecated Use {@link Value}. */
  @Input() set value(value: string | null | undefined) {
    this.Value = value;
  }
  /** @deprecated Use {@link Value}. */
  get value(): string | null | undefined {
    return this.Value;
  }

  /**
   * Optional: Force a specific color instead of auto-detecting
   */
  @Input() Color: PillColorType | null = null;

  /** @deprecated Use {@link Color}. */
  @Input() set color(value: PillColorType | null) {
    this.Color = value;
  }
  /** @deprecated Use {@link Color}. */
  get color(): PillColorType | null {
    return this.Color;
  }

  /**
   * Get the display value
   */
  get displayValue(): string {  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
    return this.Value || '';
  }

  /**
   * Get the effective color type (forced or auto-detected)
   */
  get effectiveColorType(): PillColorType {  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
    if (this.Color) {
      return this.Color;
    }
    return PillColorUtil.getColorType(this.Value);
  }
}
