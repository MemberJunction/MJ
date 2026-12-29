import { describe, it, expect, vi, beforeEach } from 'vitest';
import { RunActionParams, type ActionParam } from '@memberjunction/actions-base';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type {
  ResolveAudienceChannelParams,
  SendAudienceParams,
  SendToAudienceResult,
} from '@memberjunction/communication-engine';

const mockState = vi.hoisted(() => {
  /** Stand-in for the engine's input error; the action maps it to INVALID_PARAMETER. */
  class SendToAudienceInputError extends Error {
    constructor(
      public readonly ParameterName: string,
      message: string,
    ) {
      super(message);
    }
  }
  return {
    SendToAudienceInputError,
    sendToAudienceCalls: [] as SendAudienceParams[],
    sendToAudienceResult: null as SendToAudienceResult | null,
    sendToAudienceError: null as Error | null,
    channelCalls: [] as ResolveAudienceChannelParams[],
    resolvedChannelID: undefined as string | undefined,
  };
});

vi.mock('@memberjunction/communication-engine', () => ({
  SENDER_NOT_FOUND_ERROR: 'Sender not found',
  SendToAudienceInputError: mockState.SendToAudienceInputError,
  SendToAudience: vi.fn(async (args: SendAudienceParams) => {
    mockState.sendToAudienceCalls.push(args);
    if (mockState.sendToAudienceError) {
      throw mockState.sendToAudienceError;
    }
    return mockState.sendToAudienceResult;
  }),
  // The real resolver returns an explicit ChannelID as given and otherwise reads the engine cache.
  ResolveAudienceChannelID: vi.fn(async (args: ResolveAudienceChannelParams) => {
    mockState.channelCalls.push(args);
    return args.ChannelID ?? mockState.resolvedChannelID;
  }),
}));

import { SendToAudienceAction } from '../custom/communication/send-to-audience.action.js';

function makeParams(inputs: Record<string, unknown>): RunActionParams {
  const params = new RunActionParams();
  params.ContextUser = { ID: 'user-1', Name: 'Tester', Email: 'tester@example.com' } as UserInfo;
  params.Provider = {} as IMetadataProvider;
  params.Params = Object.entries(inputs).map(([Name, Value]) => ({
    Name,
    Type: 'Input' as const,
    Value,
  }));
  return params;
}

function getOutput(params: RunActionParams, name: string): ActionParam | undefined {
  return params.Params.find((p) => p.Type === 'Output' && p.Name === name);
}

