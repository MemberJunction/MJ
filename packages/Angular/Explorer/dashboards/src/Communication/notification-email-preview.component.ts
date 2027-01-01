import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  Input,
  OnInit,
  inject,
} from '@angular/core';
import { DomSanitizer, type SafeHtml } from '@angular/platform-browser';
import { RunView, type IMetadataProvider, type IRunViewProvider } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import {
  InboxPreviewNotificationEmailOperation,
  InboxSendTestNotificationEmailOperation,
  type InboxPreviewNotificationEmailOutput,
  type InboxSendTestNotificationEmailOutput,
} from '@memberjunction/core-entities';

interface NotificationTypeRow {
  ID: string;
  Name: string;
  WrapInBrandKit?: boolean | null;
  BrandKitID?: string | null;
}

interface BrandKitRow {
  ID: string;
  Name: string;
}

interface AgentInboxAccountRow {
  ID: string;
  DisplayLabel?: string | null;
  AddressOrHandle?: string | null;
}

interface NotificationTypeOption {
  ID: string;
  Name: string;
  WrapInBrandKit: boolean;
  BrandKitID: string | null;
}

interface BrandKitOption {
  ID: string;
  Name: string;
}

interface AgentInboxAccountOption {
  ID: string;
  DisplayLabel: string;
  AddressOrHandle: string;
}

function resolveRunViewProvider(provider: IMetadataProvider): IRunViewProvider | null {
  const candidate = provider as Partial<IRunViewProvider>;
  return typeof candidate.RunView === 'function' ? (candidate as IRunViewProvider) : null;
}

/**
 * Admin preview & test-send studio for Brand Kit-wrapped notification emails and
 * multi-channel delivery readiness (`Inbox.PreviewNotificationEmail`,
 * `Inbox.SendTestNotificationEmail`).
 */
