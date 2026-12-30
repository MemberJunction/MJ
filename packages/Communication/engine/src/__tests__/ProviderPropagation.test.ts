import { afterEach, describe, expect, it, vi } from 'vitest';
import { type IMetadataProvider, type RunViewParams, UserInfo } from '@memberjunction/core';
import { CommunicationEngineBase, Message } from '@memberjunction/communication-types';
import { TemplateEngineServer } from '@memberjunction/templates';
import { CommunicationEngine } from '../Engine.js';

describe('CommunicationEngine provider propagation (metadata, templates, and non-preview logging)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('uses explicit per-call providers for metadata lookup, rendering, and full non-preview logging, then reverts on providerless calls', async () => {
        const engine = CommunicationEngine.Instance;
        const user = new UserInfo(null, { ID: '22222222-2222-4222-8222-222222222222', IsActive: true });

        const savedStatusesA: string[] = [];
        const savedStatusesB: string[] = [];
        const makeLogStub = (statusSink: string[]) => {
            const log = {
                ID: 'log-1',
                Status: '',
                ErrorMessage: '',
                CommunicationRunID: undefined as string | undefined,
                CommunicationProviderID: '',
                CommunicationProviderMessageTypeID: '',
                MessageDate: new Date(),
                Direction: '',
                MessageContent: '',
                Save: vi.fn().mockImplementation(async () => {
                    statusSink.push(log.Status);
                    return true;
                }),
            };
            return log;
        };

        const baseProvider = {
            GetEntityObject: vi.fn().mockImplementation(async () => makeLogStub(savedStatusesA)),
            RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
        } as Partial<IMetadataProvider> as IMetadataProvider;

        const providerEntityB = {
            ID: 'prov-b-id',
            Name: 'TestProvider',
            SupportsDrafts: true,
            MessageTypes: [],
        };
        const msgTypeB = {
            ID: 'msgtype-b-id',
            CommunicationProviderID: 'prov-b-id',
            Name: 'Email',
        };
        const providerB = {
            GetEntityObject: vi.fn().mockImplementation(async () => makeLogStub(savedStatusesB)),
            RunView: vi.fn().mockImplementation(async (params: RunViewParams) => {
                if (params.EntityName === 'MJ: Communication Providers') {
                    return { Success: true, Results: [providerEntityB] };
                }
                if (params.EntityName === 'MJ: Communication Provider Message Types') {
                    return { Success: true, Results: [msgTypeB] };
                }
                return { Success: true, Results: [] };
            }),
        } as Partial<IMetadataProvider> as IMetadataProvider;

        vi.spyOn(CommunicationEngineBase.Instance, 'Loaded', 'get').mockReturnValue(true);
        vi.spyOn(CommunicationEngineBase.Instance, 'ProviderToUse', 'get').mockReturnValue(baseProvider);
        vi.spyOn(CommunicationEngineBase.Instance, 'Config').mockResolvedValue();
        vi.spyOn(engine, 'Loaded', 'get').mockReturnValue(true);
        const transportSend = vi.fn().mockResolvedValue({ Success: true, Error: '' });
        vi.spyOn(engine, 'GetProvider').mockReturnValue({
            SendSingleMessage: transportSend,
            CreateDraft: vi.fn().mockResolvedValue({ Success: true, DraftID: 'draft-1' }),
        } as never);
        vi.spyOn(engine, 'Providers', 'get').mockReturnValue([
            {
                ID: 'prov-a-id',
                Name: 'TestProvider',
                SupportsDrafts: true,
                MessageTypes: [{ ID: 'msgtype-a-id', CommunicationProviderID: 'prov-a-id', Name: 'Email' }],
            } as never,
        ]);

        const configSpy = vi.spyOn(TemplateEngineServer.Instance, 'Config').mockResolvedValue();
        const renderSpy = vi.spyOn(TemplateEngineServer.Instance, 'RenderTemplate').mockResolvedValue({
            Success: true,
            Output: 'Rendered',
            Message: '',
        });

        const fakeTemplate = {
            ID: 'tmpl-1',
            Content: [{ ID: 'tc-1', Type: 'Text', TemplateText: 'Hello {{ name }}', Priority: 1, IsActive: true }],
            GetHighestPriorityContent: (t?: string) => (t === 'Text' ? { ID: 'tc-1', Type: 'Text', TemplateText: 'Hello {{ name }}', Priority: 1, IsActive: true } : undefined),
        };

        const makeMsg = () => {
            const m = new Message();
            m.BodyTemplate = fakeTemplate as never;
            m.ContextData = { name: 'Alice' };
            return m;
        };

        const sendResB = await engine.SendSingleMessage('TestProvider', 'Email', makeMsg(), undefined, false, undefined, user, providerB);
        expect(sendResB.Success).toBe(true);
        expect(providerB.GetEntityObject).toHaveBeenCalledWith('MJ: Communication Logs', user);
        expect(baseProvider.GetEntityObject).not.toHaveBeenCalled();
        expect(savedStatusesB).toEqual(['Pending', 'Complete']);

        await engine.CreateDraft(makeMsg(), 'TestProvider', user, undefined, providerB);

        await engine.Config(false, user);
        const sendResA = await engine.SendSingleMessage('TestProvider', 'Email', makeMsg(), undefined, false, undefined, user);
        expect(sendResA.Success).toBe(true);
        expect(baseProvider.GetEntityObject).toHaveBeenCalledWith('MJ: Communication Logs', user);
        expect(savedStatusesA).toEqual(['Pending', 'Complete']);

        expect(configSpy).toHaveBeenNthCalledWith(1, false, user, providerB);
        expect(configSpy).toHaveBeenNthCalledWith(2, false, user, providerB);
        expect(configSpy).toHaveBeenNthCalledWith(3, false, user, baseProvider);
        expect(renderSpy).toHaveBeenNthCalledWith(1, expect.anything(), expect.anything(), expect.anything(), false, false, { ContextUser: user, Provider: providerB });
        expect(renderSpy).toHaveBeenNthCalledWith(2, expect.anything(), expect.anything(), expect.anything(), false, false, { ContextUser: user, Provider: providerB });
        expect(renderSpy).toHaveBeenNthCalledWith(3, expect.anything(), expect.anything(), expect.anything(), false, false, { ContextUser: user, Provider: baseProvider });
    });
});
