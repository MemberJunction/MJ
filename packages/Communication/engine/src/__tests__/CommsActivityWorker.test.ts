import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BaseCommunicationPrincipal,
  BaseCommunicationSuppressionPolicy,
  CommunicationEngineBase,
  NormalizedActivityEvent,
} from '@memberjunction/communication-types';
import { IMetadataProvider, RunView, RunViewParams, UserInfo, WellKnownUserSource } from '@memberjunction/core';
import { LogError, LogStatus } from '@memberjunction/core';

vi.mock('@memberjunction/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memberjunction/core')>();
  return { ...actual, LogStatus: vi.fn(), LogError: vi.fn() };
});
import type { MJCommunicationSuppressionPolicyEntity } from '@memberjunction/core-entities';
import { MJGlobal } from '@memberjunction/global';
import { BuildErasableLogFilter, CommsActivityWorker } from '../CommsActivityWorker';
import { IsTrustedCommsErasureActive } from '../CommsErasureScope';
import type { MJCommunicationLogEntity } from '@memberjunction/core-entities';
import { CompileExtraFilter } from './helpers/FakeCommsDb';

interface MockRecord {
  ID: string;
  [key: string]: unknown;
  Save: () => Promise<boolean>;
  GetAll: () => Record<string, unknown>;
}

interface MockStore {
  'MJ: Communication Provider Events': MockRecord[];
  'MJ: Communication Logs': MockRecord[];
  'MJ: Communication Endpoints': MockRecord[];
  'MJ: Communication Suppressions': MockRecord[];
  'MJ: Communication Principal Preferences': MockRecord[];
  'MJ: Communication Consent Audit Logs': MockRecord[];
  'MJ: Communication Activities': MockRecord[];
}

function createEmptyStore(): MockStore {
  return {
    'MJ: Communication Provider Events': [],
    'MJ: Communication Logs': [],
    'MJ: Communication Endpoints': [],
    'MJ: Communication Suppressions': [],
    'MJ: Communication Principal Preferences': [],
    'MJ: Communication Consent Audit Logs': [],
    'MJ: Communication Activities': [],
  };
}

let idCounter = 0;

function makeRecord(
  table: keyof MockStore,
  store: MockStore,
  initial: Record<string, unknown>,
  isNew: boolean,
): MockRecord {
  const rec: MockRecord = {
    ID: (initial.ID as string | undefined) ?? `rec-${++idCounter}`,
    ...initial,
    get PrimaryKey() {
      return { KeyValuePairs: [{ FieldName: 'ID', Value: this.ID }] };
    },
    GetAll() {
      const copy: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(this)) {
        if (typeof v !== 'function') {
          if (k !== 'PrimaryKey') copy[k] = v;
        }
      }
      return copy;
    },
    async Save() {
      // Save() never throws on a constraint violation: it returns false and reports through LatestResult.
      const violation =
        table === 'MJ: Communication Suppressions'
          ? suppressionConstraintViolation(this)
          : table === 'MJ: Communication Provider Events'
            ? providerEventConstraintViolation(this, store[table])
            : null;
      if (violation) {
        this.LatestResult = { Success: false, CompleteMessage: violation };
        rejectedSaves.push({ Table: table, Message: violation });
        return false;
      }
      if (isNew && !store[table].some((r) => r.ID === this.ID)) {
        store[table].push(this);
      }
      return true;
    },
  };
  return rec;
}

/** Saves the fake refused, so a test can prove the worker never attempted an invalid write. */
let rejectedSaves: Array<{ Table: keyof MockStore; Message: string }> = [];

function isUnset(value: unknown): boolean {
  return value === null || value === undefined;
}

/** UQ_CommunicationProviderEvent_Event: one row per provider and provider event ID. This is the claim. */
function providerEventConstraintViolation(row: MockRecord, existing: MockRecord[]): string | null {
  const taken = existing.some(
    (r) =>
      r.ID !== row.ID &&
      String(r.CommunicationProviderID).toLowerCase() === String(row.CommunicationProviderID).toLowerCase() &&
      r.ProviderEventID === row.ProviderEventID,
  );
  return taken ? 'Violation of UNIQUE KEY constraint "UQ_CommunicationProviderEvent_Event".' : null;
}

/**
 * CHECK constraints on CommunicationSuppression that the real database enforces
 * (migrations/v6/V202611231029__v6.3.x__Communications_V2_Schema.sql).
 */
function suppressionConstraintViolation(row: MockRecord): string | null {
  const prefix = 'The INSERT statement conflicted with the CHECK constraint';
  if (isUnset(row.CommunicationEndpointID) && isUnset(row.EntityID)) {
    return `${prefix} "CK_CommunicationSuppression_Target".`;
  }
  if (isUnset(row.EntityID) !== isUnset(row.RecordID)) {
    return `${prefix} "CK_CommunicationSuppression_PrincipalPair".`;
  }
  if (row.Reason === 'Policy' && isUnset(row.CommunicationSuppressionPolicyID)) {
    return `${prefix} "CK_CommunicationSuppression_PolicyLink".`;
  }
  return null;
}

/** The policy row shipped in metadata/communication-suppression-policies. */
const SOFT_BOUNCE_POLICY = {
  ID: '2A0A405B-03EA-419B-A93E-E4C5646F3CEB',
  Name: 'SoftBounceThresholdPolicy',
  DriverClass: 'SoftBounceThresholdPolicy',
  Parameters: JSON.stringify({ threshold: 5, cooldownDays: 30, scope: 'Global' }),
  Status: 'Active',
} as MJCommunicationSuppressionPolicyEntity;

function softBounceEvent(endpointID: string, occurredAt: Date): NormalizedActivityEvent {
  return {
    CommunicationProviderID: 'prov-1',
    CommunicationEndpointID: endpointID,
    NormalizedAddress: 'soft@example.com',
    EventType: 'Soft Bounce',
    OccurredAt: occurredAt,
    IsMachineEvent: false,
  };
}

/** Marks an `IS NOT NULL` predicate in the fake filter parser. */
const NOT_NULL = '\u0000not-null';

function parseSimpleEqualityFilters(filter: string): Array<[string, string | null]> {
  const parts = filter.split(/\s+AND\s+/i);
  const pairs: Array<[string, string | null]> = [];
  for (const part of parts) {
    const eqMatch = part.trim().match(/^(\w+)\s*=\s*'([^']*)'$/);
    if (eqMatch) {
      pairs.push([eqMatch[1], eqMatch[2]]);
      continue;
    }
    const lowerMatch = part.trim().match(/^LOWER\((\w+)\)\s*=\s*'([^']*)'$/i);
    if (lowerMatch) {
      pairs.push([lowerMatch[1], lowerMatch[2]]);
      continue;
    }
    const nullMatch = part.trim().match(/^(\w+)\s+IS\s+NULL$/i);
    if (nullMatch) {
      pairs.push([nullMatch[1], null]);
      continue;
    }
    const notNullMatch = part.trim().match(/^(\w+)\s+IS\s+NOT\s+NULL$/i);
    if (notNullMatch) {
      pairs.push([notNullMatch[1], NOT_NULL]);
    }
  }
  return pairs;
}

function matchesFilter(row: MockRecord, filter?: string): boolean {
  if (!filter) return true;
  // The erasure log filter nests AND inside OR, which the pattern matching below cannot read.
  if (filter.includes("Direction='")) {
    return CompileExtraFilter(filter)(row as Parameters<ReturnType<typeof CompileExtraFilter>>[0], new Date());
  }
  // `(a OR b) AND (c OR d)`: the shape of the erasure log filter.
  const grouped = filter.match(/^\((.+)\) AND \((.+)\)$/);
  if (grouped) {
    return matchesFilter(row, grouped[1]) && matchesFilter(row, grouped[2]);
  }
  if (/\s+OR\s+/i.test(filter)) {
    return filter
      .split(/\s+OR\s+/i)
      .some((branch) => matchesFilter(row, branch.trim()));
  }
  const inMatch = filter.match(/(\w+)\s+IN\s+\(([^)]+)\)/i);
  if (inMatch) {
    const field = inMatch[1];
    const values = inMatch[2]
      .split(',')
      .map((v) => v.trim().replace(/^'|'$/g, ''));
    const remainder = filter
      .replace(inMatch[0], '')
      .replace(/^\s*AND\s*|\s*AND\s*$/gi, '')
      .trim();
    const rowVal = String(row[field] ?? '');
    const inMatched = values.includes(rowVal);
    return inMatched && (remainder ? matchesFilter(row, remainder) : true);
  }

  // `LOWER(col) LIKE '%text%' ESCAPE '!'`: a case-insensitive "contains", as erasure uses for legacy logs.
  const likeMatch = filter.trim().match(/^LOWER\((\w+)\)\s+LIKE\s+'%(.*)%'\s+ESCAPE\s+'!'$/i);
  if (likeMatch) {
    const needle = likeMatch[2].replace(/''/g, "'").replace(/!(.)/g, '$1');
    return String(row[likeMatch[1]] ?? '').toLowerCase().includes(needle);
  }

  const pairs = parseSimpleEqualityFilters(filter);
  return pairs.every(([k, v]) => {
    if (v === null) return row[k] === null || row[k] === undefined;
    if (v === NOT_NULL) return row[k] !== null && row[k] !== undefined;
    return String(row[k] ?? '').toLowerCase() === v.toLowerCase();
  });
}

