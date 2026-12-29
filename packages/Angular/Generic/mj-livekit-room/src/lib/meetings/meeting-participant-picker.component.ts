import { ChangeDetectionStrategy, ChangeDetectorRef, Component, EventEmitter, Input, OnInit, Output, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RunView, Metadata, LogError, type IMetadataProvider } from '@memberjunction/core';
import { EscapeSQLString, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { MJComboboxComponent } from '@memberjunction/ng-ui-components';
import type { MeetingParticipantInput } from '@memberjunction/graphql-dataprovider';

interface SelectableOption {
  ID: string;
  Name: string;
  Secondary?: string;
}

/**
 * A `LIKE '%text%'` pattern that matches `text` literally, for a clause written with `ESCAPE '\'`. `%`, `_` and `[`
 * are wildcards (`[` on SQL Server), so a search for `%` would otherwise match every user. Valid on SQL Server and
 * PostgreSQL alike, then quoted with `EscapeSQLString`.
 */
export function BuildMeetLikeContainsPattern(text: string): string {
  return `%${EscapeSQLString(text.replace(/[\\%_[]/g, (c) => `\\${c}`))}%`;
}

@Component({
  selector: 'mj-meeting-participant-picker',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommonModule, FormsModule, MJComboboxComponent],
  template: `
    <div class="mj-mtg-picker">
      <div class="mj-mtg-picker__tabs">
        <button
          type="button"
          class="mj-mtg-picker__tab"
          [class.mj-mtg-picker__tab--active]="ActiveTab === 'user'"
          (click)="SetActiveTab('user')">
          <i class="fa-solid fa-user"></i> User
        </button>
        <button
          type="button"
          class="mj-mtg-picker__tab"
          [class.mj-mtg-picker__tab--active]="ActiveTab === 'agent'"
          (click)="SetActiveTab('agent')">
          <i class="fa-solid fa-robot"></i> AI Agent
        </button>
        <button
          type="button"
          class="mj-mtg-picker__tab"
          [class.mj-mtg-picker__tab--active]="ActiveTab === 'guest'"
          (click)="SetActiveTab('guest')">
          <i class="fa-solid fa-envelope"></i> External Guest
        </button>
      </div>

      <div class="mj-mtg-picker__body">
        @switch (ActiveTab) {
          @case ('user') {
            <div class="mj-mtg-picker__field">
              <label class="mj-mtg-picker__label">Search Users</label>
              <input
                type="text"
                class="mj-input"
                placeholder="Type name or email…"
                [(ngModel)]="SearchUserQuery"
                (ngModelChange)="OnUserSearch($event)"
              />
              @if (UserOptions.length > 0) {
                <div class="mj-mtg-picker__dropdown">
                  @for (u of UserOptions; track u.ID) {
                    <div class="mj-mtg-picker__option" (click)="SelectUser(u)">
                      <span class="mj-mtg-picker__option-title">{{ u.Name }}</span>
                      @if (u.Secondary) {
                        <span class="mj-mtg-picker__option-sub">{{ u.Secondary }}</span>
                      }
                    </div>
                  }
                </div>
              }
            </div>
            <div class="mj-mtg-picker__row">
              <label class="mj-mtg-picker__label">Role</label>
              <select class="mj-input mj-mtg-picker__select" [(ngModel)]="SelectedRole">
                <option value="Attendee">Attendee</option>
                <option value="CoHost">Co-Host</option>
              </select>
              <button
                type="button"
                class="mj-btn mj-btn--primary"
                [disabled]="!SelectedUser"
                (click)="AddUserParticipant()">
                Add User
              </button>
            </div>
            @if (SelectedUser) {
              <div class="mj-mtg-picker__selected-note">
                Selected: <strong>{{ SelectedUser.Name }}</strong>
              </div>
            }
          }
          @case ('agent') {
            <div class="mj-mtg-picker__field">
              <label class="mj-mtg-picker__label">Select AI Agent</label>
              <mj-combobox
                AriaLabel="AI agent"
                [Data]="AgentOptions"
                TextField="Name"
                ValueField="ID"
                [ValuePrimitive]="true"
                [Filterable]="true"
                Placeholder="Type to search agents..."
                [(ngModel)]="SelectedAgentID">
              </mj-combobox>
              @if (AgentLoadError) {
                <div class="mj-mtg-picker__selected-note">{{ AgentLoadError }}</div>
              }
            </div>
            <div class="mj-mtg-picker__row">
              <button
                type="button"
                class="mj-btn mj-btn--primary"
                [disabled]="!SelectedAgentID"
                (click)="AddAgentParticipant()">
                Add Agent
              </button>
            </div>
          }
          @case ('guest') {
            <div class="mj-mtg-picker__grid">
              <div class="mj-mtg-picker__field">
                <label class="mj-mtg-picker__label">Guest Name</label>
                <input type="text" class="mj-input" placeholder="Alex Guest" [(ngModel)]="GuestName" />
              </div>
              <div class="mj-mtg-picker__field">
                <label class="mj-mtg-picker__label">Email Address</label>
                <input type="email" class="mj-input" placeholder="guest@example.com" [(ngModel)]="GuestEmail" />
              </div>
              <div class="mj-mtg-picker__field">
                <label class="mj-mtg-picker__label">Phone Number (optional)</label>
                <input type="tel" class="mj-input" placeholder="+14155550199" [(ngModel)]="GuestPhone" />
              </div>
              <div class="mj-mtg-picker__field">
                <label class="mj-mtg-picker__label">Role</label>
                <select class="mj-input mj-mtg-picker__select" [(ngModel)]="GuestRole">
                  <option value="Attendee">Attendee</option>
                  <option value="CoHost">Co-Host</option>
                </select>
              </div>
            </div>
            <div class="mj-mtg-picker__row">
              <button
                type="button"
                class="mj-btn mj-btn--primary"
                [disabled]="!GuestName && !GuestEmail"
                (click)="AddGuestParticipant()">
                Add Guest
              </button>
            </div>
          }
        }
      </div>

      <!-- Current Participants Table -->
      @if (Participants.length > 0) {
        <div class="mj-mtg-picker__list">
          <h4 class="mj-mtg-picker__heading">Invited Participants ({{ Participants.length }})</h4>
          <div class="mj-mtg-picker__items">
            @for (p of Participants; track $index) {
              <div class="mj-mtg-picker__item">
                <div class="mj-mtg-picker__item-icon">
                  @if (p.AgentID) {
                    <i class="fa-solid fa-robot"></i>
                  } @else if (p.UserID) {
                    <i class="fa-solid fa-user"></i>
                  } @else {
                    <i class="fa-solid fa-envelope"></i>
                  }
                </div>
                <div class="mj-mtg-picker__item-details">
                  <div class="mj-mtg-picker__item-name">
                    {{ GetParticipantDisplayName(p) }}
                  </div>
                  <div class="mj-mtg-picker__item-meta">
                    <span class="mj-mtg-badge">{{ p.Role }}</span>
                    @if (p.ExternalEmail) {
                      <span class="mj-mtg-picker__item-sub">{{ p.ExternalEmail }}</span>
                    }
                  </div>
                </div>
                <button
                  type="button"
                  class="mj-mtg-picker__remove"
                  title="Remove"
                  (click)="RemoveParticipant($index)">
                  <i class="fa-solid fa-trash-can"></i>
                </button>
              </div>
            }
          </div>
        </div>
      }
    </div>
  `,
  styles: [
    `
      :host {
        display: block;
      }
      .mj-mtg-picker {
        border: 1px solid var(--mj-border-default, #e2e8f0);
        border-radius: 8px;
        padding: var(--mj-space-4, 16px);
        background: var(--mj-bg-surface, #ffffff);
      }
      .mj-mtg-picker__tabs {
        display: flex;
        gap: var(--mj-space-2, 8px);
        margin-bottom: var(--mj-space-3, 12px);
        border-bottom: 1px solid var(--mj-border-default, #e2e8f0);
        padding-bottom: var(--mj-space-2, 8px);
      }
      .mj-mtg-picker__tab {
        border: none;
        background: none;
        padding: 6px 12px;
        font-size: 0.875rem;
        cursor: pointer;
        color: var(--mj-text-secondary, #64748b);
        border-radius: 6px;
        display: inline-flex;
        align-items: center;
        gap: 6px;
      }
      .mj-mtg-picker__tab--active {
        color: var(--mj-brand-primary, #0076b6);
        background: var(--mj-bg-surface-card, #f1f5f9);
        font-weight: 600;
      }
      .mj-mtg-picker__field {
        margin-bottom: var(--mj-space-3, 12px);
        position: relative;
      }
      .mj-mtg-picker__label {
        display: block;
        font-size: 0.8125rem;
        font-weight: 500;
        margin-bottom: 4px;
        color: var(--mj-text-primary, #1e293b);
      }
      .mj-input {
        width: 100%;
        padding: 8px 12px;
        border: 1px solid var(--mj-border-default, #cbd5e1);
        border-radius: 6px;
        font-size: 0.875rem;
        background: var(--mj-bg-surface, #ffffff);
        color: var(--mj-text-primary, #0f172a);
        box-sizing: border-box;
      }
      .mj-mtg-picker__dropdown {
        position: absolute;
        top: 100%;
        left: 0;
        right: 0;
        max-height: 180px;
        overflow-y: auto;
        background: var(--mj-bg-surface-elevated, #ffffff);
        border: 1px solid var(--mj-border-default, #cbd5e1);
        border-radius: 6px;
        box-shadow: var(--mj-shadow-md, 0 4px 12px rgba(0, 0, 0, 0.1));
        z-index: 50;
      }
      .mj-mtg-picker__option {
        padding: 8px 12px;
        cursor: pointer;
        display: flex;
        flex-direction: column;
        gap: 2px;
      }
      .mj-mtg-picker__option:hover {
        background: var(--mj-bg-surface-card, #f8fafc);
      }
      .mj-mtg-picker__option-title {
        font-size: 0.875rem;
        font-weight: 500;
      }
      .mj-mtg-picker__option-sub {
        font-size: 0.75rem;
        color: var(--mj-text-secondary, #64748b);
      }
      .mj-mtg-picker__row {
        display: flex;
        align-items: center;
        gap: var(--mj-space-2, 8px);
        margin-bottom: var(--mj-space-3, 12px);
      }
      .mj-mtg-picker__select {
        width: auto;
        flex: 1;
      }
      .mj-mtg-picker__grid {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: var(--mj-space-3, 12px);
      }
      .mj-btn {
        padding: 8px 16px;
        border-radius: 6px;
        font-size: 0.875rem;
        cursor: pointer;
        border: none;
      }
      .mj-btn--primary {
        background: var(--mj-brand-primary, #0076b6);
        color: var(--mj-text-inverse, #ffffff);
      }
      .mj-btn:disabled {
        opacity: 0.5;
        cursor: not-allowed;
      }
      .mj-mtg-picker__selected-note {
        font-size: 0.8125rem;
        color: var(--mj-status-success, #16a34a);
        margin-bottom: var(--mj-space-2, 8px);
      }
      .mj-mtg-picker__list {
        margin-top: var(--mj-space-4, 16px);
        border-top: 1px solid var(--mj-border-default, #e2e8f0);
        padding-top: var(--mj-space-3, 12px);
      }
      .mj-mtg-picker__heading {
        margin: 0 0 var(--mj-space-2, 8px) 0;
        font-size: 0.875rem;
        font-weight: 600;
        color: var(--mj-text-primary, #1e293b);
      }
      .mj-mtg-picker__items {
        display: flex;
        flex-direction: column;
        gap: var(--mj-space-2, 8px);
      }
      .mj-mtg-picker__item {
        display: flex;
        align-items: center;
        gap: var(--mj-space-2, 8px);
        padding: 8px 12px;
        background: var(--mj-bg-surface-card, #f8fafc);
        border-radius: 6px;
        border: 1px solid var(--mj-border-default, #e2e8f0);
      }
      .mj-mtg-picker__item-icon {
        color: var(--mj-brand-primary, #0076b6);
        font-size: 1rem;
      }
      .mj-mtg-picker__item-details {
        flex: 1;
      }
      .mj-mtg-picker__item-name {
        font-size: 0.875rem;
        font-weight: 500;
      }
      .mj-mtg-picker__item-meta {
        display: flex;
        align-items: center;
        gap: 6px;
        font-size: 0.75rem;
      }
      .mj-mtg-badge {
        display: inline-block;
        padding: 2px 6px;
        border-radius: 4px;
        background: var(--mj-bg-surface, #ffffff);
        border: 1px solid var(--mj-border-default, #cbd5e1);
        font-size: 0.75rem;
        font-weight: 600;
      }
      .mj-mtg-picker__remove {
        border: none;
        background: none;
        color: var(--mj-status-error, #ef4444);
        cursor: pointer;
        padding: 4px;
        font-size: 0.875rem;
      }
    `,
  ],
})
export class MJMeetingParticipantPickerComponent implements OnInit {
  private readonly cdr = inject(ChangeDetectorRef, { optional: true });
  /** Display names of users known to this picker (seeded by the host, learned on selection), keyed by user ID. */
  private readonly userNames = new UUIDMap<string>();

