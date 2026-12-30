import {
  AfterViewInit,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  OnDestroy,
  OnInit,
  ViewChild,
  inject,
} from '@angular/core';
import { CompositeKey } from '@memberjunction/core';
import type { ResourceData } from '@memberjunction/core-entities';
import { GraphQLDataProvider, GraphQLFileStorageClient } from '@memberjunction/graphql-dataprovider';
import { ArtifactFileService } from '@memberjunction/ng-artifacts';
import { RegisterClass } from '@memberjunction/global';
import {
  InboxViewStateChangedEventArgs,
  OpenConnectedAccountsRequestedEventArgs,
  ParseInboxViewKey,
  RecordOpenRequestedEventArgs,
  type InboxViewKey,
  type InboxWorkspaceData,
} from '@memberjunction/inbox-core';
import {
  MJInboxConnectedWorkspaceComponent,
  type InboxDocumentUrlProvider,
  type InboxSchedulingSubView,
  type InboxWorkspaceNotificationEvent,
} from '@memberjunction/ng-inbox-workspace';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import { BuildInboxAgentContext } from './inbox-agent-context';

/** Well-known Application ID for `My Connected Accounts` (`metadata/applications/.my-connected-accounts-application.json`). */
const MY_CONNECTED_ACCOUNTS_APP_ID = '8FE5E5AC-46AD-4101-BE62-CF48F0C639B1';

/**
 * Thin L4A Explorer surface for the **Inbox** application (`InboxResource`).
 *
 * Owns ONLY Explorer shell responsibilities:
 * - `NotifyLoadComplete()` lifecycle signal
 * - `?view=&channel=&thread=` query-param round-trip (`GetQueryParams` / `UpdateQueryParams` / `OnQueryParamsChanged`)
 * - Routing `RecordOpenRequested` via `NavigationService.OpenEntityRecord(...)`
 * - Routing `OpenConnectedAccountsRequested` straight to `My Connected Accounts` via `NavigationService.SwitchToApp(...)`
 * - Publishing read-only agent context and safe navigational client tools
 *
 * 🚨 SAFETY BOUNDARY 🚨
 * Client tools exposed to co-agents are strictly navigational/refresh (`SwitchInboxView`,
 * `RefreshInbox`, `OpenConnectedAccounts`). Silent sending, deleting, discarding drafts,
 * promoting shared snapshots, and editing governance policies remain strictly human-driven.
 */
