import { ChangeDetectorRef, Component, ElementRef, EventEmitter, Input, Output, inject } from '@angular/core';
import { IsWhiteboardHexColor, WHITEBOARD_FONT_SIZES, WHITEBOARD_PEN_COLORS, WhiteboardFontFamily, WhiteboardShapeKind } from './whiteboard-state';
// WhiteboardTool is imported, never re-exported: public-api.ts `export *`s this file and the
// roster module, and two modules exporting the same name that way is a TS2308 ambiguity.
import { WhiteboardTool, WhiteboardToolRoster, VisibleToolbarEntries } from './whiteboard-tool-roster';

/** One entry in the floating toolbar. */
interface ToolbarEntry {
  Tool: WhiteboardTool;
  Icon: string;
  Title: string;
  Kbd: string;
}

/**
 * A host-supplied pen palette as the toolbar/host will use it: a frozen copy holding only the
 * trimmed STRING entries that are hex colors ({@link IsWhiteboardHexColor}), or `null` when the
 * value is not an array or nothing survives. The type stops TypeScript callers from passing
 * junk; a channel's `BindSurface` assigns from JSON and does not, and anything that got through
 * would be painted into `style.background` (which Angular does not sanitize, so a `url(...)`
 * entry would be fetched) and persisted as an ink item's `Color`. The same guard the agent
 * tools apply to a text color, so a palette entry is always something the tools would accept.
 */
export function NormalizeWhiteboardPenPalette(value: unknown): readonly string[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const kept = value
    .filter((c): c is string => typeof c === 'string')
    .map((c) => c.trim())
    .filter((c) => IsWhiteboardHexColor(c));
  return kept.length > 0 ? Object.freeze(kept) : null;
}

