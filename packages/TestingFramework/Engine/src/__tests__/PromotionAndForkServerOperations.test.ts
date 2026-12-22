import { describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { TestingPreviewPromotionServerOperation } from '../operations/TestingPreviewPromotionServerOperation';
import { TestingApplyProposalServerOperation } from '../operations/TestingApplyProposalServerOperation';
import { TestingForkDecisionServerOperation } from '../operations/TestingForkDecisionServerOperation';

const RUN_ID = '11111111-1111-4111-8111-111111111111';

function makeUser(overrides?: Partial<UserInfo>): UserInfo {
    return {
        ID: '33333333-3333-4333-8333-333333333333',
        Name: 'Operator',
        IsMagicLinkAnonymous: false,
        MagicLinkScope: undefined,
        ...overrides,
    } as UserInfo;
}

function makeProvider(perms: Record<string, { CanRead: boolean; CanCreate?: boolean }>): IMetadataProvider {
    return {
        EntityByName: vi.fn((name: string) => {
            const p = perms[name];
            if (!p) {
                return undefined;
            }
            return {
                GetUserPermisions: () => ({ CanRead: p.CanRead, CanCreate: p.CanCreate === true }),
            };
        }),
    } as unknown as IMetadataProvider;
}

describe('Promotion and Fork Server Operations (Auth & Fail-Closed)', () => {
    const previewOp = new TestingPreviewPromotionServerOperation();
    const applyOp = new TestingApplyProposalServerOperation();
    const forkOp = new TestingForkDecisionServerOperation();

    it('rejects magic-link callers across all three operations', async () => {
        const provider = makeProvider({
            'MJ: AI Agent Runs': { CanRead: true },
            'MJ: AI Agent Run Steps': { CanRead: true },
            'MJ: Tests': { CanRead: true, CanCreate: true },
        });
        const magicUser = makeUser({ IsMagicLinkAnonymous: true });

        const pRes = await previewOp.ExecuteServer(
            { SourceEntity: 'MJ: AI Agent Runs', SourceRunId: RUN_ID },
            { provider, user: magicUser, emitProgress: () => undefined },
        );
        const aRes = await applyOp.ExecuteServer(
            { SourceEntity: 'MJ: AI Agent Runs', SourceRunId: RUN_ID },
            { provider, user: magicUser, emitProgress: () => undefined },
        );
        const fRes = await forkOp.ExecuteServer(
            { SourceEntity: 'MJ: AI Agent Runs', SourceRunId: RUN_ID, ForkedFromStep: 1, SwappedOverrides: { modelId: 'm2' } },
            { provider, user: magicUser, emitProgress: () => undefined },
        );

        expect(pRes.Success).toBe(false);
        expect(pRes.ResultCode).toBe('FORBIDDEN');
        expect(aRes.Success).toBe(false);
        expect(aRes.ResultCode).toBe('FORBIDDEN');
        expect(fRes.Success).toBe(false);
        expect(fRes.ResultCode).toBe('FORBIDDEN');
    });

    it('rejects callers missing entity read/create permissions', async () => {
        const readOnlyProvider = makeProvider({
            'MJ: AI Agent Runs': { CanRead: true },
            'MJ: AI Agent Run Steps': { CanRead: true },
            'MJ: Tests': { CanRead: true, CanCreate: false },
        });
        const user = makeUser();

        const applyRes = await applyOp.ExecuteServer(
            { SourceEntity: 'MJ: AI Agent Runs', SourceRunId: RUN_ID },
            { provider: readOnlyProvider, user, emitProgress: () => undefined },
        );
        expect(applyRes.Success).toBe(false);
        expect(applyRes.ResultCode).toBe('FORBIDDEN');

        const noSourceProvider = makeProvider({
            'MJ: AI Agent Runs': { CanRead: false },
            'MJ: Tests': { CanRead: true },
        });
        const forkRes = await forkOp.ExecuteServer(
            { SourceEntity: 'MJ: AI Agent Runs', SourceRunId: RUN_ID, ForkedFromStep: 1, SwappedOverrides: { modelId: 'm2' } },
            { provider: noSourceProvider, user, emitProgress: () => undefined },
        );
        expect(forkRes.Success).toBe(false);
        expect(forkRes.ResultCode).toBe('FORBIDDEN');
    });

    it('rejects malformed UUIDs and invalid ForkedFromStep before touching DB', async () => {
        const provider = makeProvider({
            'MJ: AI Agent Runs': { CanRead: true },
            'MJ: AI Agent Run Steps': { CanRead: true },
            'MJ: Tests': { CanRead: true, CanCreate: true },
        });
        const user = makeUser();

        const badRun = await previewOp.ExecuteServer(
            { SourceEntity: 'MJ: AI Agent Runs', SourceRunId: 'not-a-uuid' },
            { provider, user, emitProgress: () => undefined },
        );
        expect(badRun.Success).toBe(false);
        expect(badRun.ResultCode).toBe('INVALID_INPUT');

        const badStep = await forkOp.ExecuteServer(
            { SourceEntity: 'MJ: AI Agent Runs', SourceRunId: RUN_ID, ForkedFromStep: 0, SwappedOverrides: { modelId: 'm2' } },
            { provider, user, emitProgress: () => undefined },
        );
        expect(badStep.Success).toBe(false);
        expect(badStep.ResultCode).toBe('INVALID_INPUT');
    });
});
