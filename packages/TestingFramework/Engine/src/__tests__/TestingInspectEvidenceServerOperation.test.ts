import { describe, expect, it, vi } from 'vitest';
import type { EntityInfo, IMetadataProvider, UserInfo } from '@memberjunction/core';
import { RunView } from '@memberjunction/core';
import { TestingInspectEvidenceServerOperation } from '../operations/TestingInspectEvidenceServerOperation';

const RUN_ID = '11111111-1111-4111-8111-111111111111';

function mockProvider(
    permissions: Record<string, boolean>,
    flsDeniedByEntity: Record<string, string[]> = {},
): IMetadataProvider {
    return {
        EntityByName: (name: string) => {
            if (!(name in permissions)) {
                return undefined;
            }
            const deniedFields = flsDeniedByEntity[name] ?? [];
            const fieldSecurityApplies = deniedFields.length > 0;
            const deniedSet = new Set(deniedFields.map((f) => f.trim().toLowerCase()));
            return {
                Name: name,
                ID: `id-${name}`,
                FieldLevelSecurityApplies: fieldSecurityApplies,
                EffectiveReadFieldSecurityApplies: fieldSecurityApplies,
                EnableFieldLevelSecurity: fieldSecurityApplies,
                EncryptedFields: [],
                ParentChain: [],
                Fields: deniedFields.map((fieldName) => ({
                    Name: fieldName,
                    CodeName: fieldName,
                    Encrypt: false,
                    EnableFieldLevelSecurity: true,
                    IsPrimaryKey: false,
                })),
                GetDeniedReadFields: (u: UserInfo) => (u.ID === 'restricted-user' ? deniedSet : new Set<string>()),
                GetEffectiveDeniedReadFields: (u: UserInfo) => (u.ID === 'restricted-user' ? deniedSet : new Set<string>()),
                GetUserPermisions: () => ({
                    CanRead: permissions[name],
                    CanCreate: false,
                    CanUpdate: false,
                    CanDelete: false,
                }),
            } as unknown as EntityInfo;
        },
    } as unknown as IMetadataProvider;
}

