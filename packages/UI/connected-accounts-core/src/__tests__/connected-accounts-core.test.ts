import { describe, expect, it, vi } from 'vitest';
import {
  BuildDisplayScopeCatalog,
  BuildScopedBindingKey,
  BuildTargetBindingKey,
  ComputeBindingDiffOperations,
  ConnectedAccountBindingsBatcher,
  CountScopeDelta,
  EvaluateAgentRecommendation,
  GroupDrawerAgents,
  GroupDrawerApplications,
  IdsEqual,
  MAX_BINDING_SCOPES,
  NormalizeIdKey,
  ParseStrictBindingAllowedScopes,
  ProjectVisibleScopes,
  SelectAllScopes,
  SummarizeScopeSelection,
  ToggleScopeSelection,
  UnselectAllScopes,
  ValidateAllowedScopes,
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
  IdentitySummary: 'alex.morgan@northstar.example',
  Status: 'Connected',
  AvailableScopes: M365_SCOPES,
};

describe('L0 id-compare', () => {
  it('compares RFC-4122 UUIDs case-insensitively and scopes keys by account+kind+target', () => {
    expect(
      IdsEqual('48AB30EF-A276-4296-A6CB-2FDE7DADFA85', '48ab30ef-a276-4296-a6cb-2fde7dadfa85'),
    ).toBe(true);
    expect(IdsEqual('CustomKey', 'customkey')).toBe(false);
    expect(NormalizeIdKey('48AB30EF-A276-4296-A6CB-2FDE7DADFA85')).toBe(
      '48ab30ef-a276-4296-a6cb-2fde7dadfa85',
    );
    expect(
      BuildScopedBindingKey('48AB30EF-A276-4296-A6CB-2FDE7DADFA85', 'agent', 'A1'),
    ).toBe('48ab30ef-a276-4296-a6cb-2fde7dadfa85|agent:A1');
    expect(BuildScopedBindingKey('acc-1', 'agent', 'a1')).not.toBe(
      BuildScopedBindingKey('acc-2', 'agent', 'a1'),
    );
  });
});

