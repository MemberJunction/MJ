import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { MJAIAgentEntityExtended } from '@memberjunction/ai-core-plus';
import { IndexByUUID, UUIDsEqual } from '@memberjunction/global';

/**
 * Compact multi-agent selector for Notetaker Studio's Live Call Agent.
 *
 * Allows selecting 1 lead agent or multiple agents (1 lead + specialist colleagues) from
 * the user's active runnable agents, promoting any selected agent to Lead, and toggling
 * whether Live Call Agent auto-joins when recording starts.
 *
 * Pure L1/L2 presentational widget: zero Router/Explorer dependencies, 100% `--mj-*` tokens.
 */
@Component({
    standalone: true,
    selector: 'mj-notetaker-live-agent-picker',
    imports: [FormsModule],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
        <div class="live-agent-picker">
            <div class="live-agent-picker__header">
                <div class="live-agent-picker__title-row">
                    <i class="fa-solid fa-sparkles live-agent-picker__icon" aria-hidden="true"></i>
                    <div>
                        <div class="live-agent-picker__title">Live Call Agent (Silent Cards)</div>
                        <div class="live-agent-picker__subtitle">
                            Listens silently in read-only mode and surfaces real-time cards alongside your scratchpad.
                        </div>
                    </div>
                </div>
                <label class="live-agent-picker__toggle">
                    <input
                        type="checkbox"
                        [checked]="AutoJoin"
                        [disabled]="Disabled"
                        (change)="OnAutoJoinToggle($event)" />
                    <span>Auto-join on record</span>
                </label>
            </div>

            @if (SelectedAgents.length > 0) {
                <div class="live-agent-picker__selected-row" aria-label="Selected call agents">
                    @for (agent of SelectedAgents; track agent.ID; let idx = $index) {
                        <span
                            class="live-agent-picker__chip"
                            [class.live-agent-picker__chip--lead]="idx === 0">
                            <i [class]="IconClassFor(agent)" aria-hidden="true"></i>
                            <span class="live-agent-picker__chip-name">{{ agent.Name }}</span>
                            @if (idx === 0) {
                                <span class="live-agent-picker__role-badge">Lead</span>
                            } @else {
                                <button
                                    type="button"
                                    class="live-agent-picker__chip-action"
                                    title="Make lead agent"
                                    [disabled]="Disabled"
                                    (click)="PromoteToLead(agent.ID)">
                                    Set Lead
                                </button>
                            }
                            @if (SelectedAgents.length > 1) {
                                <button
                                    type="button"
                                    class="live-agent-picker__chip-remove"
                                    [attr.aria-label]="'Remove ' + agent.Name"
                                    [disabled]="Disabled"
                                    (click)="ToggleAgent(agent.ID)">
                                    <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                                </button>
                            }
                        </span>
                    }
                </div>
            }

            <div class="live-agent-picker__search">
                <i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i>
                <input
                    type="text"
                    class="live-agent-picker__search-input"
                    placeholder="Filter agents to join this call…"
                    [disabled]="Disabled"
                    [(ngModel)]="SearchText" />
            </div>

            <div class="live-agent-picker__list" role="listbox" aria-multiselectable="true">
                @if (FilteredAgents.length === 0) {
                    <div class="live-agent-picker__empty">No matching runnable agents available.</div>
                } @else {
                    @for (agent of FilteredAgents; track agent.ID) {
                        <button
                            type="button"
                            role="option"
                            class="live-agent-picker__option"
                            [class.live-agent-picker__option--selected]="IsSelected(agent.ID)"
                            [attr.aria-selected]="IsSelected(agent.ID)"
                            [disabled]="Disabled"
                            [title]="agent.Description || agent.Name"
                            (click)="ToggleAgent(agent.ID)">
                            <span class="live-agent-picker__check" aria-hidden="true">
                                @if (IsSelected(agent.ID)) {
                                    <i class="fa-solid fa-square-check"></i>
                                } @else {
                                    <i class="fa-regular fa-square"></i>
                                }
                            </span>
                            <i [class]="IconClassFor(agent)" aria-hidden="true"></i>
                            <span class="live-agent-picker__option-copy">
                                <span class="live-agent-picker__option-name">{{ agent.Name }}</span>
                                @if (agent.Description) {
                                    <span class="live-agent-picker__option-desc">{{ agent.Description }}</span>
                                }
                            </span>
                            @if (IsLead(agent.ID)) {
                                <span class="live-agent-picker__badge live-agent-picker__badge--lead">Lead</span>
                            } @else if (IsSelected(agent.ID)) {
                                <span class="live-agent-picker__badge">Colleague</span>
                            } @else if (IsDefault(agent.ID)) {
                                <span class="live-agent-picker__badge">Default</span>
                            }
                        </button>
                    }
                }
            </div>
        </div>
    `,
    styles: [`
        .live-agent-picker {
            padding: 14px 16px;
            border-radius: 10px;
            border: 1px solid var(--mj-border-default);
            background: var(--mj-bg-surface-card);
            display: flex;
            flex-direction: column;
            gap: 10px;
        }
        .live-agent-picker__header {
            display: flex;
            align-items: flex-start;
            justify-content: space-between;
            flex-wrap: wrap;
            gap: 10px;
        }
        .live-agent-picker__title-row {
            display: flex;
            align-items: flex-start;
            gap: 10px;
        }
        .live-agent-picker__icon {
            margin-top: 2px;
            color: var(--mj-brand-primary);
            font-size: 15px;
        }
        .live-agent-picker__title {
            font-size: 13px;
            font-weight: 600;
            color: var(--mj-text-primary);
        }
        .live-agent-picker__subtitle {
            margin-top: 2px;
            font-size: 12px;
            color: var(--mj-text-secondary);
        }
        .live-agent-picker__toggle {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            font-size: 12px;
            font-weight: 500;
            color: var(--mj-text-primary);
            cursor: pointer;
            white-space: nowrap;
        }
        .live-agent-picker__selected-row {
            display: flex;
            align-items: center;
            flex-wrap: wrap;
            gap: 6px;
        }
        .live-agent-picker__chip {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            padding: 4px 8px;
            border-radius: 999px;
            font-size: 12px;
            background: var(--mj-bg-surface);
            border: 1px solid var(--mj-border-default);
            color: var(--mj-text-primary);
        }
        .live-agent-picker__chip--lead {
            border-color: var(--mj-brand-primary);
            background: color-mix(in srgb, var(--mj-brand-primary) 10%, var(--mj-bg-surface));
        }
        .live-agent-picker__chip-name {
            font-weight: 500;
        }
        .live-agent-picker__role-badge {
            padding: 1px 6px;
            border-radius: 999px;
            font-size: 10px;
            font-weight: 600;
            text-transform: uppercase;
            background: var(--mj-brand-primary);
            color: var(--mj-brand-on-primary);
        }
        .live-agent-picker__chip-action,
        .live-agent-picker__chip-remove {
            border: none;
            background: transparent;
            color: var(--mj-text-muted);
            cursor: pointer;
            padding: 0 2px;
            font-size: 11px;
        }
        .live-agent-picker__chip-action:hover,
        .live-agent-picker__chip-remove:hover {
            color: var(--mj-text-primary);
        }
        .live-agent-picker__search {
            display: flex;
            align-items: center;
            gap: 8px;
            padding: 0 10px;
            border-radius: 6px;
            border: 1px solid var(--mj-border-default);
            background: var(--mj-bg-surface);
        }
        .live-agent-picker__search i {
            font-size: 12px;
            color: var(--mj-text-muted);
        }
        .live-agent-picker__search-input {
            flex: 1;
            min-width: 0;
            padding: 6px 0;
            border: none;
            outline: none;
            background: transparent;
            color: var(--mj-text-primary);
            font-size: 12px;
        }
        .live-agent-picker__list {
            max-height: 168px;
            overflow-y: auto;
            display: flex;
            flex-direction: column;
            gap: 4px;
            padding: 4px;
            border-radius: 8px;
            border: 1px solid var(--mj-border-subtle);
            background: var(--mj-bg-surface);
        }
        .live-agent-picker__empty {
            padding: 12px;
            text-align: center;
            font-size: 12px;
            color: var(--mj-text-muted);
        }
        .live-agent-picker__option {
            display: flex;
            align-items: center;
            gap: 8px;
            width: 100%;
            padding: 6px 8px;
            border: none;
            border-radius: 6px;
            background: transparent;
            color: var(--mj-text-primary);
            text-align: left;
            cursor: pointer;
            font-size: 12px;
        }
        .live-agent-picker__option:hover:not(:disabled) {
            background: var(--mj-bg-surface-hover);
        }
        .live-agent-picker__option--selected {
            background: color-mix(in srgb, var(--mj-brand-primary) 8%, var(--mj-bg-surface));
        }
        .live-agent-picker__check {
            color: var(--mj-brand-primary);
            font-size: 13px;
            flex-shrink: 0;
        }
        .live-agent-picker__option-copy {
            flex: 1;
            min-width: 0;
            display: flex;
            flex-direction: column;
        }
        .live-agent-picker__option-name {
            font-weight: 500;
            color: var(--mj-text-primary);
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
        }
        .live-agent-picker__option-desc {
            font-size: 11px;
            color: var(--mj-text-muted);
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
        }
        .live-agent-picker__badge {
            flex-shrink: 0;
            padding: 1px 6px;
            border-radius: 999px;
            font-size: 10px;
            font-weight: 600;
            background: var(--mj-bg-surface-sunken);
            color: var(--mj-text-secondary);
        }
        .live-agent-picker__badge--lead {
            background: color-mix(in srgb, var(--mj-brand-primary) 14%, var(--mj-bg-surface));
            color: var(--mj-brand-primary);
        }
    `],
})
export class NotetakerLiveAgentPickerComponent {
    @Input() public Agents: ReadonlyArray<MJAIAgentEntityExtended> = [];
    @Input() public SelectedAgentIds: ReadonlyArray<string> = [];
    @Input() public DefaultAgentId: string | null = null;
    @Input() public AutoJoin = false;
    @Input() public Disabled = false;

    @Output() public SelectedAgentIdsChange = new EventEmitter<string[]>();
    @Output() public AutoJoinChange = new EventEmitter<boolean>();

    public SearchText = '';

    public get SelectedAgents(): MJAIAgentEntityExtended[] {
        const byId = IndexByUUID(this.Agents);
        const out: MJAIAgentEntityExtended[] = [];
        for (const id of this.SelectedAgentIds) {
            const match = byId.Get(id);
            if (match) {
                out.push(match);
            }
        }
        return out;
    }

    public get FilteredAgents(): MJAIAgentEntityExtended[] {
        const needle = this.SearchText.trim().toLowerCase();
        const list = this.Agents.filter((a) => {
            if (!needle) {
                return true;
            }
            const name = (a.Name ?? '').toLowerCase();
            const desc = (a.Description ?? '').toLowerCase();
            return name.includes(needle) || desc.includes(needle);
        });
        return [...list].sort((a, b) => {
            const aLead = this.IsLead(a.ID) ? 0 : this.IsSelected(a.ID) ? 1 : this.IsDefault(a.ID) ? 2 : 3;
            const bLead = this.IsLead(b.ID) ? 0 : this.IsSelected(b.ID) ? 1 : this.IsDefault(b.ID) ? 2 : 3;
            if (aLead !== bLead) {
                return aLead - bLead;
            }
            return (a.Name ?? '').localeCompare(b.Name ?? '');
        });
    }

    public IsSelected(agentId: string): boolean {
        return this.SelectedAgentIds.some((id) => UUIDsEqual(id, agentId));
    }

    public IsLead(agentId: string): boolean {
        return this.SelectedAgentIds.length > 0 && UUIDsEqual(this.SelectedAgentIds[0], agentId);
    }

    public IsDefault(agentId: string): boolean {
        return Boolean(this.DefaultAgentId && UUIDsEqual(this.DefaultAgentId, agentId));
    }

    public IconClassFor(agent: MJAIAgentEntityExtended): string {
        return agent.IconClass?.trim() || 'fa-solid fa-robot';
    }

    public ToggleAgent(agentId: string): void {
        if (this.Disabled) {
            return;
        }
        const exists = this.IsSelected(agentId);
        if (exists) {
            // Keep at least one lead agent selected while the picker has choices.
            if (this.SelectedAgentIds.length <= 1) {
                return;
            }
            const next = this.SelectedAgentIds.filter((id) => !UUIDsEqual(id, agentId));
            this.SelectedAgentIdsChange.emit(next);
            return;
        }
        this.SelectedAgentIdsChange.emit([...this.SelectedAgentIds, agentId]);
    }

    public PromoteToLead(agentId: string): void {
        if (this.Disabled || !this.IsSelected(agentId)) {
            return;
        }
        const rest = this.SelectedAgentIds.filter((id) => !UUIDsEqual(id, agentId));
        this.SelectedAgentIdsChange.emit([agentId, ...rest]);
    }

    public OnAutoJoinToggle(event: Event): void {
        const input = event.target as HTMLInputElement | null;
        this.AutoJoinChange.emit(Boolean(input?.checked));
    }
}
