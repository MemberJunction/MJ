import { AsyncPipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  HostListener,
  OnDestroy,
  OnInit,
  ViewChild,
  inject,
} from '@angular/core';
import { Subscription } from 'rxjs';
import { UUIDsEqual } from '@memberjunction/global';
import type { CompanionRecentItem } from '../../src/main/desktop-companion-windows';
import { DesktopCompanionBridgeService } from './desktop-companion-bridge.service';

interface QuickJumpPreset {
  readonly Id: string;
  readonly Label: string;
  readonly Description: string;
  readonly Icon: string;
  readonly Route: 'chat' | 'dashboards' | 'explorer';
  readonly AppSlug?: string;
  readonly WebPath?: string;
  readonly EntityName?: string;
}

const DEFAULT_QUICK_JUMPS: readonly QuickJumpPreset[] = [
  {
    Id: 'jump-chat',
    Label: 'New Agent Conversation',
    Description: 'Open a fresh conversation thread in the main workspace',
    Icon: 'fa-solid fa-comments',
    Route: 'chat',
  },
  {
    Id: 'jump-inbox',
    Label: 'Open Inbox',
    Description: 'Review unified inbox threads, mentions, and desktop handoffs',
    Icon: 'fa-solid fa-inbox',
    Route: 'explorer',
    AppSlug: 'inbox',
    WebPath: '/app/inbox',
  },
  {
    Id: 'jump-approvals',
    Label: 'Review Approvals',
    Description: 'Inspect pending approval requests awaiting your decision',
    Icon: 'fa-solid fa-check-double',
    Route: 'explorer',
    EntityName: 'MJ: Approvals',
  },
  {
    Id: 'jump-notetaker',
    Label: 'Open Notetaker',
    Description: 'Review private meeting notes and capture sessions',
    Icon: 'fa-solid fa-note-sticky',
    Route: 'explorer',
    EntityName: 'MJ: Notetaker Sessions',
  },
  {
    Id: 'jump-dashboards',
    Label: 'Open Dashboards',
    Description: 'Jump to live KPI dashboards and multi-window views',
    Icon: 'fa-solid fa-gauge-high',
    Route: 'dashboards',
  },
  {
    Id: 'jump-explorer',
    Label: 'Browse Data Explorer',
    Description: 'Search and inspect workspace entity records',
    Icon: 'fa-solid fa-table-cells-large',
    Route: 'explorer',
  },
];

/**
 * Spotlight-style Quick Summon overlay (`app://mj-shell/quick-summon.html`, `Option+Space` / `Alt+Space`).
 * Lets users type an instant prompt, start a 1-click LiveKit voice call with their default or selected
 * agent, or jump directly to recent threads and records. Dismisses cleanly on `Escape` or window blur.
 */
