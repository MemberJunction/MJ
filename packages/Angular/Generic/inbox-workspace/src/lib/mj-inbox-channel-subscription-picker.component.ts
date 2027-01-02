import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  OnInit,
  Output,
  inject,
} from '@angular/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import {
  ChannelSubscriptionConfigsEqual,
  CreateDefaultChannelSubscriptionConfig,
  NormalizeChannelSubscriptionConfig,
  ShouldIncludeChannel,
  ToggleChannelInSubscription,
  type ChannelSubscriptionConfig,
  type ChannelSubscriptionFilterMode,
  type ChannelSubscriptionMode,
  type InboxDiscoverableChannelModel,
} from '@memberjunction/inbox-core';
import { InboxRemoteDataAdapter } from './inbox-remote-adapter';

/** Grouped channel bucket rendered by {@link MJInboxChannelSubscriptionPickerComponent}. */
export interface InboxDiscoverableChannelGroup {
  GroupName: string;
  Channels: InboxDiscoverableChannelModel[];
  IncludedCount: number;
}

/**
 * L3A standalone Angular Channel Subscription Picker for Teams Channels & Slack Inbox accounts.
 * Renders crystal-clear Active Channels, Missing OAuth Scopes + Reconnect, and Channels Off
 * empty states, and persists via `Inbox.ListDiscoverableChannels` /
 * `Inbox.UpdateChannelSubscription` strictly through `this.ProviderToUse`.
 */
