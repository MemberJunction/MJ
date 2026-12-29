import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import { SortRaisedHandsFIFO, type LiveKitParticipantView, type LiveKitRaisedHandEntry } from '@memberjunction/livekit-room-core';
import { NgTemplateOutlet } from '@angular/common';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';

/** A side panel listing participants and the chronological FIFO raise-hand queue. */
@Component({
  selector: 'mj-livekit-participants-panel',
  standalone: true,
  imports: [MJButtonDirective, NgTemplateOutlet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="lk-roster">
      @if (ShowHeader) {
        <header class="lk-roster__head">
          <span><i class="fa-solid fa-users"></i> Participants ({{ Participants.length }})</span>
          <button type="button" class="lk-roster__close" aria-label="Close participants panel" title="Close participants panel" (click)="Close.emit()"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
        </header>
      }
      @if (RaisedHands.length > 0) {
        <section class="lk-roster__hands" data-testid="raise-hand-queue">
          <div class="lk-roster__hands-head">
            <span><i class="fa-solid fa-hand" aria-hidden="true"></i> Raised Hands ({{ RaisedHands.length }})</span>
            @if (IsHost) {
              <button
                type="button"
                mjButton
                Variant="flat"
                Size="sm"
                data-testid="lower-all-hands"
                (click)="LowerAllHands.emit()"
              >
                Lower All
              </button>
            }
          </div>
          <ol class="lk-roster__hands-list">
            @for (hand of SortedRaisedHands; track hand.Identity; let idx = $index) {
              <li class="lk-roster__hand-item" data-testid="raised-hand-entry">
                <span class="lk-roster__hand-order">#{{ idx + 1 }}</span>
                <span class="lk-roster__hand-name">{{ hand.DisplayName || hand.Identity }}</span>
                @if (IsHost || hand.Identity === LocalIdentity) {
                  <button
                    type="button"
                    mjButton
                    Variant="flat"
                    Size="sm"
                    data-testid="lower-hand-btn"
                    (click)="LowerHand.emit(hand.Identity)"
                  >
                    Lower
                  </button>
                }
              </li>
            }
          </ol>
        </section>
      }
      @if (GroupAgents) {
        @if (AgentParticipants.length > 0) {
          <div class="lk-roster__group" data-testid="roster-group-agents">AI Agents in room ({{ AgentParticipants.length }})</div>
          <ul class="lk-roster__list lk-roster__list--agents">
            @for (p of AgentParticipants; track p.Identity) {
              <ng-container [ngTemplateOutlet]="rosterRow" [ngTemplateOutletContext]="{ $implicit: p }"></ng-container>
            }
          </ul>
        }
        <div class="lk-roster__group" data-testid="roster-group-people">People ({{ PeopleParticipants.length }})</div>
        <ul class="lk-roster__list">
          @for (p of PeopleParticipants; track p.Identity) {
            <ng-container [ngTemplateOutlet]="rosterRow" [ngTemplateOutletContext]="{ $implicit: p }"></ng-container>
          }
        </ul>
      } @else {
        <ul class="lk-roster__list">
          @for (p of ListedParticipants; track p.Identity) {
            <ng-container [ngTemplateOutlet]="rosterRow" [ngTemplateOutletContext]="{ $implicit: p }"></ng-container>
          }
        </ul>
      }
    </div>

    <ng-template #rosterRow let-p>
      <li class="lk-roster__item" [class.lk-roster__item--speaking]="p.IsSpeaking">
        <span class="lk-roster__avatar" [class.lk-roster__avatar--agent]="p.Role === 'agent'">{{ initials(p) }}</span>
        <span class="lk-roster__name">
          {{ p.DisplayName }}
          @if (p.IsLocal) {
            <em class="lk-roster__tag">you</em>
          }
          @if (p.Role === 'agent') {
            <em class="lk-roster__tag lk-roster__tag--agent">AI</em>
          }
        </span>
        <span class="lk-roster__icons">
          <i class="fa-solid" [class.fa-microphone]="p.HasAudio" [class.fa-microphone-slash]="!p.HasAudio" [class.lk-roster__muted]="!p.HasAudio"></i>
          @if (p.HasVideo) {
            <i class="fa-solid fa-video"></i>
          }
          @if (p.IsScreenSharing) {
            <i class="fa-solid fa-display"></i>
          }
        </span>
        @if (CanRemoveAgent && IsAgent(p)) {
          <button
            type="button"
            class="lk-roster__remove"
            [attr.data-testid]="'participants-remove-agent-' + p.Identity"
            [attr.aria-label]="'Remove ' + p.DisplayName"
            title="Remove {{ p.DisplayName }} from meeting"
            (click)="RemoveAgent.emit(p)"
          >
            <i class="fa-solid fa-user-minus" aria-hidden="true"></i>
            <span>Remove</span>
          </button>
        }
      </li>
    </ng-template>
  `,
  styles: [
    `
      :host {
        display: block;
        height: 100%;
      }
      .lk-roster {
        display: flex;
        flex-direction: column;
        height: 100%;
        background: var(--mj-bg-surface, #fff);
        border-left: 1px solid var(--mj-border-default, #e2e8f0);
      }
      .lk-roster__head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 10px 12px;
        font-weight: 600;
        color: var(--mj-text-primary, #334155);
        border-bottom: 1px solid var(--mj-border-subtle, #eef2f7);
      }
      .lk-roster__close {
        border: none;
        background: transparent;
        cursor: pointer;
        color: var(--mj-text-muted, #64748b);
      }
      .lk-roster__group {
        padding: 10px 16px 2px;
        font-size: 0.68rem;
        font-weight: 700;
        letter-spacing: 0.06em;
        text-transform: uppercase;
        color: var(--mj-text-muted);
      }
      .lk-roster__list--agents .lk-roster__item {
        border: 1px solid color-mix(in srgb, var(--mj-agent-accent-violet) 30%, transparent);
        margin-bottom: 4px;
      }
      .lk-roster__list {
        list-style: none;
        margin: 0;
        padding: 6px;
        overflow-y: auto;
      }
      .lk-roster__item {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 8px 10px;
        border-radius: 8px;
      }
      .lk-roster__item--speaking {
        background: color-mix(in srgb, var(--mj-brand-primary, #0076b6) 10%, transparent);
      }
      .lk-roster__avatar {
        width: 30px;
        height: 30px;
        border-radius: 50%;
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 0.72rem;
        font-weight: 600;
        color: var(--mj-text-inverse, #fff);
        background: var(--mj-text-muted, #64748b);
        flex-shrink: 0;
      }
      .lk-roster__avatar--agent {
        background: var(--mj-brand-primary, #0076b6);
      }
      .lk-roster__name {
        flex: 1;
        display: inline-flex;
        align-items: center;
        gap: 6px;
        font-size: 0.86rem;
        color: var(--mj-text-primary, #334155);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .lk-roster__tag {
        font-size: 0.62rem;
        font-style: normal;
        padding: 1px 5px;
        border-radius: 4px;
        background: var(--mj-bg-surface-card, #f1f5f9);
        color: var(--mj-text-muted, #64748b);
      }
      .lk-roster__tag--agent {
        background: var(--mj-brand-primary, #0076b6);
        color: var(--mj-text-inverse, #fff);
      }
      .lk-roster__icons {
        display: inline-flex;
        gap: 8px;
        color: var(--mj-text-muted, #64748b);
        font-size: 0.8rem;
      }
      .lk-roster__muted {
        color: var(--mj-status-error, #ef4444);
      }
      .lk-roster__remove {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        flex-shrink: 0;
        padding: 3px 8px;
        border: 1px solid var(--mj-border-default);
        border-radius: 6px;
        background: transparent;
        color: var(--mj-text-secondary);
        font-size: 0.72rem;
        cursor: pointer;
      }
      .lk-roster__remove:hover,
      .lk-roster__remove:focus-visible {
        color: var(--mj-status-error);
        border-color: var(--mj-status-error);
        background: color-mix(in srgb, var(--mj-status-error) 10%, transparent);
      }
      .lk-roster__hands {
        padding: 8px 12px;
        border-bottom: 1px solid var(--mj-border-subtle);
        background: var(--mj-bg-surface-card);
      }
      .lk-roster__hands-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        font-size: 0.78rem;
        font-weight: 600;
        color: var(--mj-text-primary);
        margin-bottom: 6px;
      }
      .lk-roster__hands-list {
        list-style: none;
        margin: 0;
        padding: 0;
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .lk-roster__hand-item {
        display: flex;
        align-items: center;
        gap: 8px;
        font-size: 0.8rem;
        color: var(--mj-text-primary);
      }
      .lk-roster__hand-order {
        font-weight: 700;
        color: var(--mj-brand-primary);
      }
      .lk-roster__hand-name {
        flex: 1;
      }
    `,
  ],
})
export class LiveKitParticipantsPanelComponent {
  /** The participants to list (typically local + remote). */
  @Input() public Participants: LiveKitParticipantView[] = [];
  /** Chronological FIFO raise-hand queue (`mj.handRaised`). */
  @Input() public RaisedHands: LiveKitRaisedHandEntry[] = [];
  /** Chronological FIFO view of raised hands. */
  public get SortedRaisedHands(): LiveKitRaisedHandEntry[] {
    return SortRaisedHandsFIFO(this.RaisedHands);
  }
  /** Identity of the local participant (permitted to lower their own hand). */
  @Input() public LocalIdentity: string | null = null;
  /** Whether the local participant holds host moderation privileges. */
  @Input() public IsHost = false;
  /** Emits when lowering one hand (own or host-moderated). */
  @Output() public LowerHand = new EventEmitter<string>();
  /** Emits when host clears all raised hands. */
  @Output() public LowerAllHands = new EventEmitter<void>();
  /** Whether the local user may remove AI agent participants (shows a "Remove" control on each agent row). */
  @Input() public CanRemoveAgent = false;
  /** Emits the agent participant the user asked to remove from the meeting. */
  @Output() public RemoveAgent = new EventEmitter<LiveKitParticipantView>();
  /** Emits when the user closes the panel. */
  @Output() public Close = new EventEmitter<void>();
  /** Render the panel's own header (title + close). Off inside the room's tabbed drawer, which has its own head. */
  @Input() public ShowHeader = true;
  /** List AI agents in their own "AI Agents in room" group above the people (the room's People & AI drawer tab). */
  @Input() public GroupAgents = false;

  /** The participants who are AI agents, for the grouped roster. */
  public get AgentParticipants(): LiveKitParticipantView[] {
    return this.Participants.filter((p) => this.IsAgent(p) && !this.IsProjectedAgent(p));
  }

  /**
   * Agents the host already lists in its own AI roster above this panel (by LiveKit identity or display name, any
   * case). They are left out here so every AI participant appears exactly ONCE in People & AI, with its actions.
   */
  @Input() public ProjectedAgentKeys: readonly string[] = [];

  /** Whether an agent participant is already shown in the host's projected AI roster. */
  public IsProjectedAgent(p: LiveKitParticipantView): boolean {
    if (!this.IsAgent(p) || this.ProjectedAgentKeys.length === 0) {
      return false;
    }
    const keys = new Set(this.ProjectedAgentKeys.map((k) => k.trim().toLowerCase()).filter(Boolean));
    return keys.has(p.Identity.trim().toLowerCase()) || keys.has((p.DisplayName ?? '').trim().toLowerCase());
  }

  /** The participants to list when not grouping: everyone except agents the host's roster already shows. */
  public get ListedParticipants(): LiveKitParticipantView[] {
    return this.Participants.filter((p) => !this.IsProjectedAgent(p));
  }

  /** The human participants, for the grouped roster. */
  public get PeopleParticipants(): LiveKitParticipantView[] {
    return this.Participants.filter((p) => !this.IsAgent(p));
  }

  /** Whether a participant is an AI agent bot (its role, or the `agent-` identity prefix agent bots join with). */
  public IsAgent(p: LiveKitParticipantView): boolean {
    return p.Role === 'agent' || p.Identity.trim().toLowerCase().startsWith('agent-');
  }

  /** Computes a participant's initials for the roster avatar. */
  public Initials(p: LiveKitParticipantView): string {
    const parts = (p.DisplayName ?? '').trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) {
      return '?';
    }
    return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
  }

  /** @deprecated Use {@link Initials}. */
  public initials(p: LiveKitParticipantView): string {
    return this.Initials(p);
  }
}
