import '@angular/compiler';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider } from '@memberjunction/core';
import type { ResourceData } from '@memberjunction/core-entities';
import {
  CreateFailClosedGovernancePolicy,
  InboxViewStateChangedEventArgs,
  OpenConnectedAccountsRequestedEventArgs,
  RecordOpenRequestedEventArgs,
  type InboxWorkspaceData,
} from '@memberjunction/inbox-core';

const mockNavigationService = {
  SetAgentContext: vi.fn(),
  SetAgentClientTools: vi.fn(),
  UpdateTabQueryParams: vi.fn(),
  OpenArtifact: vi.fn(),
  OpenEntityRecord: vi.fn<(...args: unknown[]) => Promise<boolean>>(async () => true),
  SwitchToApp: vi.fn(async () => true),
  QueryParamChanged$: { pipe: () => ({ subscribe: () => ({ unsubscribe: vi.fn() }) }) },
  ResourceReattached$: { pipe: () => ({ subscribe: () => ({ unsubscribe: vi.fn() }) }) },
  ObserveTabQueryParams: () => ({ pipe: () => ({ subscribe: () => ({ unsubscribe: vi.fn() }) }) }),
  IsTabShowingResource: vi.fn(() => true),
};

const mockCdr = {
  markForCheck: vi.fn(),
  detectChanges: vi.fn(),
  checkNoChanges: vi.fn(),
  detach: vi.fn(),
  reattach: vi.fn(),
};

vi.mock('@angular/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@angular/core')>();
  return {
    ...actual,
    inject: (token: { name?: string }) => {
      if (token?.name === 'ChangeDetectorRef') {
        return mockCdr;
      }
      return mockNavigationService;
    },
  };
});

import {
  InboxDashboardResourceComponent,
  LoadInboxDashboardResource,
} from '../Inbox/inbox-dashboard-resource.component';

type InboxResourceTestHarness = Omit<
  InboxDashboardResourceComponent,
  'navigationService' | 'workspace' | 'OnQueryParamsChanged' | 'NotifyLoadComplete' | 'UpdateQueryParams' | 'GetQueryParams'
> & {
  navigationService: typeof mockNavigationService;
  workspace: {
    ApplyNavigationState: ReturnType<typeof vi.fn>;
    SyncSchedulingStateFromHost: ReturnType<typeof vi.fn>;
    Refresh: ReturnType<typeof vi.fn>;
  };
  OnQueryParamsChanged: (params: Record<string, string>, source: 'popstate' | 'deeplink') => void;
  NotifyLoadComplete: () => void;
  UpdateQueryParams: (params: Record<string, string | null>) => void;
  GetQueryParams: () => Record<string, string>;
};