describe('SendToAudienceAction', () => {
  let action: SendToAudienceAction;

  beforeEach(() => {
    action = new SendToAudienceAction();
    mockState.sendToAudienceCalls = [];
    mockState.sendToAudienceError = null;
    mockState.channelCalls = [];
    mockState.resolvedChannelID = undefined;
    mockState.sendToAudienceResult = {
      TotalAudienceSize: 10,
      WillReceiveCount: 8,
      SkippedCount: 2,
      ExcludedCount: 0,
      Skipped: [
        { RecordID: 'r-1', Reason: 'MISSING_RECIPIENT_FIELD', Message: 'No Email' },
      ],
      Results: [{ Success: true }],
      PreviewOnly: false,
    };
  });

  it('preserves direct provider backward compatibility when provider params are supplied', async () => {
    const params = makeParams({
      Source: JSON.stringify({ kind: 'list', listId: 'list-1' }),
      RecipientField: 'Email',
      FullNameField: 'FullName',
      ProviderName: 'SendGrid',
      ProviderMessageTypeName: 'SingleEmail',
      From: 'hello@example.com',
      Subject: 'Hello',
      Body: 'World',
    });

    const res = await action.Run(params);

    expect(res.Success).toBe(true);
    expect(res.ResultCode).toBe('SUCCESS');
    expect(mockState.sendToAudienceCalls).toHaveLength(1);
    const call = mockState.sendToAudienceCalls[0];
    expect(call.ProviderName).toBe('SendGrid');
    expect(call.ProviderMessageTypeName).toBe('SingleEmail');
    expect(call.Message?.From).toBe('hello@example.com');
    expect(call.Envelope).toBeUndefined();
    expect(getOutput(params, 'TotalAudienceSize')?.Value).toBe(10);
    expect(getOutput(params, 'WillReceiveCount')?.Value).toBe(8);
    expect(getOutput(params, 'SkippedCount')?.Value).toBe(2);
    expect(getOutput(params, 'ExcludedCount')?.Value).toBe(0);
  });

  it('returns MISSING_PARAMETER when direct provider path omits From', async () => {
    const params = makeParams({
      Source: JSON.stringify({ kind: 'list', listId: 'list-1' }),
      RecipientField: 'Email',
      ProviderName: 'SendGrid',
      ProviderMessageTypeName: 'SingleEmail',
    });

    const res = await action.Run(params);

    expect(res.Success).toBe(false);
    expect(res.ResultCode).toBe('MISSING_PARAMETER');
    expect(mockState.sendToAudienceCalls).toHaveLength(0);
  });

  it.each(['IsDryRun', 'PreviewOnly', 'TrackOpens'])('returns INVALID_PARAMETER on a mistyped %s instead of using its default', async (flag) => {
    const params = makeParams({
      Source: JSON.stringify({ kind: 'list', listId: 'list-1' }),
      RecipientField: 'Email',
      SenderID: 'sender-1',
      ChannelID: 'chan-email',
      [flag]: 'ture',
    });

    const res = await action.Run(params);

    expect(res.Success).toBe(false);
    expect(res.ResultCode).toBe('INVALID_PARAMETER');
    expect(res.Message).toContain(flag);
    expect(mockState.sendToAudienceCalls).toHaveLength(0);
  });

  it('returns INVALID_PARAMETER on malformed ExcludeSources', async () => {
    const params = makeParams({
      Source: JSON.stringify({ kind: 'list', listId: 'list-1' }),
      ExcludeSources: '{"notAnArray":true}',
      RecipientField: 'Email',
      SenderID: 'sender-1',
      ChannelID: 'chan-email',
    });

    const res = await action.Run(params);

    expect(res.Success).toBe(false);
    expect(res.ResultCode).toBe('INVALID_PARAMETER');
  });

  it('constructs SendingEnvelope + MessagePayload with ExcludeSources, TemplateID, ScheduledAt, and IsDryRun', async () => {
    mockState.sendToAudienceResult = {
      TotalAudienceSize: 100,
      WillReceiveCount: 80,
      SkippedCount: 20,
      ExcludedCount: 15,
      Skipped: [
        { RecordID: 'r-9', Reason: 'EXCLUDED_BY_SOURCE', Message: 'Excluded' },
      ],
      Results: [],
      SendResult: {
        Success: true,
        CommunicationRunID: 'run-env-1',
        IsAsyncRun: false,
        TotalCount: 80,
        QueuedCount: 0,
        BlockedCount: 12,
        DeferredCount: 0,
        DryRunCount: 68,
      },
      PreviewOnly: false,
    };

    const scheduledIso = '2026-12-20T15:00:00.000Z';
    const params = makeParams({
      Source: JSON.stringify({ kind: 'list', listId: 'list-enterprise' }),
      ExcludeSources: JSON.stringify([{ kind: 'view', viewId: 'view-recent' }]),
      RecipientField: 'Email',
      FullNameField: 'FullName',
      SenderID: 'sender-mkt',
      PreferenceID: 'pref-newsletter',
      MessageClass: 'Marketing',
      ChannelID: 'chan-email',
      TemplateID: 'tpl-q4',
      Subject: 'Q4 Launch',
      ScheduledAt: scheduledIso,
      IsDryRun: 'true',
      DeliveryGuarantee: 'At Most Once',
    });

    const res = await action.Run(params);

    expect(res.Success).toBe(true);
    expect(res.ResultCode).toBe('SUCCESS');
    expect(res.Message).toContain('Dry-run simulated 68');
    expect(mockState.sendToAudienceCalls).toHaveLength(1);
    const call = mockState.sendToAudienceCalls[0];
    expect(call.ExcludeSources).toEqual([{ kind: 'view', viewId: 'view-recent' }]);
    expect(call.Envelope).toEqual({
      SenderID: 'sender-mkt',
      PreferenceID: 'pref-newsletter',
      MessageClass: 'Marketing',
      ChannelID: 'chan-email',
      DeliveryGuarantee: 'At Most Once',
      ScheduledAt: new Date(scheduledIso),
      DryRun: true,
    });
    // The template is passed by reference: the engine renders it per recipient. No template
    // source text may ever be copied into the payload by the action.
    expect(call.TemplateID).toBe('tpl-q4');
    expect(call.Payload).toEqual({ Subject: 'Q4 Launch' });
    expect(getOutput(params, 'ExcludedCount')?.Value).toBe(15);
    expect(getOutput(params, 'BlockedCount')?.Value).toBe(12);
    expect(getOutput(params, 'DryRunCount')?.Value).toBe(68);
    expect(getOutput(params, 'CommunicationRunID')?.Value).toBe('run-env-1');
  });

  it('surfaces ExcludedCount and masked PreviewRecipients on PreviewOnly runs', async () => {
    mockState.sendToAudienceResult = {
      TotalAudienceSize: 50,
      WillReceiveCount: 42,
      SkippedCount: 8,
      ExcludedCount: 5,
      Skipped: [],
      Results: [],
      PreviewRecipients: [
        { RecordID: 'c-1', To: 'maya.lin@example.com', FullName: 'Maya Lin' },
        { RecordID: 'c-2', To: '+15550199', FullName: 'Alex Rivera' },
      ],
      PreviewOnly: true,
    };

    const params = makeParams({
      Source: JSON.stringify({ kind: 'list', listId: 'list-1' }),
      ExcludeSources: JSON.stringify([{ kind: 'list', listId: 'list-holdout' }]),
      RecipientField: 'Email',
      SenderID: 'sender-1',
      ChannelID: 'chan-email',
      MessageClass: 'Marketing',
      PreviewOnly: 'true',
    });

    const res = await action.Run(params);

    expect(res.Success).toBe(true);
    expect(res.ResultCode).toBe('PREVIEW');
    expect(getOutput(params, 'ExcludedCount')?.Value).toBe(5);
    const previewJson = String(getOutput(params, 'PreviewRecipients')?.Value ?? '[]');
    const preview = JSON.parse(previewJson) as Array<{ RecordID: string; To: string; FullName?: string }>;
    expect(preview).toHaveLength(2);
    expect(preview[0].To).toBe('m***n@example.com');
    expect(preview[0].To).not.toContain('maya.lin');
    expect(preview[1].To).toBe('***0199');
  });

  it('rejects malformed Credentials JSON instead of silently falling back to default credentials', async () => {
    const params = makeParams({
      Source: JSON.stringify({ kind: 'list', listId: 'list-1' }),
      RecipientField: 'Email',
      SenderID: 'sender-1',
      ChannelID: 'chan-email',
      Credentials: '{not-valid-json',
    });

    const res = await action.Run(params);

    expect(res.Success).toBe(false);
    expect(res.ResultCode).toBe('INVALID_PARAMETER');
    expect(mockState.sendToAudienceCalls).toHaveLength(0);
  });

  it('rejects invalid ExcludeSources and AdditionalFields elements', async () => {
    const badExclude = makeParams({
      Source: JSON.stringify({ kind: 'list', listId: 'list-1' }),
      ExcludeSources: JSON.stringify([{ notAKind: true }]),
      RecipientField: 'Email',
      SenderID: 'sender-1',
      ChannelID: 'chan-email',
    });
    expect((await action.Run(badExclude)).ResultCode).toBe('INVALID_PARAMETER');

    const badFields = makeParams({
      Source: JSON.stringify({ kind: 'list', listId: 'list-1' }),
      AdditionalFields: JSON.stringify(['Email', '']),
      RecipientField: 'Email',
      SenderID: 'sender-1',
      ChannelID: 'chan-email',
    });
    expect((await action.Run(badFields)).ResultCode).toBe('INVALID_PARAMETER');
  });

  it('reports an engine template rejection as INVALID_PARAMETER and sends nothing else', async () => {
    mockState.sendToAudienceError = new mockState.SendToAudienceInputError(
      'TemplateID',
      "Template 'Old Promo' has no active Text or HTML content",
    );
    const res = await action.Run(
      makeParams({
        Source: JSON.stringify({ kind: 'list', listId: 'list-1' }),
        RecipientField: 'Email',
        SenderID: 'sender-1',
        ChannelID: 'chan-email',
        TemplateID: 'tpl-inactive',
      }),
    );
    expect(res.Success).toBe(false);
    expect(res.ResultCode).toBe('INVALID_PARAMETER');
    expect(res.Message).toContain('no active Text or HTML content');
    expect(mockState.sendToAudienceCalls).toHaveLength(1);
  });

  it('passes explicit Body and HTMLBody through beside a TemplateID without merging content itself', async () => {
    mockState.sendToAudienceResult = { ...mockState.sendToAudienceResult!, Results: [], SendResult: pipelineResult() };
    await action.Run(
      makeParams({
        Source: JSON.stringify({ kind: 'list', listId: 'list-1' }),
        RecipientField: 'Email',
        SenderID: 'sender-1',
        ChannelID: 'chan-email',
        TemplateID: 'tpl-1',
        Body: 'Plain override',
        HTMLBody: '<p>HTML override</p>',
      }),
    );
    const call = mockState.sendToAudienceCalls[0];
    expect(call.TemplateID).toBe('tpl-1');
    expect(call.Payload).toEqual({ Body: 'Plain override', HTMLBody: '<p>HTML override</p>' });
  });

  it('carries HTMLBody into the direct provider message', async () => {
    const res = await action.Run(
      makeParams({
        Source: JSON.stringify({ kind: 'list', listId: 'list-1' }),
        RecipientField: 'Email',
        ProviderName: 'SendGrid',
        ProviderMessageTypeName: 'SingleEmail',
        From: 'hello@example.com',
        Subject: 'Hello',
        Body: 'World',
        HTMLBody: '<p>World</p>',
      }),
    );
    expect(res.Success).toBe(true);
    const call = mockState.sendToAudienceCalls[0];
    expect(call.Envelope).toBeUndefined();
    expect(call.Message?.Body).toBe('World');
    expect(call.Message?.HTMLBody).toBe('<p>World</p>');
  });

  describe('compliance routing by MessageClass', () => {
    const directProviderInputs = {
      Source: JSON.stringify({ kind: 'list', listId: 'list-1' }),
      RecipientField: 'Email',
      ProviderName: 'SendGrid',
      ProviderMessageTypeName: 'SingleEmail',
      From: 'hello@example.com',
      Subject: 'Hello',
      Body: 'World',
    };

    it.each(['Marketing', 'Operational', 'Transactional'] as const)(
      'never sends a %s message down the direct provider path, even with full provider inputs and no Sender',
      async (messageClass) => {
        mockState.resolvedChannelID = 'chan-from-cache';
        mockState.sendToAudienceResult = { ...mockState.sendToAudienceResult!, Results: [], SendResult: pipelineResult() };

        const res = await action.Run(makeParams({ ...directProviderInputs, MessageClass: messageClass }));

        expect(res.Success).toBe(true);
        expect(mockState.sendToAudienceCalls).toHaveLength(1);
        const call = mockState.sendToAudienceCalls[0];
        expect(call.Envelope).toMatchObject({ MessageClass: messageClass, ChannelID: 'chan-from-cache' });
        expect(call.Envelope?.SenderID).toBeUndefined();
        // None of the direct-path arguments may be present on a gated send.
        expect(call.ProviderName).toBeUndefined();
        expect(call.ProviderMessageTypeName).toBeUndefined();
        expect(call.Message).toBeUndefined();
        expect(mockState.channelCalls[0]).toMatchObject({ ProviderMessageTypeName: 'SingleEmail' });
      },
    );

    it('fails with a clear Sender-required error when the pipeline finds no sender', async () => {
      mockState.resolvedChannelID = 'chan-from-cache';
      mockState.sendToAudienceResult = {
        ...mockState.sendToAudienceResult!,
        Results: [],
        SendResult: { ...pipelineResult(), Success: false, QueuedCount: 0, BlockedCount: 8, ErrorMessage: 'Sender not found' },
      };

      const res = await action.Run(makeParams({ ...directProviderInputs, MessageClass: 'Marketing' }));

      expect(res.Success).toBe(false);
      expect(res.ResultCode).toBe('INVALID_PARAMETER');
      expect(res.Message).toContain('A Sender is required');
    });

    it('still takes the direct provider path when no MessageClass or other pipeline input is given', async () => {
      const res = await action.Run(makeParams(directProviderInputs));
      expect(res.Success).toBe(true);
      expect(mockState.sendToAudienceCalls[0].Envelope).toBeUndefined();
      expect(mockState.sendToAudienceCalls[0].ProviderName).toBe('SendGrid');
      expect(mockState.channelCalls).toHaveLength(0);
    });

    it('returns MISSING_PARAMETER for ChannelID when a pipeline send cannot resolve a channel', async () => {
      const res = await action.Run(
        makeParams({ Source: directProviderInputs.Source, RecipientField: 'Email', MessageClass: 'Marketing', Body: 'Hi' }),
      );
      expect(res.Success).toBe(false);
      expect(res.ResultCode).toBe('MISSING_PARAMETER');
      expect(res.Message).toContain('ChannelID');
      expect(mockState.sendToAudienceCalls).toHaveLength(0);
    });
  });
});

function pipelineResult(): NonNullable<SendToAudienceResult['SendResult']> {
  return {
    Success: true,
    CommunicationRunID: 'run-1',
    IsAsyncRun: false,
    TotalCount: 8,
    QueuedCount: 8,
    BlockedCount: 0,
    DeferredCount: 0,
  };
}
