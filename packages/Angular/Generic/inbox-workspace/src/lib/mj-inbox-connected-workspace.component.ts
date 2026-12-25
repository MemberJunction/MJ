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
import { UUIDMap, UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import {
  CreateFailClosedGovernancePolicy,
  InboxViewStateChangedEventArgs,
  OpenConnectedAccountsRequestedEventArgs,
  RecordOpenRequestedEventArgs,
  SelectVisibleThreads,
  CreateInitialStreamState,
  type InboxThreadModel,
  type InboxViewKey,
  type InboxWorkspaceData,
} from '@memberjunction/inbox-core';
import type { InboxWorkspaceControllerCallbacks } from '@memberjunction/inbox-core/dom';
import { MJInboxWorkspaceComponent } from '@memberjunction/ng-inbox';
import { DEFAULT_INBOX_PAGE_SIZE, InboxRemoteDataAdapter } from './inbox-remote-adapter';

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
  private activeView: InboxViewKey = 'inbox';
  private activeChannelID: string | null = null;
  private isLoaded = false;

  // Monotonic sequence counters discard out-of-order async responses (F-10, F-14)
  private hydrateSeq = 0;
  private slotSeq = 0;
  private viewQuerySeq = 0;
  private currentPageOffset = 0;

  public WorkspaceData: InboxWorkspaceData = {
    Threads: [],
    TotalThreadCount: 0,
    ChannelTypes: [],
    Accounts: [],
    Rules: [],
    Governance: {
      EffectivePolicy: CreateFailClosedGovernancePolicy(),
      LockedByTier: {},
      AppliedPolicyIDs: [],
      UserPolicyID: null,
    },
    PromotionSinks: [],
    PromotionTargets: [],
    RecipientCandidates: [],
    TriagePromptOptions: [],
    DraftPromptOptions: [],
    SlotContributions: [],
    IsLoading: true,
    LoadError: null,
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
    this.activeView = value;
    if (this.isLoaded) {
      this.ApplyNavigationState({ View: value });
    }
  }
  public get InitialView(): InboxViewKey {
    return this.initialView;
  }

  @Input()
  public set InitialChannelID(value: string | null) {
    if (value === this.initialChannelID) return;
    this.initialChannelID = value;
    this.activeChannelID = value;
    if (this.isLoaded) {
      this.ApplyNavigationState({ ChannelTypeID: value });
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
      this.ApplyNavigationState({ SelectedThreadID: value });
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
    const provider = this.resolveProvider();
    if (!provider) {
      this.WorkspaceData = { ...this.WorkspaceData, IsLoading: false, LoadError: null };
      this.cdr.markForCheck();
      return;
    }

    this.WorkspaceData = { ...this.WorkspaceData, IsLoading: true, LoadError: null };
    this.cdr.markForCheck();

    try {
      const adapter = new InboxRemoteDataAdapter(provider);
      this.activeView = this.initialView;
      this.activeChannelID = this.initialChannelID;
      this.currentPageOffset = 0;

      const loaded = await adapter.LoadWorkspaceData({
        View: this.activeView,
        ChannelTypeID: this.activeChannelID,
        Limit: DEFAULT_INBOX_PAGE_SIZE,
      });

      this.WorkspaceData = {
        ...loaded,
        InitialView: this.activeView,
        InitialChannelID: this.activeChannelID,
        InitialThreadID: this.initialThreadID,
        IsLoading: false,
        LoadError: null,
      };
      this.isLoaded = true;
      this.cdr.markForCheck();

      // Determine the ACTUAL effective selected thread (not naively loaded.Threads[0]!)
      const effectiveSelectedId = this.resolveEffectiveSelectedThreadID(loaded.Threads);
      if (effectiveSelectedId) {
        await this.ensureThreadHydratedAndSlotsLoaded(effectiveSelectedId, false);
      }

      this.WorkspaceLoaded.emit(this.WorkspaceData);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.LoadError = message;
      this.WorkspaceData = {
        ...this.WorkspaceData,
        IsLoading: false,
        LoadError: message,
      };
    } finally {
      this.cdr.markForCheck();
    }
  }

  /** Apply navigation changes (deep links, popstate) and ensure the target view/thread is loaded & hydrated. */
  public ApplyNavigationState(state: {
    View?: InboxViewKey;
    ChannelTypeID?: string | null;
    SelectedThreadID?: string | null;
  }): void {
    const nextView = state.View ?? this.activeView;
    const nextChannel =
      state.ChannelTypeID !== undefined ? state.ChannelTypeID : this.activeChannelID;
    const viewOrChannelChanged =
      nextView !== this.activeView || !UUIDsEqual(nextChannel, this.activeChannelID);

    this.activeView = nextView;
    this.activeChannelID = nextChannel;

    this.workspaceComp?.ApplyNavigationState(state);

    if (viewOrChannelChanged && this.isLoaded) {
      void this.loadThreadsForActiveView(false);
    }

    const effectiveSelectedId =
      state.SelectedThreadID !== undefined
        ? state.SelectedThreadID
        : this.workspaceComp?.GetStreamState()?.SelectedThreadID ?? null;
    if (effectiveSelectedId) {
      void this.ensureThreadHydratedAndSlotsLoaded(effectiveSelectedId, false);
    }
  }

  public OpenComposeModal(): void {
    this.workspaceComp?.OpenComposeModal();
  }

  public OpenSearchModal(): void {
    this.workspaceComp?.OpenSearchModal();
  }

  public OnWorkspaceViewStateChanged(args: InboxViewStateChangedEventArgs): void {
    const viewOrChannelChanged =
      args.View !== this.activeView || !UUIDsEqual(args.ChannelID, this.activeChannelID);
    this.activeView = args.View;
    this.activeChannelID = args.ChannelID;

    this.ViewStateChanged.emit(args);

    if (viewOrChannelChanged && this.isLoaded) {
      void this.loadThreadsForActiveView(false);
    }
    if (args.SelectedThreadID) {
      void this.ensureThreadHydratedAndSlotsLoaded(args.SelectedThreadID, false);
    } else {
      void this.reloadSlotContributions(null);
    }
  }

  private resolveProvider() {
    let provider = this.Provider;
    if (!provider) {
      try {
        provider = this.ProviderToUse;
      } catch {
        provider = null;
      }
    }
    return provider;
  }

  private resolveEffectiveSelectedThreadID(threads: ReadonlyArray<InboxThreadModel>): string | null {
    const fromController = this.workspaceComp?.GetStreamState()?.SelectedThreadID;
    if (fromController) return fromController;
    if (this.initialThreadID) return this.initialThreadID;
    const visible = SelectVisibleThreads(
      threads,
      CreateInitialStreamState({
        ActiveView: this.activeView,
        ChannelTypeID: this.activeChannelID,
      }),
    );
    return visible[0]?.ID ?? null;
  }

  private async loadThreadsForActiveView(append: boolean): Promise<void> {
    const provider = this.resolveProvider();
    if (!provider) return;
    const seq = ++this.viewQuerySeq;
    const startRow = append ? this.currentPageOffset + DEFAULT_INBOX_PAGE_SIZE : 0;

    try {
      const adapter = new InboxRemoteDataAdapter(provider);
      const page = await adapter.ListThreadsForView(
        this.activeView,
        this.activeChannelID,
        this.WorkspaceData.Accounts,
        this.WorkspaceData.ChannelTypes,
        startRow,
        DEFAULT_INBOX_PAGE_SIZE,
      );
      if (seq !== this.viewQuerySeq) return;

      this.currentPageOffset = startRow;
      const mergedThreads = this.mergeThreadLists(this.WorkspaceData.Threads, page.Threads);
      this.WorkspaceData = {
        ...this.WorkspaceData,
        Threads: mergedThreads,
        TotalThreadCount: page.TotalCount,
      };
      this.cdr.markForCheck();

      const effectiveSelected = this.workspaceComp?.GetStreamState()?.SelectedThreadID ?? null;
      if (effectiveSelected) {
        await this.ensureThreadHydratedAndSlotsLoaded(effectiveSelected, false);
      }
    } catch {
      // Preserve currently loaded threads on transient view refresh error.
    }
  }

  private async ensureThreadHydratedAndSlotsLoaded(
    threadID: string,
    forceRehydrate: boolean,
  ): Promise<void> {
    await Promise.all([
      this.hydrateOrFetchThreadByID(threadID, forceRehydrate),
      this.reloadSlotContributions(threadID),
    ]);
  }

  private async hydrateOrFetchThreadByID(
    threadID: string,
    forceRehydrate: boolean,
  ): Promise<void> {
    const provider = this.resolveProvider();
    if (!provider) return;

    const existing = this.WorkspaceData.Threads.find((t) => UUIDsEqual(t.ID, threadID));
    if (existing && existing.IsHydrated && !existing.HydrationError && !forceRehydrate) {
      return;
    }

    const seq = ++this.hydrateSeq;
    const adapter = new InboxRemoteDataAdapter(provider);

    const internalDomains = this.WorkspaceData.Governance.EffectivePolicy.InternalDomains;
    try {
      if (existing) {
        const hydrated = await adapter.HydrateThread(
          existing,
          this.WorkspaceData.Accounts,
          internalDomains,
        );
        if (seq !== this.hydrateSeq) return;
        this.WorkspaceData = {
          ...this.WorkspaceData,
          Threads: this.WorkspaceData.Threads.map((t) => (UUIDsEqual(t.ID, threadID) ? hydrated : t)),
        };
        this.cdr.markForCheck();
      } else {
        // Deep link or search hit outside the currently loaded page -> fetch directly by ID!
        const fetched = await adapter.FetchThreadByID(
          threadID,
          this.WorkspaceData.Accounts,
          this.WorkspaceData.ChannelTypes,
          internalDomains,
        );
        if (seq !== this.hydrateSeq || !fetched) return;
        this.WorkspaceData = {
          ...this.WorkspaceData,
          Threads: this.mergeThreadLists(this.WorkspaceData.Threads, [fetched]),
        };
        this.cdr.markForCheck();
      }
    } catch (error) {
      if (seq !== this.hydrateSeq) return;
      const errMsg = error instanceof Error ? error.message : String(error);
      if (existing) {
        this.WorkspaceData = {
          ...this.WorkspaceData,
          Threads: this.WorkspaceData.Threads.map((t) =>
            UUIDsEqual(t.ID, threadID) ? { ...t, IsHydrated: false, HydrationError: errMsg } : t,
          ),
        };
        this.cdr.markForCheck();
      }
    }
  }

  private async reloadSlotContributions(threadID: string | null): Promise<void> {
    const provider = this.resolveProvider();
    if (!provider) return;
    const seq = ++this.slotSeq;
    try {
      const adapter = new InboxRemoteDataAdapter(provider);
      const nextSlots = await adapter.LoadSlotContributions(threadID);
      if (seq !== this.slotSeq) return;
      this.WorkspaceData = {
        ...this.WorkspaceData,
        SlotContributions: nextSlots,
      };
      this.cdr.markForCheck();
    } catch {
      // Non-fatal; keep existing slot state.
    }
  }

  private mergeThreadLists(
    current: ReadonlyArray<InboxThreadModel>,
    incoming: ReadonlyArray<InboxThreadModel>,
  ): InboxThreadModel[] {
    const merged: InboxThreadModel[] = [...current];
    const indexById = new UUIDMap<number>();
    for (let i = 0; i < merged.length; i++) {
      indexById.Set(merged[i]!.ID, i);
    }
    for (const next of incoming) {
      const idx = indexById.Get(next.ID);
      if (idx !== undefined) {
        const existing = merged[idx]!;
        // Preserve already-hydrated messages/links/AudienceHash when a summary list row arrives
        merged[idx] =
          existing.IsHydrated && !next.IsHydrated
            ? {
                ...next,
                Messages: existing.Messages,
                EntityLinks: existing.EntityLinks,
                AudienceHash: existing.AudienceHash,
                IsHydrated: true,
                HydrationError: null,
              }
            : next;
      } else {
        indexById.Set(next.ID, merged.length);
        merged.push(next);
      }
    }
    return merged;
  }

  private buildCallbacks(): InboxWorkspaceControllerCallbacks {
    const getAdapter = () => new InboxRemoteDataAdapter(this.ProviderToUse);
    return {
      OnThreadAction: (threadID, action) => getAdapter().ApplyThreadAction(threadID, action),
      OnPreviewAudience: (request) => getAdapter().PreviewAudience(request),
      OnSendMessage: (payload) => getAdapter().SendMessage(payload),
      OnSendReply: (payload) => getAdapter().ReplyToThread(payload),
      OnCancelUndoOutbox: (messageID) => getAdapter().CancelUndoOutbox(messageID),
      OnDraftReply: (request) => getAdapter().DraftReply(request),
      OnResolveHovercard: (link) => getAdapter().ResolveHovercard(link),
      OnSubmitLinkFeedback: (linkID, feedback) => getAdapter().SubmitLinkFeedback(linkID, feedback),
      OnAttachToRecord: (submission) => getAdapter().AttachToRecord(submission),
      OnSearchPromotionTargets: (query) => getAdapter().SearchPromotionTargets(query),
      OnSearchRecipients: (query) =>
        getAdapter().SearchRecipientCandidates(
          query,
          this.WorkspaceData.Governance.EffectivePolicy.InternalDomains,
        ),
      OnSaveRule: (rule) => getAdapter().SaveRule(rule),
      OnSaveGovernance: async (patch) => {
        const res = await getAdapter().SaveGovernance(
          patch,
          this.WorkspaceData.Governance.UserPolicyID,
          this.WorkspaceData.Governance.AppliedPolicyIDs,
        );
        if (res.Success && res.Governance) {
          this.WorkspaceData = { ...this.WorkspaceData, Governance: res.Governance };
          this.cdr.markForCheck();
        }
        return res;
      },
      OnSyncAccount: async (accountID) => {
        await getAdapter().SyncAccount(accountID);
        await this.Refresh();
      },
      OnRemoteSearch: (query) => getAdapter().SearchThreads(query),
      OnLoadMoreThreads: () => this.loadThreadsForActiveView(true),
      OnRetryLoad: () => this.Refresh(),
      OnRetryHydrateThread: (threadID) => this.ensureThreadHydratedAndSlotsLoaded(threadID, true),
      // Intentionally omit OnRegisterDownstreamPlugin so the Channel Registry hides the unpersisted registration tab (F-16).
    };
  }
}
