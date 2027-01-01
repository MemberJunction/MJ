import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  OnDestroy,
  OnInit,
  Output,
  inject,
} from '@angular/core';
import { RunView, type IMetadataProvider, type IRunViewProvider } from '@memberjunction/core';
import type { MJUserNotificationTypeEntity } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import {
  ApplyTypeDefaultFieldUpdate,
  BuildChannelBadgeLabel,
  ComputeChannelReadinessSummary,
  FilterNotificationTypeRows,
  FormatVapidKeyPreview,
  GET_NOTIFICATION_ADMIN_CHANNELS_STATUS_QUERY,
  MapNotificationTypeToMatrixRow,
  NOTIFICATION_PRIORITIES,
  NormalizeTypePriority,
  SEND_NOTIFICATION_CHANNEL_TEST_MUTATION,
  type AgentInboxSenderOption,
  type ChannelReadinessSummary,
  type NotificationAdminChannelsStatusDTO,
  type NotificationChannelStatusLevel,
  type NotificationChannelTestSendResultDTO,
  type NotificationTestChannelKey,
  type NotificationTypeBooleanField,
  type NotificationTypeDefaultPriority,
  type NotificationTypeFilterKey,
  type NotificationTypeMatrixRow,
} from './notification-admin-channels.helpers';

interface GqlCapableProvider {
  ExecuteGQL?: (query: string, variables?: Record<string, unknown>) => Promise<Record<string, unknown>>;
}

interface RawNotificationTypeRow {
  ID: string;
  Name: string;
  Description?: string | null;
  Icon?: string | null;
  Color?: string | null;
  DefaultInApp?: boolean | null;
  DefaultEmail?: boolean | null;
  DefaultSMS?: boolean | null;
  DefaultMessaging?: boolean | null;
  DefaultPush?: boolean | null;
  DefaultDesktopOS?: boolean | null;
  DefaultPriority?: NotificationTypeDefaultPriority | null;
  DefaultNeedsAction?: boolean | null;
  AllowUserPreference?: boolean | null;
  EmailTemplateID?: string | null;
  SMSTemplateID?: string | null;
}

interface RawAgentInboxAccountRow {
  ID: string;
  DisplayLabel?: string | null;
  AddressOrHandle?: string | null;
}

const SAVE_CONFIRMATION_DURATION_MS = 2_400; // Transient "Saved" pill visibility window after BaseEntity persistence
const CLIPBOARD_CONFIRMATION_DURATION_MS = 2_000; // Transient "Copied" label visibility window for VAPID public key

function resolveRunViewProvider(provider: IMetadataProvider): IRunViewProvider | null {
  const candidate = provider as Partial<IRunViewProvider>;
  return typeof candidate.RunView === 'function' ? (candidate as IRunViewProvider) : null;
}

function resolveGqlProvider(provider: IMetadataProvider | null): GqlCapableProvider | null {
  if (!provider) return null;
  const candidate = provider as unknown as GqlCapableProvider;
  return typeof candidate.ExecuteGQL === 'function' ? candidate : null;
}

/**
 * Admin Notification Channels & Outbound Setup Panel — displays live configuration readiness
 * across Email, Microsoft Teams, Slack, Browser Web Push (VAPID), Mobile Push (Expo APNs/FCM),
 * and SMS; hosts the Per-Type Channel Defaults Matrix backed by `BaseEntity`; and provides
 * one-click live multi-channel test delivery.
 */
