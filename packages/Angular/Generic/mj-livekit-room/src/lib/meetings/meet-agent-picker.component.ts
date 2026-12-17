import { ChangeDetectionStrategy, ChangeDetectorRef, Component, ElementRef, EventEmitter, HostListener, Input, Output, inject } from '@angular/core';
import { UUIDsEqual } from '@memberjunction/global';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import { FilterMeetAgentOptions, type MeetAgentOption } from './meet-agent-catalog';

/**
 * `mj-meet-agent-picker` — a searchable AI agent picker: a trigger showing the chosen agent (or the "people only" choice)
 * with a clear button, opening a filterable list of agents with their descriptions. Used by Meet Home to pick the agent
 * an instant meeting starts with, and by the in-room "AI Agents" panel to add one mid-call.
 *
 * `Inline` renders the list in the flow (for a panel that is itself floating); otherwise it opens as a popover below the
 * trigger.
 */
@Component({
  selector: 'mj-meet-agent-picker',
  standalone: true,
  imports: [MJButtonDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="mj-agent-picker" [class.mj-agent-picker--open]="IsOpen" [class.mj-agent-picker--inline]="Inline">
      <div class="mj-agent-picker__trigger-row" [class.mj-agent-picker__trigger-row--clearable]="SelectedAgent && AllowNone">
        <button
          type="button"
          class="mj-agent-picker__trigger"
          data-testid="agent-picker-trigger"
          aria-haspopup="listbox"
          [attr.aria-expanded]="IsOpen"
          [attr.aria-label]="AriaLabel"
          [disabled]="Disabled"
          (click)="Toggle()"
        >
          <span class="mj-agent-picker__avatar" [class.mj-agent-picker__avatar--none]="!SelectedAgent" aria-hidden="true">
            <i class="fa-solid" [class.fa-robot]="SelectedAgent" [class.fa-user-group]="!SelectedAgent"></i>
          </span>
          <span class="mj-agent-picker__label" data-testid="agent-picker-label">{{ TriggerLabel }}</span>
          <i class="fa-solid fa-chevron-down mj-agent-picker__chevron" aria-hidden="true"></i>
        </button>
        @if (SelectedAgent && AllowNone) {
          <span class="mj-agent-picker__clear">
            <button
              type="button"
              mjButton
              Variant="icon"
              Size="sm"
              AriaLabel="Clear selected agent"
              data-testid="agent-picker-clear"
              title="Clear selected agent"
              [disabled]="Disabled"
              (click)="Clear($event)"
            >
              <i class="fa-solid fa-xmark" aria-hidden="true"></i>
            </button>
          </span>
        }
      </div>

      @if (IsOpen) {
        <div class="mj-agent-picker__panel" data-testid="agent-picker-panel">
          <div class="mj-agent-picker__search">
            <i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i>
            <input
              type="text"
              class="mj-agent-picker__filter"
              data-testid="agent-picker-filter"
              [attr.aria-label]="FilterPlaceholder"
              [placeholder]="FilterPlaceholder"
              [value]="FilterText"
              (input)="OnFilterInput($event)"
              (keydown)="OnFilterKeydown($event)"
            />
          </div>
          <ul class="mj-agent-picker__list" role="listbox" [attr.aria-label]="AriaLabel">
            @if (AllowNone && !FilterText) {
              <li>
                <button
                  type="button"
                  role="option"
                  class="mj-agent-picker__option"
                  data-testid="agent-picker-option-none"
                  [class.mj-agent-picker__option--selected]="!SelectedAgent"
                  [attr.aria-selected]="!SelectedAgent"
                  (click)="Select(null)"
                >
                  <span class="mj-agent-picker__avatar mj-agent-picker__avatar--none" aria-hidden="true"><i class="fa-solid fa-user-group"></i></span>
                  <span class="mj-agent-picker__text">
                    <span class="mj-agent-picker__name">{{ NoneLabel }}</span>
                  </span>
                </button>
              </li>
            }
            @for (agent of FilteredAgents; track agent.ID) {
              <li>
                <button
                  type="button"
                  role="option"
                  class="mj-agent-picker__option"
                  [attr.data-testid]="'agent-picker-option-' + agent.ID"
                  [class.mj-agent-picker__option--selected]="IsSelected(agent)"
                  [attr.aria-selected]="IsSelected(agent)"
                  [title]="agent.Description || agent.Name"
                  (click)="Select(agent)"
                >
                  <span class="mj-agent-picker__avatar" aria-hidden="true"><i class="fa-solid fa-robot"></i></span>
                  <span class="mj-agent-picker__text">
                    <span class="mj-agent-picker__name">{{ agent.Name }}</span>
                    @if (agent.Description) {
                      <span class="mj-agent-picker__desc">{{ agent.Description }}</span>
                    }
                  </span>
                  @if (IsSelected(agent)) {
                    <i class="fa-solid fa-check mj-agent-picker__check" aria-hidden="true"></i>
                  }
                </button>
              </li>
            } @empty {
              <li class="mj-agent-picker__empty" data-testid="agent-picker-empty">
                {{ Agents.length ? 'No agents match "' + FilterText + '"' : EmptyLabel }}
              </li>
            }
          </ul>
        </div>
      }
    </div>
  `,
  styles: [
    `
      :host {
        display: block;
        width: 100%;
        min-width: 0;
      }
      .mj-agent-picker {
        position: relative;
        width: 100%;
      }
      .mj-agent-picker__trigger-row {
        position: relative;
        display: flex;
        align-items: center;
      }
      /* The trigger fills the row; its chevron (and the clear button, when shown) pin flush to the right edge, and the
         right padding reserves exactly their width so the label ellipsizes before them. */
      .mj-agent-picker__trigger {
        position: relative;
        display: flex;
        align-items: center;
        gap: var(--mj-space-2, 8px);
        width: 100%;
        min-height: 40px;
        padding: 6px 32px 6px 8px;
        border: 1px solid var(--mj-border-default);
        border-radius: var(--mj-radius-md, 8px);
        background: var(--mj-bg-surface-card);
        color: var(--mj-text-primary);
        font: inherit;
        font-size: var(--mj-text-sm, 0.875rem);
        text-align: left;
        cursor: pointer;
        transition: border-color 0.15s ease, box-shadow 0.15s ease;
      }
      .mj-agent-picker__trigger:hover:not(:disabled) {
        border-color: var(--mj-border-strong);
      }
      .mj-agent-picker__trigger:focus-visible,
      .mj-agent-picker--open .mj-agent-picker__trigger {
        outline: none;
        border-color: var(--mj-brand-primary);
        box-shadow: var(--mj-focus-ring);
      }
      .mj-agent-picker__trigger:disabled {
        opacity: 0.6;
        cursor: not-allowed;
      }
      .mj-agent-picker__avatar {
        flex: none;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 28px;
        height: 28px;
        border-radius: var(--mj-radius-full, 999px);
        background: color-mix(in srgb, var(--mj-brand-primary) 14%, transparent);
        color: var(--mj-brand-primary);
        font-size: var(--mj-text-xs, 0.75rem);
      }
      .mj-agent-picker__avatar--none {
        background: var(--mj-bg-surface-sunken, var(--mj-bg-surface));
        color: var(--mj-text-muted);
      }
      .mj-agent-picker__label {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-weight: var(--mj-font-medium, 500);
      }
      .mj-agent-picker__trigger-row--clearable .mj-agent-picker__trigger {
        padding-right: 64px;
      }
      .mj-agent-picker__chevron {
        position: absolute;
        top: 50%;
        right: 12px;
        margin-top: -0.5em;
        line-height: 1;
        color: var(--mj-text-muted);
        font-size: var(--mj-text-xs, 0.75rem);
        transition: transform 0.15s ease;
      }
      .mj-agent-picker--open .mj-agent-picker__chevron {
        transform: rotate(180deg);
      }
      .mj-agent-picker__clear {
        position: absolute;
        top: 50%;
        right: 28px;
        translate: 0 -50%;
        display: inline-flex;
        align-items: center;
      }
      .mj-agent-picker__panel {
        position: absolute;
        top: calc(100% + 6px);
        left: 0;
        right: 0;
        z-index: 30;
        display: flex;
        flex-direction: column;
        border: 1px solid var(--mj-border-default);
        border-radius: var(--mj-radius-md, 8px);
        background: var(--mj-bg-surface-elevated, var(--mj-bg-surface));
        box-shadow: var(--mj-shadow-lg);
        overflow: hidden;
      }
      .mj-agent-picker--inline .mj-agent-picker__panel {
        position: static;
        margin-top: 6px;
        box-shadow: none;
      }
      .mj-agent-picker__search {
        display: flex;
        align-items: center;
        gap: var(--mj-space-2, 8px);
        padding: 8px 10px;
        border-bottom: 1px solid var(--mj-border-subtle, var(--mj-border-default));
        color: var(--mj-text-muted);
      }
      .mj-agent-picker__filter {
        flex: 1;
        min-width: 0;
        border: none;
        background: transparent;
        color: var(--mj-text-primary);
        font: inherit;
        font-size: var(--mj-text-sm, 0.875rem);
      }
      .mj-agent-picker__filter:focus {
        outline: none;
      }
      .mj-agent-picker__filter::placeholder {
        color: var(--mj-text-muted);
      }
      .mj-agent-picker__list {
        list-style: none;
        margin: 0;
        padding: 4px;
        max-height: 280px;
        overflow-y: auto;
      }
      .mj-agent-picker--inline .mj-agent-picker__list {
        max-height: 200px;
      }
      .mj-agent-picker__option {
        display: flex;
        align-items: center;
        gap: var(--mj-space-2, 8px);
        width: 100%;
        padding: 6px 8px;
        border: none;
        border-radius: var(--mj-radius-sm, 6px);
        background: transparent;
        color: var(--mj-text-primary);
        font: inherit;
        text-align: left;
        cursor: pointer;
      }
      .mj-agent-picker__option:hover,
      .mj-agent-picker__option:focus-visible {
        outline: none;
        background: var(--mj-bg-surface-hover);
      }
      .mj-agent-picker__option--selected {
        background: color-mix(in srgb, var(--mj-brand-primary) 10%, transparent);
      }
      .mj-agent-picker__text {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
      }
      .mj-agent-picker__name,
      .mj-agent-picker__desc {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .mj-agent-picker__name {
        font-size: var(--mj-text-sm, 0.875rem);
        font-weight: var(--mj-font-medium, 500);
      }
      .mj-agent-picker__desc {
        font-size: var(--mj-text-xs, 0.75rem);
        color: var(--mj-text-secondary);
      }
      .mj-agent-picker__check {
        flex: none;
        color: var(--mj-brand-primary);
      }
      .mj-agent-picker__empty {
        padding: 10px 8px;
        font-size: var(--mj-text-xs, 0.75rem);
        color: var(--mj-text-muted);
        text-align: center;
      }
    `,
  ],
})
export class MJMeetAgentPickerComponent {
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  /** The agents to choose from. */
  @Input() public Agents: readonly MeetAgentOption[] = [];
  /** The chosen agent's id, or `null` for none. */
  @Input() public SelectedAgentID: string | null = null;
  /** Offer a "none" choice and a clear button (Meet Home: people-only meeting). */
  @Input() public AllowNone = true;
  /** The label of the "none" choice. */
  @Input() public NoneLabel = 'No AI agent (people only)';
  /** The trigger text when nothing is chosen and there is no "none" choice. */
  @Input() public Placeholder = 'Choose an AI agent…';
  /** The filter box's placeholder. */
  @Input() public FilterPlaceholder = 'Filter AI agents...';
  /** Shown in the list when there are no agents at all. */
  @Input() public EmptyLabel = 'No AI agents available';
  /** The picker's accessible name. */
  @Input() public AriaLabel = 'Select AI agent';
  /** Render the list in the flow instead of as a popover. */
  @Input() public Inline = false;
  /** Disable the picker. */
  @Input() public Disabled = false;

  /** Emits the chosen agent id (`null` for none). */
  @Output() public SelectedAgentIDChange = new EventEmitter<string | null>();

  /** Whether the list is open. */
  public IsOpen = false;
  /** The current filter text. */
  public FilterText = '';

  /** The chosen agent, when it is one of {@link Agents}. */
  public get SelectedAgent(): MeetAgentOption | null {
    const id = this.SelectedAgentID;
    return id ? (this.Agents.find((a) => UUIDsEqual(a.ID, id)) ?? null) : null;
  }

  /** The trigger's text: the chosen agent, else the "none" label (or the placeholder when there is no "none" choice). */
  public get TriggerLabel(): string {
    return this.SelectedAgent?.Name ?? (this.AllowNone ? this.NoneLabel : this.Placeholder);
  }

  /** The agents matching the filter text. */
  public get FilteredAgents(): MeetAgentOption[] {
    return FilterMeetAgentOptions(this.Agents, this.FilterText);
  }

  /** Whether `agent` is the chosen one. */
  public IsSelected(agent: MeetAgentOption): boolean {
    return Boolean(this.SelectedAgentID) && UUIDsEqual(agent.ID, this.SelectedAgentID);
  }

  /** Opens or closes the list; opening resets the filter and focuses it. */
  public Toggle(): void {
    if (this.IsOpen) {
      this.Close();
      return;
    }
    if (this.Disabled) {
      return;
    }
    this.IsOpen = true;
    this.FilterText = '';
    this.cdr.markForCheck();
    void Promise.resolve().then(() => this.host.nativeElement.querySelector<HTMLInputElement>('.mj-agent-picker__filter')?.focus());
  }

  /** Closes the list. */
  public Close(): void {
    if (!this.IsOpen) {
      return;
    }
    this.IsOpen = false;
    this.FilterText = '';
    this.cdr.markForCheck();
  }

  /** Chooses `agent` (or none) and closes the list. */
  public Select(agent: MeetAgentOption | null): void {
    const id = agent?.ID ?? null;
    this.SelectedAgentID = id;
    this.SelectedAgentIDChange.emit(id);
    this.Close();
    this.cdr.markForCheck();
  }

  /** The clear button: back to no agent, without opening the list. */
  public Clear(event: Event): void {
    event.stopPropagation();
    this.Select(null);
  }

  /** Records the filter text. */
  public OnFilterInput(event: Event): void {
    this.FilterText = (event.target as HTMLInputElement).value;
    this.cdr.markForCheck();
  }

  /** Enter picks the first match; Escape closes. */
  public OnFilterKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      this.Close();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const first = this.FilteredAgents[0];
      if (first) {
        this.Select(first);
      }
    }
  }

  /** A click outside the picker closes the list. */
  @HostListener('document:click', ['$event'])
  public OnDocumentClick(event: MouseEvent): void {
    if (this.IsOpen && event.target instanceof Node && !this.host.nativeElement.contains(event.target)) {
      this.Close();
    }
  }
}