@Component({
  standalone: true,
  selector: 'mj-notification-email-preview',
  templateUrl: './notification-email-preview.component.html',
  styleUrls: ['./notification-email-preview.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class NotificationEmailPreviewComponent implements OnInit {
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly sanitizer = inject(DomSanitizer);

  @Input() public Provider: IMetadataProvider | null = null;

  public NotificationTypes: NotificationTypeOption[] = [];
  public BrandKits: BrandKitOption[] = [];
  public AgentInboxAccounts: AgentInboxAccountOption[] = [];

  public SelectedNotificationTypeId = '';
  public SelectedBrandKitId = '';
  public SelectedAgentInboxAccountId = '';
  public WrapInBrandKit = true;
  public SampleTitle = 'Action required: Review quarterly approval';
  public SampleMessage = 'An AI Agent has requested your approval before continuing with the workflow.';

  public ChannelInApp = true;
  public ChannelEmail = true;
  public ChannelMessaging = false;

  public PreviewMode: 'light' | 'dark' | 'text' = 'light';
  public Preview: InboxPreviewNotificationEmailOutput | null = null;
  public LastSendResult: InboxSendTestNotificationEmailOutput | null = null;

  public IsLoadingPreview = false;
  public IsSendingTest = false;
  public ErrorMessage: string | null = null;
  public EffectiveHtmlSrcDoc: SafeHtml = '';

  private previewSeq = 0;

  public get HasSelectedChannel(): boolean {
    return this.ChannelInApp || this.ChannelEmail || this.ChannelMessaging;
  }

  private recomputeSafeHtmlSrcDoc(): void {
    const html = this.Preview?.HtmlBody ?? '';
    const finalHtml =
      this.PreviewMode !== 'dark'
        ? html
        : (() => {
            const darkHint =
              '<style>:root{color-scheme:dark;}html,body{background:Canvas !important;color:CanvasText !important;}</style>';
            return html.includes('</head>')
              ? html.replace('</head>', () => `${darkHint}</head>`)
              : `${darkHint}${html}`;
          })();
    // Safe: the preview <iframe> carries sandbox="" (no scripts, no same-origin access),
    // while bypassing Angular's HTML sanitizer preserves inline email <style> and table formatting.
    this.EffectiveHtmlSrcDoc = this.sanitizer.bypassSecurityTrustHtml(finalHtml);
  }

  public ngOnInit(): void {
    void this.initialize();
  }

  public SetPreviewMode(mode: 'light' | 'dark' | 'text'): void {
    this.PreviewMode = mode;
    this.recomputeSafeHtmlSrcDoc();
    this.cdr.markForCheck();
  }

  public OnNotificationTypeChange(event: Event): void {
    const target = event.target as HTMLSelectElement | null;
    this.SelectedNotificationTypeId = target?.value ?? '';
    const found = this.NotificationTypes.find((t) => UUIDsEqual(t.ID, this.SelectedNotificationTypeId));
    if (found) {
      this.WrapInBrandKit = found.WrapInBrandKit;
    }
    void this.LoadPreview();
  }

  public OnBrandKitChange(event: Event): void {
    const target = event.target as HTMLSelectElement | null;
    this.SelectedBrandKitId = target?.value ?? '';
    void this.LoadPreview();
  }

  public OnWrapToggle(event: Event): void {
    const target = event.target as HTMLInputElement | null;
    this.WrapInBrandKit = Boolean(target?.checked);
    void this.LoadPreview();
  }

  public OnSampleTitleInput(event: Event): void {
    const target = event.target as HTMLInputElement | null;
    this.SampleTitle = target?.value ?? '';
  }

  public OnSampleMessageInput(event: Event): void {
    const target = event.target as HTMLTextAreaElement | null;
    this.SampleMessage = target?.value ?? '';
  }

  public OnAgentSenderChange(event: Event): void {
    const target = event.target as HTMLSelectElement | null;
    this.SelectedAgentInboxAccountId = target?.value ?? '';
  }

  public async LoadPreview(): Promise<void> {
    if (!this.Provider) return;
    const seq = ++this.previewSeq;
    this.IsLoadingPreview = true;
    this.ErrorMessage = null;
    this.cdr.markForCheck();
    try {
      const res = await new InboxPreviewNotificationEmailOperation().Execute(
        {
          NotificationTypeIDOrName: this.SelectedNotificationTypeId || undefined,
          BrandKitID: this.SelectedBrandKitId || null,
          WrapInBrandKit: this.WrapInBrandKit,
          SampleTitle: this.SampleTitle.trim() || undefined,
          SampleMessage: this.SampleMessage.trim() || undefined,
        },
        { provider: this.Provider },
      );
      if (seq !== this.previewSeq) return;
      if (!res.Success || !res.Output) {
        this.ErrorMessage = res.ErrorMessage ?? 'Failed to render notification email preview.';
      } else {
        this.Preview = res.Output;
        this.recomputeSafeHtmlSrcDoc();
      }
    } catch (err) {
      if (seq !== this.previewSeq) return;
      this.ErrorMessage =
        err instanceof Error ? err.message : 'Failed to render notification email preview.';
    } finally {
      if (seq === this.previewSeq) {
        this.IsLoadingPreview = false;
        this.cdr.markForCheck();
      }
    }
  }

  public async SendTestToMe(): Promise<void> {
    if (!this.Provider || this.IsSendingTest || !this.HasSelectedChannel) return;
    const channels: ('inApp' | 'email' | 'messaging')[] = [];
    if (this.ChannelInApp) channels.push('inApp');
    if (this.ChannelEmail) channels.push('email');
    if (this.ChannelMessaging) channels.push('messaging');

    this.IsSendingTest = true;
    this.ErrorMessage = null;
    this.LastSendResult = null;
    this.cdr.markForCheck();
    try {
      const res = await new InboxSendTestNotificationEmailOperation().Execute(
        {
          NotificationTypeIDOrName: this.SelectedNotificationTypeId || 'General',
          Channels: channels,
          BrandKitID: this.SelectedBrandKitId || null,
          AgentInboxAccountID: this.SelectedAgentInboxAccountId || null,
          SampleTitle: this.SampleTitle.trim() || undefined,
          SampleMessage: this.SampleMessage.trim() || undefined,
        },
        { provider: this.Provider },
      );
      if (!res.Success || !res.Output) {
        this.ErrorMessage = res.ErrorMessage ?? 'Failed to send test notification.';
      } else {
        this.LastSendResult = res.Output;
      }
    } catch (err) {
      this.ErrorMessage =
        err instanceof Error ? err.message : 'Failed to send test notification.';
    } finally {
      this.IsSendingTest = false;
      this.cdr.markForCheck();
    }
  }

  private async initialize(): Promise<void> {
    if (!this.Provider) return;
    try {
      const rv = new RunView(resolveRunViewProvider(this.Provider));
      const [typesRes, kitsRes, accountsRes] = await Promise.all([
        rv.RunView<NotificationTypeRow>({
          EntityName: 'MJ: User Notification Types',
          Fields: ['ID', 'Name', 'WrapInBrandKit', 'BrandKitID'],
          OrderBy: 'Name ASC',
          ResultType: 'simple',
        }),
        rv.RunView<BrandKitRow>({
          EntityName: 'MJ: Brand Kits',
          Fields: ['ID', 'Name'],
          OrderBy: 'Name ASC',
          ResultType: 'simple',
        }),
        rv.RunView<AgentInboxAccountRow>({
          EntityName: 'MJ: Inbox Accounts',
          Fields: ['ID', 'DisplayLabel', 'AddressOrHandle'],
          ExtraFilter: 'AgentID IS NOT NULL AND IsActive = 1',
          OrderBy: 'DisplayLabel ASC',
          ResultType: 'simple',
        }),
      ]);

      if (typesRes?.Success && Array.isArray(typesRes.Results)) {
        this.NotificationTypes = typesRes.Results.map((r) => ({
          ID: r.ID ?? '',
          Name: r.Name ?? '',
          WrapInBrandKit: r.WrapInBrandKit !== false,
          BrandKitID: r.BrandKitID ?? null,
        }));
        if (!this.SelectedNotificationTypeId && this.NotificationTypes.length > 0) {
          this.SelectedNotificationTypeId = this.NotificationTypes[0].ID;
          this.WrapInBrandKit = this.NotificationTypes[0].WrapInBrandKit;
        }
      }

      if (kitsRes?.Success && Array.isArray(kitsRes.Results)) {
        this.BrandKits = kitsRes.Results.map((r) => ({
          ID: r.ID ?? '',
          Name: r.Name ?? '',
        }));
      }

      if (accountsRes?.Success && Array.isArray(accountsRes.Results)) {
        this.AgentInboxAccounts = accountsRes.Results.map((r) => ({
          ID: r.ID ?? '',
          DisplayLabel: r.DisplayLabel ?? '',
          AddressOrHandle: r.AddressOrHandle ?? '',
        }));
      }
    } catch {
      // Fall back to empty selectors and still attempt default preview.
    }

    this.cdr.markForCheck();
    await this.LoadPreview();
  }
}
