import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  OnInit,
  Output,
  ViewChild,
  inject,
} from '@angular/core';
import { UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import {
  CreateFailClosedGovernancePolicy,
  InboxViewStateChangedEventArgs,
  OpenConnectedAccountsRequestedEventArgs,
  RecordOpenRequestedEventArgs,
  type InboxViewKey,
  type InboxWorkspaceData,
} from '@memberjunction/inbox-core';
import type { InboxWorkspaceControllerCallbacks } from '@memberjunction/inbox-core/dom';
import { MJInboxWorkspaceComponent } from '@memberjunction/ng-inbox';
import { InboxRemoteDataAdapter } from './inbox-remote-adapter';

/**
 * L3A MJ-bound Unified Inbox workspace (`<mj-inbox-connected-workspace>`).
 * Wired directly to all RO-3 Inbox remote operations through `this.ProviderToUse`.
 * Strictly Router-free and Explorer-free: emits `RecordOpenRequested`,
 * `OpenConnectedAccountsRequested`, and `ViewStateChanged` intents upward to any host.
 */
@Component({
  standalone: true,
  selector: 'mj-inbox-connected-workspace',
  imports: [MJInboxWorkspaceComponent],
  host: {
    'data-mj-ui-layer': 'L3A',
    'data-mj-ui-name': 'mj-inbox-connected-workspace',
    style: 'display:block;width:100%;height:100%;min-height:0;',
  },
  template: `
    <mj-inbox-workspace
      #workspace
      [Data]="WorkspaceData"
      [Callbacks]="WorkspaceCallbacks"
      [CurrentUserAddress]="CurrentUserEmail"
      (RecordOpenRequested)="RecordOpenRequested.emit($event)"
      (OpenConnectedAccountsRequested)="OpenConnectedAccountsRequested.emit($event)"
      (ViewStateChanged)="OnWorkspaceViewStateChanged($event)"
    />
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MJInboxConnectedWorkspaceComponent extends BaseAngularComponent implements OnInit {
  private readonly cdr = inject(ChangeDetectorRef);

  @ViewChild('workspace') private workspaceComp?: MJInboxWorkspaceComponent;

  private initialView: InboxViewKey = 'inbox';
  private initialChannelID: string | null = null;
  private initialThreadID: string | null = null;
  private isLoaded = false;

  public WorkspaceData: InboxWorkspaceData = {
    Threads: [],
    ChannelTypes: [],
    Accounts: [],
    Rules: [],
    Governance: {
      EffectivePolicy: CreateFailClosedGovernancePolicy(),
      LockedByTier: {},
      AppliedPolicyIDs: [],
    },
    PromotionSinks: [],
    PromotionTargets: [],
    RecipientCandidates: [],
    TriagePromptOptions: [],
    DraftPromptOptions: [],
    SlotContributions: [],
    IsLoading: true,
  };

  public WorkspaceCallbacks: InboxWorkspaceControllerCallbacks = {};
  public LoadError: string | null = null;

  public get CurrentUserEmail(): string | null {
    try {
      return this.ProviderToUse?.CurrentUser?.Email ?? null;
    } catch {
      return null;
    }
  }

  @Input()
  public set InitialView(value: InboxViewKey) {
    if (value === this.initialView) return;
    this.initialView = value;
    if (this.isLoaded) {
      this.workspaceComp?.ApplyNavigationState({ View: value });
    }
  }
  public get InitialView(): InboxViewKey {
    return this.initialView;
  }

  @Input()
  public set InitialChannelID(value: string | null) {
    if (value === this.initialChannelID) return;
    this.initialChannelID = value;
    if (this.isLoaded) {
      this.workspaceComp?.ApplyNavigationState({ ChannelTypeID: value });
    }
  }
  public get InitialChannelID(): string | null {
    return this.initialChannelID;
  }

  @Input()
  public set InitialThreadID(value: string | null) {
    if (value === this.initialThreadID) return;
    this.initialThreadID = value;
    if (this.isLoaded) {
      this.workspaceComp?.ApplyNavigationState({ SelectedThreadID: value });
    }
  }
  public get InitialThreadID(): string | null {
    return this.initialThreadID;
  }

  @Output() public readonly RecordOpenRequested = new EventEmitter<RecordOpenRequestedEventArgs>();
  @Output() public readonly OpenConnectedAccountsRequested =
    new EventEmitter<OpenConnectedAccountsRequestedEventArgs>();
  @Output() public readonly ViewStateChanged = new EventEmitter<InboxViewStateChangedEventArgs>();
  @Output() public readonly WorkspaceLoaded = new EventEmitter<InboxWorkspaceData>();

  public async ngOnInit(): Promise<void> {
    this.WorkspaceCallbacks = this.buildCallbacks();
    await this.Refresh();
  }

  /** Reload all channels, accounts, threads, rules, governance, and agent slots via RO-3. */
  public async Refresh(): Promise<void> {
    this.LoadError = null;
    let provider = this.Provider;
    if (!provider) {
      try {
        provider = this.ProviderToUse;
      } catch {
        provider = null;
      }
    }
    if (!provider) {
      this.WorkspaceData = { ...this.WorkspaceData, IsLoading: false };
      this.cdr.markForCheck();
      return;
    }
    try {
      const adapter = new InboxRemoteDataAdapter(provider);
      const loaded = await adapter.LoadWorkspaceData();
      this.WorkspaceData = {
        ...loaded,
        InitialView: this.initialView,
        InitialChannelID: this.initialChannelID,
        InitialThreadID: this.initialThreadID,
        IsLoading: false,
      };
      this.isLoaded = true;

      // Hydrate the initially selected thread if available
      const selectedId = this.initialThreadID ?? loaded.Threads[0]?.ID ?? null;
      if (selectedId) {
        await this.hydrateThreadByID(selectedId);
      }
      this.WorkspaceLoaded.emit(this.WorkspaceData);
    } catch (error) {
      this.LoadError = error instanceof Error ? error.message : String(error);
      this.WorkspaceData = { ...this.WorkspaceData, IsLoading: false };
    } finally {
      this.cdr.markForCheck();
    }
  }

  public ApplyNavigationState(state: {
    View?: InboxViewKey;
    ChannelTypeID?: string | null;
    SelectedThreadID?: string | null;
  }): void {
    this.workspaceComp?.ApplyNavigationState(state);
  }

  public OpenComposeModal(): void {
    this.workspaceComp?.OpenComposeModal();
  }

  public OpenSearchModal(): void {
    this.workspaceComp?.OpenSearchModal();
  }

  public OnWorkspaceViewStateChanged(args: InboxViewStateChangedEventArgs): void {
    this.ViewStateChanged.emit(args);
    if (args.SelectedThreadID) {
      void this.hydrateThreadByID(args.SelectedThreadID);
    }
  }

  private async hydrateThreadByID(threadID: string): Promise<void> {
    const existing = this.WorkspaceData.Threads.find((t) => UUIDsEqual(t.ID, threadID));
    if (!existing || existing.Messages.length > 0) {
      return;
    }
    const adapter = new InboxRemoteDataAdapter(this.ProviderToUse);
    const hydrated = await adapter.HydrateThread(existing);
    this.WorkspaceData = {
      ...this.WorkspaceData,
      Threads: this.WorkspaceData.Threads.map((t) => (UUIDsEqual(t.ID, threadID) ? hydrated : t)),
    };
    this.cdr.markForCheck();
  }

  private buildCallbacks(): InboxWorkspaceControllerCallbacks {
    const getAdapter = () => new InboxRemoteDataAdapter(this.ProviderToUse);
    return {
      OnThreadAction: (threadID, action) => getAdapter().ApplyThreadAction(threadID, action),
      OnSendMessage: (payload) => getAdapter().SendMessage(payload),
      OnSendReply: (payload) => getAdapter().ReplyToThread(payload),
      OnCancelUndoOutbox: (messageID) => getAdapter().CancelUndoOutbox(messageID),
      OnDraftReply: (request) => getAdapter().DraftReply(request),
      OnResolveHovercard: (link) => getAdapter().ResolveHovercard(link),
      OnSubmitLinkFeedback: (linkID, feedback) => getAdapter().SubmitLinkFeedback(linkID, feedback),
      OnAttachToRecord: (submission) => getAdapter().AttachToRecord(submission),
      OnSaveRule: (rule) => getAdapter().SaveRule(rule),
      OnSaveGovernance: (patch) => getAdapter().SaveGovernance(patch),
      OnSyncAccount: async (accountID) => {
        await getAdapter().SyncAccount(accountID);
        await this.Refresh();
      },
      OnRemoteSearch: (query) => getAdapter().SearchThreads(query),
    };
  }
}