  @Input() Provider?: IMetadataProvider;
  public get ProviderToUse(): IMetadataProvider {
    return this.Provider ?? Metadata.Provider;
  }

  @Input() set InitialParticipants(val: MeetingParticipantInput[] | undefined) {
    if (val) {
      this.Participants = [...val];
      this.cdr?.markForCheck();
    }
  }

  /** Display names for users already on the roster (e.g. an edited meeting's participants), so rows read as names, not IDs. */
  @Input() set KnownUserNames(val: ReadonlyArray<{ UserID: string; Name: string }> | null | undefined) {
    for (const entry of val ?? []) {
      if (entry.UserID && entry.Name) {
        this.userNames.Set(entry.UserID, entry.Name);
      }
    }
    this.cdr?.markForCheck();
  }

  @Output() ParticipantsChange = new EventEmitter<MeetingParticipantInput[]>();
  /** Emits a user's ID and display name when they are added, so hosts can label the roster by name. */
  @Output() UserAdded = new EventEmitter<{ UserID: string; Name: string }>();

  public ActiveTab: 'user' | 'agent' | 'guest' = 'user';
  public Participants: MeetingParticipantInput[] = [];

  // User tab
  public SearchUserQuery: string = '';
  public UserOptions: SelectableOption[] = [];
  public SelectedUser: SelectableOption | null = null;
  public SelectedRole: 'Attendee' | 'CoHost' = 'Attendee';

