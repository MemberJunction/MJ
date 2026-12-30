import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import { BasePIIEgressService, PIIEgressInterceptor, ResolveAIPromptPIIPolicy } from '@memberjunction/ai-prompts';
import { UserInfo } from '@memberjunction/core';
import {
    EncryptedPIIVaultStorage, GetActivePIIDecisionContext, MJPIIEgressService, MJPIIProtectionEngine,
    MJPromptPIIDecisionModel, PIIVaultAccessDeniedError, PIIVaultConflictError, RedactionModeResolver,
    RunWithPIIDecisionContext
} from '../index.js';

const OWNER = new UserInfo(undefined, { ID: 'user-a' });
const CONTEXT = { ContextUser: OWNER, ConversationID: 'conversation' };
const ENGINE = MJPIIProtectionEngine.Instance;
const ORIGINAL_RESOLVER = ENGINE.ModeResolver;
const ORIGINAL_STORAGE = ENGINE.VaultStorage;

afterEach(() => {
    vi.restoreAllMocks();
    ENGINE.Configure({ ModeResolver: ORIGINAL_RESOLVER, VaultStorage: ORIGINAL_STORAGE });
});

describe('MJPIIEgressService', () => {
    it('resolves by ID, honors operator defaults, and never modifies the process registry', async () => {
        const resolver = new RedactionModeResolver({ Loader: async user => {
            expect(user).toBe(OWNER);
            return [
                { ID: 'ABC', Name: 'Confidential', DriverClass: 'ReplacePIIRedactionMode', IsReversible: false,
                    Status: 'Active', DefaultConfig: '{"Template":"**{TYPE}**"}' },
                { ID: 'DEF', Name: 'Reversible', DriverClass: 'PseudonymizePIIRedactionMode', IsReversible: true, Status: 'Active' },
                { ID: 'GHI', Name: 'Disabled', DriverClass: 'RedactPIIRedactionMode', IsReversible: false, Status: 'Disabled' }
            ];
        } });
        ENGINE.Configure({ ModeResolver: resolver });
        const service = BasePIIEgressService.ResolveService();
        expect(service).toBeInstanceOf(MJPIIEgressService);
        const original = ENGINE.CoreEngine.GetOperatorRegistry().Resolve('replace');
        const interceptor = await PIIEgressInterceptor.Create({ contextUser: OWNER, piiPolicy: { RedactionModeID: 'abc' } });
        const result = await interceptor!.ScrubOutboundChatMessages([{ role: 'user', content: 'client@example.org' }]);
        expect(result.Messages[0].content).toBe('**EMAIL_ADDRESS**');
        expect(ENGINE.CoreEngine.GetOperatorRegistry().Resolve('replace')).toBe(original);
        expect(await service!.ResolveRedactionMode!('def', CONTEXT)).toMatchObject({ IsReversible: true });
        expect(await service!.ResolveRedactionMode!('ghi', CONTEXT)).toBeNull();
        expect(await service!.ResolveRedactionMode!('Confidential', CONTEXT)).toBeNull();
    });

    it('persists encrypted mappings for just the owner and conversation, never an anonymous request', async () => {
        ENGINE.ResetVaultStorageToDefault();
        expect(ENGINE.VaultStorage).toBeInstanceOf(EncryptedPIIVaultStorage);
        const service = new MJPIIEgressService();
        const vault = await service.GetOrCreateVault(CONTEXT);
        const token = vault.GetOrCreateToken('PERSON', 'Jane Doe');
        await service.PersistVault(vault, CONTEXT);
        const second = await new MJPIIEgressService().GetOrCreateVault(CONTEXT);
        expect(second.Rehydrate(token).Text).toBe('Jane Doe');
        expect(second.ExpiresAt).toBeGreaterThan(Date.now());
        const other = { ...CONTEXT, ContextUser: new UserInfo(undefined, { ID: 'user-b' }) };
        expect((await service.GetOrCreateVault(other)).Size).toBe(0);
        await expect(service.GetOrCreateVault({ ...other, VaultID: vault.VaultID })).rejects.toBeInstanceOf(PIIVaultAccessDeniedError);
        await expect(service.PersistVault(vault, other)).rejects.toBeInstanceOf(PIIVaultAccessDeniedError);
        await expect(service.GetOrCreateVault({ ...CONTEXT, VaultID: vault.VaultID, ConversationID: 'different' }))
            .rejects.toBeInstanceOf(PIIVaultAccessDeniedError);
        expect((await service.GetOrCreateVault({ VaultID: vault.VaultID })).Size).toBe(0);
    });

    it('rejects stale snapshots before a parallel turn can replace the first mapping', async () => {
        ENGINE.ResetVaultStorageToDefault();
        const service = new MJPIIEgressService();
        const first = await service.GetOrCreateVault(CONTEXT);
        const second = await service.GetOrCreateVault(CONTEXT);
        first.GetOrCreateToken('PERSON', 'first');
        second.GetOrCreateToken('PERSON', 'second');
        await service.PersistVault(first, CONTEXT);
        await expect(service.PersistVault(second, CONTEXT)).rejects.toBeInstanceOf(PIIVaultConflictError);
        expect((await service.GetOrCreateVault(CONTEXT)).Rehydrate('[[PII:PERSON_1]]').Text).toBe('first');
    });

    it('replays token assignment on concurrent writes without repeating Stage 2 or losing mappings', async () => {
        ENGINE.ResetVaultStorageToDefault();
        const emails = ['one@example.org', 'two@example.org', 'three@example.org'];
        const turns = await Promise.all(emails.map(() => PIIEgressInterceptor.Create({
            contextUser: OWNER, conversationId: CONTEXT.ConversationID, piiPolicy: 'Pseudonymize'
        })));
        const detect = vi.spyOn(ENGINE.CoreEngine, 'DetectBatch');
        const tokens = await Promise.all(turns.map(async (turn, index) => {
            const output = await turn!.ScrubOutboundChatMessages([{ role: 'user', content: emails[index] }]);
            const token = String(output.Messages[0].content);
            const stream = turn!.CreateStreamingRehydrator()!;
            expect(stream.Push(token) + stream.Flush()).toBe(emails[index]);
            return token;
        }));
        expect(detect).toHaveBeenCalledTimes(emails.length);
        expect(new Set(tokens).size).toBe(emails.length);
        const latest = await new MJPIIEgressService().GetOrCreateVault(CONTEXT);
        expect(tokens.map(token => latest.Rehydrate(token).Text)).toEqual(emails);
    });

    it('binds the calling principal and suppresses egress inside an actual managed decision', async () => {
        const service = new MJPIIEgressService();
        let inside = false;
        let off = false;
        const model = new MJPromptPIIDecisionModel({
            PromptAdapter: {
                FindPromptByName: async name => ({ ID: 'p', Name: name } as MJAIPromptEntityExtended),
                ResolvePromptRoutes: async () => [{ ModelID: 'm', DriverClass: 'OllamaLLM', ModelName: 'Local' }],
                ExecutePrompt: async params => {
                    inside = service.IsInsidePIIDecisionCall() && GetActivePIIDecisionContext()?.ContextUser === OWNER;
                    off = params.piiPolicy === 'Off' && !!params.OmitResultAndMessagesInRunLog &&
                        !(await ResolveAIPromptPIIPolicy({ piiPolicy: 'Redact' })).Active;
                    throw new Error('Stop after observing the decision boundary');
                }
            }
        });
        await expect(RunWithPIIDecisionContext(CONTEXT, () => model.ExtractSpans({
            Texts: ['Jane Doe'], EntityTypes: ['PERSON'], ScoreThreshold: 0.6
        }))).rejects.toThrow();
        expect(inside).toBe(true);
        expect(off).toBe(true);
        expect(service.IsInsidePIIDecisionCall()).toBe(false);
        expect(GetActivePIIDecisionContext()).toBeUndefined();
    });
});