describe('InboxDashboardResourceComponent (L4A routing, NotifyLoadComplete & query-param round-trip)', () => {
  let comp: InboxResourceTestHarness;
  let initialQueryParams: Record<string, string>;
  let notifyLoadCompleteSpy: ReturnType<typeof vi.spyOn>;
  let updateQueryParamsSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    LoadInboxDashboardResource();
    initialQueryParams = {};
    comp = new InboxDashboardResourceComponent() as unknown as InboxResourceTestHarness;
    comp.navigationService = mockNavigationService;
    comp.workspace = {
      ApplyNavigationState: vi.fn(),
      SyncSchedulingStateFromHost: vi.fn(),
      Refresh: vi.fn(async () => undefined),
    };
    notifyLoadCompleteSpy = vi.spyOn(comp, 'NotifyLoadComplete').mockImplementation(() => undefined);
    updateQueryParamsSpy = vi.spyOn(comp, 'UpdateQueryParams').mockImplementation(() => undefined);
    vi.spyOn(comp, 'GetQueryParams').mockImplementation(() => initialQueryParams);

    const mockProvider = {
      EntityByName: (name: string) =>
        ['MJ: Companies', 'MJ: Artifacts', 'MJ: Files', 'MJ: Graph Concepts'].includes(name)
          ? {
              ID: 'ent-companies',
              Name: name,
              FirstPrimaryKey: { Name: 'ID' },
              PrimaryKeys: [{ Name: 'ID' }],
            }
          : undefined,
    } as unknown as IMetadataProvider;
    Object.defineProperty(comp, 'ProviderToUse', {
      get: () => mockProvider,
      configurable: true,
    });
  });

  it('returns Inbox display name and fa-envelope icon', async () => {
    expect(await comp.GetResourceDisplayName({} as ResourceData)).toBe('Inbox');
    expect(await comp.GetResourceIconClass({} as ResourceData)).toBe('fa-solid fa-envelope');
  });

  it('reads initial query params on ngOnInit and calls NotifyLoadComplete()', () => {
    initialQueryParams = {};
    comp.ngOnInit();
    expect(comp.ExplicitQueryParams).toEqual({
      View: false,
      Channel: false,
      Thread: false,
      Scheduling: false,
    });

    initialQueryParams = { view: 'archive', channel: 'ch-outlook', thread: 'thr-42' };
    comp.ngOnInit();

    expect(comp.ActiveView).toBe('archive');
    expect(comp.ActiveChannelID).toBe('ch-outlook');
    expect(comp.SelectedThreadID).toBe('thr-42');
    expect(comp.ExplicitQueryParams).toEqual({
      View: true,
      Channel: true,
      Thread: true,
      Scheduling: false,
    });
    expect(notifyLoadCompleteSpy).toHaveBeenCalledTimes(2);
  });

  it('round-trips query params on OnViewStateChanged and handles popstate/deeplink OnQueryParamsChanged', () => {
    comp.ngOnInit();

    comp.OnViewStateChanged(new InboxViewStateChangedEventArgs('snoozed', 'ch-teams', 'thr-99'));
    expect(updateQueryParamsSpy).toHaveBeenCalledWith({
      view: 'snoozed',
      channel: 'ch-teams',
      account: null,
      thread: 'thr-99',
      schedView: null,
    });

    // Returning to default 'inbox' clears view param to null
    comp.OnViewStateChanged(new InboxViewStateChangedEventArgs('inbox', null, null));
    expect(updateQueryParamsSpy).toHaveBeenLastCalledWith({
      view: null,
      channel: null,
      account: null,
      thread: null,
      schedView: null,
    });

    // Deep link & popstate synchronize state into the child workspace
    comp.OnQueryParamsChanged({ view: 'starred', channel: 'ch-1', thread: 'thr-deep' }, 'deeplink');
    expect(comp.ActiveView).toBe('starred');
    expect(comp.ActiveChannelID).toBe('ch-1');
    expect(comp.SelectedThreadID).toBe('thr-deep');
    expect(comp.workspace.ApplyNavigationState).toHaveBeenCalledWith({
      View: 'starred',
      ChannelTypeID: 'ch-1',
      AccountID: null,
      SelectedThreadID: 'thr-deep',
    });

    comp.OnQueryParamsChanged({ view: 'sent' }, 'popstate');
    expect(comp.ActiveView).toBe('sent');
    expect(comp.ActiveChannelID).toBeNull();
    expect(comp.SelectedThreadID).toBeNull();

    // Switching to Calendar clears thread query param so round-trip never feeds a stale thread back into Calendar
    comp.OnViewStateChanged(new InboxViewStateChangedEventArgs('calendar', null, 'thr-99'));
    expect(comp.ActiveView).toBe('calendar');
    expect(comp.SelectedThreadID).toBeNull();
    expect(updateQueryParamsSpy).toHaveBeenLastCalledWith({
      view: 'calendar',
      channel: null,
      thread: null,
      schedView: null,
    });

    // Even a dirty deep link (?view=calendar&thread=thr-99) clears SelectedThreadID before calling ApplyNavigationState
    comp.OnQueryParamsChanged({ view: 'calendar', thread: 'thr-99' }, 'deeplink');
    expect(comp.ActiveView).toBe('calendar');
    expect(comp.SelectedThreadID).toBeNull();
    expect(comp.workspace.ApplyNavigationState).toHaveBeenLastCalledWith({
      View: 'calendar',
      ChannelTypeID: null,
      SelectedThreadID: null,
    });
  });

  it('round-trips Scheduling query params cleanly across Inbox <-> Calendar <-> Scheduling transitions and deep links', () => {
    comp.ngOnInit();

    // Entering Scheduling sets ?view=scheduling and clears thread
    comp.OnSchedulingModeChanged({ Open: true, SubView: 'team' });
    expect(comp.SchedulingOpen).toBe(true);
    expect(updateQueryParamsSpy).toHaveBeenLastCalledWith({
      view: 'scheduling',
      schedView: null,
      thread: null,
    });

    // Background Inbox refresh while Scheduling is active must NOT clobber ?view=scheduling
    const callCount = updateQueryParamsSpy.mock.calls.length;
    comp.OnViewStateChanged(new InboxViewStateChangedEventArgs('inbox', null, 'thr-1'));
    expect(updateQueryParamsSpy.mock.calls.length).toBe(callCount);

    // Exiting Scheduling directly to Calendar updates ActiveView and URL atomically
    comp.OnSchedulingModeChanged({ Open: false, SubView: 'team', TargetView: 'calendar' });
    expect(comp.SchedulingOpen).toBe(false);
    expect(comp.ActiveView).toBe('calendar');
    expect(comp.SelectedThreadID).toBeNull();
    expect(updateQueryParamsSpy).toHaveBeenLastCalledWith({
      view: 'calendar',
      channel: null,
      schedView: null,
      thread: null,
    });

    // Re-entering Scheduling with booking subview, then exiting directly to Inbox
    comp.OnSchedulingModeChanged({ Open: true, SubView: 'booking' });
    expect(updateQueryParamsSpy).toHaveBeenLastCalledWith({
      view: 'scheduling',
      schedView: 'booking',
      thread: null,
    });
    comp.OnSchedulingModeChanged({ Open: false, SubView: 'booking', TargetView: 'inbox' });
    expect(comp.SchedulingOpen).toBe(false);
    expect(comp.ActiveView).toBe('inbox');
    expect(updateQueryParamsSpy).toHaveBeenLastCalledWith({
      view: null,
      channel: null,
      thread: 'thr-1',
      schedView: null,
    });

    // Deep link / popstate to ?view=scheduling&schedView=booking syncs Scheduling without stomping via ApplyNavigationState
    comp.workspace.ApplyNavigationState.mockClear();
    comp.OnQueryParamsChanged({ view: 'scheduling', schedView: 'booking' }, 'deeplink');
    expect(comp.SchedulingOpen).toBe(true);
    expect(comp.SchedulingSubView).toBe('booking');
    expect(comp.workspace.SyncSchedulingStateFromHost).toHaveBeenLastCalledWith(true, 'booking');
    expect(comp.workspace.ApplyNavigationState).not.toHaveBeenCalled();

    // Popstate back to ?view=calendar exits Scheduling, preserves last Booking subview (Astra M1), and applies calendar state
    comp.OnQueryParamsChanged({ view: 'calendar' }, 'popstate');
    expect(comp.SchedulingOpen).toBe(false);
    expect(comp.ActiveView).toBe('calendar');
    expect(comp.SchedulingSubView).toBe('booking');
    expect(comp.workspace.SyncSchedulingStateFromHost).toHaveBeenLastCalledWith(false, 'booking');
    expect(comp.workspace.ApplyNavigationState).toHaveBeenLastCalledWith({
      View: 'calendar',
      ChannelTypeID: null,
      SelectedThreadID: null,
    });

    // Astra R5-M5 & R6-M3: Fresh Scheduling deep link with explicit channel honors rawChannel and syncs workspace
    comp.workspace.ApplyNavigationState.mockClear();
    comp.OnQueryParamsChanged({ view: 'scheduling', schedView: 'booking', channel: 'ch-teams' }, 'deeplink');
    expect(comp.SchedulingOpen).toBe(true);
    expect(comp.SchedulingSubView).toBe('booking');
    expect(comp.ActiveChannelID).toBe('ch-teams');
    expect(comp.ExplicitQueryParams.Channel).toBe(true);
    expect(comp.workspace.ApplyNavigationState).toHaveBeenLastCalledWith({
      ChannelTypeID: 'ch-teams',
    });

    // Astra R6-M2: Scheduling-to-Scheduling popstate channel change updates channel & syncs workspace
    comp.workspace.ApplyNavigationState.mockClear();
    comp.OnQueryParamsChanged({ view: 'scheduling', schedView: 'booking', channel: 'ch-outlook' }, 'popstate');
    expect(comp.SchedulingOpen).toBe(true);
    expect(comp.ActiveChannelID).toBe('ch-outlook');
    expect(comp.workspace.ApplyNavigationState).toHaveBeenLastCalledWith({
      ChannelTypeID: 'ch-outlook',
    });
  });

  it('restores the selected thread and channel after a Scheduling URL echo (Astra H1)', () => {
    comp.ngOnInit();
    comp.OnViewStateChanged(
      new InboxViewStateChangedEventArgs('inbox', 'ch-outlook', 'thread-2'),
    );
    comp.OnSchedulingModeChanged({ Open: true, SubView: 'team' });
    // Synchronous/reactive query-param echo delivers { view: 'scheduling' } without thread
    comp.OnQueryParamsChanged({ view: 'scheduling' }, 'popstate');
    expect(comp.SelectedThreadID).toBe('thread-2');

    comp.OnSchedulingModeChanged({
      Open: false,
      SubView: 'team',
      TargetView: 'inbox',
    });
    expect(comp.SelectedThreadID).toBe('thread-2');
    expect(updateQueryParamsSpy).toHaveBeenLastCalledWith({
      view: null,
      channel: 'ch-outlook',
      thread: 'thread-2',
      schedView: null,
    });

    // Astra R3-H2: TargetChannelID from hydrated workspace flows atomically into Explorer URL on exit
    comp.OnSchedulingModeChanged({ Open: true, SubView: 'team' });
    comp.OnSchedulingModeChanged({
      Open: false,
      SubView: 'team',
      TargetView: 'starred',
      TargetChannelID: 'ch-hydrated',
      TargetThreadID: 'thread-9',
    });
    expect(comp.ActiveView).toBe('starred');
    expect(comp.ActiveChannelID).toBe('ch-hydrated');
    expect(comp.SelectedThreadID).toBe('thread-9');
    expect(updateQueryParamsSpy).toHaveBeenLastCalledWith({
      view: 'starred',
      channel: 'ch-hydrated',
      thread: 'thread-9',
      schedView: null,
    });
  });

  it('routes RecordOpenRequested to NavigationService.OpenEntityRecord and OpenConnectedAccountsRequested to My Connected Accounts', async () => {
    await comp.OnRecordOpenRequested(new RecordOpenRequestedEventArgs('MJ: Companies', 'comp-123'));
    expect(mockNavigationService.OpenEntityRecord).toHaveBeenCalledTimes(1);
    expect(mockNavigationService.OpenEntityRecord.mock.calls[0]?.[0]).toBe('MJ: Companies');
    expect(mockNavigationService.OpenEntityRecord.mock.calls[0]?.[2]).toBeUndefined();

    await comp.OnRecordOpenRequested(new RecordOpenRequestedEventArgs('MJ: Companies', 'comp-123', 'ent-companies', true));
    expect(mockNavigationService.OpenEntityRecord).toHaveBeenCalledTimes(2);
    expect(mockNavigationService.OpenEntityRecord.mock.calls[1]?.[2]).toEqual({ forceNewTab: true });

    await comp.OnOpenConnectedAccountsRequested(
      new OpenConnectedAccountsRequestedEventArgs('EmptyOnboarding'),
    );
    expect(mockNavigationService.SwitchToApp).toHaveBeenCalledWith(
      '8FE5E5AC-46AD-4101-BE62-CF48F0C639B1',
      'Connected Accounts',
    );
  });

  it('uses the artifact viewer and preserves file and Canon record navigation when a pane is unavailable', async () => {
    await comp.OnRecordOpenRequested(new RecordOpenRequestedEventArgs('MJ: Artifacts', 'manual', null, true));
    expect(mockNavigationService.OpenArtifact).toHaveBeenCalledWith('manual', undefined, { forceNewTab: true });
    for (const entity of ['MJ: Files', 'MJ: Graph Concepts']) {
      await comp.OnRecordOpenRequested(new RecordOpenRequestedEventArgs(entity, 'record'));
      expect(mockNavigationService.OpenEntityRecord).toHaveBeenLastCalledWith(entity, expect.anything(), undefined);
    }
  });

  it('publishes read-only agent context and registers only safe navigational client tools', async () => {
    comp.ngOnInit();
    comp.ngAfterViewInit();

    expect(mockNavigationService.SetAgentClientTools).toHaveBeenCalledTimes(1);
    const tools = mockNavigationService.SetAgentClientTools.mock.calls[0]?.[1] as Array<{
      Name: string;
      Handler: (params: Record<string, unknown>) => Promise<{ Success: boolean }>;
    }>;
    expect(tools.map((t) => t.Name)).toEqual([
      'SwitchInboxView',
      'RefreshInbox',
      'OpenConnectedAccounts',
    ]);

    const switchTool = tools.find((t) => t.Name === 'SwitchInboxView')!;
    const res = await switchTool.Handler({ view: 'needsReply' });
    expect(res.Success).toBe(true);
    expect(comp.ActiveView).toBe('needsReply');
    expect(comp.workspace.ApplyNavigationState).toHaveBeenCalledWith({ View: 'needsReply' });

    const sampleData: InboxWorkspaceData = {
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
    };
    comp.OnWorkspaceLoaded(sampleData);
    expect(mockNavigationService.SetAgentContext).toHaveBeenCalled();
  });
});