  // Agent tab
  public AgentOptions: SelectableOption[] = [];
  public SelectedAgentID: string | null = null;
  /** Why the agent list could not be loaded, shown under the picker. */
  public AgentLoadError: string | null = null;

  // Guest tab
  public GuestName: string = '';
  public GuestEmail: string = '';
  public GuestPhone: string = '';
  public GuestRole: 'Attendee' | 'CoHost' = 'Attendee';

  ngOnInit(): void {
    void this.LoadAgents();
  }

  public SetActiveTab(tab: 'user' | 'agent' | 'guest'): void {
    this.ActiveTab = tab;
    this.cdr?.markForCheck();
  }

  public async OnUserSearch(query: string): Promise<void> {
    const q = query.trim();
    if (q.length < 2) {
      this.UserOptions = [];
      this.cdr?.markForCheck();
      return;
    }

    try {
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const pattern = BuildMeetLikeContainsPattern(q);
      const res = await rv.RunView<{ ID: string; Name: string; Email: string }>({
        EntityName: 'MJ: Users',
        ExtraFilter: `Name LIKE '${pattern}' ESCAPE '\\' OR Email LIKE '${pattern}' ESCAPE '\\'`,
        MaxRows: 10,
        ResultType: 'simple',
      });
      if (res.Success && res.Results) {
        this.UserOptions = res.Results.map((u) => ({
          ID: u.ID,
          Name: u.Name,
          Secondary: u.Email,
        }));
      } else {
        LogError(`MJMeetingParticipantPickerComponent: user search for '${q}' failed: ${res.ErrorMessage ?? 'unknown error'}`);
        this.UserOptions = [];
      }
    } catch (error) {
      LogError(`MJMeetingParticipantPickerComponent: user search for '${q}' failed: ${error instanceof Error ? error.message : String(error)}`);
      this.UserOptions = [];
    }
    this.cdr?.markForCheck();
  }