@Component({
  standalone: true,
  selector: 'mj-notification-admin-channels',
  templateUrl: './notification-admin-channels.component.html',
  styleUrls: ['./notification-admin-channels.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class NotificationAdminChannelsComponent implements OnInit, OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef);

  @Input() public Provider: IMetadataProvider | null = null;
  @Output() public OpenEmailPreviewRequested = new EventEmitter<void>();
  @Output() public OpenProvidersRequested = new EventEmitter<void>();

  public ChannelStatus: NotificationAdminChannelsStatusDTO | null = null;
  public NotificationTypes: NotificationTypeMatrixRow[] = [];
  public AgentInboxAccounts: AgentInboxSenderOption[] = [];

  public IsLoading = false;
  public ErrorMessage: string | null = null;
  public VapidCopied = false;

  // Per-Type Matrix filter & search state
  public SearchText = '';
  public ActiveFilter: NotificationTypeFilterKey = 'all';
  public readonly PriorityOptions = NOTIFICATION_PRIORITIES;

  // Live Multi-Channel Test Send state
  public SelectedTestTypeId = '';
  public SelectedAgentInboxAccountId = '';
  public TestChannelInApp = true;
  public TestChannelEmail = true;
  public TestChannelMessaging = false;
  public TestChannelPush = false;
  public TestChannelSMS = false;
  public TestSampleTitle = 'Admin channel health check';
  public TestSampleMessage = 'Verifying live multi-channel notification delivery from MemberJunction Admin.';
  public IsSendingTest = false;
  public TestSendError: string | null = null;
  public LastTestResult: NotificationChannelTestSendResultDTO | null = null;

  private readonly savedTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private vapidCopyTimer: ReturnType<typeof setTimeout> | null = null;

  public get ReadinessSummary(): ChannelReadinessSummary {
    return ComputeChannelReadinessSummary(this.ChannelStatus);
  }

  public get FilteredNotificationTypes(): NotificationTypeMatrixRow[] {
    return FilterNotificationTypeRows(this.NotificationTypes, this.SearchText, this.ActiveFilter);
  }

  public get SelectedTestChannels(): NotificationTestChannelKey[] {
    const out: NotificationTestChannelKey[] = [];
    if (this.TestChannelInApp) out.push('inApp');
    if (this.TestChannelEmail) out.push('email');
    if (this.TestChannelMessaging) out.push('messaging');
    if (this.TestChannelPush) out.push('push');
    if (this.TestChannelSMS) out.push('sms');
    return out;
  }

  public get HasSelectedTestChannel(): boolean {
    return this.SelectedTestChannels.length > 0;
  }

  public get SelectedAgentInboxLabel(): string {
    if (!this.SelectedAgentInboxAccountId) {
      return 'Default System Email Provider';
    }
    const found = this.AgentInboxAccounts.find((a) => UUIDsEqual(a.ID, this.SelectedAgentInboxAccountId));
    return found ? `${found.DisplayLabel} (${found.AddressOrHandle})` : 'Default System Email Provider';
  }

  public ngOnInit(): void {
    void this.Refresh();
  }

  public ngOnDestroy(): void {
    for (const timer of this.savedTimers.values()) {
      clearTimeout(timer);
    }
    this.savedTimers.clear();
    if (this.vapidCopyTimer) {
      clearTimeout(this.vapidCopyTimer);
      this.vapidCopyTimer = null;
    }
  }

  public async Refresh(): Promise<void> {
    if (!this.Provider) return;
    this.IsLoading = true;
    this.ErrorMessage = null;
    this.cdr.markForCheck();

    try {
      await Promise.all([this.loadServerChannelStatus(), this.loadEntityReferenceData()]);
    } catch (err) {
      this.ErrorMessage = err instanceof Error ? err.message : 'Failed to load notification channel configuration.';
    } finally {
      this.IsLoading = false;
      this.cdr.markForCheck();
    }
  }

  public BadgeLabel(status: NotificationChannelStatusLevel): string {
    return BuildChannelBadgeLabel(status);
  }

  public VapidPreview(key: string | null | undefined): string {
    return FormatVapidKeyPreview(key);
  }

  public async CopyVapidPublicKey(): Promise<void> {
    const key = this.ChannelStatus?.WebPush.VapidPublicKey?.trim();
    if (!key || typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
      return;
    }
    try {
      await navigator.clipboard.writeText(key);
      this.VapidCopied = true;
      this.cdr.markForCheck();
      if (this.vapidCopyTimer) {
        clearTimeout(this.vapidCopyTimer);
      }
      this.vapidCopyTimer = setTimeout(() => {
        this.VapidCopied = false;
        this.cdr.markForCheck();
      }, CLIPBOARD_CONFIRMATION_DURATION_MS);
    } catch {
      // Clipboard API unavailable in non-secure context; ignore gracefully.
    }
  }

  public OnSearchInput(event: Event): void {
    const target = event.target as HTMLInputElement | null;
    this.SearchText = target?.value ?? '';
    this.cdr.markForCheck();
  }

  public SetFilter(filter: NotificationTypeFilterKey): void {
    this.ActiveFilter = filter;
    this.cdr.markForCheck();
  }

  public OnAgentInboxSenderChange(event: Event): void {
    const target = event.target as HTMLSelectElement | null;
    this.SelectedAgentInboxAccountId = target?.value ?? '';
    this.cdr.markForCheck();
  }

  public OnTestTypeChange(event: Event): void {
    const target = event.target as HTMLSelectElement | null;
    this.SelectedTestTypeId = target?.value ?? '';
    this.cdr.markForCheck();
  }

  public OnTestTitleInput(event: Event): void {
    const target = event.target as HTMLInputElement | null;
    this.TestSampleTitle = target?.value ?? '';
  }

  public OnTestMessageInput(event: Event): void {
    const target = event.target as HTMLInputElement | null;
    this.TestSampleMessage = target?.value ?? '';
  }

  public async OnToggleTypeBoolean(
    row: NotificationTypeMatrixRow,
    field: NotificationTypeBooleanField,
    event: Event,
  ): Promise<void> {
    const target = event.target as HTMLInputElement | null;
    const nextValue = Boolean(target?.checked);
    const previousValue = row[field];
    if (previousValue === nextValue) return;

    row[field] = nextValue;
    await this.persistTypeFieldChange(
      row,
      (entity) => ApplyTypeDefaultFieldUpdate(entity, field, nextValue),
      () => {
        row[field] = previousValue;
      },
    );
  }

  public async OnChangeTypePriority(row: NotificationTypeMatrixRow, event: Event): Promise<void> {
    const target = event.target as HTMLSelectElement | null;
    const nextPriority = NormalizeTypePriority(target?.value);
    const previousPriority = row.DefaultPriority;
    if (previousPriority === nextPriority) return;

    row.DefaultPriority = nextPriority;
    await this.persistTypeFieldChange(
      row,
      (entity) => {
        entity.DefaultPriority = nextPriority;
      },
      () => {
        row.DefaultPriority = previousPriority;
      },
    );
  }

  public async SendLiveTest(): Promise<void> {
    const gql = resolveGqlProvider(this.Provider);
    if (!gql?.ExecuteGQL || this.IsSendingTest || !this.HasSelectedTestChannel) {
      return;
    }

    this.IsSendingTest = true;
    this.TestSendError = null;
    this.LastTestResult = null;
    this.cdr.markForCheck();

    try {
      const response = await gql.ExecuteGQL(SEND_NOTIFICATION_CHANNEL_TEST_MUTATION, {
        input: {
          NotificationTypeIDOrName: this.SelectedTestTypeId || 'Agent Feedback Request',
          Channels: this.SelectedTestChannels,
          AgentInboxAccountID: this.SelectedAgentInboxAccountId || null,
          SampleTitle: this.TestSampleTitle.trim() || null,
          SampleMessage: this.TestSampleMessage.trim() || null,
        },
      });
      const result = response?.['SendNotificationChannelTest'] as NotificationChannelTestSendResultDTO | undefined;
      if (!result) {
        this.TestSendError = 'Server returned an empty response for the channel test send.';
      } else {
        this.LastTestResult = result;
      }
    } catch (err) {
      this.TestSendError = err instanceof Error ? err.message : 'Failed to execute live channel test.';
    } finally {
      this.IsSendingTest = false;
      this.cdr.markForCheck();
    }
  }

  private async persistTypeFieldChange(
    row: NotificationTypeMatrixRow,
    applyMutation: (entity: MJUserNotificationTypeEntity) => void,
    rollback: () => void,
  ): Promise<void> {
    if (!this.Provider) {
      rollback();
      return;
    }

    row.IsSaving = true;
    row.SaveError = null;
    row.JustSaved = false;
    this.cdr.markForCheck();

    try {
      const entity = await this.Provider.GetEntityObject<MJUserNotificationTypeEntity>(
        'MJ: User Notification Types',
      );
      const loaded = await entity.Load(row.ID);
      if (!loaded) {
        throw new Error(`Could not load notification type "${row.Name}".`);
      }
      applyMutation(entity);
      const saved = await entity.Save();
      if (!saved) {
        throw new Error(entity.LatestResult?.CompleteMessage || `Failed to save "${row.Name}".`);
      }
      this.markRowSaved(row);
    } catch (err) {
      rollback();
      row.SaveError = err instanceof Error ? err.message : 'Failed to save default channel change.';
    } finally {
      row.IsSaving = false;
      this.cdr.markForCheck();
    }
  }

  private markRowSaved(row: NotificationTypeMatrixRow): void {
    row.JustSaved = true;
    const key = row.ID.toLowerCase();
    const existing = this.savedTimers.get(key);
    if (existing) {
      clearTimeout(existing);
    }
    const timer = setTimeout(() => {
      row.JustSaved = false;
      this.savedTimers.delete(key);
      this.cdr.markForCheck();
    }, SAVE_CONFIRMATION_DURATION_MS);
    this.savedTimers.set(key, timer);
  }

  private async loadServerChannelStatus(): Promise<void> {
    const gql = resolveGqlProvider(this.Provider);
    if (!gql?.ExecuteGQL) {
      return;
    }
    const res = await gql.ExecuteGQL(GET_NOTIFICATION_ADMIN_CHANNELS_STATUS_QUERY);
    const status = res?.['GetNotificationAdminChannelsStatus'] as NotificationAdminChannelsStatusDTO | undefined;
    if (status) {
      this.ChannelStatus = status;
    }
  }

  private async loadEntityReferenceData(): Promise<void> {
    if (!this.Provider) return;
    const rv = new RunView(resolveRunViewProvider(this.Provider));
    const [typesRes, accountsRes] = await Promise.all([
      rv.RunView<RawNotificationTypeRow>({
        EntityName: 'MJ: User Notification Types',
        Fields: [
          'ID',
          'Name',
          'Description',
          'Icon',
          'Color',
          'DefaultInApp',
          'DefaultEmail',
          'DefaultSMS',
          'DefaultMessaging',
          'DefaultPush',
          'DefaultDesktopOS',
          'DefaultPriority',
          'DefaultNeedsAction',
          'AllowUserPreference',
          'EmailTemplateID',
          'SMSTemplateID',
        ],
        OrderBy: 'Name ASC',
        ResultType: 'simple',
      }),
      rv.RunView<RawAgentInboxAccountRow>({
        EntityName: 'MJ: Inbox Accounts',
        Fields: ['ID', 'DisplayLabel', 'AddressOrHandle'],
        ExtraFilter: 'AgentID IS NOT NULL AND IsActive = 1',
        OrderBy: 'DisplayLabel ASC',
        ResultType: 'simple',
      }),
    ]);

    if (typesRes?.Success && Array.isArray(typesRes.Results)) {
      this.NotificationTypes = typesRes.Results.map((r) => MapNotificationTypeToMatrixRow(r));
      if (!this.SelectedTestTypeId && this.NotificationTypes.length > 0) {
        const preferred =
          this.NotificationTypes.find((t) => t.Name.toLowerCase() === 'agent feedback request') ??
          this.NotificationTypes[0];
        this.SelectedTestTypeId = preferred.ID;
      }
    }

    if (accountsRes?.Success && Array.isArray(accountsRes.Results)) {
      this.AgentInboxAccounts = accountsRes.Results.map((a) => ({
        ID: a.ID ?? '',
        DisplayLabel: a.DisplayLabel ?? a.AddressOrHandle ?? 'Agent Mailbox',
        AddressOrHandle: a.AddressOrHandle ?? '',
      }));
    }
  }
}
