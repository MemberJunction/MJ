import { describe, expect, it, vi } from 'vitest';
import type { EntityInfo, IMetadataProvider, UserInfo } from '@memberjunction/core';
import { RunView } from '@memberjunction/core';
import { TestingInspectEvidenceServerOperation } from '../operations/TestingInspectEvidenceServerOperation';

const RUN_ID = '11111111-1111-4111-8111-111111111111';

function mockProvider(permissions: Record<string, boolean>, flsFields: Array<{ Name: string; RoleAllowed: boolean }> = []): IMetadataProvider {
    return {
        EntityByName: (name: string) => {
            if (!(name in permissions)) {
                return undefined;
            }
            const fieldSecurityApplies = flsFields.length > 0 && name === 'MJ: AI Prompt Runs';
            return {
                Name: name,
                ID: `id-${name}`,
                FieldLevelSecurityApplies: fieldSecurityApplies,
                EnableFieldLevelSecurity: fieldSecurityApplies,
                Fields: flsFields.map((f) => ({
                    Name: f.Name,
                    EnableFieldLevelSecurity: true,
                    IsPrimaryKey: f.Name === 'ID',
                    UserCanRead: () => f.RoleAllowed,
                    FieldSecurityRules: [
                        {
                            RoleID: 'role-1',
                            CanRead: f.RoleAllowed,
                            CanUpdate: false,
                            ReadAccessType: f.RoleAllowed ? 'Allow' : 'Deny',
                        },
                    ],
                })),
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
});
