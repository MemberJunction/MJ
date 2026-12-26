import { describe, expect, it, vi } from 'vitest';
import {
  BuildTargetBindingKey,
  ConnectedAccountBindingsBatcher,
  CountScopeDelta,
  EvaluateAgentRecommendation,
  GroupDrawerAgents,
  GroupDrawerApplications,
  IdsEqual,
  NormalizeIdKey,
  ProjectVisibleScopes,
  SelectAllScopes,
  SummarizeScopeSelection,
  ToggleScopeSelection,
  UnselectAllScopes,
  type BatchableBindingEntry,
  type BindingChangeOperation,
  type BindingTargetDescriptor,
  type ConnectedAccountDescriptor,
  type ConnectedAccountScopeItem,
  type TargetBindingState,
} from '../index.js';

const M365_SCOPES: ConnectedAccountScopeItem[] = [
  { Scope: 'User.Read', Label: 'Profile' },
  { Scope: 'Mail.Read', Label: 'Mail (Read Only)' },
  { Scope: 'Mail.Send', Label: 'Mail (Send)' },
  { Scope: 'Calendars.ReadWrite', Label: 'Calendar (Read & Write)' },
  { Scope: 'OnlineMeetings.ReadWrite', Label: 'Teams Meetings' },
];

const M365_ACCOUNT: ConnectedAccountDescriptor = {
  AccountId: '48AB30EF-A276-4296-A6CB-2FDE7DADFA85',
  ProviderName: 'Microsoft 365',
  ProviderCode: 'microsoft365',
  ProviderCategory: 'Productivity',
  IdentitySummary: 'amith@bluecypress.io',
  Status: 'Connected',
  AvailableScopes: M365_SCOPES,
};

describe('L0 id-compare', () => {
  it('compares RFC-4122 UUIDs case-insensitively while preserving exact case on non-UUIDs', () => {
    expect(
      IdsEqual('48AB30EF-A276-4296-A6CB-2FDE7DADFA85', '48ab30ef-a276-4296-a6cb-2fde7dadfa85'),
    ).toBe(true);
    expect(IdsEqual('CustomKey', 'customkey')).toBe(false);
    expect(NormalizeIdKey('48AB30EF-A276-4296-A6CB-2FDE7DADFA85')).toBe(
      '48ab30ef-a276-4296-a6cb-2fde7dadfa85',
    );
  });
});

describe('L0 Scope Projection & Transitions', () => {
  it('projects null (All scopes) as all available scopes checked and smoothly transitions on uncheck', () => {
    expect(ProjectVisibleScopes(null, M365_SCOPES)).toEqual([
      'User.Read',
      'Mail.Read',
      'Mail.Send',
      'Calendars.ReadWrite',
      'OnlineMeetings.ReadWrite',
    ]);
    expect(SummarizeScopeSelection(null, M365_SCOPES)).toEqual({
      Mode: 'all',
      SelectedCount: 5,
      TotalCount: 5,
      BadgeText: 'All 5 scopes',
    });

    const afterUncheck = ToggleScopeSelection(null, 'Mail.Send', M365_SCOPES);
    expect(afterUncheck).toEqual([
      'User.Read',
      'Mail.Read',
      'Calendars.ReadWrite',
      'OnlineMeetings.ReadWrite',
    ]);
    expect(SummarizeScopeSelection(afterUncheck, M365_SCOPES)).toEqual({
      Mode: 'custom',
      SelectedCount: 4,
      TotalCount: 5,
      BadgeText: 'Custom (4 of 5)',
    });

    // Re-checking the last unchecked scope collapses cleanly back to `null` ("All scopes")
    const backToAll = ToggleScopeSelection(afterUncheck, 'Mail.Send', M365_SCOPES);
    expect(backToAll).toBeNull();
    expect(CountScopeDelta(null, backToAll, M365_SCOPES)).toBe(0);
  });

  it('supports SelectAllScopes (null) and UnselectAllScopes ([]) fail-closed', () => {
    expect(SelectAllScopes()).toBeNull();
    const empty = UnselectAllScopes();
    expect(empty).toEqual([]);
    expect(SummarizeScopeSelection(empty, M365_SCOPES)).toEqual({
      Mode: 'none',
      SelectedCount: 0,
      TotalCount: 5,
      BadgeText: 'No scopes (0 of 5)',
    });
    expect(CountScopeDelta(null, empty, M365_SCOPES)).toBe(5);
  });
});

