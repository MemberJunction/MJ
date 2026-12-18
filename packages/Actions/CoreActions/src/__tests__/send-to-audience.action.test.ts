import { describe, it, expect, vi, beforeEach } from 'vitest';
import { RunActionParams, type ActionParam } from '@memberjunction/actions-base';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { SendAudienceParams, SendToAudienceResult } from '@memberjunction/communication-engine';

const mockState = vi.hoisted(() => ({
  sendToAudienceCalls: [] as SendAudienceParams[],
  sendToAudienceResult: null as SendToAudienceResult | null,
  sendToAudienceError: null as Error | null,
  runViewResults: new Map<string, { Success: boolean; Results: Record<string, unknown>[]; ErrorMessage?: string }>(),
}));

vi.mock('@memberjunction/communication-engine', () => ({
  SendToAudience: vi.fn(async (args: SendAudienceParams) => {
    mockState.sendToAudienceCalls.push(args);
    if (mockState.sendToAudienceError) {
      throw mockState.sendToAudienceError;
    }
    return mockState.sendToAudienceResult;
  }),
}));

vi.mock('@memberjunction/core', async () => {
  const actual = await vi.importActual<typeof import('@memberjunction/core')>('@memberjunction/core');
  class MockRunView {
    public static FromMetadataProvider(): MockRunView {
      return new MockRunView();
    }
    public async RunView(params: { EntityName: string }) {
      return mockState.runViewResults.get(params.EntityName) ?? { Success: true, Results: [] };
    }
  }
  return { ...actual, RunView: MockRunView };
});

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
    mockState.runViewResults.clear();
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
      From: 'hello@acme.com',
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
    expect(call.Message?.From).toBe('hello@acme.com');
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
    mockState.runViewResults.set('MJ: Template Contents', {
      Success: true,
      Results: [
        { ID: 'tc-1', Type: 'HTML', TemplateText: '<p>Hello {{FirstName}}</p>' },
        { ID: 'tc-2', Type: 'Plain Text', TemplateText: 'Hello {{FirstName}}' },
      ],
    });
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
    expect(call.Payload).toEqual({
      Subject: 'Q4 Launch',
      Body: 'Hello {{FirstName}}',
      HTMLBody: '<p>Hello {{FirstName}}</p>',
    });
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
        { RecordID: 'c-1', To: 'maya.lin@acme.com', FullName: 'Maya Lin' },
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
    expect(preview[0].To).toBe('m***n@acme.com');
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

  it('fails loudly when TemplateID fails to load or has no active content', async () => {
    mockState.runViewResults.set('MJ: Template Contents', {
      Success: false,
      Results: [],
      ErrorMessage: 'Template store unavailable',
    });
    const dbErrParams = makeParams({
      Source: JSON.stringify({ kind: 'list', listId: 'list-1' }),
      RecipientField: 'Email',
      SenderID: 'sender-1',
      ChannelID: 'chan-email',
      TemplateID: 'tpl-missing',
    });
    const dbErrRes = await action.Run(dbErrParams);
    expect(dbErrRes.Success).toBe(false);
    expect(dbErrRes.Message).toContain('Template store unavailable');
    expect(mockState.sendToAudienceCalls).toHaveLength(0);

    mockState.runViewResults.set('MJ: Template Contents', {
      Success: true,
      Results: [{ ID: 'tc-1', Type: 'HTML', TemplateText: '<p>Old</p>', IsActive: false }],
    });
    const emptyParams = makeParams({
      Source: JSON.stringify({ kind: 'list', listId: 'list-1' }),
      RecipientField: 'Email',
      SenderID: 'sender-1',
      ChannelID: 'chan-email',
      TemplateID: 'tpl-inactive',
    });
    const emptyRes = await action.Run(emptyParams);
    expect(emptyRes.Success).toBe(false);
    expect(emptyRes.ResultCode).toBe('INVALID_PARAMETER');
    expect(mockState.sendToAudienceCalls).toHaveLength(0);
  });
});
