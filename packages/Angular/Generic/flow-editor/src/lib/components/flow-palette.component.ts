import { Component, EventEmitter, Input, Output, ViewEncapsulation, ChangeDetectionStrategy } from '@angular/core';
import { FlowNodeTypeConfig } from '../interfaces/flow-types';

/**
 * Palette sidebar for creating new nodes — **click it or drag it**.
 *
 * Foblex's `fExternalItem` directive supplies drag-to-canvas placement, which is the precise
 * gesture when the author cares where the box lands. It is not, however, the only gesture people
 * try: a palette that looks like a list of buttons gets clicked, and for a long time a click here
 * produced *nothing at all* — the item was a bare `<div>` with no click binding, so the interaction
 * never even reached the editor. The entry is now a real `<button>`, which restores the click, the
 * keyboard (Enter/Space), and the focus ring for free, and emits {@link NodeTypeActivated}.
 *
 * Both gestures converge on the same `NodeAdded` event in `FlowEditorComponent` — one code path, so
 * a host that handles the drop automatically handles the click.
 */
@Component({
  standalone: false,
  selector: 'mj-flow-palette',
  templateUrl: './flow-palette.component.html',
  styleUrls: ['./flow-palette.component.css'],
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class FlowPaletteComponent {
  @Input() NodeTypes: FlowNodeTypeConfig[] = [];
  @Input() Collapsed = false;

  /**
   * A palette entry was clicked (or activated from the keyboard).
   *
   * Carries the whole config rather than the type string so the host does not have to look it back
   * up — the palette already resolved it, and re-resolving is where a silent mismatch would live.
   */
  @Output() NodeTypeActivated = new EventEmitter<FlowNodeTypeConfig>();

  /** Handler for the click/keyboard activation on a palette entry. */
  OnNodeTypeActivated(nodeType: FlowNodeTypeConfig): void {
    this.NodeTypeActivated.emit(nodeType);
  }

  get Categories(): string[] {
    const cats = new Set<string>();
    for (const nt of this.NodeTypes) {
      if (nt.Draggable !== false) {
        cats.add(nt.Category ?? 'General');
      }
    }
    return Array.from(cats);
  }

  /** @deprecated Use {@link Categories}. */
  get categories(): string[] {
    return this.Categories;
  }

  GetTypesForCategory(category: string): FlowNodeTypeConfig[] {
    return this.NodeTypes.filter(nt =>
      nt.Draggable !== false && (nt.Category ?? 'General') === category
    );
  }

  /**
   * A translucent tint of an accent colour for the icon chip background.
   *
   * Hex accents keep their exact rgba tint. Anything else — in particular a semantic token such as
   * `var(--mj-brand-primary)` that domain step presets supply — is mixed with transparent via
   * `color-mix()`, so the tint follows the theme (light / dark) instead of freezing one value.
   */
  GetBgColor(color: string | undefined, opacity: number): string {
    if (!color) return 'transparent';
    const match = color.match(/^#?([0-9a-fA-F]{6})$/);
    if (match) {
      const r = parseInt(match[1].substring(0, 2), 16);
      const g = parseInt(match[1].substring(2, 4), 16);
      const b = parseInt(match[1].substring(4, 6), 16);
      return `rgba(${r}, ${g}, ${b}, ${opacity})`;
    }
    const percent = Math.round(Math.min(Math.max(opacity, 0), 1) * 100);
    return `color-mix(in srgb, ${color} ${percent}%, transparent)`;
  }

  /** The tooltip for an entry: what it is (when described) and both ways to add it. */
  GetItemTitle(nodeType: FlowNodeTypeConfig): string {
    const gestures = `Click to add a ${nodeType.Label}, or drag it onto the canvas`;
    return nodeType.Description ? `${nodeType.Description}\n${gestures}` : gestures;
  }
}
