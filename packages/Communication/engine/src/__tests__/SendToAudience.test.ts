/**
 * Tests for `SendToAudience` and `CommunicationEngine.SendToAudience`. Mocks the audience resolver,
 * the metadata provider, and the engine's `SendMessages`/`Send` so tests focus on audience
 * resolution, holdout exclusion (`ExcludeSources`), per-recipient correlation injection, and
 * `PreviewOnly` estimation.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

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
    EntityByName(name: string) {
      if (name === 'Contacts') return { ID: 'entity-contacts-1', PrimaryKeys: [{ Name: 'ID' }] };
      if (name === 'Composites') return { ID: 'entity-composites-1', PrimaryKeys: [{ Name: 'A' }, { Name: 'B' }] };
      return undefined;
    }
  }
  return { Metadata, RunView, LogError: () => {} };
});

vi.mock('@memberjunction/communication-types', () => ({
  MessageRecipient: class {
    To = '';
    FullName?: string;
    ContextData: unknown = undefined;
    CorrelationData?: Record<string, unknown>;
  },
}));

vi.mock('../Engine', () => ({
  CommunicationEngine: {
    Instance: {
      SendMessages: sendMessagesMock,
      Send: sendMock,
      SendToAudience: (params: Parameters<typeof SendToAudience>[0]) => SendToAudience(params),
    },
  },
}));

import { SendToAudience } from '../SendToAudience';
import { CommunicationEngine } from '../Engine';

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

  it('subtracts ExcludeSources holdout records before loading or dispatching messages', async () => {
    resolveMock
      .mockResolvedValueOnce({ EntityName: 'Contacts', RecordIds: ['a', 'b', 'c', 'd'] })
      .mockResolvedValueOnce({ EntityName: 'Contacts', RecordIds: ['B', 'd'] });
    runViewMock.mockResolvedValue({
      Success: true,
      Results: [
        { ID: 'a', Email: 'alice@x' },
        { ID: 'c', Email: 'carol@x' },
      ],
    });
    sendMessagesMock.mockResolvedValue([
      { Success: true, Error: '' },
      { Success: true, Error: '' },
    ]);

    const result = await CommunicationEngine.Instance.SendToAudience(
      args({
        ExcludeSources: [{ kind: 'list', listId: 'holdout-split-test-1' }],
      }),
    );

    expect(result.TotalAudienceSize).toBe(4);
    expect(result.ExcludedCount).toBe(2);
    expect(result.WillReceiveCount).toBe(2);
    expect(runViewMock).toHaveBeenCalledWith(
      expect.objectContaining({
        ExtraFilter: "ID IN ('a','c')",
      }),
    );
    expect(sendMessagesMock).toHaveBeenCalledTimes(1);
    expect(sendMessagesMock.mock.calls[0][3].map((r: { To: string }) => r.To)).toEqual(['alice@x', 'carol@x']);
  });

  it('returns ExcludedCount in PreviewOnly mode without dispatching when holdouts remove everyone or partial audience', async () => {
    resolveMock
      .mockResolvedValueOnce({ EntityName: 'Contacts', RecordIds: ['a', 'b'] })
      .mockResolvedValueOnce({ EntityName: 'Contacts', RecordIds: ['a', 'b'] });

    const allExcluded = await SendToAudience(
      args({
        ExcludeSources: [{ kind: 'list', listId: 'holdout-all' }],
        PreviewOnly: true,
      }),
    );
    expect(allExcluded).toMatchObject({
      TotalAudienceSize: 2,
      ExcludedCount: 2,
      WillReceiveCount: 0,
      SkippedCount: 0,
      PreviewOnly: true,
    });
    expect(runViewMock).not.toHaveBeenCalled();
    expect(sendMessagesMock).not.toHaveBeenCalled();
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('injects PerRecipientCorrelation callback & map and forwards through compliance Send when Envelope is present', async () => {
    resolveMock.mockResolvedValue({ EntityName: 'Contacts', RecordIds: ['c-1', 'c-2'] });
    runViewMock.mockResolvedValue({
      Success: true,
      Results: [
        { ID: 'c-1', Email: 'alice@x', Segment: 'Enterprise' },
        { ID: 'c-2', Email: 'bob@x', Segment: 'MidMarket' },
      ],
    });

    await SendToAudience(
      args({
        AdditionalFields: ['Segment'],
        CorrelationData: { CampaignID: 'camp-q4' },
        PerRecipientCorrelation: (row, recordId) => ({
          SplitCell: recordId === 'c-1' ? 'A' : 'B',
          Segment: row.Segment,
        }),
        Envelope: {
          SenderID: 'sender-1',
          ChannelID: 'chan-email',
          MessageClass: 'Operational',
        },
      }),
    );

    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(sendMessagesMock).not.toHaveBeenCalled();
    const sendCall = sendMock.mock.calls[0][0];
    expect(sendCall.Envelope.CorrelationData).toEqual({ CampaignID: 'camp-q4' });
    expect(sendCall.Recipients).toHaveLength(2);
    expect(sendCall.Recipients[0].CorrelationData).toEqual({
      CampaignID: 'camp-q4',
      SplitCell: 'A',
      Segment: 'Enterprise',
    });
    expect(sendCall.Recipients[1].CorrelationData).toEqual({
      CampaignID: 'camp-q4',
      SplitCell: 'B',
      Segment: 'MidMarket',
    });
  });
});
