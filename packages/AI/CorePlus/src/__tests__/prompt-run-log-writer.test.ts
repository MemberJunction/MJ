import { afterEach, describe, expect, it, vi } from 'vitest';
import { Metadata, UserInfo, WellKnownUserSource, type IMetadataProvider } from '@memberjunction/core';
import { GetPromptRunLogEntityObject } from '../prompt-run-log-writer';
import type { MJAIPromptRunEntityExtended } from '../MJAIPromptRunEntityExtended';

/**
 * MJ#7634: the `UI: Own AI Prompt Runs` read filter hides standalone prompt runs from UI,
 * Developer and Integration users (D50), while their create filter lets them insert one. A save
 * made as that user therefore inserts the row, cannot read it back, and fails. Prompt-run rows are
 * the platform's own log, so they are written as the system user; `UserID` still names the person.
 */
describe('GetPromptRunLogEntityObject', () => {
    const fakeRun = { ID: 'run-1' } as unknown as MJAIPromptRunEntityExtended;
    const contextUser = new UserInfo(undefined, { ID: 'ui-user', Name: 'UI User', UserRoles: [] });
    const systemUser = new UserInfo(undefined, { ID: 'system-user', Name: 'System', UserRoles: [] });

    const fakeProvider = (): IMetadataProvider & { GetEntityObject: ReturnType<typeof vi.fn> } =>
        ({ GetEntityObject: vi.fn(async () => fakeRun) }) as unknown as IMetadataProvider & {
            GetEntityObject: ReturnType<typeof vi.fn>;
        };

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('builds the entity for the system user when the process has one, not for the user who ran the prompt', async () => {
        vi.spyOn(WellKnownUserSource.prototype, 'GetSystemUser').mockResolvedValue(systemUser);
        const provider = fakeProvider();

        const run = await GetPromptRunLogEntityObject(provider, contextUser);

        expect(run).toBe(fakeRun);
        expect(provider.GetEntityObject).toHaveBeenCalledTimes(1);
        expect(provider.GetEntityObject).toHaveBeenCalledWith('MJ: AI Prompt Runs', systemUser);
    });

    it('asks for the system user of the provider that will write the row', async () => {
        const spy = vi.spyOn(WellKnownUserSource.prototype, 'GetSystemUser').mockResolvedValue(systemUser);
        const provider = fakeProvider();

        await GetPromptRunLogEntityObject(provider, contextUser);

        expect(spy).toHaveBeenCalledWith(provider);
    });

    it('keeps the context user when no system user is available (a browser, or a provider with no database)', async () => {
        vi.spyOn(WellKnownUserSource.prototype, 'GetSystemUser').mockResolvedValue(null);
        const provider = fakeProvider();

        await GetPromptRunLogEntityObject(provider, contextUser);

        expect(provider.GetEntityObject).toHaveBeenCalledWith('MJ: AI Prompt Runs', contextUser);
    });

    it('resolves the system user from the real provider when handed a Metadata wrapper (AIPromptRunner default)', async () => {
        // AIPromptRunner without an explicit Provider hands on `new Metadata()`. The system-user
        // source answers only for a database provider, so a wrapper made it return null and the
        // parallel-child and judge runs fell back to the restricted user (MJ#7634 review).
        const realProvider = fakeProvider();
        const previousGlobal = Metadata.Provider;
        Metadata.Provider = realProvider;
        try {
            const spy = vi.spyOn(WellKnownUserSource.prototype, 'GetSystemUser').mockResolvedValue(systemUser);

            await GetPromptRunLogEntityObject(new Metadata() as unknown as IMetadataProvider, contextUser);

            expect(spy).toHaveBeenCalledWith(realProvider);
            expect(realProvider.GetEntityObject).toHaveBeenCalledWith('MJ: AI Prompt Runs', systemUser);
        } finally {
            Metadata.Provider = previousGlobal;
        }
    });

    it('rejects a call with no provider instead of reaching for a global one', async () => {
        await expect(
            GetPromptRunLogEntityObject(undefined as unknown as IMetadataProvider, contextUser)
        ).rejects.toThrow(/provider/i);
    });
});