describe('L0 Scope Validation, Projection & Transitions', () => {
  it('projects null (All scopes) as all available scopes checked and preserves explicit vs wildcard distinction', () => {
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

    const afterUncheck = ToggleScopeSelection(null, 'Mail.Send', M365_SCOPES, true);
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

    // When allowCollapseToAll is false (explicit baseline), checking the last scope keeps an explicit array
    // so it NEVER silently widens to wildcard `null`.
    const explicitFull = ToggleScopeSelection(afterUncheck, 'Mail.Send', M365_SCOPES, false);
    expect(explicitFull).toHaveLength(5);
    expect(CountScopeDelta(null, explicitFull, M365_SCOPES)).toBe(1);

    // When allowCollapseToAll is true (reverting an uncommitted uncheck from null baseline), collapses back to null.
    const backToAll = ToggleScopeSelection(afterUncheck, 'Mail.Send', M365_SCOPES, true);
    expect(backToAll).toBeNull();
    expect(CountScopeDelta(null, backToAll, M365_SCOPES)).toBe(0);
  });

  it('supports SelectAllScopes (null), UnselectAllScopes ([]), duplicate catalog entries, and out-of-catalog scopes', () => {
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

    const dupCatalog = [...M365_SCOPES, { Scope: 'mail.read', Label: 'Duplicate Mail' }];
    const displayWithExtra = BuildDisplayScopeCatalog(['Mail.Read', 'Custom.Extra'], dupCatalog);
    expect(displayWithExtra.map((s) => s.Scope)).toContain('Custom.Extra');
    expect(SummarizeScopeSelection(['Mail.Read', 'Custom.Extra'], dupCatalog)).toEqual({
      Mode: 'custom',
      SelectedCount: 2,
      TotalCount: 6,
      BadgeText: 'Custom (2 of 6)',
    });
  });

  it('strictly validates and parses AllowedScopesJSON with backend parity (rejects corrupt/wildcards/prototype keys)', () => {
    expect(ParseStrictBindingAllowedScopes(null)).toEqual({ Valid: true, Scopes: null });
    expect(ParseStrictBindingAllowedScopes('   ')).toEqual({ Valid: true, Scopes: null });
    expect(ParseStrictBindingAllowedScopes('[]')).toEqual({ Valid: true, Scopes: [] });
    expect(ParseStrictBindingAllowedScopes('["Mail.Read","Mail.Send"]')).toEqual({
      Valid: true,
      Scopes: ['Mail.Read', 'Mail.Send'],
    });

    // All backend-denied corrupt inputs MUST fail validation and NEVER widen to all scopes
    expect(ParseStrictBindingAllowedScopes('not-json').Valid).toBe(false);
    expect(ParseStrictBindingAllowedScopes('{"Mail.Read":true}').Valid).toBe(false);
    expect(ParseStrictBindingAllowedScopes('["*"]').Valid).toBe(false);
    expect(ParseStrictBindingAllowedScopes('["Mail.Read,Mail.Send"]').Valid).toBe(false);
    expect(ParseStrictBindingAllowedScopes('["Mail Read"]').Valid).toBe(false);
    expect(ParseStrictBindingAllowedScopes('["__proto__"]').Valid).toBe(false);
    expect(ParseStrictBindingAllowedScopes('["constructor"]').Valid).toBe(false);
    expect(ParseStrictBindingAllowedScopes('[123]').Valid).toBe(false);
    const overLimit = Array.from({ length: MAX_BINDING_SCOPES + 1 }, (_, i) => `Scope.${i}`);
    expect(ParseStrictBindingAllowedScopes(JSON.stringify(overLimit)).Valid).toBe(false);
    expect(ValidateAllowedScopes(overLimit).Valid).toBe(false);
    expect(ValidateAllowedScopes(['*']).Valid).toBe(false);
    expect(ValidateAllowedScopes(['a'.repeat(256)]).Valid).toBe(false);
    expect(ValidateAllowedScopes(['Mail.Read']).Valid).toBe(true);
    expect(ValidateAllowedScopes(null).Valid).toBe(true);
    expect(SummarizeScopeSelection([], M365_SCOPES, true)).toEqual({
      Mode: 'invalid',
      SelectedCount: 0,
      TotalCount: 5,
      BadgeText: 'Invalid scopes (denied)',
    });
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

describe('L0 ConnectedAccountBindingsBatcher (Debounced Batch Engine & Concurrency Guards)', () => {
  function makeInitialEntries(accountId = 'acc-1'): BatchableBindingEntry[] {
    return [
      {
        Key: BuildScopedBindingKey(accountId, 'agent', 'a1'),
        Kind: 'agent',
        AccountId: accountId,
        TargetId: 'a1',
        BindingId: 'bind-1',
        IsBound: true,
        IsEnabled: true,
        AllowedScopes: null,
        AvailableScopes: M365_SCOPES,
      },
      {
        Key: BuildScopedBindingKey(accountId, 'agent', 'a2'),
        Kind: 'agent',
        AccountId: accountId,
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
    const k1 = BuildScopedBindingKey('acc-1', 'agent', 'a1');
    const k2 = BuildScopedBindingKey('acc-1', 'agent', 'a2');

    const batcher = new ConnectedAccountBindingsBatcher({
      InitialEntries: makeInitialEntries(),
      DebounceMs: 2000,
      TickIntervalMs: 100,
      OnCommit: async (ops) => {
        committedOps.push(ops);
        return {
          Success: true,
          UpdatedBindingIds: new Map([[k2, 'bind-new-2']]),
        };
      },
      OnStatusChange: (snap) => {
        statuses.push(`${snap.Status}:${snap.PendingChangeCount}:${Math.round(snap.RemainingMs)}`);
      },
    });

    batcher.Mutate((draft) => {
      const a1 = draft.get(k1)!;
      a1.AllowedScopes = ToggleScopeSelection(a1.AllowedScopes, 'Mail.Send', M365_SCOPES, true);
    });
    await vi.advanceTimersByTimeAsync(1200);
    expect(committedOps).toHaveLength(0);

    batcher.Mutate((draft) => {
      const a2 = draft.get(k2)!;
      a2.IsBound = true;
      a2.IsEnabled = true;
      a2.AllowedScopes = null;
    });
    await vi.advanceTimersByTimeAsync(1200);
    expect(committedOps).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(850);
    expect(committedOps).toHaveLength(1);
    expect(committedOps[0]).toHaveLength(2);
    expect(batcher.GetSnapshot().Status).toBe('saved');
    expect(batcher.GetSnapshot().BatchesSavedCount).toBe(1);
    expect(batcher.GetDraftEntry(k2)?.BindingId).toBe('bind-new-2');
    expect(statuses.some((s) => s.startsWith('pending:2:'))).toBe(true);

    batcher.Destroy();
    vi.useRealTimers();
  });

  it('serializes concurrent FlushNow() calls so follow-up edits are NEVER double-committed (H1)', async () => {
    const k1 = BuildScopedBindingKey('acc-1', 'agent', 'a1');
    const k2 = BuildScopedBindingKey('acc-1', 'agent', 'a2');
    let releaseFirst!: () => void;
    let releaseSecond!: () => void;
    const batches: string[][] = [];

    const batcher = new ConnectedAccountBindingsBatcher({
      InitialEntries: makeInitialEntries(),
      OnCommit: async (ops) => {
        batches.push(ops.map((o) => `${o.Action}:${o.TargetId}`));
        if (batches.length === 1) {
          await new Promise<void>((r) => {
            releaseFirst = r;
          });
        } else if (batches.length === 2) {
          await new Promise<void>((r) => {
            releaseSecond = r;
          });
        }
        return { Success: true };
      },
    });

    batcher.Mutate((d) => {
      d.get(k1)!.IsEnabled = false;
    });
    const f1 = batcher.FlushNow();

    // Mid-save edit + TWO concurrent FlushNow() waiters!
    batcher.Mutate((d) => {
      d.get(k2)!.IsBound = true;
    });
    const f2 = batcher.FlushNow();
    const f3 = batcher.FlushNow();

    releaseFirst();
    await f1;
    // Wait a tick for f2 to start commit #2 while f3 re-enters while(activeFlushPromise)
    await Promise.resolve();
    releaseSecond();
    const [ok2, ok3] = await Promise.all([f2, f3]);

    expect(ok2).toBe(true);
    expect(ok3).toBe(true);
    expect(batches).toEqual([['update:a1'], ['bind:a2']]);
    batcher.Destroy();
  });

  it('discards stale in-flight commits after forced SyncBaseline epoch change (C1)', async () => {
    const oldKey = BuildScopedBindingKey('acc-1', 'agent', 'agent-old');
    const newKey = BuildScopedBindingKey('acc-1', 'agent', 'agent-new');
    let releaseCommit!: () => void;
    const batches: Array<readonly BindingChangeOperation[]> = [];

    const batcher = new ConnectedAccountBindingsBatcher({
      InitialEntries: [
        {
          Key: oldKey,
          Kind: 'agent',
          AccountId: 'acc-1',
          TargetId: 'agent-old',
          BindingId: null,
          IsBound: false,
          IsEnabled: true,
          AllowedScopes: null,
          AvailableScopes: M365_SCOPES,
        },
      ],
      OnCommit: async (ops) => {
        batches.push(ops);
        await new Promise<void>((r) => {
          releaseCommit = r;
        });
        return {
          Success: true,
          UpdatedBindingIds: new Map([[oldKey, 'bind-old-created']]),
        };
      },
    });

    batcher.Mutate((d) => {
      d.get(oldKey)!.IsBound = true;
    });
    const inflight = batcher.FlushNow();

    // Switch to a different agent while old commit is still in flight
    batcher.SyncBaseline(
      [
        {
          Key: newKey,
          Kind: 'agent',
          AccountId: 'acc-1',
          TargetId: 'agent-new',
          BindingId: 'bind-new-existing',
          IsBound: true,
          IsEnabled: true,
          AllowedScopes: null,
          AvailableScopes: M365_SCOPES,
        },
      ],
      true,
    );

    releaseCommit();
    await inflight;

    // New agent's state must be completely untouched: zero pending ops, original BindingId intact!
    expect(batcher.GetPendingOperations()).toHaveLength(0);
    expect(batcher.GetDraftEntry(newKey)?.BindingId).toBe('bind-new-existing');
    expect(batcher.GetDraftEntry(oldKey)).toBeUndefined();
    expect(batches).toHaveLength(1);
    batcher.Destroy();
  });

  it('sets ScopesChanged=false for Pause/Resume and preserves corrupt scope flag until repaired (H3)', () => {
    const k1 = BuildScopedBindingKey('acc-1', 'agent', 'a1');
    const committed = new Map<string, BatchableBindingEntry>([
      [
        k1,
        {
          Key: k1,
          Kind: 'agent',
          AccountId: 'acc-1',
          TargetId: 'a1',
          BindingId: 'bind-1',
          IsBound: true,
          IsEnabled: true,
          AllowedScopes: [],
          HasInvalidScopes: true,
          AvailableScopes: M365_SCOPES,
        },
      ],
    ]);
    const pausedDraft = new Map<string, BatchableBindingEntry>([
      [k1, { ...committed.get(k1)!, IsEnabled: false }],
    ]);

    const pauseOps = ComputeBindingDiffOperations(committed, pausedDraft);
    expect(pauseOps).toHaveLength(1);
    expect(pauseOps[0]?.Action).toBe('update');
    expect(pauseOps[0]?.IsEnabled).toBe(false);
    expect(pauseOps[0]?.ScopesChanged).toBe(false);

    const repairedDraft = new Map<string, BatchableBindingEntry>([
      [k1, { ...committed.get(k1)!, AllowedScopes: null, HasInvalidScopes: false }],
    ]);
    const repairOps = ComputeBindingDiffOperations(committed, repairedDraft);
    expect(repairOps).toHaveLength(1);
    expect(repairOps[0]?.ScopesChanged).toBe(true);
    expect(repairOps[0]?.AllowedScopes).toBeNull();
  });

  it('reverts on UndoPending (no-op during saving), handles partial failures, prunes removed keys, and drains via FlushAllPending', async () => {
    const k1 = BuildScopedBindingKey('acc-1', 'agent', 'a1');
    const k2 = BuildScopedBindingKey('acc-1', 'agent', 'a2');
    let failA2 = true;
    const seenBatches: string[][] = [];

    const batcher = new ConnectedAccountBindingsBatcher({
      InitialEntries: makeInitialEntries(),
      DebounceMs: 2000,
      OnCommit: async (ops) => {
        seenBatches.push(ops.map((o) => `${o.Action}:${o.TargetId}`));
        if (failA2) {
          return {
            Success: false,
            ErrorMessage: 'Permission denied for agent:a2',
            CommittedOperationKeys: [k1],
            UpdatedBindingIds: new Map([[k1, 'bind-1']]),
          };
        }
        return {
          Success: true,
          UpdatedBindingIds: new Map([[k2, 'bind-2-saved']]),
        };
      },
    });

    batcher.Mutate((draft) => {
      draft.get(k1)!.IsEnabled = false;
      draft.get(k2)!.IsBound = true;
    });

    const firstOk = await batcher.FlushNow();
    expect(firstOk).toBe(false);
    expect(batcher.GetSnapshot().Status).toBe('error');
    expect(batcher.GetPendingOperations().map((o) => o.Key)).toEqual([k2]);

    // Non-forced SyncBaseline removing untouched k1 must prune it without producing phantom binds (L5)
    batcher.SyncBaseline([makeInitialEntries()[1]!], false);
    expect(batcher.GetDraftEntry(k1)).toBeUndefined();
    expect(batcher.GetPendingOperations().map((o) => o.Key)).toEqual([k2]);

    failA2 = false;
    const retryOk = await batcher.FlushAllPending();
    expect(retryOk).toBe(true);
    expect(seenBatches).toEqual([
      ['update:a1', 'bind:a2'],
      ['bind:a2'],
    ]);

    // UndoPending reverts cleanly when not saving
    batcher.Mutate((draft) => {
      draft.get(k2)!.IsBound = false;
    });
    batcher.UndoPending();
    expect(batcher.GetPendingOperations()).toHaveLength(0);
    expect(batcher.GetDraftEntry(k2)?.IsBound).toBe(true);

    batcher.Destroy();
  });

  it('ignores UndoPending while saving and drains mid-save edits completely via FlushAllPending (H4 + L5)', async () => {
    const k1 = BuildScopedBindingKey('acc-1', 'agent', 'a1');
    const k2 = BuildScopedBindingKey('acc-1', 'agent', 'a2');
    let releaseFirst!: () => void;
    let commitCalls = 0;

    const batcher = new ConnectedAccountBindingsBatcher({
      InitialEntries: makeInitialEntries(),
      OnCommit: async () => {
        commitCalls += 1;
        if (commitCalls === 1) {
          await new Promise<void>((r) => {
            releaseFirst = r;
          });
        }
        return { Success: true };
      },
    });

    batcher.Mutate((d) => {
      d.get(k1)!.IsEnabled = false;
    });
    const drainPromise = batcher.FlushAllPending();
    expect(batcher.GetSnapshot().Status).toBe('saving');

    // UndoPending during saving must be a no-op (never resets status to 'saved')
    batcher.UndoPending();
    expect(batcher.GetSnapshot().Status).toBe('saving');

    // Add mid-save edit on a2 -> FlushAllPending must commit BOTH batches before resolving!
    batcher.Mutate((d) => {
      d.get(k2)!.IsBound = true;
    });
    releaseFirst();

    const ok = await drainPromise;
    expect(ok).toBe(true);
    expect(commitCalls).toBe(2);
    expect(batcher.GetPendingOperations()).toHaveLength(0);
    expect(batcher.GetSnapshot().Status).toBe('saved');
    batcher.Destroy();
  });

  it('commits new entity edits even when previous epoch commit rejects (M1) and allows Undo on new epoch (L3)', async () => {
    vi.useFakeTimers();
    const oldKey = BuildScopedBindingKey('acc-old', 'agent', 'a1');
    const newKey = BuildScopedBindingKey('acc-new', 'agent', 'a1');
    let rejectOld!: (err: Error) => void;
    const calls: string[][] = [];

    const batcher = new ConnectedAccountBindingsBatcher({
      InitialEntries: [
        {
          Key: oldKey,
          Kind: 'agent',
          AccountId: 'acc-old',
          TargetId: 'a1',
          BindingId: null,
          IsBound: false,
          IsEnabled: true,
          AllowedScopes: null,
          AvailableScopes: M365_SCOPES,
        },
      ],
      DebounceMs: 2000,
      OnCommit: async (ops) => {
        calls.push(ops.map((o) => `${o.AccountId}:${o.Action}:${o.TargetId}`));
        if (ops[0]?.AccountId === 'acc-old') {
          await new Promise<void>((_, reject) => {
            rejectOld = reject;
          });
        }
        return { Success: true };
      },
    });

    batcher.Mutate((d) => {
      d.get(oldKey)!.IsBound = true;
    });
    const oldFlush = batcher.FlushNow();

    // Switch to acc-new while acc-old commit is still in flight
    batcher.SyncBaseline(
      [
        {
          Key: newKey,
          Kind: 'agent',
          AccountId: 'acc-new',
          TargetId: 'a1',
          BindingId: null,
          IsBound: false,
          IsEnabled: true,
          AllowedScopes: null,
          AvailableScopes: M365_SCOPES,
        },
      ],
      true,
    );

    // L3: UndoPending on new epoch works immediately even while old epoch commit is in flight
    batcher.Mutate((d) => {
      d.get(newKey)!.IsBound = true;
    });
    expect(batcher.CanUndo()).toBe(true);
    batcher.UndoPending();
    expect(batcher.GetPendingOperations()).toHaveLength(0);

    // Edit on acc-new, trigger debounce, then reject stale acc-old commit
    batcher.Mutate((d) => {
      d.get(newKey)!.IsBound = true;
    });
    await vi.advanceTimersByTimeAsync(2050);
    rejectOld(new Error('old network failure'));
    const oldOk = await oldFlush;
    expect(oldOk).toBe(false);

    // Flush microtasks so acc-new commit finishes cleanly (NEVER stuck at Saving in 0.0s!)
    await vi.waitFor(() => expect(batcher.GetSnapshot().Status).toBe('saved'));
    expect(calls).toEqual([['acc-old:bind:a1'], ['acc-new:bind:a1']]);
    expect(batcher.GetPendingOperations()).toHaveLength(0);

    batcher.Destroy();
    vi.useRealTimers();
  });

  it('recalculates error->saved and syncs server BindingId on non-forced SyncBaseline (L2) and preserves pending unbind (L4)', async () => {
    const k1 = BuildScopedBindingKey('acc-1', 'agent', 'a1');
    const batcher = new ConnectedAccountBindingsBatcher({
      InitialEntries: makeInitialEntries(),
      OnCommit: async () => ({ Success: false, ErrorMessage: 'Temporary error' }),
    });

    // Trigger error on a1 pause
    batcher.Mutate((d) => {
      d.get(k1)!.IsEnabled = false;
    });
    await batcher.FlushNow();
    expect(batcher.GetSnapshot().Status).toBe('error');

    // Server refresh matches the paused state -> error must clear to 'saved' with 0 pending ops (L2)
    const syncedEntries = makeInitialEntries();
    syncedEntries[0]!.IsEnabled = false;
    batcher.SyncBaseline(syncedEntries, false);
    expect(batcher.GetSnapshot().Status).toBe('saved');
    expect(batcher.GetPendingOperations()).toHaveLength(0);

    // Pending unbind survives even if refreshed baseline temporarily omits that target (L4)
    batcher.Mutate((d) => {
      d.get(k1)!.IsBound = false;
    });
    batcher.SyncBaseline([syncedEntries[1]!], false);
    expect(batcher.GetPendingOperations().map((o) => `${o.Action}:${o.TargetId}`)).toEqual([
      'unbind:a1',
    ]);

    batcher.Destroy();
  });

  it('does not reset an active debounce countdown when host calls SyncBaseline repeatedly (N2)', async () => {
    vi.useFakeTimers();
    const k1 = BuildScopedBindingKey('acc-1', 'agent', 'a1');
    const commits: number[] = [];
    const entries = makeInitialEntries();

    const batcher = new ConnectedAccountBindingsBatcher({
      InitialEntries: entries,
      DebounceMs: 200,
      TickIntervalMs: 50,
      OnCommit: async (ops) => {
        commits.push(ops.length);
        return { Success: true };
      },
      OnStatusChange: () => {
        // Simulate a React host re-rendering and syncing baseline on every tick!
        batcher.SyncBaseline(entries, false);
      },
    });

    batcher.Mutate((d) => {
      d.get(k1)!.IsEnabled = false;
    });
    await vi.advanceTimersByTimeAsync(250);
    expect(commits).toEqual([1]);
    expect(batcher.GetSnapshot().Status).toBe('saved');

    batcher.Destroy();
    vi.useRealTimers();
  });
});