function createMockProvider(store: MockStore): IMetadataProvider {
  const provider = {
    async RunView<T>(params: RunViewParams): Promise<{
      Success: boolean;
      Results: T[];
      RowCount: number;
      TotalRowCount: number;
      ErrorMessage: string;
    }> {
      const entityName = params.EntityName as keyof MockStore;
      // Keyset paging as the real provider does it: rows after AfterKey, at most MaxRows.
      const all = store[entityName] ?? [];
      const afterID = params.AfterKey?.KeyValuePairs[0]?.Value;
      const start = afterID === undefined ? 0 : all.findIndex((r) => r.ID === afterID) + 1;
      const matching = all.slice(start).filter((r) => matchesFilter(r, params.ExtraFilter));
      const rows = params.MaxRows ? matching.slice(0, params.MaxRows) : matching;
      const results =
        params.ResultType === 'simple'
          ? rows.map((r) => r.GetAll() as T)
          : (rows as unknown as T[]);
      return {
        Success: true,
        Results: results,
        RowCount: results.length,
        TotalRowCount: results.length,
        ErrorMessage: '',
      };
    },
    async GetEntityObject<T>(entityName: string): Promise<T> {
      const table = entityName as keyof MockStore;
      return makeRecord(table, store, {}, true) as unknown as T;
    },
  };
  return provider as unknown as IMetadataProvider;
}

const mockUser = { ID: 'user-1', Name: 'Test User' } as UserInfo;