  public SelectUser(u: SelectableOption): void {
    this.SelectedUser = u;
    this.UserOptions = [];
    this.SearchUserQuery = u.Name;
    this.cdr?.markForCheck();
  }

  public AddUserParticipant(): void {
    if (!this.SelectedUser) return;
    this.userNames.Set(this.SelectedUser.ID, this.SelectedUser.Name);
    this.UserAdded.emit({ UserID: this.SelectedUser.ID, Name: this.SelectedUser.Name });
    this.Participants.push({
      UserID: this.SelectedUser.ID,
      Role: this.SelectedRole,
    });
    this.SelectedUser = null;
    this.SearchUserQuery = '';
    this.emitChange();
  }

  /**
   * Loads every active agent the user can invite, sorted by name, from the provider's AI engine cache (already loaded in
   * most sessions, so usually no query). The combobox filters the list as the user types.
   */
  public async LoadAgents(): Promise<void> {
    this.AgentLoadError = null;
    try {
      const engine = AIEngineBase.GetProviderInstance(this.ProviderToUse, AIEngineBase) as AIEngineBase;
      await engine.EnsureLoaded(undefined, this.ProviderToUse);
      this.AgentOptions = engine.Agents.filter((a) => a.Status === 'Active')
        .map((a) => ({ ID: a.ID, Name: a.Name ?? a.ID }))
        .sort((a, b) => a.Name.localeCompare(b.Name));
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      LogError(`MJMeetingParticipantPickerComponent: could not load agents: ${reason}`);
      this.AgentOptions = [];
      this.AgentLoadError = `Could not load agents: ${reason}`;
    }
    this.cdr?.markForCheck();
  }