@RegisterClass(BaseResourceComponent, 'InboxResource')
@Component({
  standalone: false,
  selector: 'mj-inbox-dashboard-resource',
  host: {
    'data-mj-ui-layer': 'L4A',
    'data-mj-ui-name': 'mj-inbox-dashboard-resource',
    style: 'display:block;width:100%;height:100%;min-height:0;',
  },
  template: `
    <mj-inbox-connected-workspace
      #workspace
      [Provider]="ProviderToUse"
      [DocumentUrls]="DocumentUrls"
      [InitialView]="ActiveView"
      [InitialChannelID]="ActiveChannelID"
      [InitialThreadID]="SelectedThreadID"
      [SchedulingOpen]="SchedulingOpen"
      [SchedulingSubView]="SchedulingSubView"
      [ExplicitQueryParams]="ExplicitQueryParams"
      (SchedulingModeChanged)="OnSchedulingModeChanged($event)"
      (RecordOpenRequested)="OnRecordOpenRequested($event)"
      (OpenConnectedAccountsRequested)="OnOpenConnectedAccountsRequested($event)"
      (ViewStateChanged)="OnViewStateChanged($event)"
      (WorkspaceLoaded)="OnWorkspaceLoaded($event)"
      (Notification)="OnInboxNotification($event)"
    />
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class InboxDashboardResourceComponent
  extends BaseResourceComponent
  implements OnInit, AfterViewInit, OnDestroy
{
  private readonly cdr = inject(ChangeDetectorRef);

  private readonly artifactFiles = inject(ArtifactFileService);

  public readonly DocumentUrls: InboxDocumentUrlProvider = {
    Artifact: versionID => this.artifactFiles.GetDownloadUrl(versionID, true, this.ProviderToUse),
    Storage: async (accountID, path) => {
      const provider = this.ProviderToUse;
      if (!(provider instanceof GraphQLDataProvider)) return '';
      return new GraphQLFileStorageClient(provider).CreatePreAuthDownloadUrl(accountID, path);
    },
  };

  @ViewChild('workspace') private workspace?: MJInboxConnectedWorkspaceComponent;

  public ActiveView: InboxViewKey = 'inbox';
  public ActiveChannelID: string | null = null;
  public SelectedThreadID: string | null = null;
  public SchedulingOpen = false;
  public SchedulingSubView: InboxSchedulingSubView = 'team';
  public ExplicitQueryParams: {
    View: boolean;
    Channel: boolean;
    Thread: boolean;
    Scheduling: boolean;
  } = { View: false, Channel: false, Thread: false, Scheduling: false };
  private lastWorkspaceData: InboxWorkspaceData | null = null;

  public override async GetResourceDisplayName(_data: ResourceData): Promise<string> {
    return 'Inbox';
  }

  public override async GetResourceIconClass(_data: ResourceData): Promise<string> {
    return 'fa-solid fa-envelope';
  }

  public override ngOnInit(): void {
    super.ngOnInit();
    this.applyQueryParams(this.GetQueryParams());
    this.NotifyLoadComplete();
  }

  public ngAfterViewInit(): void {
    this.registerAgentTools();
    this.publishAgentContext();
  }

  protected override OnQueryParamsChanged(
    params: Record<string, string>,
    _source: 'popstate' | 'deeplink',
  ): void {
    this.applyQueryParams(params);
    this.workspace?.ApplyNavigationState({
      View: this.ActiveView,
      ChannelTypeID: this.ActiveChannelID,
      SelectedThreadID: this.SelectedThreadID,
    });
    this.publishAgentContext();
    this.cdr.markForCheck();
  }

  public override ngOnDestroy(): void {
    super.ngOnDestroy();
  }

  public OnWorkspaceLoaded(data: InboxWorkspaceData): void {
    this.lastWorkspaceData = data;
    this.publishAgentContext();
  }

  public OnInboxNotification(event: InboxWorkspaceNotificationEvent): void {
    MJNotificationService.Instance.CreateSimpleNotification(event.Message, event.Style, 4500);
  }

  public OnSchedulingModeChanged(event: { Open: boolean; SubView: InboxSchedulingSubView }): void {
    this.SchedulingOpen = event.Open;
    this.SchedulingSubView = event.SubView;
    this.UpdateQueryParams({
      view: event.Open ? 'scheduling' : (this.ActiveView === 'inbox' ? null : this.ActiveView),
      schedView: event.Open && event.SubView !== 'team' ? event.SubView : null,
    });
    this.cdr.markForCheck();
  }

  public OnViewStateChanged(args: InboxViewStateChangedEventArgs): void {
    this.ActiveView = args.View;
    this.ActiveChannelID = args.ChannelID;
    this.SelectedThreadID = args.View === 'calendar' ? null : args.SelectedThreadID;
    this.UpdateQueryParams({
      view: args.View === 'inbox' ? null : args.View,
      channel: args.ChannelID ?? null,
      thread: args.View === 'calendar' ? null : (args.SelectedThreadID ?? null),
    });
    this.publishAgentContext();
  }

  public async OnRecordOpenRequested(args: RecordOpenRequestedEventArgs): Promise<void> {
    if (!this.navigationService) return;
    const entityInfo = this.ProviderToUse.EntityByName(args.EntityName);
    if (!entityInfo) return;
    const options = args.OpenInNewTab ? { forceNewTab: true } : undefined;
    if (entityInfo.Name === 'MJ: Artifacts') {
      this.navigationService.OpenArtifact(args.RecordID, undefined, options);
      return;
    }
    // Tracked files, Canon concepts and ordinary rows use their registered entity forms.
    const key = CompositeKey.FromURLSegment(entityInfo, args.RecordID);
    await this.navigationService.OpenEntityRecord(
      args.EntityName,
      key,
      options,
    );
  }

  public async OnOpenConnectedAccountsRequested(
    _args: OpenConnectedAccountsRequestedEventArgs,
  ): Promise<void> {
    if (!this.navigationService) return;
    await this.navigationService.SwitchToApp(
      MY_CONNECTED_ACCOUNTS_APP_ID,
      'Connected Accounts',
    );
  }

  private applyQueryParams(params: Record<string, string>): void {
    const rawView = params['view']?.trim().toLowerCase();
    const rawSchedView = params['schedView']?.trim().toLowerCase();
    const rawChannel = params['channel']?.trim() || null;
    const rawThread = params['thread']?.trim() || null;
    this.ExplicitQueryParams = {
      View: Boolean(rawView),
      Channel: Boolean(rawChannel),
      Thread: Boolean(rawThread),
      Scheduling: rawView === 'scheduling' || Boolean(rawSchedView),
    };
    this.SchedulingOpen = rawView === 'scheduling';
    this.SchedulingSubView = rawSchedView === 'booking' ? 'booking' : 'team';
    this.ActiveView = this.SchedulingOpen ? 'inbox' : ParseInboxViewKey(params['view']);
    this.ActiveChannelID = rawChannel;
    this.SelectedThreadID =
      this.SchedulingOpen || this.ActiveView === 'calendar'
        ? null
        : rawThread;
  }

  private publishAgentContext(): void {
    if (!this.navigationService || !this.lastWorkspaceData) return;
    const snapshot = BuildInboxAgentContext(
      this.ActiveView,
      this.ActiveChannelID,
      this.SelectedThreadID,
      this.lastWorkspaceData,
    );
    this.navigationService.SetAgentContext(this, { ...snapshot });
  }

  private registerAgentTools(): void {
    if (!this.navigationService) return;
    this.navigationService.SetAgentClientTools(this, [
      {
        Name: 'SwitchInboxView',
        Description: 'Switch the active Inbox view (inbox, needsReply, starred, snoozed, archive, sent, attachments, calendar).',
        ParameterSchema: {
          type: 'object',
          properties: {
            view: {
              type: 'string',
              enum: ['inbox', 'needsReply', 'starred', 'snoozed', 'archive', 'sent', 'attachments', 'calendar'],
            },
          },
          required: ['view'],
        },
        Handler: async (params: Record<string, unknown>) => {
          const nextView = ParseInboxViewKey(typeof params['view'] === 'string' ? params['view'] : null);
          this.ActiveView = nextView;
          this.workspace?.ApplyNavigationState({ View: nextView });
          this.UpdateQueryParams({ view: nextView === 'inbox' ? null : nextView });
          this.publishAgentContext();
          return { Success: true, Data: { ActiveView: nextView } };
        },
      },
      {
        Name: 'RefreshInbox',
        Description: 'Reload Inbox channels, threads, rules, and governance state.',
        ParameterSchema: { type: 'object', properties: {} },
        Handler: async () => {
          await this.workspace?.Refresh();
          return { Success: true };
        },
      },
      {
        Name: 'OpenConnectedAccounts',
        Description: 'Navigate to My Connected Accounts to manage Inbox channel connections.',
        ParameterSchema: { type: 'object', properties: {} },
        Handler: async () => {
          await this.OnOpenConnectedAccountsRequested(
            new OpenConnectedAccountsRequestedEventArgs('ChannelRegistry'),
          );
          return { Success: true };
        },
      },
    ]);
  }
}

/** Tree-shaking anchor retained by InboxDashboardsModule & manifests. */
export function LoadInboxDashboardResource(): void {
  // Importing this module executes @RegisterClass(BaseResourceComponent, 'InboxResource').
}