@Component({
  standalone: true,
  selector: 'mj-inbox-channel-subscription-picker',
  templateUrl: './mj-inbox-channel-subscription-picker.component.html',
  styleUrls: ['./mj-inbox-channel-subscription-picker.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    'data-mj-ui-layer': 'L3A',
    'data-mj-ui-name': 'mj-inbox-channel-subscription-picker',
  },
})
export class MJInboxChannelSubscriptionPickerComponent
  extends BaseAngularComponent
  implements OnInit
{
  private readonly cdr = inject(ChangeDetectorRef);
  private _accountID: string = '';
  private _initialSubscription: ChannelSubscriptionConfig | null = null;
  private persistedSubscription: ChannelSubscriptionConfig = CreateDefaultChannelSubscriptionConfig();
  private isInitialized = false;
  private loadSeq = 0;
  private saveSeq = 0;
  private isDirty = false;

  @Input()
  public set AccountID(value: string) {
    const cleaned = (value ?? '').trim();
    if (cleaned !== this._accountID) {
      this._accountID = cleaned;
      this.isDirty = false;
      this.saveSeq++;
      if (this.isInitialized && cleaned) {
        void this.LoadChannels();
      }
    }
  }
  public get AccountID(): string {
    return this._accountID;
  }

  @Input() public AccountLabel: string = '';

  @Input()
  public set InitialSubscription(value: ChannelSubscriptionConfig | null) {
    this._initialSubscription = value;
    if (value && !this.isDirty) {
      const normalized = NormalizeChannelSubscriptionConfig(value);
      this.persistedSubscription = normalized;
      this.DraftSubscription = normalized;
      this.cdr.markForCheck();
    }
  }
  public get InitialSubscription(): ChannelSubscriptionConfig | null {
    return this._initialSubscription;
  }

  @Output() public readonly SubscriptionSaved = new EventEmitter<ChannelSubscriptionConfig>();
  @Output() public readonly Cancelled = new EventEmitter<void>();
  @Output() public readonly ReconnectRequested = new EventEmitter<{
    AccountID: string;
    MissingScopes: string[];
  }>();

  public IsLoading: boolean = false;
  public IsSaving: boolean = false;
  public SearchQuery: string = '';
  public Channels: InboxDiscoverableChannelModel[] = [];
  public DraftSubscription: ChannelSubscriptionConfig = CreateDefaultChannelSubscriptionConfig();
  public AdminConsentRequired: boolean = false;
  public MissingScopes: string[] = [];
  public WarningMessage: string | null = null;
  public ErrorMessage: string | null = null;

  public readonly ModeOptions: ReadonlyArray<{ Value: ChannelSubscriptionMode; Label: string }> = [
    { Value: 'all_except_suppressed', Label: 'All channels (auto-include new)' },
    { Value: 'selected_only', Label: 'Selected only' },
    { Value: 'none', Label: 'Off' },
  ];

  public readonly FilterOptions: ReadonlyArray<{ Value: ChannelSubscriptionFilterMode; Label: string }> = [
    { Value: 'all_messages', Label: 'All channel posts' },
    { Value: 'mentions_and_participating', Label: '@Mentions & participating' },
  ];

  public ngOnInit(): void {
    this.isInitialized = true;
    if (this._initialSubscription) {
      const normalized = NormalizeChannelSubscriptionConfig(this._initialSubscription);
      this.persistedSubscription = normalized;
      this.DraftSubscription = normalized;
    }
    if (this._accountID) {
      void this.LoadChannels();
    }
  }

  public get HasScopeIssue(): boolean {
    return this.AdminConsentRequired || this.MissingScopes.length > 0;
  }

  public get IsDiscoveryBlocked(): boolean {
    return (this.HasScopeIssue || Boolean(this.ErrorMessage)) && this.Channels.length === 0;
  }

  public get HasUnsavedChanges(): boolean {
    return !ChannelSubscriptionConfigsEqual(this.DraftSubscription, this.persistedSubscription);
  }

  public get VisibleChannels(): InboxDiscoverableChannelModel[] {
    const query = this.SearchQuery.trim().toLowerCase();
    if (!query) return this.Channels;
    return this.Channels.filter(
      (ch) =>
        ch.Name.toLowerCase().includes(query) ||
        (ch.GroupName ?? '').toLowerCase().includes(query) ||
        (ch.Description ?? '').toLowerCase().includes(query),
    );
  }

  public get VisibleGroups(): InboxDiscoverableChannelGroup[] {
    const filtered = this.VisibleChannels;
    const byGroup = new Map<string, InboxDiscoverableChannelModel[]>();
    for (const ch of filtered) {
      const label = ch.GroupName?.trim() || 'Channels';
      const list = byGroup.get(label) ?? [];
      list.push(ch);
      byGroup.set(label, list);
    }
    const groups: InboxDiscoverableChannelGroup[] = [];
    for (const [groupName, channels] of byGroup.entries()) {
      const includedCount = channels.filter((c) => ShouldIncludeChannel(c.ID, this.DraftSubscription)).length;
      groups.push({ GroupName: groupName, Channels: channels, IncludedCount: includedCount });
    }
    return groups;
  }

  public get ModeHintText(): string {
    if (this.DraftSubscription.Mode === 'all_except_suppressed') {
      return 'Sync all channels automatically — uncheck any noisy channels below to suppress them.';
    }
    if (this.DraftSubscription.Mode === 'selected_only') {
      return 'Only checked channels below will sync into Unified Inbox.';
    }
    return 'Channel syncing is turned off for this account.';
  }

  public get IncludedChannelsCount(): number {
    if (this.DraftSubscription.Mode === 'none') return 0;
    return this.Channels.filter((c) => ShouldIncludeChannel(c.ID, this.DraftSubscription)).length;
  }

  public async LoadChannels(): Promise<void> {
    if (!this._accountID) return;
    const seq = ++this.loadSeq;
    this.IsLoading = true;
    this.ErrorMessage = null;
    this.WarningMessage = null;
    this.AdminConsentRequired = false;
    this.MissingScopes = [];
    this.cdr.markForCheck();

    try {
      const adapter = new InboxRemoteDataAdapter(this.ProviderToUse);
      const res = await adapter.ListDiscoverableChannels(this._accountID);
      if (seq !== this.loadSeq) return;
      if (res.Success) {
        this.Channels = [...res.Channels];
        const serverSub = NormalizeChannelSubscriptionConfig(res.Subscription);
        this.persistedSubscription = serverSub;
        if (!this.isDirty) {
          this.DraftSubscription = serverSub;
        }
        this.AdminConsentRequired = Boolean(res.AdminConsentRequired);
        this.MissingScopes = [...(res.MissingScopes ?? [])];
        this.WarningMessage =
          res.WarningMessage ??
          (res.AdminConsentRequired
            ? `Administrator consent is required for scopes: ${(res.MissingScopes ?? []).join(', ')}.`
            : null);
      } else {
        this.AdminConsentRequired = Boolean(res.AdminConsentRequired);
        this.MissingScopes = [...(res.MissingScopes ?? [])];
        this.WarningMessage = res.WarningMessage ?? null;
        this.ErrorMessage = res.ErrorMessage ?? 'Failed to load discoverable channels.';
      }
    } catch (err) {
      if (seq !== this.loadSeq) return;
      this.ErrorMessage = err instanceof Error ? err.message : String(err);
    } finally {
      if (seq === this.loadSeq) {
        this.IsLoading = false;
        this.cdr.markForCheck();
      }
    }
  }

  public SelectMode(mode: ChannelSubscriptionMode): void {
    this.isDirty = true;
    this.DraftSubscription = {
      ...this.DraftSubscription,
      Mode: mode,
    };
    this.cdr.markForCheck();
  }

  public EnableAllChannelsAndCustomize(): void {
    this.SelectMode('all_except_suppressed');
    if (this.Channels.length === 0 && !this.IsLoading && this._accountID) {
      void this.LoadChannels();
    }
  }

  public SelectFilterMode(filterMode: ChannelSubscriptionFilterMode): void {
    this.isDirty = true;
    this.DraftSubscription = {
      ...this.DraftSubscription,
      FilterMode: filterMode,
    };
    this.cdr.markForCheck();
  }

  public OnSearchInput(event: Event): void {
    const input = event.target as HTMLInputElement | null;
    this.SearchQuery = input?.value ?? '';
    this.cdr.markForCheck();
  }

  public IsChannelChecked(channelId: string): boolean {
    return ShouldIncludeChannel(channelId, this.DraftSubscription);
  }

  public IsChannelSuppressed(channelId: string): boolean {
    return (
      this.DraftSubscription.Mode === 'all_except_suppressed' &&
      !ShouldIncludeChannel(channelId, this.DraftSubscription)
    );
  }

  public OnToggleChannel(channelId: string, event: Event): void {
    const input = event.target as HTMLInputElement | null;
    const checked = Boolean(input?.checked);
    this.isDirty = true;
    this.DraftSubscription = ToggleChannelInSubscription(this.DraftSubscription, channelId, checked);
    this.cdr.markForCheck();
  }

  public SelectAllVisible(): void {
    let next = this.DraftSubscription;
    for (const ch of this.VisibleChannels) {
      next = ToggleChannelInSubscription(next, ch.ID, true);
    }
    this.isDirty = true;
    this.DraftSubscription = next;
    this.cdr.markForCheck();
  }

  public SuppressAllVisible(): void {
    let next = this.DraftSubscription;
    for (const ch of this.VisibleChannels) {
      next = ToggleChannelInSubscription(next, ch.ID, false);
    }
    this.isDirty = true;
    this.DraftSubscription = next;
    this.cdr.markForCheck();
  }

  public RequestReconnect(): void {
    this.ReconnectRequested.emit({
      AccountID: this._accountID,
      MissingScopes: [...this.MissingScopes],
    });
  }

  public async Save(): Promise<void> {
    if (!this._accountID || this.IsSaving) return;
    const targetAccountId = this._accountID;
    const seq = ++this.saveSeq;
    this.IsSaving = true;
    this.ErrorMessage = null;
    this.cdr.markForCheck();

    try {
      const adapter = new InboxRemoteDataAdapter(this.ProviderToUse);
      // Omit ResetCursor so the server resets cursors only when subscription semantically changed (M7).
      const res = await adapter.UpdateChannelSubscription({
        AccountID: targetAccountId,
        Subscription: this.DraftSubscription,
      });
      if (seq !== this.saveSeq || targetAccountId !== this._accountID) return;
      if (res.Success) {
        const persisted = NormalizeChannelSubscriptionConfig(res.Subscription ?? this.DraftSubscription);
        this.persistedSubscription = persisted;
        this.DraftSubscription = persisted;
        this.isDirty = false;
        this.SubscriptionSaved.emit(this.DraftSubscription);
      } else {
        this.ErrorMessage = res.ErrorMessage ?? 'Failed to save channel subscription.';
      }
    } catch (err) {
      if (seq !== this.saveSeq || targetAccountId !== this._accountID) return;
      this.ErrorMessage = err instanceof Error ? err.message : String(err);
    } finally {
      if (seq === this.saveSeq) {
        this.IsSaving = false;
        this.cdr.markForCheck();
      }
    }
  }

  public Cancel(): void {
    this.DraftSubscription = NormalizeChannelSubscriptionConfig(this.persistedSubscription);
    this.isDirty = false;
    this.Cancelled.emit();
  }
}