describe('TestingInspectEvidenceServerOperation', () => {
    const op = new TestingInspectEvidenceServerOperation();
    const user = { ID: 'user-1', UserRoles: [{ RoleID: 'role-1' }] } as unknown as UserInfo;

    it('sets DisallowMagicLinkScope=true and fails closed on invalid GetScopeResourceIds', () => {
        expect(op.DisallowMagicLinkScope).toBe(true);
        expect(op.GetScopeResourceIds({ SourceEntity: 'MJ: AI Agent Runs', SourceRunId: 'invalid' })).toEqual([]);
        expect(op.GetScopeResourceIds({ SourceEntity: 'MJ: AI Agent Runs', SourceRunId: RUN_ID })).toEqual([RUN_ID]);
    });

    it('rejects Magic Link sessions with FORBIDDEN', async () => {
        const magicUser = {
            ...user,
            IsMagicLinkAnonymous: true,
        } as unknown as UserInfo;
        const result = await op.ExecuteServer(
            { SourceEntity: 'MJ: AI Prompt Runs', SourceRunId: RUN_ID },
            { provider: mockProvider({ 'MJ: AI Prompt Runs': true }), user: magicUser },
        );

        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe('FORBIDDEN');
    });

    it('rejects users lacking entity read permission on the source run entity', async () => {
        const result = await op.ExecuteServer(
            { SourceEntity: 'MJ: AI Agent Runs', SourceRunId: RUN_ID },
            {
                provider: mockProvider({ 'MJ: AI Agent Runs': false, 'MJ: AI Agent Run Steps': true }),
                user,
            },
        );

        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe('FORBIDDEN');
    });

    it('rejects users lacking read permission on MJ: AI Agent Run Steps when IncludeSteps is true', async () => {
        const result = await op.ExecuteServer(
            { SourceEntity: 'MJ: AI Agent Runs', SourceRunId: RUN_ID, IncludeSteps: true },
            {
                provider: mockProvider({ 'MJ: AI Agent Runs': true, 'MJ: AI Agent Run Steps': false }),
                user,
            },
        );

        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe('FORBIDDEN');
    });

    it('rejects unsupported entities and invalid UUIDs with INVALID_INPUT', async () => {
        const provider = mockProvider({ 'MJ: AI Prompt Runs': true });
        const badEntity = await op.ExecuteServer(
            { SourceEntity: 'MJ: Users' as 'MJ: AI Prompt Runs', SourceRunId: RUN_ID },
            { provider, user },
        );
        expect(badEntity.Success).toBe(false);
        expect(badEntity.ResultCode).toBe('INVALID_INPUT');

        const badId = await op.ExecuteServer(
            { SourceEntity: 'MJ: AI Prompt Runs', SourceRunId: 'not-a-uuid' },
            { provider, user },
        );
        expect(badId.Success).toBe(false);
        expect(badId.ResultCode).toBe('INVALID_INPUT');
    });

    it('returns NOT_FOUND when the run does not exist or is hidden by RLS', async () => {
        const spy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
        } as unknown as RunView);

        const result = await op.ExecuteServer(
            { SourceEntity: 'MJ: AI Prompt Runs', SourceRunId: RUN_ID },
            { provider: mockProvider({ 'MJ: AI Prompt Runs': true }), user },
        );
        spy.mockRestore();

        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe('NOT_FOUND');
    });

    it('returns a verified redacted Run Tape on success', async () => {
        const spy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockResolvedValue({
                Success: true,
                Results: [
                    {
                        ID: RUN_ID,
                        Messages: JSON.stringify([{ role: 'user', content: 'hi alice@example.com' }]),
                        Result: JSON.stringify({ ok: true }),
                        Success: true,
                        ExecutionTimeMS: 120,
                    },
                ],
            }),
        } as unknown as RunView);

        const result = await op.ExecuteServer(
            { SourceEntity: 'MJ: AI Prompt Runs', SourceRunId: RUN_ID },
            { provider: mockProvider({ 'MJ: AI Prompt Runs': true }), user },
        );
        spy.mockRestore();

        expect(result.Success).toBe(true);
        expect(result.Output?.Tape.Redaction.VerifiedClean).toBe(true);
        expect(JSON.stringify(result.Output?.Tape)).not.toContain('alice@example.com');
    });

    it('projects out FLS-denied fields on MJ: AI Prompt Runs for restricted users while preserving allowed fields', async () => {
        const restrictedUser = { ID: 'restricted-user', UserRoles: [{ RoleID: 'role-restricted' }] } as unknown as UserInfo;
        const unrestrictedUser = { ID: 'admin-user', UserRoles: [{ RoleID: 'role-admin' }] } as unknown as UserInfo;
        const provider = mockProvider({ 'MJ: AI Prompt Runs': true }, { 'MJ: AI Prompt Runs': ['Result'] });

        const spy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockResolvedValue({
                Success: true,
                Results: [
                    {
                        ID: RUN_ID,
                        Messages: JSON.stringify([{ role: 'user', content: 'ping bob@example.com' }]),
                        Result: JSON.stringify({ secretPayload: 'RESTRICTED_RESULT_PAYLOAD_XYZ' }),
                        Success: true,
                        ExecutionTimeMS: 95,
                    },
                ],
            }),
        } as unknown as RunView);

        const restrictedResult = await op.ExecuteServer(
            { SourceEntity: 'MJ: AI Prompt Runs', SourceRunId: RUN_ID },
            { provider, user: restrictedUser },
        );
        const unrestrictedResult = await op.ExecuteServer(
            { SourceEntity: 'MJ: AI Prompt Runs', SourceRunId: RUN_ID },
            { provider, user: unrestrictedUser },
        );
        spy.mockRestore();

        expect(restrictedResult.Success).toBe(true);
        expect(restrictedResult.Output?.EntityFlsApplied).toBe(true);
        expect(restrictedResult.Output?.RedactedFieldNames).toContain('Result');
        expect(restrictedResult.Output?.Tape.Redaction.FlsRedactedFields).toContain('Result');
        expect(JSON.stringify(restrictedResult.Output)).not.toContain('RESTRICTED_RESULT_PAYLOAD_XYZ');
        expect(JSON.stringify(restrictedResult.Output?.Tape.InputSummary)).toContain('__EMAIL_1__');

        expect(unrestrictedResult.Success).toBe(true);
        expect(unrestrictedResult.Output?.RedactedFieldNames).not.toContain('Result');
        expect(JSON.stringify(unrestrictedResult.Output?.Tape.OutputSummary)).toContain('RESTRICTED_RESULT_PAYLOAD_XYZ');
    });

    it('projects out FLS-denied fields on both MJ: AI Agent Runs and MJ: AI Agent Run Steps', async () => {
        const restrictedUser = { ID: 'restricted-user', UserRoles: [{ RoleID: 'role-restricted' }] } as unknown as UserInfo;
        const provider = mockProvider(
            { 'MJ: AI Agent Runs': true, 'MJ: AI Agent Run Steps': true },
            { 'MJ: AI Agent Runs': ['FinalPayload'], 'MJ: AI Agent Run Steps': ['InputData'] },
        );

        const spy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockImplementation(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: AI Agent Runs') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: RUN_ID,
                                Status: 'Completed',
                                Success: true,
                                StartingPayload: JSON.stringify({ q: 'hello' }),
                                FinalPayload: JSON.stringify({ classified: 'DENIED_AGENT_FINAL_PAYLOAD' }),
                            },
                        ],
                    };
                }
                return {
                    Success: true,
                    Results: [
                        {
                            ID: '22222222-2222-4222-8222-222222222221',
                            AgentRunID: RUN_ID,
                            StepNumber: 1,
                            StepName: 'Secret Lookup',
                            StepType: 'Actions',
                            Status: 'Completed',
                            InputData: JSON.stringify({ tokenHint: 'DENIED_STEP_INPUT_DATA' }),
                            OutputData: JSON.stringify({ status: 'ok' }),
                        },
                    ],
                };
            }),
        } as unknown as RunView);

        const result = await op.ExecuteServer(
            { SourceEntity: 'MJ: AI Agent Runs', SourceRunId: RUN_ID, IncludeSteps: true },
            { provider, user: restrictedUser },
        );
        spy.mockRestore();

        expect(result.Success).toBe(true);
        expect(result.Output?.EntityFlsApplied).toBe(true);
        expect(result.Output?.RedactedFieldNames).toContain('FinalPayload');
        expect(result.Output?.RedactedFieldNames).toContain('Step.InputData');
        expect(result.Output?.Tape.Redaction.FlsRedactedFields).toContain('FinalPayload');
        expect(result.Output?.Tape.Redaction.FlsRedactedFields).toContain('Step.InputData');
        const serialized = JSON.stringify(result.Output);
        expect(serialized).not.toContain('DENIED_AGENT_FINAL_PAYLOAD');
        expect(serialized).not.toContain('DENIED_STEP_INPUT_DATA');
    });
});