/** Whether two pen colors are the same hex, whatever their case (`#1D4ED8` is `#1d4ed8`). */
export function SameWhiteboardPenColor(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/** Available pen stroke widths (px). */
export const WHITEBOARD_PEN_WIDTHS: readonly number[] = [2, 4, 7];

/**
 * A partial text-style choice emitted when the user picks a style with an existing
 * text / sticky selection — the board applies it to the selected item via the state engine.
 */
export interface WhiteboardTextStyleEvent {
  FontSize?: number;
  FontFamily?: WhiteboardFontFamily;
  Bold?: boolean;
  Color?: string;
}

/** One font-family choice in the text-style flyout (key + preview stack). */
interface FontFamilyEntry {
  Key: WhiteboardFontFamily;
  Title: string;
  Stack: string;
}

/**
 * The floating left-edge toolbar of the live whiteboard: tool buttons with kbd hints,
 * the pen color/width flyout (with the "violet = agent's" reservation note), the shape
 * flyout, and undo/redo. Pure presentational — all state in/out via bindings.
 */
@Component({
  standalone: true,
  selector: 'mj-realtime-whiteboard-toolbar',
  imports: [],
  templateUrl: './whiteboard-toolbar.component.html',
  styleUrl: './whiteboard-toolbar.component.css'
})
export class RealtimeWhiteboardToolbarComponent {
  /** Human-readable names for the default pen palette and common black/white overrides. */
  private static readonly colorNames: Readonly<Record<string, string>> = {
    '#cbd5e1': 'Slate',
    '#fbbf24': 'Amber',
    '#5cc0ed': 'Sky blue',
    '#4ade80': 'Green',
    '#f87171': 'Red',
    '#000000': 'Black',
    '#000': 'Black',
    '#ffffff': 'White',
    '#fff': 'White',
  };

  private readonly hostRef: ElementRef<HTMLElement> = inject(ElementRef);
  private readonly cdr: ChangeDetectorRef = inject(ChangeDetectorRef);
  private _activeTool: WhiteboardTool = 'select';
  private flyoutDismissed = false;

  /** The currently active tool. Changing tools clears any Escape-dismissed flyout state. */
  @Input()
  set ActiveTool(value: WhiteboardTool) {
    if (value !== this._activeTool) {
      const previousTool = this._activeTool;
      const focusWasInFlyout = this.isFocusInsideOpenFlyout();
      this._activeTool = value;
      this.flyoutDismissed = false;
      if (focusWasInFlyout) {
        this.focusSurvivingControl(value, previousTool);
      }
    }
  }
  get ActiveTool(): WhiteboardTool {
    return this._activeTool;
  }
  /**
   * Which tools the palette offers. `null` (default) is all eleven, today's rendering. A host
   * that narrows this also narrows the keyboard shortcuts and the canvas context menu, because
   * the same roster is threaded to all three (see `whiteboard-tool-roster.ts`).
   *
   * A setter so {@link VisibleTools} is filtered ONCE per roster change rather than on every
   * change-detection pass — the template loops over it, so a getter re-filtered the eleven
   * entries (and allocated a new array, defeating `@for` reuse) on every tick.
   */
  @Input()
  set ToolRoster(value: WhiteboardToolRoster) {
    this._toolRoster = value ?? null;
    const nextVisible = VisibleToolbarEntries(this.Tools, this._toolRoster);
    this.preserveFocusBeforeRosterChange(nextVisible);
    this.VisibleTools = nextVisible;
  }
  get ToolRoster(): WhiteboardToolRoster {
    return this._toolRoster;
  }
  private _toolRoster: WhiteboardToolRoster = null;
  /** Selected pen ink color (from {@link WHITEBOARD_PEN_COLORS}). */
  @Input() PenColor: string = WHITEBOARD_PEN_COLORS[0];
  /** Selected pen stroke width. */
  @Input() PenWidth = 4;
  /** Selected shape kind for drag-create. */
  @Input() ShapeKind: WhiteboardShapeKind = 'rect';
  /** Selected text font size (curated steps; 12 matches the CSS default). */
  @Input() TextSize = 12;
  /** Selected text font family. */
  @Input() TextFamily: WhiteboardFontFamily = 'sans';
  /** Selected text bold state (labels render bold by default). */
  @Input() TextBold = true;
  /** Selected text color (null = the theme default; palette excludes the agent's violet). */
  @Input() TextColor: string | null = null;
  /** Whether undo / redo are available (drives nothing visually but kept for a11y). */
  @Input() CanUndo = false;
  @Input() CanRedo = false;
  /** Display name of the session's agent (the pen flyout note: "violet = Sage's"). */
  @Input() AgentName = 'Agent';
  /**
   * Render the single-letter shortcut hint in the corner of each tool button. `false` removes
   * the hint only: the shortcut still works and is still announced (`aria-keyshortcuts`), and
   * each button's accessible name is its title either way.
   */
  @Input() ShowShortcutHints = true;

  @Output() ToolChange = new EventEmitter<WhiteboardTool>();
  @Output() PenColorChange = new EventEmitter<string>();
  @Output() PenWidthChange = new EventEmitter<number>();
  @Output() ShapeKindChange = new EventEmitter<WhiteboardShapeKind>();
  @Output() TextSizeChange = new EventEmitter<number>();
  @Output() TextFamilyChange = new EventEmitter<WhiteboardFontFamily>();
  @Output() TextBoldChange = new EventEmitter<boolean>();
  @Output() TextColorChange = new EventEmitter<string>();
  /** A style choice was made — the board applies it to the selected text/sticky item (if any). */
  @Output() StyleSelection = new EventEmitter<WhiteboardTextStyleEvent>();
  @Output() Undo = new EventEmitter<void>();
  @Output() Redo = new EventEmitter<void>();

  public readonly Tools: ToolbarEntry[] = [
    { Tool: 'select', Icon: 'fa-solid fa-arrow-pointer', Title: 'Select / move', Kbd: 'V' },
    { Tool: 'pan', Icon: 'fa-regular fa-hand', Title: 'Pan', Kbd: 'H' },
    { Tool: 'pen', Icon: 'fa-solid fa-pen', Title: 'Pen', Kbd: 'P' },
    { Tool: 'shape', Icon: 'fa-regular fa-square', Title: 'Shapes', Kbd: 'R' },
    { Tool: 'sticky', Icon: 'fa-regular fa-note-sticky', Title: 'Sticky note', Kbd: 'S' },
    { Tool: 'text', Icon: 'fa-solid fa-font', Title: 'Text', Kbd: 'T' },
    { Tool: 'markdown', Icon: 'fa-brands fa-markdown', Title: 'Markdown panel', Kbd: 'M' },
    { Tool: 'html', Icon: 'fa-solid fa-code', Title: 'HTML widget (sandboxed)', Kbd: 'W' },
    { Tool: 'image', Icon: 'fa-regular fa-image', Title: 'Paste / insert image', Kbd: 'I' },
    { Tool: 'connector', Icon: 'fa-solid fa-arrow-trend-up', Title: 'Connector', Kbd: 'C' },
    { Tool: 'eraser', Icon: 'fa-solid fa-eraser', Title: 'Eraser', Kbd: 'E' }
  ];

  /**
   * `Tools` narrowed by `ToolRoster`, in `Tools` order. The template loops over this.
   * Recomputed by the {@link ToolRoster} setter; the default (no roster) is every tool.
   */
  public VisibleTools: ToolbarEntry[] = [...this.Tools];

  /**
   * The pen flyout's swatches. Defaults to {@link WHITEBOARD_PEN_COLORS} (tuned for MJ's dark
   * canvas); a host on a light theme passes its own hexes. Anything that is not an array with
   * at least one usable entry reads as the default — a static template attribute
   * (`PenColors="#000,#fff"`, a plausible slip) hands us a string, and a string reaching the
   * template's `@for` would throw; blank, non-string and non-hex entries are dropped (see
   * {@link NormalizeWhiteboardPenPalette}). The kept value is a frozen COPY so a host mutating
   * its array afterwards changes theirs, not ours, until they bind it again.
   */
  @Input()
  set PenColors(value: readonly string[] | null | undefined) {
    this._penColors = NormalizeWhiteboardPenPalette(value) ?? WHITEBOARD_PEN_COLORS;
  }
  get PenColors(): readonly string[] {
    return this._penColors;
  }
  private _penColors: readonly string[] = WHITEBOARD_PEN_COLORS;
  public readonly PenWidths = WHITEBOARD_PEN_WIDTHS;
  public readonly ShapeKinds: { Kind: WhiteboardShapeKind; Icon: string; Title: string }[] = [
    { Kind: 'rect', Icon: 'fa-regular fa-square', Title: 'Rectangle' },
    { Kind: 'ellipse', Icon: 'fa-regular fa-circle', Title: 'Ellipse' },
    { Kind: 'diamond', Icon: 'fa-regular fa-square wb-diamond', Title: 'Diamond' }
  ];
  public readonly TextSizes = WHITEBOARD_FONT_SIZES;
  public readonly TextFamilies: FontFamilyEntry[] = [
    { Key: 'sans', Title: 'Sans-serif', Stack: 'inherit' },
    { Key: 'serif', Title: 'Serif', Stack: 'Georgia, "Times New Roman", serif' },
    { Key: 'mono', Title: 'Monospace', Stack: 'var(--mj-font-mono, ui-monospace, "SF Mono", Menlo, monospace)' }
  ];

  public HasFlyout(tool: WhiteboardTool): boolean {
    return tool === 'pen' || tool === 'text' || tool === 'shape';
  }

  public IsFlyoutOpen(tool: WhiteboardTool): boolean {
    return this.HasFlyout(tool) && this._activeTool === tool && !this.flyoutDismissed;
  }

  /**
   * Reopen the flyout for `tool` when it is currently active and was dismissed
   * (e.g. via Escape or clicking the active trigger button). Hosts call this on
   * explicit tool requests such as "Restyle…" or tool shortcuts targeting the
   * already-active tool, where the `[ActiveTool]` input value does not change.
   */
  public OpenFlyout(tool: WhiteboardTool): void {
    if (!this.HasFlyout(tool) || tool !== this._activeTool) {
      return;
    }
    if (this.flyoutDismissed) {
      this.flyoutDismissed = false;
      this.cdr.markForCheck();
    }
  }

  public IsPenColorSelected(color: string): boolean {
    return SameWhiteboardPenColor(this.PenColor, color);
  }

  public IsTextColorSelected(color: string): boolean {
    return this.TextColor !== null && SameWhiteboardPenColor(this.TextColor, color);
  }

  public ColorLabel(color: string): string {
    const name = RealtimeWhiteboardToolbarComponent.colorNames[color.trim().toLowerCase()];
    return `Color: ${name ?? color}`;
  }

  public WidthLabel(width: number): string {
    return `Width: ${width} px`;
  }

  public SelectTool(tool: WhiteboardTool): void {
    if (tool === this._activeTool && this.HasFlyout(tool)) {
      const closing = !this.flyoutDismissed;
      this.flyoutDismissed = closing;
      if (closing && this.isFocusInsideOpenFlyout()) {
        this.focusToolTrigger(tool);
      }
    } else {
      this.flyoutDismissed = false;
    }
    this.ToolChange.emit(tool);
  }

  public OnFlyoutKeydown(event: KeyboardEvent, tool: WhiteboardTool): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.flyoutDismissed = true;
      this.focusToolTrigger(tool);
      return;
    }

    const target = event.target instanceof HTMLButtonElement ? event.target : null;
    if (!target) {
      return;
    }

    const group = target.closest('[role="toolbar"]');
    if (group) {
      this.handleGroupArrowKey(event, group, target);
    }
  }

  private isFocusInsideOpenFlyout(): boolean {
    if (typeof document === 'undefined') {
      return false;
    }
    const active = document.activeElement;
    if (!(active instanceof Element)) {
      return false;
    }
    const flyout = active.closest('.pen-flyout');
    return flyout !== null && this.hostRef.nativeElement.contains(flyout);
  }

  private findToolTrigger(tool: WhiteboardTool): HTMLButtonElement | null {
    return this.hostRef.nativeElement.querySelector<HTMLButtonElement>(`button.tool[data-tool="${tool}"]`);
  }

  private focusToolTrigger(tool: WhiteboardTool): boolean {
    const trigger = this.findToolTrigger(tool);
    if (!trigger) {
      return false;
    }
    trigger.focus();
    return true;
  }

  private focusHostFallback(): void {
    const focusableHost = this.hostRef.nativeElement.closest<HTMLElement>('[tabindex]');
    focusableHost?.focus({ preventScroll: true });
  }

  private focusSurvivingControl(nextTool: WhiteboardTool, previousTool: WhiteboardTool): void {
    if (this.focusToolTrigger(nextTool)) {
      return;
    }
    if (this.focusToolTrigger(previousTool)) {
      return;
    }
    this.focusHostFallback();
  }

  private preserveFocusBeforeRosterChange(nextVisible: readonly ToolbarEntry[]): void {
    if (typeof document === 'undefined') {
      return;
    }
    const active = document.activeElement;
    if (!(active instanceof Element) || !this.hostRef.nativeElement.contains(active)) {
      return;
    }
    const toolItem = active.closest('.tool-item');
    const focusedTool = toolItem?.querySelector<HTMLButtonElement>('button.tool[data-tool]')?.getAttribute('data-tool') ?? null;
    if (!focusedTool || nextVisible.some((entry) => entry.Tool === focusedTool)) {
      return;
    }
    if (nextVisible.some((entry) => entry.Tool === this._activeTool) && this.focusToolTrigger(this._activeTool)) {
      return;
    }
    for (const entry of nextVisible) {
      if (this.focusToolTrigger(entry.Tool)) {
        return;
      }
    }
    this.focusHostFallback();
  }

  private handleGroupArrowKey(event: KeyboardEvent, group: Element, current: HTMLButtonElement): void {
    const buttons = Array.from(group.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
    const currentIndex = buttons.indexOf(current);
    if (currentIndex < 0 || buttons.length === 0) {
      return;
    }

    let nextIndex: number | null = null;
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        nextIndex = (currentIndex + 1) % buttons.length;
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
        nextIndex = (currentIndex - 1 + buttons.length) % buttons.length;
        break;
      case 'Home':
        nextIndex = 0;
        break;
      case 'End':
        nextIndex = buttons.length - 1;
        break;
      default:
        return;
    }

    event.preventDefault();
    buttons[nextIndex].focus();
  }

  // Each pick updates the chosen style for NEW text AND restyles the current
  // text/sticky selection (the board ignores StyleSelection when nothing applies).
  public PickTextSize(size: number): void {
    this.TextSizeChange.emit(size);
    this.StyleSelection.emit({ FontSize: size });
  }

  public PickTextFamily(family: WhiteboardFontFamily): void {
    this.TextFamilyChange.emit(family);
    this.StyleSelection.emit({ FontFamily: family });
  }

  public ToggleTextBold(): void {
    const next = !this.TextBold;
    this.TextBoldChange.emit(next);
    this.StyleSelection.emit({ Bold: next });
  }

  public PickTextColor(color: string): void {
    this.TextColorChange.emit(color);
    this.StyleSelection.emit({ Color: color });
  }

  public TrackTool(index: number, entry: ToolbarEntry): WhiteboardTool {
    return entry.Tool;
  }
}