describe('CommsActivityWorker', () => {
  let store: MockStore;
  let worker: CommsActivityWorker;

  beforeEach(() => {
    vi.restoreAllMocks();
    idCounter = 0;
    rejectedSaves = [];
    store = createEmptyStore();
    worker = new CommsActivityWorker();
    const provider = createMockProvider(store);

    vi.spyOn(CommunicationEngineBase.Instance, 'ProviderToUse', 'get').mockReturnValue(
      provider,
    );
    vi.spyOn(CommunicationEngineBase.Instance, 'Principals', 'get').mockReturnValue([]);
    vi.spyOn(
      CommunicationEngineBase.Instance,
      'SuppressionPolicies',
      'get',
    ).mockReturnValue([]);
  });

  it('deduplicates events via MJ: Communication Provider Events across DB and batch', async () => {
    store['MJ: Communication Provider Events'].push(
      makeRecord(
        'MJ: Communication Provider Events',
        store,
        {
          CommunicationProviderID: 'prov-1',
          ProviderEventID: 'evt-already-seen',
        },
        false,
      ),
    );

    const events: NormalizedActivityEvent[] = [
      {
        CommunicationProviderID: 'prov-1',
        ProviderEventID: 'evt-already-seen',
        NormalizedAddress: 'a@example.com',
        EventType: 'Delivered',
        OccurredAt: new Date('2026-01-01T10:00:00Z'),
        IsMachineEvent: false,
      },
      {
        CommunicationProviderID: 'prov-1',
        ProviderEventID: 'evt-new-1',
        NormalizedAddress: 'b@example.com',
        EventType: 'Delivered',
        OccurredAt: new Date('2026-01-01T10:01:00Z'),
        IsMachineEvent: false,
      },
      {
        CommunicationProviderID: 'prov-1',
        ProviderEventID: 'evt-new-1',
        NormalizedAddress: 'b@example.com',
        EventType: 'Delivered',
        OccurredAt: new Date('2026-01-01T10:01:00Z'),
        IsMachineEvent: false,
      },
    ];

    const result = await worker.ProcessActivityBatch(events, mockUser);
    expect(result.ProcessedCount).toBe(1);
    expect(result.DuplicateCount).toBe(2);
    expect(store['MJ: Communication Provider Events']).toHaveLength(2);
    expect(store['MJ: Communication Activities']).toHaveLength(1);
  });

  it('correlates CommunicationLog by UnsubscribeToken / TrackingToken / ProviderMessageID and re-hydrates fields', async () => {
    store['MJ: Communication Logs'].push(
      makeRecord(
        'MJ: Communication Logs',
        store,
        {
          ID: 'log-1',
          CommunicationProviderID: 'prov-1',
          CommunicationSenderID: 'sender-1',
          CommunicationEndpointID: 'ep-1',
          UnsubscribeToken: 'unsub-tok-1',
          TrackingToken: 'track-tok-1',
          ProviderMessageID: 'pm-1',
          EntityID: 'ent-contacts',
          RecordID: 'contact-42',
          CorrelationData: JSON.stringify({ campaignId: 'camp-9' }),
        },
        false,
      ),
    );

    const event: NormalizedActivityEvent = {
      CommunicationProviderID: 'prov-1',
      TrackingToken: 'track-tok-1',
      NormalizedAddress: 'alice@example.com',
      EventType: 'Opened',
      OccurredAt: new Date('2026-01-02T12:00:00Z'),
      IsMachineEvent: false,
      UserAgent: 'Mozilla/5.0 (Macintosh) Chrome/120.0.0.0 Safari/537.36',
    };

    await worker.ProcessActivityBatch([event], mockUser);

    expect(event.CommunicationLogID).toBe('log-1');
    expect(event.CommunicationSenderID).toBe('sender-1');
    expect(event.CommunicationEndpointID).toBe('ep-1');
    expect(event.Principal).toEqual({ EntityID: 'ent-contacts', RecordID: 'contact-42' });
    expect(event.CorrelationData).toEqual({ campaignId: 'camp-9' });
    expect(store['MJ: Communication Activities'][0].CommunicationLogID).toBe('log-1');
  });

  it('resets SoftBounceCount on Delivered only when OccurredAt is newer than LastBouncedAt', async () => {
    const ep = makeRecord(
      'MJ: Communication Endpoints',
      store,
      {
        ID: 'ep-1',
        BaseMessageTypeID: 'chan-email',
        Status: 'Soft Bouncing',
        SoftBounceCount: 3,
        LastBouncedAt: new Date('2026-01-05T12:00:00Z'),
        LastDeliveredAt: null,
      },
      false,
    );
    store['MJ: Communication Endpoints'].push(ep);

    // Older Delivered event (out-of-order) -> must NOT reset SoftBounceCount
    await worker.ProcessActivityBatch(
      [
        {
          CommunicationProviderID: 'prov-1',
          CommunicationEndpointID: 'ep-1',
          NormalizedAddress: 'a@example.com',
          EventType: 'Delivered',
          OccurredAt: new Date('2026-01-05T10:00:00Z'),
          IsMachineEvent: false,
        },
      ],
      mockUser,
    );
    expect(ep.SoftBounceCount).toBe(3);
    expect(ep.Status).toBe('Soft Bouncing');

    // Newer Delivered event -> resets SoftBounceCount to 0 and Status to Active
    await worker.ProcessActivityBatch(
      [
        {
          CommunicationProviderID: 'prov-1',
          CommunicationEndpointID: 'ep-1',
          NormalizedAddress: 'a@example.com',
          EventType: 'Delivered',
          OccurredAt: new Date('2026-01-05T14:00:00Z'),
          IsMachineEvent: false,
        },
      ],
      mockUser,
    );
    expect(ep.SoftBounceCount).toBe(0);
    expect(ep.Status).toBe('Active');
  });

  function seedSoftBouncingEndpoint(softBounceCount: number): MockRecord {
    const ep = makeRecord(
      'MJ: Communication Endpoints',
      store,
      {
        ID: 'ep-soft',
        BaseMessageTypeID: 'chan-email',
        Status: 'Active',
        SoftBounceCount: softBounceCount,
        LastBouncedAt: null,
      },
      false,
    );
    store['MJ: Communication Endpoints'].push(ep);
    return ep;
  }

  it('creates a 30-day Policy suppression linked to the SoftBounceThresholdPolicy row on the 5th soft bounce', async () => {
    vi.spyOn(CommunicationEngineBase.Instance, 'SuppressionPolicies', 'get').mockReturnValue([
      SOFT_BOUNCE_POLICY,
    ]);
    const ep = seedSoftBouncingEndpoint(4);

    const occurredAt = new Date('2026-02-01T00:00:00Z');
    await worker.ProcessActivityBatch([softBounceEvent('ep-soft', occurredAt)], mockUser);

    expect(ep.SoftBounceCount).toBe(5);
    expect(ep.Status).toBe('Soft Bouncing');
    expect(rejectedSaves).toEqual([]);
    expect(store['MJ: Communication Suppressions']).toHaveLength(1);
    const supp = store['MJ: Communication Suppressions'][0];
    expect(supp.Reason).toBe('Policy');
    expect(supp.Source).toBe('Policy');
    // CK_CommunicationSuppression_PolicyLink: a Policy suppression must name its policy.
    expect(supp.CommunicationSuppressionPolicyID).toBe(SOFT_BOUNCE_POLICY.ID);
    expect(supp.CommunicationEndpointID).toBe('ep-soft');
    expect((supp.ExpiresAt as Date).getTime()).toBe(
      occurredAt.getTime() + 30 * 86_400_000,
    );
    expect(store['MJ: Communication Consent Audit Logs']).toHaveLength(1);
  });

  it('does not suppress below the soft-bounce threshold', async () => {
    vi.spyOn(CommunicationEngineBase.Instance, 'SuppressionPolicies', 'get').mockReturnValue([
      SOFT_BOUNCE_POLICY,
    ]);
    const ep = seedSoftBouncingEndpoint(3);

    await worker.ProcessActivityBatch(
      [softBounceEvent('ep-soft', new Date('2026-02-01T00:00:00Z'))],
      mockUser,
    );

    expect(ep.SoftBounceCount).toBe(4);
    expect(store['MJ: Communication Suppressions']).toHaveLength(0);
    expect(rejectedSaves).toEqual([]);
  });

  it('without a SoftBounceThresholdPolicy row, does not attempt a Policy suppression the database rejects', async () => {
    const ep = seedSoftBouncingEndpoint(4);

    await worker.ProcessActivityBatch(
      [softBounceEvent('ep-soft', new Date('2026-02-01T00:00:00Z'))],
      mockUser,
    );

    expect(ep.SoftBounceCount).toBe(5);
    expect(rejectedSaves).toEqual([]);
  });

  it('does not add a second Policy suppression when the endpoint already has an Active one', async () => {
    vi.spyOn(CommunicationEngineBase.Instance, 'SuppressionPolicies', 'get').mockReturnValue([
      SOFT_BOUNCE_POLICY,
    ]);
    const ep = seedSoftBouncingEndpoint(4);

    // Two separate batches past the threshold: the policy re-evaluates on each one.
    // Use current dates: the 30-day cooldown must still be running at the second batch.
    const now = Date.now();
    await worker.ProcessActivityBatch([softBounceEvent('ep-soft', new Date(now - 60_000))], mockUser);
    await worker.ProcessActivityBatch([softBounceEvent('ep-soft', new Date(now))], mockUser);

    expect(ep.SoftBounceCount).toBe(6);
    expect(store['MJ: Communication Suppressions']).toHaveLength(1);
    expect(store['MJ: Communication Consent Audit Logs']).toHaveLength(1);
  });

  it('adds a new Policy suppression once the previous one has expired', async () => {
    vi.spyOn(CommunicationEngineBase.Instance, 'SuppressionPolicies', 'get').mockReturnValue([
      SOFT_BOUNCE_POLICY,
    ]);
    seedSoftBouncingEndpoint(4);
    store['MJ: Communication Suppressions'].push(
      makeRecord(
        'MJ: Communication Suppressions',
        store,
        {
          ID: 'supp-expired',
          Status: 'Active',
          Reason: 'Policy',
          CommunicationEndpointID: 'ep-soft',
          EntityID: null,
          RecordID: null,
          CommunicationSenderID: null,
          CommunicationPreferenceID: null,
          CommunicationSuppressionPolicyID: SOFT_BOUNCE_POLICY.ID,
          ExpiresAt: new Date(Date.now() - 86_400_000),
        },
        false,
      ),
    );

    await worker.ProcessActivityBatch([softBounceEvent('ep-soft', new Date())], mockUser);

    expect(store['MJ: Communication Suppressions']).toHaveLength(2);
  });

  it('says once per batch that soft-bounce suppression is disabled when no policy row exists', async () => {
    vi.mocked(LogStatus).mockClear();
    seedSoftBouncingEndpoint(4);

    await worker.ProcessActivityBatch(
      [
        softBounceEvent('ep-soft', new Date('2026-02-01T00:00:00Z')),
        softBounceEvent('ep-soft', new Date('2026-02-01T01:00:00Z')),
      ],
      mockUser,
    );

    const disabledMessages = vi
      .mocked(LogStatus)
      .mock.calls.filter(([msg]) => String(msg).includes('soft-bounce cooldown suppression is disabled'));
    expect(disabledMessages).toHaveLength(1);
    expect(store['MJ: Communication Suppressions']).toHaveLength(0);
  });

  it('treats repeated one-click unsubscribes for the same token as one event', async () => {
    store['MJ: Communication Endpoints'].push(
      makeRecord(
        'MJ: Communication Endpoints',
        store,
        { ID: 'ep-rep', BaseMessageTypeID: 'chan-email', Status: 'Active' },
        false,
      ),
    );
    store['MJ: Communication Logs'].push(
      makeRecord(
        'MJ: Communication Logs',
        store,
        {
          ID: 'log-rep',
          CommunicationProviderID: 'prov-1',
          CommunicationSenderID: 'sender-1',
          CommunicationEndpointID: 'ep-rep',
          UnsubscribeToken: 'unsub-tok-1',
          CommunicationPreferenceID: null,
        },
        false,
      ),
    );
    const click = (at: string): NormalizedActivityEvent => ({
      CommunicationProviderID: 'prov-1',
      UnsubscribeToken: 'unsub-tok-1',
      NormalizedAddress: '',
      EventType: 'Unsubscribed',
      OccurredAt: new Date(at),
      IsMachineEvent: false,
    });

    const first = await worker.ProcessActivityBatch([click('2026-02-03T10:00:00Z')], mockUser);
    const second = await worker.ProcessActivityBatch([click('2026-02-03T10:05:00Z')], mockUser);

    expect(first).toMatchObject({ ProcessedCount: 1, ErrorCount: 0 });
    expect(second).toMatchObject({ ProcessedCount: 0, DuplicateCount: 1 });
    expect(store['MJ: Communication Suppressions']).toHaveLength(1);
    expect(store['MJ: Communication Consent Audit Logs']).toHaveLength(1);
  });

  it('adds no second suppression when a provider reports an unsubscribe the recipient already made', async () => {
    store['MJ: Communication Endpoints'].push(
      makeRecord(
        'MJ: Communication Endpoints',
        store,
        { ID: 'ep-prov', BaseMessageTypeID: 'chan-email', Status: 'Active' },
        false,
      ),
    );
    const providerUnsub = (eventId: string, at: string): NormalizedActivityEvent => ({
      CommunicationProviderID: 'prov-1',
      ProviderEventID: eventId,
      CommunicationEndpointID: 'ep-prov',
      CommunicationSenderID: 'sender-1',
      NormalizedAddress: 'p@example.com',
      EventType: 'Unsubscribed',
      OccurredAt: new Date(at),
      IsMachineEvent: false,
    });

    await worker.ProcessActivityBatch([providerUnsub('sg-evt-1', '2026-02-03T10:00:00Z')], mockUser);
    const second = await worker.ProcessActivityBatch([providerUnsub('sg-evt-2', '2026-02-04T10:00:00Z')], mockUser);

    expect(second).toMatchObject({ ProcessedCount: 1, ErrorCount: 0 });
    expect(store['MJ: Communication Suppressions']).toHaveLength(1);
    expect(store['MJ: Communication Consent Audit Logs']).toHaveLength(1);
  });

  it('fails the event rather than guessing when the existing-suppression lookup fails', async () => {
    store['MJ: Communication Endpoints'].push(
      makeRecord(
        'MJ: Communication Endpoints',
        store,
        { ID: 'ep-fail', BaseMessageTypeID: 'chan-email', Status: 'Active' },
        false,
      ),
    );
    const provider = CommunicationEngineBase.Instance.ProviderToUse;
    const runView = provider.RunView.bind(provider);
    vi.spyOn(provider, 'RunView').mockImplementation(async (params: RunViewParams, user?: UserInfo) => {
      if (params.EntityName === 'MJ: Communication Suppressions') {
        return {
          Success: false,
          Results: [],
          RowCount: 0,
          TotalRowCount: 0,
          ErrorMessage: 'timeout',
        } as unknown as Awaited<ReturnType<typeof runView>>;
      }
      return runView(params, user);
    });

    const result = await worker.ProcessActivityBatch(
      [
        {
          CommunicationProviderID: 'prov-1',
          ProviderEventID: 'sg-evt-fail',
          CommunicationEndpointID: 'ep-fail',
          CommunicationSenderID: 'sender-1',
          NormalizedAddress: 'f@example.com',
          EventType: 'Unsubscribed',
          OccurredAt: new Date('2026-02-03T10:00:00Z'),
          IsMachineEvent: false,
        },
      ],
      mockUser,
    );

    expect(result.ErrorCount).toBe(1);
    expect(store['MJ: Communication Suppressions']).toHaveLength(0);
  });

  it('maps Dropped reasons to global vs sender-scoped suppressions', async () => {
    store['MJ: Communication Endpoints'].push(
      makeRecord(
        'MJ: Communication Endpoints',
        store,
        { ID: 'ep-inv', BaseMessageTypeID: 'chan-email', Status: 'Active' },
        false,
      ),
      makeRecord(
        'MJ: Communication Endpoints',
        store,
        { ID: 'ep-unsub', BaseMessageTypeID: 'chan-email', Status: 'Active' },
        false,
      ),
    );

    await worker.ProcessActivityBatch(
      [
        {
          CommunicationProviderID: 'prov-1',
          CommunicationEndpointID: 'ep-inv',
          CommunicationSenderID: 'sender-1',
          NormalizedAddress: 'inv@example.com',
          EventType: 'Dropped',
          DropReason: 'Invalid Address',
          OccurredAt: new Date('2026-02-02T00:00:00Z'),
          IsMachineEvent: false,
        },
        {
          CommunicationProviderID: 'prov-1',
          CommunicationEndpointID: 'ep-unsub',
          CommunicationSenderID: 'sender-1',
          NormalizedAddress: 'unsub@example.com',
          EventType: 'Dropped',
          DropReason: 'Unsubscribed Address',
          OccurredAt: new Date('2026-02-02T00:01:00Z'),
          IsMachineEvent: false,
        },
      ],
      mockUser,
    );

    expect(store['MJ: Communication Suppressions']).toHaveLength(2);
    const invSupp = store['MJ: Communication Suppressions'][0];
    expect(invSupp.Reason).toBe('Invalid Address');
    expect(invSupp.CommunicationSenderID).toBeNull();

    const unsubSupp = store['MJ: Communication Suppressions'][1];
    expect(unsubSupp.Reason).toBe('User Unsubscribe');
    expect(unsubSupp.CommunicationSenderID).toBe('sender-1');
  });

  it('applies all 3 Unsubscribed write rules and appends CommunicationConsentAuditLog', async () => {
    store['MJ: Communication Endpoints'].push(
      makeRecord(
        'MJ: Communication Endpoints',
        store,
        { ID: 'ep-u1', BaseMessageTypeID: 'chan-email', Status: 'Active' },
        false,
      ),
      makeRecord(
        'MJ: Communication Endpoints',
        store,
        { ID: 'ep-u2', BaseMessageTypeID: 'chan-email', Status: 'Active' },
        false,
      ),
      makeRecord(
        'MJ: Communication Endpoints',
        store,
        { ID: 'ep-u3', BaseMessageTypeID: 'chan-email', Status: 'Active' },
        false,
      ),
    );
    store['MJ: Communication Logs'].push(
      makeRecord(
        'MJ: Communication Logs',
        store,
        {
          ID: 'log-pref',
          CommunicationProviderID: 'prov-1',
          CommunicationSenderID: 'sender-1',
          CommunicationEndpointID: 'ep-u1',
          CommunicationPreferenceID: 'pref-newsletter',
          EntityID: 'ent-1',
          RecordID: 'rec-1',
        },
        false,
      ),
      makeRecord(
        'MJ: Communication Logs',
        store,
        {
          ID: 'log-nopref',
          CommunicationProviderID: 'prov-1',
          CommunicationSenderID: 'sender-1',
          CommunicationEndpointID: 'ep-u2',
          CommunicationPreferenceID: null,
          EntityID: 'ent-1',
          RecordID: 'rec-2',
        },
        false,
      ),
    );

    await worker.ProcessActivityBatch(
      [
        // Rule 1: Principal + Preference
        {
          CommunicationProviderID: 'prov-1',
          CommunicationLogID: 'log-pref',
          NormalizedAddress: 'u1@example.com',
          EventType: 'Unsubscribed',
          OccurredAt: new Date('2026-02-03T10:00:00Z'),
          IsMachineEvent: false,
        },
        // Rule 2: Principal + No Preference
        {
          CommunicationProviderID: 'prov-1',
          CommunicationLogID: 'log-nopref',
          NormalizedAddress: 'u2@example.com',
          EventType: 'Unsubscribed',
          OccurredAt: new Date('2026-02-03T10:01:00Z'),
          IsMachineEvent: false,
        },
        // Rule 3: No Principal
        {
          CommunicationProviderID: 'prov-1',
          CommunicationEndpointID: 'ep-u3',
          CommunicationSenderID: 'sender-1',
          NormalizedAddress: 'u3@example.com',
          EventType: 'Unsubscribed',
          OccurredAt: new Date('2026-02-03T10:02:00Z'),
          IsMachineEvent: false,
        },
      ],
      mockUser,
    );

    // Rule 1 created PrincipalPreference Opted Out + scoped suppression
    expect(store['MJ: Communication Principal Preferences']).toHaveLength(1);
    expect(store['MJ: Communication Principal Preferences'][0].State).toBe('Opted Out');

    expect(store['MJ: Communication Suppressions']).toHaveLength(3);
    expect(store['MJ: Communication Suppressions'][0].CommunicationPreferenceID).toBe(
      'pref-newsletter',
    );
    expect(store['MJ: Communication Suppressions'][1].CommunicationPreferenceID).toBeNull();
    expect(store['MJ: Communication Suppressions'][1].RecordID).toBe('rec-2');
    expect(store['MJ: Communication Suppressions'][2].RecordID).toBeNull();
    expect(store['MJ: Communication Suppressions'][2].CommunicationEndpointID).toBe(
      'ep-u3',
    );

    // 1 audit log for PrincipalPreference + 3 audit logs for Suppressions = 4
    expect(store['MJ: Communication Consent Audit Logs']).toHaveLength(4);
  });

  it('flags machine events for Apple MPP, GoogleImageProxy, SafeLinks, Proofpoint, Barracuda and skips LastEngagedAt', async () => {
    const ep = makeRecord(
      'MJ: Communication Endpoints',
      store,
      {
        ID: 'ep-eng',
        BaseMessageTypeID: 'chan-email',
        Status: 'Active',
        LastEngagedAt: null,
      },
      false,
    );
    store['MJ: Communication Endpoints'].push(ep);

    const machineAgents = [
      'Mozilla/5.0',
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) GoogleImageProxy',
      'Mozilla/5.0 Microsoft SafeLinks Scanner',
      'Proofpoint URL Defense',
      'Barracuda Email Security',
    ];

    for (const ua of machineAgents) {
      await worker.ProcessActivityBatch(
        [
          {
            CommunicationProviderID: 'prov-1',
            CommunicationEndpointID: 'ep-eng',
            NormalizedAddress: 'eng@example.com',
            EventType: 'Opened',
            OccurredAt: new Date('2026-02-04T08:00:00Z'),
            IsMachineEvent: false,
            UserAgent: ua,
          },
        ],
        mockUser,
      );
    }

    expect(ep.LastEngagedAt).toBeNull();
    expect(
      store['MJ: Communication Activities'].every((a) => a.IsMachineEvent === true),
    ).toBe(true);

    const humanTime = new Date('2026-02-04T09:00:00Z');
    await worker.ProcessActivityBatch(
      [
        {
          CommunicationProviderID: 'prov-1',
          CommunicationEndpointID: 'ep-eng',
          NormalizedAddress: 'eng@example.com',
          EventType: 'Clicked',
          OccurredAt: humanTime,
          IsMachineEvent: false,
          UserAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/121.0.0.0 Safari/537.36',
        },
      ],
      mockUser,
    );

    expect(ep.LastEngagedAt).toEqual(humanTime);
  });

  it('respects PersistActivity: false while still deduplicating and updating health/suppressions', async () => {
    const ep = makeRecord(
      'MJ: Communication Endpoints',
      store,
      { ID: 'ep-rasa', BaseMessageTypeID: 'chan-email', Status: 'Active' },
      false,
    );
    store['MJ: Communication Endpoints'].push(ep);

    const res = await worker.ProcessActivityBatch(
      [
        {
          CommunicationProviderID: 'prov-1',
          ProviderEventID: 'evt-rasa-1',
          CommunicationEndpointID: 'ep-rasa',
          NormalizedAddress: 'rasa@example.com',
          EventType: 'Hard Bounce',
          OccurredAt: new Date('2026-02-05T00:00:00Z'),
          IsMachineEvent: false,
        },
      ],
      mockUser,
      { PersistActivity: false },
    );

    expect(res.ProcessedCount).toBe(1);
    expect(store['MJ: Communication Provider Events']).toHaveLength(1);
    expect(store['MJ: Communication Suppressions']).toHaveLength(1);
    expect(ep.Status).toBe('Hard Bounced');
    expect(store['MJ: Communication Activities']).toHaveLength(0);
  });

  it('invokes BaseCommunicationPrincipal.OnActivity and active BaseCommunicationSuppressionPolicy drivers', async () => {
    const onActivitySpy = vi.fn().mockResolvedValue(undefined);
    const policyEvalSpy = vi.fn().mockResolvedValue(undefined);

    vi.spyOn(CommunicationEngineBase.Instance, 'Principals', 'get').mockReturnValue([
      { EntityID: 'ent-1', Status: 'Active', DriverClass: 'TestPrincipal' } as never,
    ]);
    vi.spyOn(
      CommunicationEngineBase.Instance,
      'SuppressionPolicies',
      'get',
    ).mockReturnValue([
      {
        ID: 'pol-1',
        Name: 'ComplaintRatePolicy',
        Status: 'Active',
        DriverClass: 'TestPolicy',
        Parameters: JSON.stringify({ Threshold: 3 }),
      } as never,
    ]);

    vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance').mockImplementation(
      (baseClass: unknown, key?: string) => {
        if (baseClass === BaseCommunicationPrincipal && key === 'TestPrincipal') {
          return { OnActivity: onActivitySpy } as unknown as never;
        }
        if (baseClass === BaseCommunicationSuppressionPolicy && key === 'TestPolicy') {
          return { Evaluate: policyEvalSpy } as unknown as never;
        }
        return undefined as never;
      },
    );

    await worker.ProcessActivityBatch(
      [
        {
          CommunicationProviderID: 'prov-1',
          Principal: { EntityID: 'ent-1', RecordID: 'r-1' },
          NormalizedAddress: 'hook@example.com',
          EventType: 'Delivered',
          OccurredAt: new Date('2026-02-06T00:00:00Z'),
          IsMachineEvent: false,
        },
      ],
      mockUser,
    );

    expect(onActivitySpy).toHaveBeenCalledTimes(1);
    expect(policyEvalSpy).toHaveBeenCalledWith(
      expect.any(Array),
      { Threshold: 3 },
      mockUser,
    );
  });

  it('says so when a principal driver is not registered, and still runs the suppression policies', async () => {
    // Not mocked: the real ClassFactory used to hand back a hollow base whose OnActivity does nothing,
    // so the hook was skipped for events already claimed and nothing was logged (#7922).
    vi.mocked(LogError).mockClear();
    const policyEvalSpy = vi.fn().mockResolvedValue(undefined);
    class RecordingPolicy extends BaseCommunicationSuppressionPolicy {
      public override Evaluate = policyEvalSpy;
    }
    MJGlobal.Instance.ClassFactory.Register(BaseCommunicationSuppressionPolicy, RecordingPolicy, 'RecordingPolicy7922');
    vi.spyOn(CommunicationEngineBase.Instance, 'Principals', 'get').mockReturnValue([
      { EntityID: 'ent-1', Status: 'Active', DriverClass: 'NotDeployedHereYet' } as never,
    ]);
    vi.spyOn(CommunicationEngineBase.Instance, 'SuppressionPolicies', 'get').mockReturnValue([
      { ID: 'pol-1', Name: 'P', Status: 'Active', DriverClass: 'RecordingPolicy7922', Parameters: null } as never,
    ]);

    const result = await worker.ProcessActivityBatch(
      [
        {
          CommunicationProviderID: 'prov-1',
          Principal: { EntityID: 'ent-1', RecordID: 'r-1' },
          NormalizedAddress: 'hook@example.com',
          EventType: 'Delivered',
          OccurredAt: new Date('2026-02-06T00:00:00Z'),
          IsMachineEvent: false,
        },
      ],
      mockUser,
    );

    expect(result.ProcessedCount).toBe(1);
    expect(LogError).toHaveBeenCalledWith(expect.stringContaining('NotDeployedHereYet'));
    expect(policyEvalSpy).toHaveBeenCalledTimes(1);
  });

  it('executes EraseEndpointPII: marks Erased, nulls NormalizedValue, keeps ValueHash + Suppressions, scrubs PII', async () => {
    const ep = makeRecord(
      'MJ: Communication Endpoints',
      store,
      {
        ID: '11111111-1111-1111-1111-111111111111',
        BaseMessageTypeID: 'chan-email',
        NormalizedValue: 'gdpr@example.com',
        ValueHash: 'hash-gdpr-123',
        Status: 'Active',
      },
      false,
    );
    store['MJ: Communication Endpoints'].push(ep);

    const supp = makeRecord(
      'MJ: Communication Suppressions',
      store,
      {
        ID: 'supp-gdpr',
        CommunicationEndpointID: ep.ID,
        Reason: 'User Unsubscribe',
        Status: 'Active',
      },
      false,
    );
    store['MJ: Communication Suppressions'].push(supp);

    const log = makeRecord(
      'MJ: Communication Logs',
      store,
      {
        ID: 'log-gdpr',
        CommunicationEndpointID: ep.ID,
        RecipientAddress: 'gdpr@example.com',
        CorrelationData: JSON.stringify({ campaignId: 'c1' }),
        DeferredPayload: JSON.stringify({ Body: 'Secret body' }),
      },
      false,
    );
    store['MJ: Communication Logs'].push(log);

    const activity = makeRecord(
      'MJ: Communication Activities',
      store,
      {
        ID: 'act-gdpr',
        CommunicationEndpointID: ep.ID,
        IPAddress: '203.0.113.42',
        UserAgent: 'CustomUA/1.0',
        CorrelationData: JSON.stringify({ campaignId: 'c1' }),
      },
      false,
    );
    store['MJ: Communication Activities'].push(activity);

    const audit = makeRecord(
      'MJ: Communication Consent Audit Logs',
      store,
      {
        ID: 'audit-gdpr',
        CommunicationSuppressionID: supp.ID,
        IPAddress: '203.0.113.42',
        UserAgent: 'CustomUA/1.0',
      },
      false,
    );
    store['MJ: Communication Consent Audit Logs'].push(audit);

    const res = await worker.EraseEndpointPII(ep.ID, 'chan-email', mockUser);

    expect(res.Found).toBe(true);
    expect(res.ScrubbedLogs).toBe(1);
    expect(res.ScrubbedActivities).toBe(1);
    expect(res.ScrubbedAuditLogs).toBe(0);

    expect(ep.Status).toBe('Erased');
    expect(ep.NormalizedValue).toBeNull();
    expect(ep.ValueHash).toBe('hash-gdpr-123');
    expect(store['MJ: Communication Suppressions']).toHaveLength(1);
    expect(log.RecipientAddress).toBeNull();
    expect(log.CorrelationData).toBeNull();
    // A deferred message not yet sent holds its rendered body, which can carry personal data.
    expect(log.DeferredPayload).toBeNull();
    expect(activity.IPAddress).toBeNull();
    expect(activity.UserAgent).toBeNull();
    expect(activity.CorrelationData).toBeNull();
    // Append-only consent audit log is never mutated by erasure
    expect(audit.IPAddress).toBe('203.0.113.42');
    expect(audit.UserAgent).toBe('CustomUA/1.0');
  });

  describe('EraseEndpointPII ordering, idempotency and coverage', () => {
    const EP_ID = '33333333-3333-3333-3333-333333333333';
    const ADDRESS = 'person@example.com';

    function seedEndpoint(overrides: Record<string, unknown> = {}): MockRecord {
      const ep = makeRecord(
        'MJ: Communication Endpoints',
        store,
        { ID: EP_ID, BaseMessageTypeID: 'chan-email', NormalizedValue: ADDRESS, ValueHash: 'h-person', Status: 'Active', ...overrides },
        false,
      );
      store['MJ: Communication Endpoints'].push(ep);
      return ep;
    }

    function seedLog(fields: Record<string, unknown>): MockRecord {
      const log = makeRecord(
        'MJ: Communication Logs',
        store,
        { RecipientAddress: null, SenderAddress: null, CorrelationData: null, DeferredPayload: null, MessageContent: null, ...fields },
        false,
      );
      store['MJ: Communication Logs'].push(log);
      return log;
    }

    function failSave(record: MockRecord, message: string): void {
      record.Save = async function () {
        this.LatestResult = { Success: false, CompleteMessage: message };
        return false;
      };
    }

    it('leaves the endpoint un-erased when a scrub fails, and a retry finishes the job', async () => {
      const ep = seedEndpoint();
      const good = seedLog({ ID: 'log-ok', CommunicationEndpointID: EP_ID, Direction: 'Sending', RecipientAddress: ADDRESS });
      const bad = seedLog({ ID: 'log-bad', CommunicationEndpointID: EP_ID, Direction: 'Sending', RecipientAddress: ADDRESS });
      const originalSave = bad.Save;
      failSave(bad, 'deadlock victim');

      await expect(worker.EraseEndpointPII(EP_ID, 'chan-email', mockUser)).rejects.toThrow(/log-bad: deadlock victim/);
      // The endpoint must not read Erased while a log still holds the address.
      expect(ep.Status).toBe('Active');
      expect(ep.NormalizedValue).toBe(ADDRESS);
      expect(good.RecipientAddress).toBeNull();

      // The failed save left the row unchanged in the database.
      bad.RecipientAddress = ADDRESS;
      bad.Save = originalSave;
      const retry = await worker.EraseEndpointPII(EP_ID, 'chan-email', mockUser);
      expect(retry.Found).toBe(true);
      expect(retry.ScrubbedLogs).toBe(1);
      expect(bad.RecipientAddress).toBeNull();
      expect(ep.Status).toBe('Erased');
      expect(ep.NormalizedValue).toBeNull();
    });

    it('finishes the scrubbing on an endpoint that is already marked Erased', async () => {
      const ep = seedEndpoint({ Status: 'Erased', NormalizedValue: null });
      const endpointSave = vi.spyOn(ep, 'Save');
      const leftover = seedLog({
        ID: 'log-left',
        CommunicationEndpointID: EP_ID,
        Direction: 'Sending',
        RecipientAddress: ADDRESS,
        MessageContent: JSON.stringify({ To: ADDRESS, Body: 'hello' }),
      });
      const activity = makeRecord(
        'MJ: Communication Activities',
        store,
        { ID: 'act-left', CommunicationEndpointID: EP_ID, IPAddress: '198.51.100.9', UserAgent: 'UA', RawPayload: null, CorrelationData: null },
        false,
      );
      store['MJ: Communication Activities'].push(activity);

      const res = await worker.EraseEndpointPII(EP_ID, 'chan-email', mockUser);
      expect(res).toMatchObject({ Found: true, ScrubbedLogs: 1, ScrubbedActivities: 1 });
      expect(leftover.RecipientAddress).toBeNull();
      expect(leftover.MessageContent).toBeNull();
      expect(activity.IPAddress).toBeNull();
      expect(ep.Status).toBe('Erased');
      expect(endpointSave).not.toHaveBeenCalled();

      const again = await worker.EraseEndpointPII(EP_ID, 'chan-email', mockUser);
      expect(again).toMatchObject({ Found: true, ScrubbedLogs: 0, ScrubbedActivities: 0 });
    });

    it('scrubs MessageContent, and SenderAddress only where the endpoint was the sender', async () => {
      seedEndpoint();
      const outbound = seedLog({
        ID: 'log-out',
        CommunicationEndpointID: EP_ID,
        Direction: 'Sending',
        RecipientAddress: ADDRESS,
        SenderAddress: 'news@org.example',
        MessageContent: JSON.stringify({ From: 'news@org.example', To: ADDRESS, Subject: 'Hi', Body: 'Dear Pat' }),
      });
      const inboundLinked = seedLog({
        ID: 'log-in-linked',
        CommunicationEndpointID: EP_ID,
        Direction: 'Receiving',
        RecipientAddress: 'support@org.example',
        SenderAddress: 'Person@Example.com',
        MessageContent: JSON.stringify({ From: ADDRESS, Body: 'my reply' }),
      });
      const inboundByAddress = seedLog({
        ID: 'log-in-addr',
        CommunicationEndpointID: null,
        Direction: 'Receiving',
        RecipientAddress: 'support@org.example',
        SenderAddress: 'PERSON@example.com',
        MessageContent: JSON.stringify({ From: ADDRESS, Body: 'another reply' }),
      });
      const classicOutbound = seedLog({
        ID: 'log-classic',
        CommunicationEndpointID: null,
        Direction: 'Sending',
        RecipientAddress: ADDRESS,
        MessageContent: JSON.stringify({ To: ADDRESS, Body: 'classic send' }),
      });
      const unrelated = seedLog({
        ID: 'log-other',
        CommunicationEndpointID: '44444444-4444-4444-4444-444444444444',
        Direction: 'Sending',
        RecipientAddress: 'someone-else@example.com',
        SenderAddress: 'news@org.example',
        MessageContent: JSON.stringify({ To: 'someone-else@example.com' }),
      });

      const res = await worker.EraseEndpointPII(EP_ID, 'chan-email', mockUser);
      expect(res.ScrubbedLogs).toBe(4);

      expect(outbound.RecipientAddress).toBeNull();
      expect(outbound.MessageContent).toBeNull();
      // The organization's own sending address is not the erased person's data.
      expect(outbound.SenderAddress).toBe('news@org.example');

      expect(inboundLinked.SenderAddress).toBeNull();
      expect(inboundLinked.MessageContent).toBeNull();
      expect(inboundByAddress.SenderAddress).toBeNull();
      expect(inboundByAddress.MessageContent).toBeNull();
      expect(classicOutbound.RecipientAddress).toBeNull();
      expect(classicOutbound.MessageContent).toBeNull();

      expect(unrelated.RecipientAddress).toBe('someone-else@example.com');
      expect(unrelated.MessageContent).not.toBeNull();
    });

    it('leaves a message the erased address sent to someone else intact, clearing only its sender address', async () => {
      seedEndpoint();
      // The erased person's address is the From of a scheduled message to a different recipient.
      const sentToSomeoneElse = seedLog({
        ID: 'log-sent-by-person',
        CommunicationEndpointID: '44444444-4444-4444-4444-444444444444',
        Direction: 'Sending',
        Status: 'Pending',
        RecipientAddress: 'someone-else@example.com',
        SenderAddress: 'Person@Example.com',
        CorrelationData: JSON.stringify({ Campaign: 'spring' }),
        DeferredPayload: JSON.stringify({ Body: 'scheduled body' }),
        MessageContent: JSON.stringify({ From: ADDRESS, To: 'someone-else@example.com', Body: 'hello' }),
      });

      const res = await worker.EraseEndpointPII(EP_ID, 'chan-email', mockUser);

      expect(res.ScrubbedLogs).toBe(1);
      expect(sentToSomeoneElse.SenderAddress).toBeNull();
      expect(sentToSomeoneElse.RecipientAddress).toBe('someone-else@example.com');
      expect(sentToSomeoneElse.DeferredPayload).toBe(JSON.stringify({ Body: 'scheduled body' }));
      expect(sentToSomeoneElse.MessageContent).not.toBeNull();
      expect(sentToSomeoneElse.CorrelationData).not.toBeNull();
    });

    it("leaves an inbound message sent to the erased address untouched: it is the other sender's message", async () => {
      seedEndpoint();
      const inboundToAddress = seedLog({
        ID: 'log-in-to-address',
        CommunicationEndpointID: '44444444-4444-4444-4444-444444444444',
        Direction: 'Receiving',
        RecipientAddress: 'Person@Example.com',
        SenderAddress: 'customer@example.com',
        MessageContent: JSON.stringify({ From: 'customer@example.com', To: ADDRESS, Body: 'a question' }),
      });

      const res = await worker.EraseEndpointPII(EP_ID, 'chan-email', mockUser);

      expect(res.ScrubbedLogs).toBe(0);
      expect(inboundToAddress.RecipientAddress).toBe('Person@Example.com');
      expect(inboundToAddress.SenderAddress).toBe('customer@example.com');
      expect(inboundToAddress.MessageContent).not.toBeNull();
    });

    it('reads and saves logs as the system user, each save inside the erasure scope for that log', async () => {
      const systemUser = { ID: 'system-user', Name: 'System' } as UserInfo;
      vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(systemUser);
      const readAs: Array<UserInfo | undefined> = [];
      const provider = createMockProvider(store);
      const runView = provider.RunView.bind(provider);
      provider.RunView = (async (params: RunViewParams, user?: UserInfo) => {
        if (params.EntityName === 'MJ: Communication Logs') readAs.push(user);
        return runView(params, user);
      }) as IMetadataProvider['RunView'];
      vi.spyOn(CommunicationEngineBase.Instance, 'ProviderToUse', 'get').mockReturnValue(provider);
      seedEndpoint();
      const inbound = seedLog({ ID: 'log-in', CommunicationEndpointID: EP_ID, Direction: 'Receiving', SenderAddress: ADDRESS });
      let scopeActiveDuringSave = false;
      inbound.Save = async function () {
        scopeActiveDuringSave = IsTrustedCommsErasureActive(this as unknown as MJCommunicationLogEntity);
        return true;
      };

      await worker.EraseEndpointPII(EP_ID, 'chan-email', mockUser);

      expect(readAs.length).toBeGreaterThan(0);
      expect(readAs.every((user) => user === systemUser)).toBe(true);
      expect(scopeActiveDuringSave).toBe(true);
      expect(IsTrustedCommsErasureActive(inbound as unknown as MJCommunicationLogEntity)).toBe(false);
    });

    it('scrubs a classic-send log that names the recipient only inside MessageContent', async () => {
      seedEndpoint();
      // Written by BaseEngine.StartLog before it recorded RecipientAddress: no endpoint link, no address column.
      const legacyClassic = seedLog({
        ID: 'log-legacy-classic',
        Direction: 'Sending',
        MessageContent: JSON.stringify({ To: 'Person@Example.com', From: 'news@org.example', Subject: 'Hi', TextBody: 'test send' }),
      });
      const someoneElse = seedLog({
        ID: 'log-legacy-other',
        Direction: 'Sending',
        MessageContent: JSON.stringify({ To: 'another.person@example.com', From: 'news@org.example', Subject: 'Hi' }),
      });

      const res = await worker.EraseEndpointPII(EP_ID, 'chan-email', mockUser);

      expect(res.ScrubbedLogs).toBe(1);
      expect(legacyClassic.MessageContent).toBeNull();
      expect(someoneElse.MessageContent).not.toBeNull();
    });

    it('scrubs every log of an endpoint with more than one page of history', async () => {
      seedEndpoint();
      const logs = Array.from({ length: 501 }, (_, i) =>
        seedLog({ ID: `log-page-${i}`, CommunicationEndpointID: EP_ID, Direction: 'Sending', RecipientAddress: ADDRESS }),
      );
      const runView = vi.spyOn(CommunicationEngineBase.Instance.ProviderToUse, 'RunView');

      const res = await worker.EraseEndpointPII(EP_ID, 'chan-email', mockUser);

      expect(res.ScrubbedLogs).toBe(501);
      expect(logs.every((l) => l.RecipientAddress === null)).toBe(true);
      const logReads = runView.mock.calls.map((c) => c[0]).filter((p) => p.EntityName === 'MJ: Communication Logs');
      expect(logReads[0]).toMatchObject({ MaxRows: 500, BypassCache: true });
      // The second page starts after the last row of the first.
      expect(logReads[1].AfterKey?.KeyValuePairs[0].Value).toBe('log-page-499');
    });

    it('clears an empty-string sender address on a linked inbound log, so the log stops matching', async () => {
      seedEndpoint();
      const inbound = seedLog({ ID: 'log-empty-sender', CommunicationEndpointID: EP_ID, Direction: 'Receiving', SenderAddress: '' });

      const res = await worker.EraseEndpointPII(EP_ID, 'chan-email', mockUser);
      expect(res.ScrubbedLogs).toBe(1);
      expect(inbound.SenderAddress).toBeNull();
      const again = await worker.EraseEndpointPII(EP_ID, 'chan-email', mockUser);
      expect(again.ScrubbedLogs).toBe(0);
    });

    it('clears the sender address of a linked inbound log on a retry by ID, when the address is already gone', async () => {
      seedEndpoint({ Status: 'Erased', NormalizedValue: null });
      const inbound = seedLog({
        ID: 'log-in-retry',
        CommunicationEndpointID: EP_ID,
        Direction: 'Receiving',
        SenderAddress: ADDRESS,
      });
      const res = await worker.EraseEndpointPII(EP_ID, 'chan-email', mockUser);
      expect(res.ScrubbedLogs).toBe(1);
      expect(inbound.SenderAddress).toBeNull();
    });

    it('catches a log written while the first pass ran, after the endpoint is marked Erased', async () => {
      const ep = seedEndpoint();
      seedLog({ ID: 'log-first', CommunicationEndpointID: EP_ID, Direction: 'Sending', RecipientAddress: ADDRESS });
      let racing: MockRecord | undefined;
      const endpointSave = ep.Save;
      ep.Save = async function () {
        // A send that was already past the gate writes its log just before the status flips.
        racing = seedLog({ ID: 'log-racing', CommunicationEndpointID: EP_ID, Direction: 'Sending', RecipientAddress: ADDRESS });
        return endpointSave.call(this);
      };

      const res = await worker.EraseEndpointPII(EP_ID, 'chan-email', mockUser);
      expect(res.ScrubbedLogs).toBe(2);
      expect(racing?.RecipientAddress).toBeNull();
      expect(ep.Status).toBe('Erased');
    });
  });

  describe('EraseEndpointPII never reports success when it could not scrub', () => {
    const EP_ID = '22222222-2222-2222-2222-222222222222';

    function seedErasureFixture(): { log: MockRecord; activity: MockRecord } {
      store['MJ: Communication Endpoints'].push(
        makeRecord(
          'MJ: Communication Endpoints',
          store,
          { ID: EP_ID, BaseMessageTypeID: 'chan-email', NormalizedValue: 'fail@example.com', ValueHash: 'h', Status: 'Active' },
          false,
        ),
      );
      const log = makeRecord(
        'MJ: Communication Logs',
        store,
        { ID: 'log-fail', CommunicationEndpointID: EP_ID, RecipientAddress: 'fail@example.com', DeferredPayload: '{"Body":"x"}' },
        false,
      );
      store['MJ: Communication Logs'].push(log);
      const activity = makeRecord(
        'MJ: Communication Activities',
        store,
        { ID: 'act-fail', CommunicationEndpointID: EP_ID, IPAddress: '198.51.100.7', UserAgent: 'UA' },
        false,
      );
      store['MJ: Communication Activities'].push(activity);
      return { log, activity };
    }

    function failRunViewFor(entityName: string): void {
      const origFromProvider = RunView.FromMetadataProvider;
      vi.spyOn(RunView, 'FromMetadataProvider').mockImplementation((md) => {
        const rv = origFromProvider.call(RunView, md);
        const origRunView = rv.RunView.bind(rv);
        rv.RunView = vi.fn().mockImplementation(async (params: { EntityName: string }, u?: UserInfo) => {
          if (params.EntityName === entityName) {
            return { Success: false, Results: [], ErrorMessage: 'DB read timeout' };
          }
          return origRunView(params as never, u);
        }) as typeof rv.RunView;
        return rv;
      });
    }

    it('throws when a log cannot be saved', async () => {
      const { log } = seedErasureFixture();
      log.Save = async function () {
        this.LatestResult = { Success: false, CompleteMessage: 'deadlock victim' };
        return false;
      };
      await expect(worker.EraseEndpointPII(EP_ID, 'chan-email', mockUser)).rejects.toThrow(/could not scrub communication log log-fail: deadlock victim/);
    });

    it('throws when an activity cannot be saved', async () => {
      const { activity } = seedErasureFixture();
      activity.Save = async function () {
        this.LatestResult = { Success: false, CompleteMessage: 'deadlock victim' };
        return false;
      };
      await expect(worker.EraseEndpointPII(EP_ID, 'chan-email', mockUser)).rejects.toThrow(/could not scrub communication activity act-fail/);
    });

    it('throws when the logs cannot be read', async () => {
      seedErasureFixture();
      failRunViewFor('MJ: Communication Logs');
      await expect(worker.EraseEndpointPII(EP_ID, 'chan-email', mockUser)).rejects.toThrow(/could not read the endpoint's communication logs: DB read timeout/);
    });

    it('throws when the activities cannot be read', async () => {
      seedErasureFixture();
      failRunViewFor('MJ: Communication Activities');
      await expect(worker.EraseEndpointPII(EP_ID, 'chan-email', mockUser)).rejects.toThrow(/could not read the endpoint's communication activities: DB read timeout/);
    });
  });

  it('reports ErrorCount instead of dropping an event when CommunicationLog correlation RunView fails', async () => {
    const origFromProvider = RunView.FromMetadataProvider;
    vi.spyOn(RunView, 'FromMetadataProvider').mockImplementation((md) => {
      const rv = origFromProvider.call(RunView, md);
      const origRunView = rv.RunView.bind(rv);
      rv.RunView = vi.fn().mockImplementation(async (params: { EntityName: string }, u?: UserInfo) => {
        if (params.EntityName === 'MJ: Communication Logs') {
          return { Success: false, Results: [], ErrorMessage: 'DB read timeout' };
        }
        return origRunView(params as never, u);
      }) as typeof rv.RunView;
      return rv;
    });

    const result = await worker.ProcessActivityBatch(
      [
        {
          CommunicationProviderID: 'prov-1',
          UnsubscribeToken: 'tok-unsub-fail',
          EventType: 'Unsubscribed',
          OccurredAt: new Date('2026-02-02T00:00:00Z'),
          IsMachineEvent: false,
        },
      ],
      mockUser,
    );

    expect(result.ErrorCount).toBe(1);
    expect(result.ProcessedCount).toBe(0);
    expect(store['MJ: Communication Activities']).toHaveLength(0);
  });

  it('reports ErrorCount when endpoint resolution RunView fails', async () => {
    const origFromProvider = RunView.FromMetadataProvider;
    vi.spyOn(RunView, 'FromMetadataProvider').mockImplementation((md) => {
      const rv = origFromProvider.call(RunView, md);
      const origRunView = rv.RunView.bind(rv);
      rv.RunView = vi.fn().mockImplementation(async (params: { EntityName: string }, u?: UserInfo) => {
        if (params.EntityName === 'MJ: Communication Endpoints') {
          return { Success: false, Results: [], ErrorMessage: 'Endpoint table unavailable' };
        }
        return origRunView(params as never, u);
      }) as typeof rv.RunView;
      return rv;
    });

    const result = await worker.ProcessActivityBatch(
      [
        {
          CommunicationProviderID: 'prov-1',
          CommunicationEndpointID: 'ep-1',
          EventType: 'Unsubscribed',
          OccurredAt: new Date('2026-02-02T00:00:00Z'),
          IsMachineEvent: false,
        },
      ],
      mockUser,
    );

    expect(result.ErrorCount).toBe(1);
    expect(result.ProcessedCount).toBe(0);
  });

  it('deduplicates first-party events lacking ProviderEventID and copies only caller CorrelationData onto the activity', async () => {
    store['MJ: Communication Logs'].push(
      makeRecord(
        'MJ: Communication Logs',
        store,
        {
          ID: 'log-fp',
          CommunicationProviderID: 'prov-1',
          CommunicationSenderID: 'sender-1',
          CommunicationEndpointID: 'ep-fp',
          TrackingToken: 'tok-fp-1',
          CorrelationData: JSON.stringify({ campaignId: 'camp-fp' }),
          // The rendered body lives in its own column and must never reach the activity.
          DeferredPayload: JSON.stringify({ Subject: 'Secret', Body: 'Private body' }),
        },
        false,
      ),
    );

    const occurredAt = new Date('2026-02-03T12:00:00Z');
    const first = await worker.ProcessActivityBatch(
      [
        {
          CommunicationProviderID: 'prov-1',
          TrackingToken: 'tok-fp-1',
          EventType: 'Opened',
          OccurredAt: occurredAt,
          IsMachineEvent: false,
        },
      ],
      mockUser,
    );
    const second = await worker.ProcessActivityBatch(
      [
        {
          CommunicationProviderID: 'prov-1',
          TrackingToken: 'tok-fp-1',
          EventType: 'Opened',
          OccurredAt: occurredAt,
          IsMachineEvent: false,
        },
      ],
      mockUser,
    );

    expect(first.ProcessedCount).toBe(1);
    expect(second.DuplicateCount).toBe(1);
    expect(second.ProcessedCount).toBe(0);
    expect(store['MJ: Communication Activities']).toHaveLength(1);
    const savedCorrelation = JSON.parse(String(store['MJ: Communication Activities'][0].CorrelationData));
    expect(savedCorrelation).toEqual({ campaignId: 'camp-fp' });
  });

  it.each(['Opened', 'Clicked'] as const)(
    'drops a first-party %s hit whose tracking token matches no log, without recording it or reporting an error',
    async (eventType) => {
      // The tracking routes accept a hit on its signature and leave the lookup to the worker, so a
      // hit for a message that no longer exists reaches it. An error here would make the queue
      // retry the hit for good.
      const result = await worker.ProcessActivityBatch(
        [
          {
            CommunicationProviderID: '',
            ProviderEventID: `hit-unmatched-${eventType}`,
            NormalizedAddress: '',
            TrackingToken: 'tok-no-such-message',
            TargetURL: eventType === 'Clicked' ? 'https://example.com/landing' : undefined,
            EventType: eventType,
            OccurredAt: new Date('2026-03-05T12:00:00Z'),
            IsMachineEvent: false,
          },
        ],
        mockUser,
      );

      expect(result).toEqual({ ProcessedCount: 0, DuplicateCount: 0, ErrorCount: 0, UnmatchedCount: 1 });
      expect(store['MJ: Communication Activities']).toHaveLength(0);
      expect(store['MJ: Communication Provider Events']).toHaveLength(0);
    },
  );

  it('REGRESSION: takes the provider of an open, click or unsubscribe hit from its log, and rejects a redelivery', async () => {
    // MJ's own tracking routes do not know which provider sent the message, so the hit arrives
    // with an idempotency key and no provider. It used to be stamped with the provider named
    // "SendGrid" before it got here.
    store['MJ: Communication Logs'].push(
      makeRecord(
        'MJ: Communication Logs',
        store,
        {
          ID: 'log-mock',
          CommunicationProviderID: 'prov-local-mock',
          CommunicationSenderID: 'sender-1',
          CommunicationEndpointID: 'ep-mock',
          TrackingToken: 'tok-mock-1',
        },
        false,
      ),
    );

    // The real database refuses an empty provider ID (it is not a uniqueidentifier), so the
    // fake refuses it too: a lookup keyed on it must never be issued.
    const provider = CommunicationEngineBase.Instance.ProviderToUse;
    const runView = provider.RunView.bind(provider);
    const emptyProviderLookups: string[] = [];
    vi.spyOn(provider, 'RunView').mockImplementation(async (params: RunViewParams, user?: UserInfo) => {
      if (/CommunicationProviderID\s*=\s*''/.test(params.ExtraFilter ?? '')) {
        emptyProviderLookups.push(params.ExtraFilter ?? '');
        return {
          Success: false,
          Results: [],
          RowCount: 0,
          TotalRowCount: 0,
          ErrorMessage: 'Conversion failed when converting from a character string to uniqueidentifier.',
        } as unknown as Awaited<ReturnType<typeof runView>>;
      }
      return runView(params, user);
    });

    const hit = (): NormalizedActivityEvent => ({
      CommunicationProviderID: '',
      ProviderEventID: 'hit-click-1',
      NormalizedAddress: '',
      TrackingToken: 'tok-mock-1',
      TargetURL: 'https://example.com/landing',
      EventType: 'Clicked',
      OccurredAt: new Date('2026-03-04T12:00:00Z'),
      IsMachineEvent: false,
    });

    const first = await worker.ProcessActivityBatch([hit()], mockUser);
    const redelivered = await worker.ProcessActivityBatch([hit()], mockUser);

    expect(emptyProviderLookups).toEqual([]);
    expect(first).toMatchObject({ ProcessedCount: 1, ErrorCount: 0 });
    expect(redelivered).toMatchObject({ ProcessedCount: 0, DuplicateCount: 1, ErrorCount: 0 });
    expect(store['MJ: Communication Activities']).toHaveLength(1);
    expect(store['MJ: Communication Activities'][0]).toMatchObject({
      CommunicationLogID: 'log-mock',
      CommunicationProviderID: 'prov-local-mock',
      EventType: 'Clicked',
    });
    expect(store['MJ: Communication Provider Events'].map((r) => [r.CommunicationProviderID, r.ProviderEventID])).toEqual([
      ['prov-local-mock', 'hit-click-1'],
    ]);
  });

  it('records a click whose URL is longer than the TargetURL column, shortened to fit', async () => {
    // A provider webhook can report any URL. Left as it is, the activity save is refused and the
    // work item is retried until it gives up.
    const longUrl = `https://example.com/landing?data=${'a'.repeat(3000)}`;

    const result = await worker.ProcessActivityBatch(
      [
        {
          CommunicationProviderID: 'prov-1',
          ProviderEventID: 'evt-long-url',
          NormalizedAddress: 'alice@example.com',
          EventType: 'Clicked',
          TargetURL: longUrl,
          OccurredAt: new Date('2026-03-05T12:00:00Z'),
          IsMachineEvent: false,
        },
      ],
      mockUser,
    );

    expect(result).toMatchObject({ ProcessedCount: 1, ErrorCount: 0 });
    const saved = String(store['MJ: Communication Activities'][0].TargetURL);
    expect(saved).toHaveLength(2000);
    expect(longUrl.startsWith(saved)).toBe(true);
  });
});