@Component({
  selector: 'mj-desktop-quick-summon',
  standalone: true,
  imports: [AsyncPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (Summary$ | async; as summary) {
      <div class="mj-qs-shell" data-testid="desktop-quick-summon">
        <div class="mj-qs-card">
          <header class="mj-qs-header mj-desk-drag-region">
            <div class="mj-qs-brand mj-desk-no-drag">
              <span class="mj-qs-mark" aria-hidden="true">
                <i class="fa-solid fa-bolt"></i>
              </span>
              <span class="mj-qs-title">Quick Summon</span>
              <span
                class="mj-qs-conn-pill"
                [class.is-connected]="summary.ConnectionStatus === 'connected'"
              >
                <span class="mj-qs-conn-dot" aria-hidden="true"></span>
                {{ summary.ConnectionStatus === 'connected' ? 'Connected' : 'Ready' }}
              </span>
            </div>

            <div class="mj-qs-header-right mj-desk-no-drag">
              <label class="mj-qs-agent-select-wrap" aria-label="Select agent">
                <i class="fa-solid fa-robot" aria-hidden="true"></i>
                <select
                  class="mj-qs-agent-select"
                  data-testid="quick-summon-agent-select"
                  [value]="SelectedAgentId"
                  (change)="OnAgentSelectChange($event, summary.AvailableAgents)"
                >
                  <option value="">{{ summary.SelectedAgentName || 'Default Agent' }}</option>
                  @for (agent of summary.AvailableAgents; track agent.Id) {
                    <option [value]="agent.Id">{{ agent.Name }}</option>
                  }
                </select>
              </label>

              <button
                type="button"
                class="mj-qs-close-btn"
                title="Dismiss (Esc)"
                aria-label="Dismiss Quick Summon"
                data-testid="quick-summon-dismiss-btn"
                (click)="OnDismiss()"
              >
                <i class="fa-solid fa-xmark" aria-hidden="true"></i>
              </button>
            </div>
          </header>

          <form class="mj-qs-input-row" (submit)="OnSubmitPrompt($event)">
            <i class="fa-solid fa-magnifying-glass mj-qs-search-icon" aria-hidden="true"></i>
            <input
              #promptInput
              type="text"
              class="mj-qs-input"
              data-testid="quick-summon-input"
              [value]="PromptText"
              (input)="OnPromptInput($event)"
              placeholder="Ask your agent anything, or jump to a thread or record..."
              autocomplete="off"
              autofocus
            />
            <button
              type="button"
              class="mj-qs-voice-btn"
              title="1-Click Talk to Agent"
              data-testid="quick-summon-voice-btn"
              (click)="OnStartVoiceCall(summary.SelectedAgentId, summary.SelectedAgentName)"
            >
              <i class="fa-solid fa-microphone" aria-hidden="true"></i>
              <span>Talk</span>
            </button>
            <button
              type="submit"
              class="mj-qs-send-btn"
              title="Send Prompt"
              data-testid="quick-summon-send-btn"
              [disabled]="!PromptText.trim()"
            >
              <i class="fa-solid fa-arrow-up" aria-hidden="true"></i>
            </button>
          </form>

          <div class="mj-qs-body">
            @if (summary.RecentThreads.length > 0) {
              <section class="mj-qs-section">
                <div class="mj-qs-section-label">Recent Threads &amp; Records</div>
                <div class="mj-qs-list">
                  @for (item of FilterRecent(summary.RecentThreads); track item.Id) {
                    <button
                      type="button"
                      class="mj-qs-row"
                      (click)="OnOpenRecent(item)"
                    >
                      <span class="mj-qs-row-icon" aria-hidden="true">
                        <i [class]="IconForRecent(item)"></i>
                      </span>
                      <span class="mj-qs-row-text">
                        <span class="mj-qs-row-title">{{ item.Title }}</span>
                        @if (item.Subtitle) {
                          <span class="mj-qs-row-sub">{{ item.Subtitle }}</span>
                        }
                      </span>
                      <i class="fa-solid fa-chevron-right mj-qs-row-arrow" aria-hidden="true"></i>
                    </button>
                  }
                </div>
              </section>
            }

            <section class="mj-qs-section">
              <div class="mj-qs-section-label">Quick Actions</div>
              <div class="mj-qs-list">
                @for (preset of FilteredPresets; track preset.Id) {
                  <button
                    type="button"
                    class="mj-qs-row"
                    [attr.data-testid]="preset.Id"
                    (click)="OnJumpToPreset(preset)"
                  >
                    <span class="mj-qs-row-icon" aria-hidden="true">
                      <i [class]="preset.Icon"></i>
                    </span>
                    <span class="mj-qs-row-text">
                      <span class="mj-qs-row-title">{{ preset.Label }}</span>
                      <span class="mj-qs-row-sub">{{ preset.Description }}</span>
                    </span>
                    <i class="fa-solid fa-chevron-right mj-qs-row-arrow" aria-hidden="true"></i>
                  </button>
                }
              </div>
            </section>
          </div>

          <footer class="mj-qs-footer">
            <span class="mj-qs-hint"><kbd>↵</kbd> Send prompt</span>
            <span class="mj-qs-hint"><kbd>{{ ShortcutLabel }}</kbd> Toggle</span>
            <span class="mj-qs-hint"><kbd>Esc</kbd> Dismiss</span>
          </footer>
        </div>
      </div>
    }
  `,
  styles: [`
    :host {
      display: block;
      width: 100%;
      height: 100%;
      background: transparent;
    }

    .mj-qs-shell {
      width: 100%;
      height: 100%;
      padding: 10px;
      display: flex;
      align-items: stretch;
      justify-content: center;
      background: transparent;
    }

    .mj-qs-card {
      width: 100%;
      height: 100%;
      display: flex;
      flex-direction: column;
      border-radius: 14px;
      background: var(--mj-bg-surface-elevated);
      border: 1px solid var(--mj-border-default);
      box-shadow: 0 18px 48px rgba(0, 0, 0, 0.28);
      overflow: hidden;
      color: var(--mj-text-primary);
    }

    .mj-qs-header {
      height: 44px;
      padding: 0 12px 0 14px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      border-bottom: 1px solid var(--mj-border-subtle);
      background: var(--mj-bg-surface);
      flex-shrink: 0;
    }

    .mj-qs-brand {
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .mj-qs-mark {
      width: 24px;
      height: 24px;
      border-radius: 7px;
      background: var(--mj-brand-primary);
      color: var(--mj-brand-on-primary);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 12px;
    }

    .mj-qs-title {
      font-size: 13px;
      font-weight: 600;
      color: var(--mj-text-primary);
    }

    .mj-qs-conn-pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 11px;
      background: var(--mj-bg-surface-sunken);
      color: var(--mj-text-secondary);
      border: 1px solid var(--mj-border-subtle);
    }

    .mj-qs-conn-dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: var(--mj-text-muted);
    }

    .mj-qs-conn-pill.is-connected .mj-qs-conn-dot {
      background: var(--mj-status-success);
    }

    .mj-qs-header-right {
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .mj-qs-agent-select-wrap {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      height: 28px;
      padding: 0 8px;
      border-radius: 7px;
      background: var(--mj-bg-surface-sunken);
      border: 1px solid var(--mj-border-default);
      color: var(--mj-text-secondary);
      font-size: 12px;
    }

    .mj-qs-agent-select {
      border: none;
      background: transparent;
      color: var(--mj-text-primary);
      font-size: 12px;
      font-weight: 500;
      outline: none;
      cursor: pointer;
    }

    .mj-qs-close-btn {
      width: 28px;
      height: 28px;
      border-radius: 6px;
      border: 1px solid var(--mj-border-subtle);
      background: transparent;
      color: var(--mj-text-secondary);
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }

    .mj-qs-close-btn:hover {
      background: var(--mj-bg-surface-hover);
      color: var(--mj-text-primary);
    }

    .mj-qs-input-row {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 12px 14px;
      border-bottom: 1px solid var(--mj-border-subtle);
      background: var(--mj-bg-surface);
      flex-shrink: 0;
    }

    .mj-qs-search-icon {
      font-size: 15px;
      color: var(--mj-text-muted);
      flex-shrink: 0;
    }

    .mj-qs-input {
      flex: 1;
      border: none;
      background: transparent;
      color: var(--mj-text-primary);
      font-size: 15px;
      outline: none;
      min-width: 0;
    }

    .mj-qs-input::placeholder {
      color: var(--mj-text-disabled);
    }

    .mj-qs-voice-btn {
      height: 34px;
      padding: 0 14px;
      border-radius: 999px;
      border: none;
      background: var(--mj-brand-primary);
      color: var(--mj-brand-on-primary);
      font-size: 12px;
      font-weight: 600;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      cursor: pointer;
      flex-shrink: 0;
      transition: background 0.15s ease;
    }

    .mj-qs-voice-btn:hover {
      background: var(--mj-brand-primary-hover);
    }

    .mj-qs-send-btn {
      width: 34px;
      height: 34px;
      border-radius: 8px;
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface-card);
      color: var(--mj-text-primary);
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
    }

    .mj-qs-send-btn:hover:not(:disabled) {
      background: var(--mj-bg-surface-hover);
    }

    .mj-qs-send-btn:disabled {
      opacity: 0.45;
      cursor: default;
    }

    .mj-qs-body {
      flex: 1;
      overflow-y: auto;
      padding: 10px 12px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }

    .mj-qs-section {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }

    .mj-qs-section-label {
      font-size: 11px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--mj-text-muted);
      padding: 0 6px;
    }

    .mj-qs-list {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }

    .mj-qs-row {
      width: 100%;
      padding: 8px 10px;
      border-radius: 9px;
      border: 1px solid transparent;
      background: transparent;
      color: var(--mj-text-primary);
      display: flex;
      align-items: center;
      gap: 10px;
      text-align: left;
      cursor: pointer;
      transition: background 0.12s ease, border-color 0.12s ease;
    }

    .mj-qs-row:hover {
      background: var(--mj-bg-surface-hover);
      border-color: var(--mj-border-subtle);
    }

    .mj-qs-row-icon {
      width: 30px;
      height: 30px;
      border-radius: 8px;
      background: color-mix(in srgb, var(--mj-brand-primary) 12%, var(--mj-bg-surface));
      color: var(--mj-brand-primary);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 13px;
      flex-shrink: 0;
    }

    .mj-qs-row-text {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }

    .mj-qs-row-title {
      font-size: 13px;
      font-weight: 600;
      color: var(--mj-text-primary);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .mj-qs-row-sub {
      font-size: 11px;
      color: var(--mj-text-muted);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .mj-qs-row-arrow {
      font-size: 11px;
      color: var(--mj-text-muted);
      flex-shrink: 0;
    }

    .mj-qs-footer {
      height: 34px;
      padding: 0 14px;
      border-top: 1px solid var(--mj-border-subtle);
      background: var(--mj-bg-surface-card);
      display: flex;
      align-items: center;
      gap: 16px;
      font-size: 11px;
      color: var(--mj-text-muted);
      flex-shrink: 0;
    }

    .mj-qs-hint {
      display: inline-flex;
      align-items: center;
      gap: 5px;
    }

    .mj-qs-hint kbd {
      font-family: inherit;
      font-size: 10px;
      padding: 1px 5px;
      border-radius: 4px;
      background: var(--mj-bg-surface-sunken);
      border: 1px solid var(--mj-border-default);
      color: var(--mj-text-secondary);
    }
  `],
})
export class DesktopQuickSummonComponent implements OnInit, OnDestroy {
  private readonly companion = inject(DesktopCompanionBridgeService);
  private readonly subscriptions = new Subscription();

  @ViewChild('promptInput') public PromptInputRef?: ElementRef<HTMLInputElement>;

  public readonly Summary$ = this.companion.CompanionSummary$;
  public PromptText = '';
  public SelectedAgentId = '';
  public SelectedAgentName = '';

  public get ShortcutLabel(): string {
    return this.companion.Platform === 'darwin' ? '⌥Space' : 'Alt+Space';
  }

  public get FilteredPresets(): readonly QuickJumpPreset[] {
    const query = this.PromptText.trim().toLowerCase();
    if (!query) {
      return DEFAULT_QUICK_JUMPS;
    }
    return DEFAULT_QUICK_JUMPS.filter(
      (p) => p.Label.toLowerCase().includes(query) || p.Description.toLowerCase().includes(query)
    );
  }

  public ngOnInit(): void {
    void this.companion.RefreshCompanionState();
    this.subscriptions.add(
      this.companion.QuickSummon$.subscribe(() => {
        setTimeout(() => this.PromptInputRef?.nativeElement.focus(), 20);
      })
    );
  }

  public ngOnDestroy(): void {
    this.subscriptions.unsubscribe();
  }

  @HostListener('document:keydown.escape')
  public OnEscapeKey(): void {
    this.OnDismiss();
  }

  public OnPromptInput(event: Event): void {
    this.PromptText = (event.target as HTMLInputElement).value;
  }

  public OnAgentSelectChange(
    event: Event,
    agents: readonly { readonly Id: string; readonly Name: string }[]
  ): void {
    const nextId = (event.target as HTMLSelectElement).value;
    this.SelectedAgentId = nextId;
    this.SelectedAgentName = agents.find((a) => UUIDsEqual(a.Id, nextId))?.Name ?? '';
  }

  public OnSubmitPrompt(event: Event): void {
    event.preventDefault();
    const trimmed = this.PromptText.trim();
    if (!trimmed) {
      return;
    }
    this.PromptText = '';
    const summary = this.companion.CurrentSummary;
    const effectiveAgentId = this.SelectedAgentId || summary.SelectedAgentId;
    const effectiveAgentName = this.SelectedAgentName || summary.SelectedAgentName;
    void this.companion.SubmitQuickSummon({
      PromptText: trimmed,
      Route: 'chat',
      ...(effectiveAgentId ? { AgentId: effectiveAgentId } : {}),
      ...(effectiveAgentName ? { AgentName: effectiveAgentName } : {}),
    });
  }

  public OnStartVoiceCall(fallbackAgentId?: string, fallbackAgentName?: string): void {
    const brandName = this.companion.CurrentSummary.BrandDisplayName?.trim();
    const agentId = this.SelectedAgentId || fallbackAgentId;
    const agentName = this.SelectedAgentName || fallbackAgentName || (brandName ? `${brandName} Agent` : 'Workspace Agent');
    void this.companion.StartVoiceCall({
      ...(agentId ? { AgentId: agentId } : {}),
      AgentName: agentName,
    });
  }

  public OnOpenRecent(item: CompanionRecentItem): void {
    void this.companion.SubmitQuickSummon({
      ...(item.ConversationId ? { ConversationId: item.ConversationId, Route: 'chat' } : {}),
      ...(item.EntityName ? { EntityName: item.EntityName, Route: 'explorer' } : {}),
      ...(item.RecordKey ? { RecordKey: item.RecordKey } : {}),
    });
  }

  public OnJumpToPreset(preset: QuickJumpPreset): void {
    void this.companion.SubmitQuickSummon({
      Route: preset.Route,
      ...(preset.AppSlug ? { AppSlug: preset.AppSlug } : {}),
      ...(preset.WebPath ? { WebPath: preset.WebPath } : {}),
      ...(preset.EntityName ? { EntityName: preset.EntityName } : {}),
    });
  }

  public OnJumpToRoute(route: 'chat' | 'dashboards' | 'explorer'): void {
    void this.companion.SubmitQuickSummon({ Route: route });
  }

  public OnDismiss(): void {
    void this.companion.HideQuickSummon();
  }

  public FilterRecent(items: readonly CompanionRecentItem[]): readonly CompanionRecentItem[] {
    const query = this.PromptText.trim().toLowerCase();
    if (!query) {
      return items.slice(0, 5);
    }
    return items.filter(
      (i) => i.Title.toLowerCase().includes(query) || (i.Subtitle?.toLowerCase().includes(query) ?? false)
    );
  }

  public IconForRecent(item: CompanionRecentItem): string {
    switch (item.Kind) {
      case 'thread':
        return 'fa-regular fa-message';
      case 'approval':
        return 'fa-solid fa-check-double';
      case 'notification':
        return 'fa-solid fa-bell';
      default:
        return 'fa-solid fa-database';
    }
  }
}
