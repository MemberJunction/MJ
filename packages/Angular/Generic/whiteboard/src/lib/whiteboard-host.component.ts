import {
  ChangeDetectorRef, Component, ElementRef, EventEmitter, HostBinding, HostListener, Input,
  OnDestroy, OnInit, Output, TemplateRef, ViewChild, inject
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { Subscription } from 'rxjs';
import {
  WhiteboardFontFamily, WhiteboardItemAddedEventArgs, WhiteboardItemAddingEventArgs,
  WhiteboardItemRemovedEventArgs, WhiteboardItemRemovingEventArgs,
  WhiteboardItemUpdatedEventArgs, WhiteboardItemUpdatingEventArgs, WhiteboardState,
  WhiteboardItem, WhiteboardWidgetStateChangedEventArgs
} from './whiteboard-state';
import {
  CanUserApplyStateStep, NormalizeWhiteboardItemProtection, UserDeletableItems, WhiteboardItemProtection
} from './whiteboard-item-protection';
import { WhiteboardTool, WhiteboardToolRoster, ClampToolToRoster, IsToolAllowed, SameRoster } from './whiteboard-tool-roster';
import {
  BuildWhiteboardExportHtml, BuildWhiteboardExportHtmlAllPages, BuildWhiteboardExportSvg,
  BuildWhiteboardExportSvgPages
} from './whiteboard-export';
import {
  ApplyWhiteboardAgentTool, BuildWhiteboardWidgetCommandArgs, FormatWhiteboardWidgetToolFailure,
  FormatWhiteboardWidgetToolResult, IsWhiteboardWidgetToolAllowed, IsWhiteboardWidgetToolName,
  NormalizeWhiteboardWidgetAccess, ParseWhiteboardWidgetToolArgs, WHITEBOARD_TOOL_NAMES,
  WhiteboardToolResult, WhiteboardWidgetAccess, WhiteboardWidgetActionsChangedEventArgs,
  WhiteboardWidgetToolArgs, WhiteboardWidgetToolName
} from './whiteboard-tools';
import {
  RealtimeWhiteboardBoardComponent, WhiteboardAgentPresence,
  WhiteboardContentAppliedEventArgs, WhiteboardContentApplyingEventArgs,
  type WhiteboardNativeWidgetIntentEvent,
  type WhiteboardNativeWidgetSlotContext
} from './whiteboard-board.component';
import {
  WhiteboardWidgetInteractionEvent, WhiteboardWidgetSubmitEvent, WhiteboardWidgetSubmittingEventArgs
} from './whiteboard-widget-bridge';
import type { WhiteboardWidgetStep } from './whiteboard-widget-protocol';
import { NormalizeWhiteboardPenPalette, RealtimeWhiteboardToolbarComponent, SameWhiteboardPenColor } from './whiteboard-toolbar.component';
import { WHITEBOARD_PEN_COLORS } from './whiteboard-state';
import { RealtimeWhiteboardZoomComponent } from './whiteboard-zoom.component';
import { RealtimeWhiteboardAgentSeesPopoverComponent } from './whiteboard-agent-sees-popover.component';
import { TrimChars } from '@memberjunction/global';

/** Debounce window for the perception feed (the popover's "debounce 750 ms" stat). */
const SCENE_DELTA_DEBOUNCE_MS = 750;
/** How long the agent-action toast stays up (coalescing further actions while visible). */
const TOAST_MS = 6000;
/** How long the presence cursor lingers after the agent's last board action. */
const PRESENCE_MS = 4200;
/** The host CSS custom property holding the agent (violet) accent — the operate feedback ring color. */
const AGENT_ACCENT_PROPERTY = '--sage';

/**
 * LIVE WHITEBOARD host (`mj-realtime-whiteboard-host`): board header (title / saved chip /
 * ownership legend / "What [Agent] sees" popover / Focus toggle), the board surface with its
 * floating toolbar + zoom cluster, the agent action toast with Undo, and the status footer —
 * everything EXCEPT the overlay/tab chrome, which the session shell owns.
 *
 * Integration contract:
 *  - `State` is created by the integration layer (channel state of record) and passed in;
 *  - `SceneDelta` emits the debounced (750 ms), coalesced scene-delta JSON on user changes —
 *    the perception feed the integration pipes into the live agent context;
 *  - `ApplyAgentTool(toolName, argsJson)` executes one agent channel tool
 *    (`Whiteboard_AddNote` … see `WHITEBOARD_TOOL_DEFINITIONS`) with the violet pop-in,
 *    toast and presence-cursor garnish, returning the result JSON for the tool round-trip;
 *  - `AgentUndo` fires when the user clicks Undo on the agent-action toast;
 *  - `FocusModeChange` asks the host to move the board to the stage or back to its tab ("Move to stage").
 *    A host with no stage hides the control with `[ShowFocusToggle]="false"`.
 *
 * Extensibility (before/after events): the host mirrors the engine's cancelable
 * BEFORE / AFTER mutation pairs as outputs (`ItemAdding`/`ItemAdded`,
 * `ItemUpdating`/`ItemUpdated`, `ItemRemoving`/`ItemRemoved`) and forwards the board's
 * editor + widget pairs (`ContentApplying`/`ContentApplied`,
 * `WidgetSubmitting`/`WidgetSubmitted`). All BEFORE events honor `Cancel = true` set
 * synchronously by a handler.
 */
@Component({
  standalone: true,
  selector: 'mj-realtime-whiteboard-host',
  imports: [
    CommonModule,
    RealtimeWhiteboardBoardComponent,
    RealtimeWhiteboardToolbarComponent,
    RealtimeWhiteboardZoomComponent,
    RealtimeWhiteboardAgentSeesPopoverComponent
  ],
  templateUrl: './whiteboard-host.component.html',
  styleUrl: './whiteboard-host.component.css'
})
export class RealtimeWhiteboardHostComponent implements OnInit, OnDestroy {
  /** Shared board state engine, owned by the integration layer. */
  @Input({ required: true }) State!: WhiteboardState;
  /** Display name of the session's agent (legend, chips, popover, toast). */
  @Input() AgentName = 'Agent';
  /** Board title shown in the header. */
  @Input() BoardTitle = 'Whiteboard';
  /** Persistence chip text (e.g. "Saved to session · v14"). */
  @Input() SavedLabel = 'Saved to session';
  /**
   * Whether the header renders the Focus toggle ("Move to stage" / "Back to tab"). It only emits
   * {@link FocusModeChange}; a host composing the board into its own chrome (a lesson's content
   * seat, a full-surface room) has nothing to collapse and would otherwise ship a dead button.
   * {@link SetOnStage} and {@link FocusMode} keep working with the toggle hidden.
   */
  @Input() ShowFocusToggle = true;

  // ── Chrome. Each `Show*` defaults to `true` (today's rendering); `false` REMOVES the element
  // from the DOM (an `@if`, not CSS), so a host composing the board into its own chrome stops
  // hiding MJ's with selectors that pin MJ's internal class names. Plain inputs: the templates
  // read them directly and nothing has to react to a change.

  /**
   * Render the board header: title, saved label, ownership legend, "What [Agent] sees",
   * Export, the Focus toggle and More. Everything it offered stays reachable as API —
   * {@link ExportDownloadHtml} / {@link ExportDownloadSvg} / {@link ExportPrint} and the
   * all-pages variants, {@link SetOnStage}, {@link FocusMode} and the {@link SceneDelta} feed.
   */
  @Input() ShowHeader = true;
  /** Render the status footer (element counts, sync sequence, persistence note). */
  @Input() ShowStatusBar = true;
  /** Render the board's page strip (threaded to the board — see its `ShowPageStrip`). */
  @Input() ShowPageStrip = true;
  /** Render the zoom cluster's Mini-map button and the mini-map panel. */
  @Input() ShowMinimap = true;
  /** Render the single-letter shortcut hint on each toolbar button (the shortcuts keep working). */
  @Input() ShowShortcutHints = true;
  /**
   * Render the per-item authorship marks: the "You" / agent chip above sticky, shape, markdown
   * and image items, and the agent feather before agent text. An HTML widget's header caption
   * stays — it is part of the widget's title bar. See the board's `ShowAuthorship`.
   */
  @Input() ShowAuthorship = true;
  /**
   * Whether an agent is actually present on this board. When `false`, every agent-context affordance —
   * the agent legend chip, the "What [Agent] sees" button, and the status footer's live-context
   * indicator — is removed, so a people-only meeting never advertises an agent that is not there.
   * Defaults to `true` (Notetaker Studio and the conversations realtime stack always seat an agent);
   * the LiveKit room binds it to `AgentCount > 0`.
   */
  @Input() AgentActive = true;
  /**
   * Opt back in to DOCUMENT-WIDE keyboard shortcuts.
   *
   * The host binds eleven bare single-character tool shortcuts (v h p r s t m w i c e). While
   * those listened on `document` unconditionally they fired wherever the user was on the page,
   * which fails WCAG 2.1.4 (Character Key Shortcuts): a speech-input user saying an ordinary
   * word, or anyone typing in a non-input control elsewhere, silently switched the board tool.
   * They are now scoped to focus being inside this host, which satisfies the criterion's
   * "active only on focus" branch.
   *
   * Scoping covers the host's ENTIRE keydown handler, not only the letters: undo/redo
   * (Cmd/Ctrl+Z, +Y), Escape and Delete/Backspace are focus-gated as well.
   *
   * Set `true` only for a surface where the whiteboard is the entire page AND the 2.1.4
   * exposure has been accepted — it is an accessibility regression, not a convenience flag.
   */
  @Input() EnableGlobalShortcuts = false;

  /**
   * Which tools this surface offers. `null` (default) is all eleven: today's rendering.
   *
   * The roster governs which tools are AVAILABLE, closing every door to a tool it leaves out:
   * the toolbar button, the single-letter shortcut, and the canvas "add … here" action. It is
   * deliberately not a content policy — it does not restrict what already exists on the board,
   * what the agent places, or authoring on existing items (Duplicate, z-order, Delete, paste).
   * The one exception is Restyle…, which is hidden when the roster omits `text`, because it
   * opens the TEXT tool's style flyout and would otherwise be a menu entry that does nothing.
   *
   * An empty roster (or one naming no real tool) narrows the palette to nothing and clamps the
   * active tool to `select`. It does NOT make the board read-only — that is {@link ReadOnly}.
   *
   * A setter rather than `ngOnChanges` (packages/Angular/CLAUDE.md): a realtime channel's
   * `BindSurface` assigns this property directly on a dynamically-created component, and
   * Angular fires no `ngOnChanges` for a plain assignment, so a clamp implemented there would
   * silently never run on the path real consumers use.
   */
  @Input()
  set ToolRoster(value: WhiteboardToolRoster) {
    // Anything that is not an array reads as NO roster. The type does not protect us here: a
    // STATIC template attribute (`ToolRoster="select,pan"` — a plausible typo for the binding)
    // hands us a string, and a string reaching the helpers' `.includes` / `.filter` would throw
    // during render. A consumer's punctuation slip must not take the board down.
    //
    // The kept value is a frozen COPY, so the roster the host enforces cannot be edited behind
    // its back — a consumer splicing its own array afterwards changes their array, not ours,
    // and is picked up as a genuine change the next time they bind it.
    const next = Array.isArray(value) ? Object.freeze([...value]) : null;
    // Compare by CONTENT, not identity (see SameRoster): identity re-clamped on every change
    // detection for a bound array literal, and never re-clamped for an array mutated in place.
    if (SameRoster(next, this._toolRoster)) {
      return;
    }
    this._toolRoster = next;
    // Re-validate the CURRENT tool through the same chokepoint every other write uses.
    this.Tool = this._tool;
  }
  get ToolRoster(): WhiteboardToolRoster {
    return this._toolRoster;
  }
  private _toolRoster: WhiteboardToolRoster = null;

  /**
   * Render the board read-only: nothing on it can be created, edited, moved or deleted.
   *
   * This is the OTHER axis from {@link ToolRoster}, and the two do not substitute for each
   * other. The roster answers "which tools does this surface offer" — it narrows a palette the
   * user still authors with. `ReadOnly` answers "may anything change at all" — it is about
   * mutation, not about choice, so an empty roster is not a read-only board and a full roster
   * on a read-only board still mutates nothing.
   *
   * The board component already guards every mutation entry point and hides the page strip's
   * add / rename / delete affordances; the host adds the chrome that only it owns — the floating
   * toolbar is not rendered (matching `WhiteboardSnapshotComponent`, which draws a read-only
   * board with no toolbar), the agent toast's Undo is hidden because Undo applies a mutation,
   * and the keyboard handler returns before any key can act. Pan and zoom stay live: reading a
   * board you cannot change still means moving around it.
   */
  @Input() ReadOnly = false;
  /** Optional host-supplied template rendered inside native Diagram/Workflow artifact cards (§5.7). */
  @Input() NativeWidgetTemplate: TemplateRef<WhiteboardNativeWidgetSlotContext> | null = null;
  /** Host intents emitted by mounted native Diagram/Workflow widget cards. */
  @Output() NativeWidgetIntent = new EventEmitter<WhiteboardNativeWidgetIntentEvent>();

  /**
   * How far the agent may reach into live HTML widgets: `'full'` (default) inspects,
   * operates and calls; `'inspect-only'` refuses operate / call; `'off'` refuses all three
   * widget tools. Refusals come back as `errorCode: 'access_denied'`.
   *
   * A normalizing setter (anything unrecognized reads as `'full'`) rather than
   * `ngOnChanges`: a realtime channel's `BindSurface` assigns it directly on a
   * dynamically-created component, where no `ngOnChanges` fires.
   */
  @Input()
  set AgentWidgetAccess(value: WhiteboardWidgetAccess) {
    this._agentWidgetAccess = NormalizeWhiteboardWidgetAccess(value);
  }
  get AgentWidgetAccess(): WhiteboardWidgetAccess {
    return this._agentWidgetAccess;
  }
  private _agentWidgetAccess: WhiteboardWidgetAccess = 'full';

  /**
   * Which EXISTING items the USER may not change through the board, matched by kind, author
   * and role tag — the fourth axis beside {@link ToolRoster} (which tools), {@link ReadOnly}
   * (whether anything changes) and {@link AgentWidgetAccess} (the agent inside widgets).
   * `null` (default) protects nothing. Example: `[{ Kind: 'html', Author: 'agent' }]` keeps the
   * agent's widgets from being edited, restyled, resized, duplicated or deleted by the user,
   * while they can still move it, change its z-order and use it.
   *
   * Every user-gesture door reads the same predicate (`CanUserApply`): the board's
   * (context menu, editors, widget header buttons, handles, drag, eraser, highlight dismissal,
   * toolbar style picks, page deletion) plus the host's own — Delete / Backspace remove only the
   * unprotected part of a selection, and Undo / Redo (keys, toolbar, the agent toast's Undo)
   * refuse a step that would delete or change a protected item (the toolbar buttons disable and
   * the toast's Undo is hidden while that is so). Deleting an item moves the connectors
   * anchored to it, so every delete door also refuses when one of those is protected against
   * `move` ({@link UserDeletableItems}) — a delete the user can make is one they can undo.
   *
   * The engine is NOT gated: {@link ApplyAgentTool} and any code calling {@link WhiteboardState}
   * still update and remove protected items — a host saving a learner's answer into the agent's
   * widget is exactly that.
   *
   * A normalizing setter (junk reads as `null`; a frozen copy is held), for the same reason as
   * {@link ToolRoster}: a channel's `BindSurface` assigns inputs directly.
   */
  @Input()
  set ItemProtection(value: WhiteboardItemProtection) {
    this._itemProtection = NormalizeWhiteboardItemProtection(value);
    this.refreshStepGates();
  }
  get ItemProtection(): WhiteboardItemProtection {
    return this._itemProtection;
  }
  private _itemProtection: WhiteboardItemProtection = null;
  /** Whether the next Undo / Redo would delete or change a protected item (recomputed per change). */
  private undoRefused = false;
  private redoRefused = false;

  /**
   * Whether {@link ItemProtection} refuses the next Undo (it would delete or change a protected
   * item). Hides the agent toast's Undo. Always `false` with no policy set.
   */
  public get UndoRefused(): boolean {
    return this.undoRefused;
  }

  /** Whether {@link ItemProtection} refuses the next Redo — see {@link UndoRefused}. */
  public get RedoRefused(): boolean {
    return this.redoRefused;
  }

  /** Whether the USER may undo now: there is a step, and protection does not refuse it. */
  public get CanUserUndo(): boolean {
    return !!this.State?.CanUndo && !this.undoRefused;
  }

  /** Whether the USER may redo now — see {@link CanUserUndo}. */
  public get CanUserRedo(): boolean {
    return !!this.State?.CanRedo && !this.redoRefused;
  }

  /** The user's Undo (keyboard, toolbar, toast): a no-op when protection refuses the step. */
  public UserUndo(): boolean {
    return this.CanUserUndo && this.State.Undo();
  }

  /** The user's Redo (keyboard, toolbar): a no-op when protection refuses the step. */
  public UserRedo(): boolean {
    return this.CanUserRedo && this.State.Redo();
  }

  /**
   * Re-decide whether the next Undo / Redo would touch a protected item. Runs on every engine
   * change and policy change, and only does work when a policy is set — so the toolbar and the
   * toast read two booleans per change-detection pass rather than diffing the board.
   *
   * Known edge, in the safe direction: a batch whose every mutation was vetoed pushes an undo
   * snapshot but records nothing, so no change fires and a stale "refused" can hold until the
   * next change. That can only over-refuse (the new top snapshot equals the board), never let a
   * protected item change.
   */
  private refreshStepGates(): void {
    if (this._itemProtection === null || !this.State) {
      this.undoRefused = false;
      this.redoRefused = false;
      return;
    }
    const current = this.State.AllItems;
    this.undoRefused = !CanUserApplyStateStep(this._itemProtection, current, this.State.PeekUndoItems());
    this.redoRefused = !CanUserApplyStateStep(this._itemProtection, current, this.State.PeekRedoItems());
  }

  /** Debounced (750 ms), coalesced scene-delta JSON — the live perception feed. */
  @Output() SceneDelta = new EventEmitter<string>();
  /** The user clicked Undo on the agent-action toast (the undo itself already applied). */
  @Output() AgentUndo = new EventEmitter<void>();
  /** "Move to stage" / "Back to tab": asks the host to put the board on the stage (`true`) or back on its tab. */
  @Output() FocusModeChange = new EventEmitter<boolean>();
  /** Emitted when the user picks "Save to artifacts" — the channel plugin persists via its host context. */
  @Output() SaveToArtifactsRequested = new EventEmitter<void>();
  /**
   * Cancelable BEFORE event (forwarded from the board): a sandboxed HTML widget submitted
   * input via `MJWhiteboard.submit` and it passed validation. Set `Cancel = true`
   * synchronously to drop it before {@link WidgetSubmitted} fires.
   */
  @Output() WidgetSubmitting = new EventEmitter<WhiteboardWidgetSubmittingEventArgs>();
  /**
   * AFTER event: a sandboxed HTML widget submitted user input via `MJWhiteboard.submit`
   * (validated + size-capped by the board, not canceled). Integration layers forward it
   * to their agent runtime — e.g. MJ's channel plugin sends a `[whiteboard]` context note.
   */
  @Output() WidgetSubmitted = new EventEmitter<WhiteboardWidgetSubmitEvent>();
  /**
   * AMBIENT widget telemetry (forwarded from the board): the injected recorder observed
   * passive form activity (clicks / changes / typing / focus) inside a sandboxed HTML
   * widget, validated + pre-summarized. Integration layers forward it to their agent
   * runtime as throttled, low-priority background context — e.g. MJ's channel plugin sends
   * an "ambient activity" `[whiteboard]` note at most once per widget per few seconds.
   */
  @Output() WidgetInteraction = new EventEmitter<WhiteboardWidgetInteractionEvent>();
  /**
   * Cancelable BEFORE event (forwarded from the board): an in-board editor commit is
   * about to write to the state engine. Set `Cancel = true` synchronously to discard it.
   */
  @Output() ContentApplying = new EventEmitter<WhiteboardContentApplyingEventArgs>();
  /** AFTER event (forwarded from the board): an editor commit applied. */
  @Output() ContentApplied = new EventEmitter<WhiteboardContentAppliedEventArgs>();
  /**
   * AFTER event (re-emitted from {@link WhiteboardState.WidgetStateChanged$}): a widget's
   * saved runtime state changed. Integration layers persist it alongside the board.
   */
  @Output() WidgetStateChanged = new EventEmitter<WhiteboardWidgetStateChangedEventArgs>();
  /**
   * AFTER event (forwarded from the board): a widget reported the actions it offers, on
   * ready and whenever they change. Integration layers tell their agent about them.
   */
  @Output() WidgetActionsChanged = new EventEmitter<WhiteboardWidgetActionsChangedEventArgs>();

  // Engine mutation mirrors — the same before/after events {@link WhiteboardState} raises,
  // re-emitted as component outputs so template-driven consumers can bind them without
  // subscribing to the engine directly. Emission is synchronous, so cancelable BEFORE
  // mirrors (`ItemAdding` / `ItemUpdating` / `ItemRemoving`) honor `Cancel = true` set by
  // a template handler exactly like a direct engine subscription would.

  /** Cancelable BEFORE mirror of {@link WhiteboardState.ItemAdding$}. */
  @Output() ItemAdding = new EventEmitter<WhiteboardItemAddingEventArgs>();
  /** AFTER mirror of {@link WhiteboardState.ItemAdded$}. */
  @Output() ItemAdded = new EventEmitter<WhiteboardItemAddedEventArgs>();
  /** Cancelable BEFORE mirror of {@link WhiteboardState.ItemUpdating$} (update / move / reorder). */
  @Output() ItemUpdating = new EventEmitter<WhiteboardItemUpdatingEventArgs>();
  /** AFTER mirror of {@link WhiteboardState.ItemUpdated$}. */
  @Output() ItemUpdated = new EventEmitter<WhiteboardItemUpdatedEventArgs>();
  /** Cancelable BEFORE mirror of {@link WhiteboardState.ItemRemoving$}. */
  @Output() ItemRemoving = new EventEmitter<WhiteboardItemRemovingEventArgs>();
  /** AFTER mirror of {@link WhiteboardState.ItemRemoved$}. */
  @Output() ItemRemoved = new EventEmitter<WhiteboardItemRemovedEventArgs>();

  @ViewChild(RealtimeWhiteboardBoardComponent) public Board?: RealtimeWhiteboardBoardComponent;
  @ViewChild(RealtimeWhiteboardToolbarComponent) public Toolbar?: RealtimeWhiteboardToolbarComponent;

  // tool state (host-owned; toolbar + keyboard drive it, board consumes it)
  /**
   * The active tool, and the ONE place the roster invariant is enforced on a write.
   *
   * "The active tool is always one the roster allows" is a property of every write, not of the
   * handful of call sites that exist today (the roster setter, Escape, the key map, and the two
   * template `Tool = $event` bindings). Guarding each of those would leave the next writer —
   * a new shortcut, a gesture, a host API — to remember the rule. Guarding here closes them all
   * by construction, and makes assignment order irrelevant: setting `ToolRoster` and `Tool` in
   * either order still lands on an allowed tool.
   *
   * A DISALLOWED request is ignored rather than clamped: pressing Escape under `['pen','eraser']`
   * should leave you on pen, not bounce you to the roster's fallback. The clamp is only for the
   * case where the tool you are already holding stopped being allowed.
   *
   * ONE EXCEPTION to "always one the roster allows": a roster that allows nothing at all — empty,
   * or naming no real tool. The board must hold some tool, so {@link ClampToolToRoster} floors it
   * at `select`, which is then held even though the roster does not list it. That is deliberate
   * and is the safe answer precisely because `select` can create nothing; the alternative —
   * keeping the tool the roster just revoked — left a creating tool live with no toolbar to see
   * it and no key to change it. See {@link ClampToolToRoster} for why the floor is `select`
   * rather than the roster's first entry.
   */
  public get Tool(): WhiteboardTool {
    return this._tool;
  }
  public set Tool(value: WhiteboardTool) {
    this._tool = IsToolAllowed(this._toolRoster, value)
      ? value
      : ClampToolToRoster(this._tool, this._toolRoster);
  }
  private _tool: WhiteboardTool = 'select';

  /**
   * Handle an explicit tool activation request (from the board context menu's "Restyle…"
   * action or a single-letter tool shortcut): apply the tool through the roster-checked
   * {@link Tool} setter and reopen its flyout when the tool was already active with a
   * dismissed flyout.
   */
  public OnToolChangeRequest(tool: WhiteboardTool): void {
    this.Tool = tool;
    if (this.Tool === tool) {
      this.Toolbar?.OpenFlyout(tool);
    }
  }
  public PenColor: string = WHITEBOARD_PEN_COLORS[0];
  /**
   * The user pen palette (LXP P14.3), threaded to the toolbar's swatches. `null` (default) is
   * {@link WHITEBOARD_PEN_COLORS}. An input rather than CSS custom properties on purpose: ink
   * items persist the chosen hex, so a `var()` palette would make saved boards theme-dependent.
   * When a palette arrives that excludes the current pen color, the pen moves to the palette's
   * first entry, so the swatch that is "selected" is always one the user can see. Blank,
   * non-string and non-hex entries are dropped ({@link NormalizeWhiteboardPenPalette}); a
   * palette with nothing usable reads as no palette.
   *
   * A setter rather than `ngOnChanges`, for the same reason as {@link ToolRoster}: a channel's
   * `BindSurface` assigns inputs directly on a dynamically-created component.
   */
  @Input()
  set PenPalette(value: readonly string[] | null | undefined) {
    const next = NormalizeWhiteboardPenPalette(value);
    this._penPalette = next;
    const palette = next ?? WHITEBOARD_PEN_COLORS;
    // Hex is case-insensitive: a host's "#1D4ED8" must not reset a pen holding "#1d4ed8".
    if (!palette.some((c) => SameWhiteboardPenColor(c, this.PenColor))) {
      this.PenColor = palette[0];
    }
  }
  get PenPalette(): readonly string[] | null {
    return this._penPalette;
  }
  private _penPalette: readonly string[] | null = null;
  public PenWidth = 4;
  public ShapeKind: 'rect' | 'ellipse' | 'diamond' = 'rect';
  public TextSize = 12;
  public TextFamily: WhiteboardFontFamily = 'sans';
  public TextBold = true;
  public TextColor: string | null = null;

  // header state
  public SeesOpen = false;
  public FocusMode = false;
  public ExportOpen = false;

  // agent garnish state
  public AgentPresence: WhiteboardAgentPresence | null = null;
  public ToastText: string | null = null;
  private toastPhrases: string[] = [];
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * The WIDGET toast ("Ava clicked “Submit” in Planet quiz"): what the agent did inside a
   * widget. Separate from {@link ToastText} on purpose — it never merges with board-edit
   * phrases and offers no Undo, because a widget action is not a board edit.
   */
  public WidgetToastText: string | null = null;
  private widgetToastTimer: ReturnType<typeof setTimeout> | null = null;
  private presenceTimer: ReturnType<typeof setTimeout> | null = null;

  // perception feed state
  public LastDeltaJson = '';
  private lastDeltaToken = 0;
  private lastDeltaAt: number | null = null;
  private deltaTimer: ReturnType<typeof setTimeout> | null = null;

  // "synced n s ago" ticker
  public NowTick = Date.now();
  private ticker: ReturnType<typeof setInterval> | null = null;

  private changedSub?: { unsubscribe(): void };
  private mirrorSubs: Array<{ unsubscribe(): void }> = [];
  private cdr = inject(ChangeDetectorRef);

  ngOnInit(): void {
    this.changedSub = this.State.Changed$.subscribe((change) => {
      // perception feed: user edits (and scene replacements like undo) schedule a delta
      if (change.Author === 'user' || change.Op === 'replace') {
        this.scheduleSceneDelta();
      }
      this.refreshStepGates();
      this.cdr.markForCheck();
    });
    // Mirror the engine's before/after mutation events as component outputs. The re-emit
    // runs synchronously inside the engine's emit, so Cancel set by an output handler
    // still vetoes the mutation.
    this.mirrorSubs.push(
      this.State.ItemAdding$.subscribe((e) => this.ItemAdding.emit(e)),
      this.State.ItemAdded$.subscribe((e) => this.ItemAdded.emit(e)),
      this.State.ItemUpdating$.subscribe((e) => this.ItemUpdating.emit(e)),
      this.State.ItemUpdated$.subscribe((e) => this.ItemUpdated.emit(e)),
      this.State.ItemRemoving$.subscribe((e) => this.ItemRemoving.emit(e)),
      this.State.ItemRemoved$.subscribe((e) => this.ItemRemoved.emit(e)),
      this.State.WidgetStateChanged$.subscribe((e) => this.WidgetStateChanged.emit(e))
    );
    this.refreshStepGates();
    this.ticker = setInterval(() => {
      this.NowTick = Date.now();
      this.cdr.markForCheck();
    }, 1000);
  }

  ngOnDestroy(): void {
    this.changedSub?.unsubscribe();
    for (const sub of this.mirrorSubs) {
      sub.unsubscribe();
    }
    this.mirrorSubs = [];
    if (this.deltaTimer) {
      clearTimeout(this.deltaTimer);
    }
    if (this.toastTimer) {
      clearTimeout(this.toastTimer);
    }
    if (this.widgetToastTimer) {
      clearTimeout(this.widgetToastTimer);
    }
    if (this.presenceTimer) {
      clearTimeout(this.presenceTimer);
    }
    if (this.ticker) {
      clearInterval(this.ticker);
    }
  }

  // ────────────────────────────────────────────── AGENT tool entry point

  /**
   * Execute one agent whiteboard tool (author `'agent'`, one undo batch), with the UI
   * garnish: presence cursor glides to the mutation point, the new item pops in violet,
   * and the action toast (with Undo) appears. Returns the result JSON string that the
   * integration layer feeds back to the realtime model as the `tool_response`.
   */
  public ApplyAgentTool(toolName: string, argsJson: string): string {
    if (IsWhiteboardWidgetToolName(toolName)) {
      return FormatWhiteboardWidgetToolFailure('async_required',
        `${toolName} talks to a live widget and runs asynchronously; call ApplyAgentToolAsync.`);
    }
    const resultJson = ApplyWhiteboardAgentTool(this.State, toolName, argsJson);
    let result: WhiteboardToolResult | null = null;
    try {
      result = JSON.parse(resultJson) as WhiteboardToolResult;
    }
    catch {
      result = null;
    }
    if (result?.success) {
      this.showAgentPresence(result.itemId);
      this.pushToastPhrase(RealtimeWhiteboardHostComponent.toolPhrase(toolName));
    }
    this.cdr.markForCheck();
    return resultJson;
  }

  /**
   * Execute any of the whiteboard tools, including the three WIDGET tools
   * (`Whiteboard_InspectWidget` / `OperateWidget` / `CallWidget`), which talk to a live
   * widget frame and therefore resolve asynchronously. Board tools take the same path as
   * {@link ApplyAgentTool}. Always resolves with the result JSON; never rejects.
   */
  public async ApplyAgentToolAsync(toolName: string, argsJson: string): Promise<string> {
    if (!IsWhiteboardWidgetToolName(toolName)) {
      return this.ApplyAgentTool(toolName, argsJson);
    }
    try {
      return await this.applyWidgetTool(toolName, argsJson);
    }
    catch (err) {
      // The broker never rejects; this guards the garnish so a UI fault can't drop a tool result.
      const message = err instanceof Error ? err.message : String(err);
      return FormatWhiteboardWidgetToolFailure('action_failed', `The widget command failed: ${message}`);
    }
  }

  private async applyWidgetTool(toolName: WhiteboardWidgetToolName, argsJson: string): Promise<string> {
    if (!IsWhiteboardWidgetToolAllowed(this._agentWidgetAccess, toolName)) {
      return FormatWhiteboardWidgetToolFailure('access_denied', this.widgetAccessDeniedMessage());
    }
    const parsed = ParseWhiteboardWidgetToolArgs(toolName, argsJson);
    if (parsed.Ok === false) {
      return FormatWhiteboardWidgetToolFailure('invalid_args', parsed.Error, parsed.ItemID);
    }
    const board = this.Board;
    if (!board) {
      return FormatWhiteboardWidgetToolFailure('surface_unavailable', 'The whiteboard is not rendered yet; try again in a moment.');
    }
    const args = parsed.Args;
    const acting = args.Op !== 'inspect';
    this.showWidgetPresence(args.ItemID, acting);
    const outcome = await board.SendWidgetCommand({
      ItemID: args.ItemID,
      Op: args.Op,
      Args: BuildWhiteboardWidgetCommandArgs(args, acting ? this.resolveAgentRingColor() : null),
      Reveal: acting,
      ByAgent: true
    });
    const resultJson = FormatWhiteboardWidgetToolResult(args, outcome, this.widgetTitle(args.ItemID));
    if (acting && outcome.Ok) {
      this.maybeShowWidgetToast(args, resultJson);
    }
    this.cdr.markForCheck();
    return resultJson;
  }

  /** The `access_denied` message: what the current {@link AgentWidgetAccess} still allows. */
  private widgetAccessDeniedMessage(): string {
    return this._agentWidgetAccess === 'off'
      ? 'Widget access is off for this session: you cannot inspect, operate or call widgets.'
      : 'Widget access is inspect-only for this session: you can read widgets with Whiteboard_InspectWidget but not operate or call them.';
  }

  // ────────────────────────────────────────────── header actions

  public ToggleSees(event: Event): void {
    event.stopPropagation();
    this.SeesOpen = !this.SeesOpen;
  }

  private closeSees(): void {
    if (this.SeesOpen) {
      this.SeesOpen = false;
    }
  }

  public ToggleFocus(): void {
    this.FocusMode = !this.FocusMode;
    this.FocusModeChange.emit(this.FocusMode);
  }

  /** The host reports whether the board is on the stage, however it got there, so the header offers the way back. */
  public SetOnStage(onStage: boolean): void {
    if (onStage !== this.FocusMode) {
      this.FocusMode = onStage;
      this.cdr.markForCheck();
    }
  }

  // ────────────────────────────────────────────── export menu

  public ToggleExport(event: Event): void {
    event.stopPropagation();
    this.ExportOpen = !this.ExportOpen;
  }

  private closeExport(): void {
    if (this.ExportOpen) {
      this.ExportOpen = false;
    }
  }

  /**
   * The component's ONLY `document:click` listener — dismisses every open popover.
   *
   * ⚠️ Do NOT add a second `@HostListener('document:click')` here. Angular keys host
   * listeners by event name, so a second declaration for the same event silently
   * replaces the first (no build error, no warning). That had already happened:
   * `closeSees` and `closeExport` each declared one, so only the latter registered
   * and the Sees dropdown never closed on an outside click.
   */
  @HostListener('document:click')
  public CloseOpenPopovers(): void {
    this.closeSees();
    this.closeExport();
  }

  /** Download the board as one self-contained HTML document. */
  /** Request a first-class artifact snapshot of the board (handled by the channel plugin). */
  public ExportSaveToArtifacts(): void {
    this.ExportOpen = false;
    this.SaveToArtifactsRequested.emit();
  }

  public ExportDownloadHtml(): void {
    this.downloadBlob(this.buildExportHtml(), 'text/html', `whiteboard-${RealtimeWhiteboardHostComponent.exportDateStamp()}.html`);
    this.ExportOpen = false;
  }

  /** Download ONE self-contained HTML document containing EVERY page (titled sections). */
  public ExportDownloadHtmlAllPages(): void {
    const html = BuildWhiteboardExportHtmlAllPages(this.State, this.exportOptions());
    this.downloadBlob(html, 'text/html', `whiteboard-all-pages-${RealtimeWhiteboardHostComponent.exportDateStamp()}.html`);
    this.ExportOpen = false;
  }

  /** Download the ACTIVE page as a standalone SVG document. */
  public ExportDownloadSvg(): void {
    this.downloadBlob(BuildWhiteboardExportSvg(this.State), 'image/svg+xml', `whiteboard-${RealtimeWhiteboardHostComponent.exportDateStamp()}.svg`);
    this.ExportOpen = false;
  }

  /**
   * Download EVERY page as its own standalone SVG document (SVG is single-image, so
   * "all pages" is one file per page, downloaded sequentially with the page name
   * slug-suffixed into each filename).
   */
  public ExportDownloadSvgAllPages(): void {
    const stamp = RealtimeWhiteboardHostComponent.exportDateStamp();
    for (const page of BuildWhiteboardExportSvgPages(this.State)) {
      const slug = RealtimeWhiteboardHostComponent.fileNameSlug(page.PageName) || page.PageID;
      this.downloadBlob(page.Content, 'image/svg+xml', `whiteboard-${stamp}-${slug}.svg`);
    }
    this.ExportOpen = false;
  }

  /** Whether the board has more than one page (gates the "all pages" export entries). */
  public get HasMultiplePages(): boolean {
    return this.State.Pages.length > 1;
  }

  /**
   * Print the board: open a blank window, write the self-contained export document and
   * invoke the print dialog (same precedent as the artifact viewer's print path). When the
   * popup is blocked this is a logged no-op — nothing breaks, the user can retry.
   */
  public ExportPrint(): void {
    this.ExportOpen = false;
    const printWindow = window.open('about:blank', '_blank');
    if (!printWindow) {
      console.warn('Whiteboard print: popup was blocked — allow popups for this site and retry.');
      return;
    }
    printWindow.document.write(this.buildExportHtml());
    printWindow.document.close();
    printWindow.focus();
    // let the document lay out before invoking the dialog (artifact-viewer precedent)
    setTimeout(() => printWindow.print(), 250);
  }

  private buildExportHtml(): string {
    return BuildWhiteboardExportHtml(this.State, this.exportOptions());
  }

  /** Shared options for the HTML export builders (single page + all pages). */
  private exportOptions(): { Title: string; AgentName: string; GeneratedAt: string } {
    return {
      Title: this.BoardTitle,
      AgentName: this.AgentName,
      GeneratedAt: new Date().toLocaleString()
    };
  }

  /** Safe filename fragment from a page name (lowercased, non-alphanumerics collapse to '-'). */
  private static fileNameSlug(name: string): string {
    return TrimChars((name ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-'), '-').slice(0, 40);
  }

  private downloadBlob(content: string, mimeType: string, fileName: string): void {
    const url = URL.createObjectURL(new Blob([content], { type: mimeType }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  private static exportDateStamp(): string {
    return new Date().toISOString().slice(0, 10);
  }

  // ────────────────────────────────────────────── toast

  public OnToastUndo(event: Event): void {
    event.stopPropagation();
    // The agent's tool call ran as ONE undo batch, so a single Undo reverts it whole. The
    // template hides this button when protection refuses the step; re-check anyway.
    if (this.undoRefused) {
      return;
    }
    this.State.Undo();
    this.hideToast();
    this.AgentUndo.emit();
  }

  // ────────────────────────────────────────────── keyboard shortcuts

  /**
   * The board is made focusable so its shortcuts have a focus scope to be bound to. `-1`, not
   * `0`: the canvas has no keyboard interaction model yet (see the whiteboard keyboard-
   * operability work), so adding a real Tab stop would put a stop in the page that a keyboard
   * user can reach and do nothing with. Click focuses it; that is the whole contract today.
   */
  @HostBinding('attr.tabindex') readonly HostTabIndex = '-1';

  private readonly host: ElementRef<HTMLElement> = inject(ElementRef);

  /**
   * Clicking the board takes focus, so the shortcuts below apply. The browser would usually do
   * this on its own by focusing the nearest focusable ancestor, but the board's pointer
   * pipeline is elaborate enough (drag, marquee, handles, transient shapes) that relying on
   * that default is fragile — one `preventDefault()` added later would silently kill every
   * shortcut. This makes it explicit.
   */
  @HostListener('pointerdown')
  public OnHostPointerDown(): void {
    if (!this.hasFocusWithin()) {
      this.host.nativeElement.focus({ preventScroll: true });
    }
  }

  /** Whether focus currently sits on, or inside, this whiteboard host. */
  private hasFocusWithin(): boolean {
    const el = this.host.nativeElement;
    const active = document.activeElement;
    return !!active && (active === el || el.contains(active));
  }

  @HostListener('document:keydown', ['$event'])
  public OnKeydown(event: KeyboardEvent): void {
    // WCAG 2.1.4: only live while focus is on the board. NOTE this gates the WHOLE handler,
    // not just the single-character tool keys that 2.1.4 is about — undo/redo (Cmd/Ctrl+Z,
    // +Y), Escape and Delete/Backspace are scoped too. That is deliberate: a board that
    // swallows the document's Cmd+Z from anywhere on the page is its own bug, and "the board
    // responds to keys when you are on the board" is the only model that stays predictable.
    // See {@link EnableGlobalShortcuts} for the (discouraged) opt-out.
    if (!this.EnableGlobalShortcuts && !this.hasFocusWithin()) {
      return;
    }
    // Read-only boards answer to NO key, Escape included. Every branch below either mutates
    // (undo/redo, Delete) or picks a tool that could, and Escape's selection-clear is not worth
    // an exception: "the keyboard does nothing here" is one rule a user can hold, where "the
    // keyboard does nothing except Escape" is a rule they have to be told.
    if (this.ReadOnly) {
      return;
    }
    const target = event.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
      return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      if (event.shiftKey) {
        this.UserRedo();
      }
      else {
        this.UserUndo();
      }
      return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'y') {
      event.preventDefault();
      this.UserRedo();
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) {
      return;
    }
    switch (event.key) {
      case 'Escape':
        this.Tool = 'select';
        this.Board?.CancelTransient();
        this.State.Select(null);
        break;
      case 'Delete':
      case 'Backspace':
        if (this.State.SelectedIDs.length > 0) {
          event.preventDefault();
          this.removeSelectionByUser();
        }
        break;
      default: {
        const tool = RealtimeWhiteboardHostComponent.toolForKey(event.key);
        // No roster check here: the Tool setter ignores a disallowed write, so a key for a
        // hidden tool is a no-op by construction rather than by a remembered guard.
        if (tool) {
          this.OnToolChangeRequest(tool);
        }
        break;
      }
    }
  }

  /**
   * Delete / Backspace: remove the selection as ONE undo step, minus any member whose
   * {@link ItemProtection} forbids `delete` or whose removal would move a protected connector
   * that may not move (it stays, still selected — see {@link UserDeletableItems}). With no
   * refused member — always, when no policy is set — this is exactly the engine's `RemoveSelected`.
   */
  private removeSelectionByUser(): void {
    const selected = this.State.SelectedIDs
      .map((id) => this.State.GetItem(id))
      .filter((item): item is WhiteboardItem => !!item);
    const pageItems = this._itemProtection == null ? [] : this.State.Items;
    const removable = UserDeletableItems(this._itemProtection, selected, pageItems);
    if (removable.length === selected.length) {
      this.State.RemoveSelected('user');
      return;
    }
    if (removable.length === 0) {
      return;
    }
    this.State.RunBatch(() => {
      for (const item of removable) {
        this.State.RemoveItem(item.ID, 'user');
      }
    });
  }

  // ────────────────────────────────────────────── status footer / popover bindings

  public get ElementCount(): number {
    return this.State.ElementCount;
  }

  public get UserCount(): number {
    return this.State.CountByAuthor('user');
  }

  public get AgentCount(): number {
    return this.State.CountByAuthor('agent');
  }

  public get CurrentSeq(): number {
    return this.State.CurrentSeq;
  }

  /** "2 s ago" style age of the last emitted delta (the ticker keeps it fresh). */
  public get LastDeltaLabel(): string {
    if (this.lastDeltaAt == null) {
      return '—';
    }
    const seconds = Math.max(0, Math.round((this.NowTick - this.lastDeltaAt) / 1000));
    if (seconds < 60) {
      return `${seconds} s ago`;
    }
    return `${Math.floor(seconds / 60)} min ago`;
  }

  public get SceneDeltaDebounceMs(): number {
    return SCENE_DELTA_DEBOUNCE_MS;
  }

  // ────────────────────────────────────────────── internals

  private scheduleSceneDelta(): void {
    if (this.deltaTimer) {
      clearTimeout(this.deltaTimer);
    }
    this.deltaTimer = setTimeout(() => {
      this.deltaTimer = null;
      this.emitSceneDelta();
    }, SCENE_DELTA_DEBOUNCE_MS);
  }

  private emitSceneDelta(): void {
    const delta = this.State.BuildSceneDelta(this.lastDeltaToken);
    this.lastDeltaToken = this.State.CurrentSeq;
    this.lastDeltaAt = Date.now();
    this.LastDeltaJson = JSON.stringify(delta, null, 2);
    this.SceneDelta.emit(JSON.stringify(delta));
    this.cdr.markForCheck();
  }

  /**
   * Move the presence cursor to a widget the agent is reading ("… is looking at …") or
   * driving ("… is using …"). Only for a widget on the active page; never moves the viewport.
   */
  private showWidgetPresence(itemId: string, acting: boolean): void {
    const item = this.State.GetItem(itemId);
    if (!item || (item.Kind !== 'html' && item.Kind !== 'artifact')) {
      return;
    }
    const verb = acting ? 'is using' : 'is looking at';
    this.showAgentPresence(itemId, `${this.AgentName} ${verb} ${this.widgetDisplayName(itemId)}`);
    this.cdr.markForCheck();
  }

  /** The widget's header title, or `''` (for result summaries). */
  private widgetTitle(itemId: string): string {
    const item = this.State.GetItem(itemId);
    return item && (item.Kind === 'html' || item.Kind === 'artifact') ? item.Title ?? '' : '';
  }

  /** How a widget is named in presence labels and toasts: its title, else its ID. */
  private widgetDisplayName(itemId: string): string {
    return this.widgetTitle(itemId) || itemId;
  }

  /**
   * The operate feedback ring's color, resolved at RUNTIME from the host's agent accent
   * token (so it follows the theme and no color literal lives in code). `null` when the
   * token doesn't resolve to a concrete color here (the helper then uses its default).
   */
  private resolveAgentRingColor(): string | null {
    try {
      const value = getComputedStyle(this.host.nativeElement).getPropertyValue(AGENT_ACCENT_PROPERTY).trim();
      return value && !value.includes('var(') ? value : null;
    }
    catch {
      return null;
    }
  }

  /** Show the widget toast for an operate / call that changed something. */
  private maybeShowWidgetToast(args: WhiteboardWidgetToolArgs, resultJson: string): void {
    let result: WhiteboardToolResult | null = null;
    try {
      result = JSON.parse(resultJson) as WhiteboardToolResult;
    }
    catch {
      result = null;
    }
    const phrase = result ? RealtimeWhiteboardHostComponent.widgetPhrase(args, result) : null;
    if (phrase) {
      this.showWidgetToast(`${this.AgentName} ${phrase} in ${this.widgetDisplayName(args.ItemID)}`);
    }
  }

  private showWidgetToast(text: string): void {
    this.WidgetToastText = text;
    if (this.widgetToastTimer) {
      clearTimeout(this.widgetToastTimer);
    }
    this.widgetToastTimer = setTimeout(() => {
      this.widgetToastTimer = null;
      this.WidgetToastText = null;
      this.cdr.markForCheck();
    }, TOAST_MS);
  }

  /**
   * What the agent did, for the widget toast: the last step that ran (`clicked "Submit"`),
   * `ran N steps`, or `ran "next"` for a call. `null` when nothing ran.
   */
  private static widgetPhrase(args: WhiteboardWidgetToolArgs, result: WhiteboardToolResult): string | null {
    if (args.Op === 'call') {
      return result.success ? `ran "${args.Action}"` : null;
    }
    if (args.Op !== 'operate') {
      return null;
    }
    const ran = (result.steps ?? []).filter((s) => s.ok).length;
    if (ran === 0) {
      return null;
    }
    // A misbehaving widget can report more outcomes than steps were sent; never index past them.
    const step = args.Steps[Math.min(ran, args.Steps.length) - 1];
    if (!step) {
      return `ran ${ran} steps`;
    }
    const phrase = RealtimeWhiteboardHostComponent.stepPhrase(step);
    return ran > 1 ? `${phrase} (${ran} steps)` : phrase;
  }

  /** One step as a toast fragment; a bare ref (`f7`) reads as "a control" rather than leaking an ID. */
  private static stepPhrase(step: WhiteboardWidgetStep): string {
    const name = /^[fa]\d+$/.test(step.Target) ? 'a control' : `"${step.Target}"`;
    switch (step.Op) {
      case 'click': return `clicked ${name}`;
      case 'set': return `set ${name}`;
      case 'select': return step.Value ? `picked "${step.Value}"` : `picked ${name}`;
      case 'check': return `checked ${name}`;
      case 'uncheck': return `unchecked ${name}`;
      default: return `focused ${name}`;
    }
  }

  private showAgentPresence(itemId: string | undefined, label?: string): void {
    let x = 480;
    let y = 220;
    const item = itemId ? this.State.GetItem(itemId) : undefined;
    if (item) {
      const b = this.State.ItemBounds(item);
      x = b.X + b.W + 14;
      y = b.Y + b.H / 2 - 13;
    }
    this.AgentPresence = { Active: true, X: x, Y: y, Label: label ?? `${this.AgentName} is drawing…` };
    if (this.presenceTimer) {
      clearTimeout(this.presenceTimer);
    }
    this.presenceTimer = setTimeout(() => {
      this.AgentPresence = null;
      this.cdr.markForCheck();
    }, PRESENCE_MS);
  }

  private pushToastPhrase(phrase: string): void {
    if (!this.ToastText) {
      this.toastPhrases = [];
    }
    if (!this.toastPhrases.includes(phrase)) {
      this.toastPhrases.push(phrase);
    }
    const joined = this.toastPhrases.length > 1
      ? `${this.toastPhrases.slice(0, -1).join(', ')} & ${this.toastPhrases[this.toastPhrases.length - 1]}`
      : this.toastPhrases[0];
    this.ToastText = `${this.AgentName} ${joined} · just now`;
    if (this.toastTimer) {
      clearTimeout(this.toastTimer);
    }
    this.toastTimer = setTimeout(() => this.hideToast(), TOAST_MS);
  }

  private hideToast(): void {
    this.ToastText = null;
    this.toastPhrases = [];
    if (this.toastTimer) {
      clearTimeout(this.toastTimer);
      this.toastTimer = null;
    }
    this.cdr.markForCheck();
  }

  private static toolPhrase(toolName: string): string {
    switch (toolName) {
      case WHITEBOARD_TOOL_NAMES.AddNote: return 'added a note';
      case WHITEBOARD_TOOL_NAMES.AddShape: return 'added a shape';
      case WHITEBOARD_TOOL_NAMES.AddText: return 'added a label';
      case WHITEBOARD_TOOL_NAMES.AddMarkdown: return 'added a markdown panel';
      case WHITEBOARD_TOOL_NAMES.AddHtml: return 'added an HTML widget';
      case WHITEBOARD_TOOL_NAMES.UpdateContent: return 'edited an item';
      case WHITEBOARD_TOOL_NAMES.DrawConnector: return 'added a connector';
      case WHITEBOARD_TOOL_NAMES.Highlight: return 'highlighted a region';
      case WHITEBOARD_TOOL_NAMES.MoveItem: return 'moved an item';
      case WHITEBOARD_TOOL_NAMES.RemoveItem: return 'removed an item';
      case WHITEBOARD_TOOL_NAMES.StyleItem: return 'restyled an item';
      case WHITEBOARD_TOOL_NAMES.AddPage: return 'created a page';
      case WHITEBOARD_TOOL_NAMES.SwitchPage: return 'switched pages';
      case WHITEBOARD_TOOL_NAMES.RenamePage: return 'renamed a page';
      default: return 'updated the board';
    }
  }

  private static toolForKey(key: string): WhiteboardTool | null {
    switch (key.toLowerCase()) {
      case 'v': return 'select';
      case 'h': return 'pan';
      case 'p': return 'pen';
      case 'r': return 'shape';
      case 's': return 'sticky';
      case 't': return 'text';
      case 'm': return 'markdown';
      case 'w': return 'html';
      case 'i': return 'image';
      case 'c': return 'connector';
      case 'e': return 'eraser';
      default: return null;
    }
  }
}
