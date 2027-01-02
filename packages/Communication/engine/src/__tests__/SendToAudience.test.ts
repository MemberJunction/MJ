/**
 * Tests for `SendToAudience`. Mocks the audience resolver, the metadata
 * provider, and the engine's `SendMessages` so the test stays purely
 * focused on the field-mapping + skip-on-missing-field policy.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

// ---- hoisted mocks (vi.hoisted runs before module imports below) ----
const { resolveMock, sendMessagesMock, sendMock, runViewMock } = vi.hoisted(() => ({
  resolveMock: vi.fn(),
  sendMessagesMock: vi.fn(),
  sendMock: vi.fn(),
  runViewMock: vi.fn(),
}));

vi.mock('@memberjunction/lists', () => ({
  AudienceResolver: class {
    Resolve = resolveMock;
  },
}));

vi.mock('@memberjunction/core', () => {
  class RunView {
    constructor(_p?: unknown) {}
    static FromMetadataProvider() {
      return new RunView();
    }
    RunView(params: unknown) {
      return runViewMock(params);
    }
  }
  class Metadata {
    static Provider = undefined;
    EntityByName(name: string) {
      if (name === 'Contacts') {
        const pk = { Name: 'ID', Type: 'uniqueidentifier', IsUniqueIdentifier: true };
        return {
          ID: '55555555-5555-4555-8555-555555555555',
          PrimaryKeys: [pk],
          FirstPrimaryKey: pk,
        };
      }
      if (name === 'CaseSensitiveAccounts') {
        const pk = { Name: 'AccountCode', Type: 'nvarchar', IsUniqueIdentifier: false };
        return {
          ID: '77777777-7777-4777-8777-777777777777',
          PrimaryKeys: [pk],
          FirstPrimaryKey: pk,
        };
      }
      if (name === 'Composites') {
        const pkA = { Name: 'A', Type: 'nvarchar' };
        return {
          ID: '66666666-6666-4666-8666-666666666666',
          PrimaryKeys: [pkA, { Name: 'B', Type: 'nvarchar' }],
          FirstPrimaryKey: pkA,
        };
      }
      return undefined;
    }
  }
  return { Metadata, RunView, LogError: () => {} };
});

vi.mock('@memberjunction/communication-types', () => ({
  BaseCommunicationPrincipal: class {
    public async CheckEligibility() {
      return new Map();
    }
  },
  CommunicationEngineBase: {
    Instance: {
      Loaded: true,
      Principals: [],
      BaseMessageTypes: [],
      ProviderToUse: undefined,
      ContextUser: undefined,
      Config: vi.fn().mockResolvedValue(undefined),
    },
  },
  MessageRecipient: class {
    To = '';
    FullName?: string;
    ContextData: Record<string, string | number | boolean | null | undefined> | undefined = undefined;
    CorrelationData?: Record<string, string | number | boolean | null | undefined> = undefined;
  },
  // The engine import below is mocked too; communication-types only
  // needs these named exports to satisfy the import statement.
}));

// Templated sends are covered unmocked in SendToAudience.Template.test.ts; the real renderer pulls
// in the template engine, which cannot load against this file's cut-down @memberjunction/core.
vi.mock('../PayloadTemplateRenderer', () => ({
  ResolveMessageTemplate: vi.fn(),
}));

vi.mock('../Engine', () => ({
  CommunicationEngine: {
    Instance: {
      SendMessages: sendMessagesMock,
      Send: sendMock,
    },
  },
}));

import { SendToAudience } from '../SendToAudience';

const CTX_USER = { ID: 'u1', Name: 'Test', Email: 't@x', UserRoles: [] };

function args(over: Partial<Parameters<typeof SendToAudience>[0]> = {}) {
  return {
    Source: { kind: 'view' as const, viewId: 'v1' },
    RecipientField: 'Email',
    ProviderName: 'SendGrid',
    ProviderMessageTypeName: 'SingleEmail',
    Message: { To: '', Subject: 'Hi' } as never,
    ContextUser: CTX_USER as never,
    ...over,
  };
}

describe('SendToAudience', () => {
  beforeEach(() => {
    resolveMock.mockReset();
    sendMessagesMock.mockReset();
    sendMock.mockReset();
    runViewMock.mockReset();
    sendMessagesMock.mockResolvedValue([]);
    sendMock.mockResolvedValue({
      Success: true,
      IsAsyncRun: false,
      TotalCount: 0,
      QueuedCount: 0,
      BlockedCount: 0,
      DeferredCount: 0,
      Outcomes: [],
    });
  });

  it('returns an empty result when the audience is empty (no send)', async () => {
    resolveMock.mockResolvedValue({ EntityName: 'Contacts', RecordIds: [] });
    const result = await SendToAudience(args());
    expect(result).toEqual({
      TotalAudienceSize: 0,
      WillReceiveCount: 0,
      SkippedCount: 0,
      Skipped: [],
      Results: [],
      PreviewOnly: false,
    });
    expect(sendMessagesMock).not.toHaveBeenCalled();
  });

  it('builds recipients from the mapped field', async () => {
    resolveMock.mockResolvedValue({ EntityName: 'Contacts', RecordIds: ['a', 'b'] });
    runViewMock.mockResolvedValue({
      Success: true,
      Results: [
        { ID: 'a', Email: 'alice@x', FirstLastName: 'Alice' },
        { ID: 'b', Email: 'bob@x', FirstLastName: 'Bob' },
      ],
    });
    sendMessagesMock.mockResolvedValue([
      { Success: true, Error: '' },
      { Success: true, Error: '' },
    ]);
    const result = await SendToAudience(args({ FullNameField: 'FirstLastName' }));
    expect(result.TotalAudienceSize).toBe(2);
    expect(result.WillReceiveCount).toBe(2);
    expect(result.SkippedCount).toBe(0);
    expect(sendMessagesMock).toHaveBeenCalledTimes(1);
    const recipients = sendMessagesMock.mock.calls[0][3];
    expect(recipients).toHaveLength(2);
    expect(recipients[0].To).toBe('alice@x');
    expect(recipients[0].FullName).toBe('Alice');
  });

  it('skips records whose recipient field is missing or empty', async () => {
    resolveMock.mockResolvedValue({ EntityName: 'Contacts', RecordIds: ['a', 'b', 'c'] });
    runViewMock.mockResolvedValue({
      Success: true,
      Results: [
        { ID: 'a', Email: 'alice@x' },
        { ID: 'b', Email: '' },
        { ID: 'c', Email: null },
      ],
    });
    const result = await SendToAudience(args());
    expect(result.TotalAudienceSize).toBe(3);
    expect(result.WillReceiveCount).toBe(1);
    expect(result.SkippedCount).toBe(2);
    expect(result.Skipped.map((s) => s.RecordID).sort()).toEqual(['b', 'c']);
    expect(result.Skipped.every((s) => s.Reason === 'MISSING_RECIPIENT_FIELD')).toBe(true);
  });

  it('does not call SendMessages when PreviewOnly is true', async () => {
    resolveMock.mockResolvedValue({ EntityName: 'Contacts', RecordIds: ['a'] });
    runViewMock.mockResolvedValue({
      Success: true,
      Results: [{ ID: 'a', Email: 'a@x' }],
    });
    const result = await SendToAudience(args({ PreviewOnly: true }));
    expect(result.PreviewOnly).toBe(true);
    expect(result.WillReceiveCount).toBe(1);
    expect(sendMessagesMock).not.toHaveBeenCalled();
  });

  it('reports all records as skipped for composite-PK entities', async () => {
    resolveMock.mockResolvedValue({ EntityName: 'Composites', RecordIds: ['A|1||B|x', 'A|2||B|y'] });
    const result = await SendToAudience(args({ Source: { kind: 'view', viewId: 'v' } }));
    expect(result.SkippedCount).toBe(2);
    expect(result.WillReceiveCount).toBe(0);
    expect(result.Skipped.every((s) => s.Reason === 'INVALID_RECIPIENT_FIELD')).toBe(true);
    expect(sendMessagesMock).not.toHaveBeenCalled();
  });

  it('excludes Split Test holdout records supplied via ExcludeSources before loading or sending', async () => {
    resolveMock
      .mockResolvedValueOnce({ EntityName: 'Contacts', RecordIds: ['c-1', 'c-2', 'c-3', 'c-4'] })
      .mockResolvedValueOnce({ EntityName: 'Contacts', RecordIds: ['C-2'] })
      .mockResolvedValueOnce({ EntityName: 'Contacts', RecordIds: ['c-4'] });
    runViewMock.mockResolvedValue({
      Success: true,
      Results: [
        { ID: 'c-1', Email: 'c1@example.test' },
        { ID: 'c-3', Email: 'c3@example.test' },
      ],
    });
    sendMessagesMock.mockResolvedValue([
      { Success: true, Error: '' },
      { Success: true, Error: '' },
    ]);

    const result = await SendToAudience(
      args({
        ExcludeSources: [
          { kind: 'list', listId: 'holdout-list-1' },
          { kind: 'view', viewId: 'recent-contacted-view' },
        ],
      }),
    );

    expect(result.TotalAudienceSize).toBe(4);
    expect(result.ExcludedCount).toBe(2);
    expect(result.WillReceiveCount).toBe(2);
    expect(result.SkippedCount).toBe(2);
    expect(result.Skipped.filter((s) => s.Reason === 'EXCLUDED_BY_SOURCE').map((s) => s.RecordID)).toEqual([
      'c-2',
      'c-4',
    ]);
    // RunView only queried the 2 non-excluded records
    const rvParams = runViewMock.mock.calls[0][0] as { ExtraFilter: string };
    expect(rvParams.ExtraFilter).toContain("'c-1'");
    expect(rvParams.ExtraFilter).toContain("'c-3'");
    expect(rvParams.ExtraFilter).not.toContain('c-2');
    expect(rvParams.ExtraFilter).not.toContain('c-4');
    expect(sendMessagesMock).toHaveBeenCalledTimes(1);
    const recipients = sendMessagesMock.mock.calls[0][3] as Array<{ To: string }>;
    expect(recipients.map((r) => r.To)).toEqual(['c1@example.test', 'c3@example.test']);
  });

  it('injects PerRecipientCorrelation onto each MessageRecipient and compliance Send target', async () => {
    resolveMock.mockResolvedValue({ EntityName: 'Contacts', RecordIds: ['c-1', 'c-2'] });
    runViewMock.mockResolvedValue({
      Success: true,
      Results: [
        { ID: 'c-1', Email: 'alice@example.test', Segment: 'Enterprise' },
        { ID: 'c-2', Email: 'bob@example.test', Segment: 'SMB' },
      ],
    });
    sendMock.mockResolvedValue({
      Success: true,
      IsAsyncRun: false,
      TotalCount: 2,
      QueuedCount: 2,
      BlockedCount: 0,
      DeferredCount: 0,
      Outcomes: [],
    });

    const result = await SendToAudience(
      args({
        AdditionalFields: ['Segment'],
        PerRecipientCorrelation: (row, recordId) => ({
          SplitTestArmID: recordId === 'c-1' ? 'arm-a' : 'arm-b',
          Segment: row['Segment'],
        }),
        Envelope: {
          ChannelID: 'chan-email',
          MessageClass: 'Operational',
          CorrelationData: { CampaignID: 'camp-42' },
        },
        Payload: { Subject: 'Split Test', Body: 'Hello' },
      }),
    );

    expect(result.WillReceiveCount).toBe(2);
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(sendMessagesMock).not.toHaveBeenCalled();
    const sendParams = sendMock.mock.calls[0][0] as {
      Recipients: Array<{
        Principal?: { RecordID: string; RecordData?: Record<string, string | number | boolean | null | undefined> };
        CorrelationData?: Record<string, string | number | boolean | null | undefined>;
      }>;
    };
    expect(sendParams.Recipients).toHaveLength(2);
    expect(sendParams.Recipients[0].Principal?.RecordData).toBeUndefined();
    expect(sendParams.Recipients[1].Principal?.RecordData).toBeUndefined();
    expect(sendParams.Recipients[0].CorrelationData).toEqual({
      SplitTestArmID: 'arm-a',
      Segment: 'Enterprise',
    });
    expect(sendParams.Recipients[1].CorrelationData).toEqual({
      SplitTestArmID: 'arm-b',
      Segment: 'SMB',
    });
  });

  it('returns PreviewOnly dry-run estimation with holdouts and correlation without dispatching messages', async () => {
    resolveMock
      .mockResolvedValueOnce({ EntityName: 'Contacts', RecordIds: ['c-1', 'c-2', 'c-3'] })
      .mockResolvedValueOnce({ EntityName: 'Contacts', RecordIds: ['c-3'] });
    runViewMock.mockResolvedValue({
      Success: true,
      Results: [
        { ID: 'c-1', Email: 'a@example.test' },
        { ID: 'c-2', Email: '' },
      ],
    });

    const result = await SendToAudience(
      args({
        ExcludeSources: [{ kind: 'list', listId: 'holdout-1' }],
        PerRecipientCorrelation: { 'c-1': { Arm: 'Treatment' } },
        PreviewOnly: true,
      }),
    );

    expect(result.PreviewOnly).toBe(true);
    expect(result.TotalAudienceSize).toBe(3);
    expect(result.ExcludedCount).toBe(1);
    expect(result.WillReceiveCount).toBe(1);
    expect(result.SkippedCount).toBe(2);
    expect(result.PreviewRecipients).toEqual([
      { RecordID: 'c-1', To: 'a@example.test', CorrelationData: { Arm: 'Treatment' } },
    ]);
    expect(sendMessagesMock).not.toHaveBeenCalled();
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('rejects ExcludeSources targeting a different entity than Source', async () => {
    resolveMock
      .mockResolvedValueOnce({ EntityName: 'Contacts', RecordIds: ['c-1'] })
      .mockResolvedValueOnce({ EntityName: 'Accounts', RecordIds: ['acc-1'] });

    await expect(
      SendToAudience(args({ ExcludeSources: [{ kind: 'list', listId: 'wrong-entity-list' }] })),
    ).rejects.toThrow(/ExcludeSources entity mismatch/);
  });

  it('compares non-UUID primary keys case-sensitively in ExcludeSources so distinct keys never collide', async () => {
    resolveMock
      .mockResolvedValueOnce({ EntityName: 'CaseSensitiveAccounts', RecordIds: ['AbC', 'abc', 'XYZ'] })
      .mockResolvedValueOnce({ EntityName: 'CaseSensitiveAccounts', RecordIds: ['AbC'] });
    runViewMock.mockResolvedValue({
      Success: true,
      Results: [
        { AccountCode: 'abc', Email: 'lower@example.test' },
        { AccountCode: 'XYZ', Email: 'xyz@example.test' },
      ],
    });

    const result = await SendToAudience(
      args({
        ExcludeSources: [{ kind: 'list', listId: 'case-sensitive-holdout' }],
        PerRecipientCorrelation: {
          AbC: { Arm: 'UpperShouldNotMatchLower' },
          abc: { Arm: 'LowerExactMatch' },
        },
        PreviewOnly: true,
      }),
    );

    expect(result.TotalAudienceSize).toBe(3);
    expect(result.ExcludedCount).toBe(1);
    expect(result.WillReceiveCount).toBe(2);
    expect(result.Skipped).toEqual([
      { RecordID: 'AbC', Reason: 'EXCLUDED_BY_SOURCE', Message: 'Record excluded by ExcludeSources' },
    ]);
    expect(result.PreviewRecipients).toEqual([
      { RecordID: 'abc', To: 'lower@example.test', CorrelationData: { Arm: 'LowerExactMatch' } },
      { RecordID: 'XYZ', To: 'xyz@example.test' },
    ]);
  });
});