describe('L0 Smart 3-Tier Agent Grouping & Recommendations', () => {
  const agents: BindingTargetDescriptor[] = [
    {
      Id: '11111111-1111-4111-8111-111111111111',
      Kind: 'agent',
      Name: 'Pepper',
      Subtitle: 'Personal executive assistant',
      IsPersonal: true,
      OwnerUserId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      ActionNames: ['Read Outlook Mail', 'Schedule Meeting'],
    },
    {
      Id: '22222222-2222-4222-8222-222222222222',
      Kind: 'agent',
      Name: 'Chief of Staff',
      Subtitle: 'Executive briefing & calendar coordination',
      IsPersonal: false,
    },
    {
      Id: '33333333-3333-4333-8333-333333333333',
      Kind: 'agent',
      Name: 'Inbox Triage Agent',
      Subtitle: 'Categorizes priority Outlook email threads',
      IsPersonal: false,
    },
    {
      Id: '44444444-4444-4444-8444-444444444444',
      Kind: 'agent',
      Name: 'SQL Query Optimizer',
      Subtitle: 'Reviews SQL execution plans',
      IsPersonal: false,
    },
  ];

  it('pins bound agents first, recommends personal + provider-relevant agents, and isolates others', () => {
    const bindingsMap = new Map<string, TargetBindingState>([
      [
        BuildTargetBindingKey('agent', agents[0]!.Id),
        {
          TargetId: agents[0]!.Id,
          Kind: 'agent',
          BindingId: 'bind-1',
          IsBound: true,
          IsEnabled: true,
          AllowedScopes: null,
        },
      ],
    ]);

    const grouped = GroupDrawerAgents({
      Agents: agents,
      BindingsByKey: bindingsMap,
      Account: M365_ACCOUNT,
      CurrentUserId: 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA',
      SearchQuery: '',
    });

    expect(grouped.Bound.map((i) => i.Target.Name)).toEqual(['Pepper']);
    expect(grouped.Recommended.map((i) => i.Target.Name)).toEqual([
      'Chief of Staff',
      'Inbox Triage Agent',
    ]);
    expect(grouped.Other.map((i) => i.Target.Name)).toEqual(['SQL Query Optimizer']);
    expect(grouped.TotalCount).toBe(4);
    expect(grouped.TotalBoundCount).toBe(1);

    const pepperEval = EvaluateAgentRecommendation(
      agents[0]!,
      M365_ACCOUNT,
      'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA',
    );
    expect(pepperEval.IsRecommended).toBe(true);
    expect(pepperEval.Reasons[0]).toEqual({ Label: 'Your personal agent', Kind: 'personal' });
    expect(pepperEval.Reasons.some((r) => r.Label === 'Uses Mail & Calendar')).toBe(true);
  });

  it('filters across all tiers when searching and groups applications cleanly', () => {
    const grouped = GroupDrawerAgents({
      Agents: agents,
      BindingsByKey: new Map(),
      Account: M365_ACCOUNT,
      CurrentUserId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      SearchQuery: 'sql',
    });
    expect(grouped.HasSearchQuery).toBe(true);
    expect(grouped.Bound).toHaveLength(0);
    expect(grouped.Recommended).toHaveLength(0);
    expect(grouped.Other.map((i) => i.Target.Name)).toEqual(['SQL Query Optimizer']);

    const apps: BindingTargetDescriptor[] = [
      { Id: 'app-1', Kind: 'application', Name: 'Work Surfaces' },
      { Id: 'app-2', Kind: 'application', Name: 'CRM Sync' },
    ];
    const appBindings = new Map<string, TargetBindingState>([
      [
        BuildTargetBindingKey('application', 'app-1'),
        {
          TargetId: 'app-1',
          Kind: 'application',
          BindingId: 'bind-app-1',
          IsBound: true,
          IsEnabled: true,
          AllowedScopes: null,
        },
      ],
    ]);
    const groupedApps = GroupDrawerApplications({
      Applications: apps,
      BindingsByKey: appBindings,
      SearchQuery: '',
    });
    expect(groupedApps.Bound.map((i) => i.Target.Name)).toEqual(['Work Surfaces']);
    expect(groupedApps.Available.map((i) => i.Target.Name)).toEqual(['CRM Sync']);
  });
});