  /**
   * Adds the selected agent to the roster (once: an agent already seated is not added twice). Every other participant,
   * including agents already on the roster, is kept exactly as is.
   */
  public AddAgentParticipant(): void {
    const agentId = this.SelectedAgentID;
    if (!agentId) return;
    if (!this.Participants.some((p) => p.AgentID && UUIDsEqual(p.AgentID, agentId))) {
      this.Participants = [...this.Participants, { AgentID: agentId, Role: 'Agent' }];
    }
    this.SelectedAgentID = null;
    this.emitChange();
  }

  public AddGuestParticipant(): void {
    if (!this.GuestName && !this.GuestEmail) return;
    this.Participants.push({
      ExternalName: this.GuestName.trim() || undefined,
      ExternalEmail: this.GuestEmail.trim() || undefined,
      ExternalPhone: this.GuestPhone.trim() || undefined,
      Role: this.GuestRole,
    });
    this.GuestName = '';
    this.GuestEmail = '';
    this.GuestPhone = '';
    this.emitChange();
  }

  public RemoveParticipant(index: number): void {
    this.Participants = this.Participants.filter((_, i) => i !== index);
    this.emitChange();
  }

  public GetParticipantDisplayName(p: MeetingParticipantInput): string {
    if (p.AgentID) {
      const matched = this.AgentOptions.find((a) => UUIDsEqual(a.ID, p.AgentID));
      return matched ? `Agent: ${matched.Name}` : `Agent (${p.AgentID})`;
    }
    if (p.UserID) {
      return this.userNames.Get(p.UserID) ?? `User (${p.UserID})`;
    }
    return p.ExternalName || p.ExternalEmail || p.ExternalPhone || 'External Guest';
  }

  private emitChange(): void {
    this.ParticipantsChange.emit([...this.Participants]);
    this.cdr?.markForCheck();
  }
}
