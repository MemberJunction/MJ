import 'reflect-metadata';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EntityPermissionType, UserInfo } from '@memberjunction/core';
import { SQLServerDataProvider } from '@memberjunction/sqlserver-dataprovider';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import { SetPromptUsagePolicy } from '@memberjunction/ai-agents';
import type { MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import type { AppContext } from '../types.js';
import { HasPromptMutatingOverride, RunAIPromptResolver } from '../resolvers/RunAIPromptResolver.js';

vi.mock('type-graphql', () => {
    const noop = () => () => undefined;
    return {
        Resolver: noop, Mutation: noop, Query: noop, Subscription: noop, ObjectType: noop,
        InputType: noop, Field: noop, Arg: noop, Args: noop, Ctx: noop, PubSub: noop, Root: noop,
        Directive: noop, Authorized: noop, UseMiddleware: noop, createUnionType: () => class {},
        Float: class {}, Int: class {}, ID: class {},
    };
});

/** A prompt the caller can read but not update. */
function setupReadOnlyCaller() {
    const user = new UserInfo(undefined, { ID: '5b1e0f0c-5f3e-4a35-9a43-2d6a8e1f7c11' });
    const provider = new SQLServerDataProvider();
    const context = {
        userPayload: { userRecord: user, email: 'reader@example.org', sessionId: 'test' },
        providers: [{ type: 'Read-Write' as const, provider }],
    } as AppContext;
    vi.spyOn(provider, 'GetEntityObject').mockResolvedValue({
        IsSaved: true, Name: 'Test', Status: 'Active', Load: async () => true,
        EntityInfo: { CheckPermissions: (_user: UserInfo, type: EntityPermissionType) => type === EntityPermissionType.Read },
    } as unknown as MJAIPromptEntityExtended);
    SetPromptUsagePolicy({ Reserve: async () => ({ Complete: vi.fn(), Release: vi.fn() }) });
    const execute = vi.spyOn(AIPromptRunner.prototype, 'ExecutePrompt').mockResolvedValue({
        success: true, rawResult: 'ok', result: 'ok',
    } as Awaited<ReturnType<AIPromptRunner['ExecutePrompt']>>);
    return { context, execute, resolver: new RunAIPromptResolver() };
}

/** Calls `RunAIPrompt` with only the system prompt override argument set. */
function runWithSystemOverride(state: ReturnType<typeof setupReadOnlyCaller>, systemPromptOverride: string | undefined) {
    return state.resolver.RunAIPrompt(
        'prompt', state.context, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
        undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
        undefined, undefined, undefined, systemPromptOverride,
    );
}

describe('RunAIPrompt override permission', () => {
    afterEach(() => {
        SetPromptUsagePolicy(undefined);
        vi.restoreAllMocks();
    });

    it('runs the stored prompt for a reader when no override is supplied', async () => {
        const state = setupReadOnlyCaller();
        const result = await runWithSystemOverride(state, undefined);
        expect(result.success).toBe(true);
        expect(state.execute).toHaveBeenCalledOnce();
    });

    it('requires Update permission for an empty system prompt override', async () => {
        const state = setupReadOnlyCaller();
        const result = await runWithSystemOverride(state, '');
        expect(result.success).toBe(false);
        expect(result.error).toContain('requires Update permission');
        expect(state.execute).not.toHaveBeenCalled();
    });

    it('requires Update permission for a non-empty system prompt override', async () => {
        const state = setupReadOnlyCaller();
        const result = await runWithSystemOverride(state, 'Replacement instructions');
        expect(result.success).toBe(false);
        expect(state.execute).not.toHaveBeenCalled();
    });
});

describe('HasPromptMutatingOverride', () => {
    it('counts a present system prompt override even when empty', () => {
        expect(HasPromptMutatingOverride({ SystemPromptOverride: '' })).toBe(true);
        expect(HasPromptMutatingOverride({ SystemPromptOverride: null })).toBe(false);
        expect(HasPromptMutatingOverride({})).toBe(false);
    });

    it('does not count empty model, vendor, configuration or format values that the runner ignores', () => {
        expect(HasPromptMutatingOverride({ OverrideModelId: '', OverrideVendorId: '', ConfigurationId: '', ResponseFormat: '' })).toBe(false);
        expect(HasPromptMutatingOverride({ SkipValidation: false, OmitResultAndMessagesInRunLog: false })).toBe(false);
    });

    it('counts system or developer messages', () => {
        expect(HasPromptMutatingOverride({ ConversationMessages: [{ role: 'Developer', content: 'x' }] })).toBe(true);
        expect(HasPromptMutatingOverride({ ConversationMessages: [{ role: 'user', content: 'x' }] })).toBe(false);
    });
});