describe('L0 ConnectedAccountBindingsBatcher (2.0s Debounced Batch Engine)', () => {
  function makeInitialEntries(): BatchableBindingEntry[] {
    return [
      {
        Key: 'agent:a1',
        Kind: 'agent',
        AccountId: 'acc-1',
        TargetId: 'a1',
        BindingId: 'bind-1',
        IsBound: true,
        IsEnabled: true,
        AllowedScopes: null,
        AvailableScopes: M365_SCOPES,
      },
      {
        Key: 'agent:a2',
        Kind: 'agent',
        AccountId: 'acc-1',
        TargetId: 'a2',
        BindingId: null,
        IsBound: false,
        IsEnabled: true,
        AllowedScopes: null,
        AvailableScopes: M365_SCOPES,
      },
    ];
  }

  it('debounces rapid multi-clicks into ONE batched commit after 2,000ms and emits countdown ticks', async () => {
    vi.useFakeTimers();
    const statuses: string[] = [];
    const committedOps: Array<readonly BindingChangeOperation[]> = [];

    const batcher = new ConnectedAccountBindingsBatcher({
      InitialEntries: makeInitialEntries(),
      DebounceMs: 2000,
      TickIntervalMs: 100,
      OnCommit: async (ops) => {
        committedOps.push(ops);
        return {
          Success: true,
          UpdatedBindingIds: new Map([['agent:a2', 'bind-new-2']]),
        };
      },
      OnStatusChange: (snap) => {
        statuses.push(`${snap.Status}:${snap.PendingChangeCount}:${Math.round(snap.RemainingMs)}`);
      },
    });

    // Click 1: uncheck 1 scope on a1
    batcher.Mutate((draft) => {
      const a1 = draft.get('agent:a1')!;
      a1.AllowedScopes = ToggleScopeSelection(a1.AllowedScopes, 'Mail.Send', M365_SCOPES);
    });
    await vi.advanceTimersByTimeAsync(1200);
    expect(committedOps).toHaveLength(0);

    // Click 2 at 1.2s resets the 2.0s timer: bind a2
    batcher.Mutate((draft) => {
      const a2 = draft.get('agent:a2')!;
      a2.IsBound = true;
      a2.IsEnabled = true;
      a2.AllowedScopes = null;
    });
    await vi.advanceTimersByTimeAsync(1200);
    expect(committedOps).toHaveLength(0); // Still waiting because timer reset!

    // Finish remaining 800ms -> commits BOTH edits in 1 batch!
    await vi.advanceTimersByTimeAsync(850);
    expect(committedOps).toHaveLength(1);
    expect(committedOps[0]).toHaveLength(2);
    expect(batcher.GetSnapshot().Status).toBe('saved');
    expect(batcher.GetSnapshot().BatchesSavedCount).toBe(1);
    expect(batcher.GetDraftEntry('agent:a2')?.BindingId).toBe('bind-new-2');
    expect(statuses.some((s) => s.startsWith('pending:2:'))).toBe(true);

    batcher.Destroy();
    vi.useRealTimers();
  });

  it('reverts unsaved changes cleanly on UndoPending() and handles partial failures without duplicate retry', async () => {
    let failA2 = true;
    const seenBatches: string[][] = [];

    const batcher = new ConnectedAccountBindingsBatcher({
      InitialEntries: makeInitialEntries(),
      DebounceMs: 2000,
      OnCommit: async (ops) => {
        seenBatches.push(ops.map((o) => `${o.Action}:${o.Key}`));
        if (failA2) {
          return {
            Success: false,
            ErrorMessage: 'Permission denied for agent:a2',
            CommittedOperationKeys: ['agent:a1'],
            UpdatedBindingIds: new Map([['agent:a1', 'bind-1']]),
          };
        }
        return {
          Success: true,
          UpdatedBindingIds: new Map([['agent:a2', 'bind-2-saved']]),
        };
      },
    });

    // Mutate both a1 (pause) and a2 (bind)
    batcher.Mutate((draft) => {
      draft.get('agent:a1')!.IsEnabled = false;
      draft.get('agent:a2')!.IsBound = true;
    });

    const firstOk = await batcher.FlushNow();
    expect(firstOk).toBe(false);
    expect(batcher.GetSnapshot().Status).toBe('error');
    expect(batcher.GetSnapshot().ErrorMessage).toContain('Permission denied');
    // a1 was committed partially, so ONLY a2 remains pending!
    expect(batcher.GetPendingOperations().map((o) => o.Key)).toEqual(['agent:a2']);

    // Retry commits ONLY agent:a2 (never re-submits agent:a1!)
    failA2 = false;
    const retryOk = await batcher.FlushNow();
    expect(retryOk).toBe(true);
    expect(seenBatches).toEqual([
      ['update:agent:a1', 'bind:agent:a2'],
      ['bind:agent:a2'],
    ]);
    expect(batcher.GetSnapshot().Status).toBe('saved');

    // Now test UndoPending
    batcher.Mutate((draft) => {
      draft.get('agent:a2')!.IsBound = false;
    });
    expect(batcher.GetPendingOperations()).toHaveLength(1);
    batcher.UndoPending();
    expect(batcher.GetPendingOperations()).toHaveLength(0);
    expect(batcher.GetDraftEntry('agent:a2')?.IsBound).toBe(true);
    expect(batcher.GetSnapshot().Status).toBe('saved');

    batcher.Destroy();
  });

  it('preserves edits made while an in-flight commit is running and schedules a follow-up batch', async () => {
    vi.useFakeTimers();
    let resolveFirst!: () => void;
    let commitCalls = 0;

    const batcher = new ConnectedAccountBindingsBatcher({
      InitialEntries: makeInitialEntries(),
      DebounceMs: 2000,
      OnCommit: async () => {
        commitCalls += 1;
        if (commitCalls === 1) {
          await new Promise<void>((resolve) => {
            resolveFirst = resolve;
          });
        }
        return { Success: true };
      },
    });

    batcher.Mutate((draft) => {
      draft.get('agent:a1')!.IsEnabled = false;
    });
    const flushPromise = batcher.FlushNow();
    expect(batcher.GetSnapshot().Status).toBe('saving');

    // User clicks another edit MID-SAVE!
    batcher.Mutate((draft) => {
      draft.get('agent:a2')!.IsBound = true;
    });

    resolveFirst();
    await flushPromise;

    // First edit committed; second edit is still pending and scheduled for next batch!
    expect(batcher.GetPendingOperations().map((o) => o.Key)).toEqual(['agent:a2']);
    expect(batcher.GetSnapshot().Status).toBe('pending');

    await vi.advanceTimersByTimeAsync(2050);
    expect(commitCalls).toBe(2);
    expect(batcher.GetSnapshot().Status).toBe('saved');

    batcher.Destroy();
    vi.useRealTimers();
  });
});