describe('BuildErasableLogFilter', () => {
  it('matches legacy classic logs by the To value in MessageContent, with LIKE wildcards and quotes escaped', () => {
    const filter = BuildErasableLogFilter('ep-1', "o'neil_50%@example.com");
    expect(filter).toContain(`LOWER(MessageContent) LIKE '%"to":"o''neil!_50!%@example.com"%' ESCAPE '!'`);
  });

  it('adds no address clause when the address is unknown', () => {
    expect(BuildErasableLogFilter('ep-1', undefined)).not.toContain('LIKE');
  });

  it('ties each address match to the direction in which the address is the endpoint', () => {
    const filter = BuildErasableLogFilter('ep-1', 'a@example.com');
    const populated = 'RecipientAddress IS NOT NULL OR CorrelationData IS NOT NULL OR DeferredPayload IS NOT NULL OR MessageContent IS NOT NULL';
    expect(filter).toBe(
      `(CommunicationEndpointID='ep-1' AND (${populated} OR (Direction='Receiving' AND SenderAddress IS NOT NULL)))` +
        ` OR (Direction='Sending' AND (LOWER(RecipientAddress)='a@example.com' OR LOWER(MessageContent) LIKE '%"to":"a@example.com"%' ESCAPE '!') AND (${populated}))` +
        ` OR LOWER(SenderAddress)='a@example.com'`,
    );
  });
});
