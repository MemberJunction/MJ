import { describe, expect, it, vi } from 'vitest';
import { BaseImageGenerator, BaseVideoGenerator, GetAIAPIKeyGlobal } from '@memberjunction/ai';
import { AIEngine } from '@memberjunction/aiengine';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { RunView } from '@memberjunction/core';
import { CredentialEngine } from '@memberjunction/credentials';
import { MJGlobal } from '@memberjunction/global';
import { FileStorageBase, FileStorageEngine } from '@memberjunction/storage';
import { IntegrationCheckRegistry, ResolveNoTeardown } from '@memberjunction/testing-integration';
import {
    DeleteTrackedFixtureFiles,
    MemoryFileStorageDriver,
    RegisterFakeAPIKeys,
    RegisterFakeImageGenerator,
    RegisterFakeVideoGenerator,
    SCRIPTED_API_KEY,
    UseMemoryStorage,
} from '../checks/video-studio-fakes';
import { FirstFailedOrRetryStep, type StepDiagnosticInput } from '../checks/video-studio-production.checks';

describe('video-studio-fakes', () => {
    it('RegisterFakeAPIKeys returns SCRIPTED_API_KEY while active and restores base AIAPIKeys on restore() even when no custom AIAPIKeys was registered before', () => {
        const beforeKey = GetAIAPIKeyGlobal('OpenAILLM');
        expect(beforeKey).not.toBe(SCRIPTED_API_KEY);

        const restore = RegisterFakeAPIKeys(['OpenAILLM']);
        try {
            expect(GetAIAPIKeyGlobal('OpenAILLM')).toBe(SCRIPTED_API_KEY);
            expect(GetAIAPIKeyGlobal('GoogleVeoVideoGenerator')).toBeUndefined();
        } finally {
            restore();
        }

        const afterKey = GetAIAPIKeyGlobal('OpenAILLM');
        expect(afterKey).not.toBe(SCRIPTED_API_KEY);
        expect(afterKey).toBe(beforeKey);
    });

    it('RegisterFakeImageGenerator registers a refusing image generator and increments SubmitCount on GenerateImage', async () => {
        const fake = RegisterFakeImageGenerator();
        try {
            const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseImageGenerator>(
                BaseImageGenerator,
                'OpenAIImageGenerator',
                SCRIPTED_API_KEY,
            );
            expect(instance).toBe(fake.Driver);
            expect(fake.Driver.SubmitCount).toBe(0);
            await expect(instance!.GenerateImage({ prompt: 'test' })).rejects.toThrow(
                'The scripted image driver is not armed',
            );
            expect(fake.Driver.SubmitCount).toBe(1);
        } finally {
            fake.restore();
        }
    });

    it('RegisterFakeVideoGenerator increments SubmitCount and rejects when GenerateVideo is called while unarmed', async () => {
        const fake = RegisterFakeVideoGenerator();
        try {
            const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseVideoGenerator>(
                BaseVideoGenerator,
                'GoogleVeoVideoGenerator',
                SCRIPTED_API_KEY,
            );
            expect(instance).toBe(fake.Driver);
            expect(fake.Driver.SubmitCount).toBe(0);
            await expect(
                instance!.GenerateVideo({ Prompt: 'test clip', DurationSeconds: 4 }),
            ).rejects.toThrow('The scripted video driver is not armed');
            expect(fake.Driver.SubmitCount).toBe(1);
        } finally {
            fake.restore();
        }
    });

    it('UseMemoryStorage registers the memory driver only under its test key and restore() deletes the provider after the account', async () => {
        const s3Before = MJGlobal.Instance.ClassFactory.GetRegistration(
            FileStorageBase,
            'AWS S3 Storage',
        );
        const deleteOrder: string[] = [];

        const providerEntity = {
            ID: '00000000-0000-0000-0000-000000000101',
            Name: '',
            Description: '',
            ServerDriverKey: '',
            ClientDriverKey: '',
            Priority: 0,
            IsActive: false,
            SupportsSearch: false,
            RequiresOAuth: false,
            NewRecord: vi.fn(),
            Save: vi.fn(async () => true),
            Delete: vi.fn(async () => {
                deleteOrder.push('provider');
                return true;
            }),
        };

        const accountEntity = {
            ID: '00000000-0000-0000-0000-000000000202',
            Name: '',
            ProviderID: '',
            CredentialID: '',
            IncludeInGlobalSearch: false,
            NewRecord: vi.fn(),
            Save: vi.fn(async () => true),
            Delete: vi.fn(async () => {
                deleteOrder.push('account');
                return true;
            }),
        };

        const credentialEntity = {
            ID: '00000000-0000-0000-0000-000000000303',
            Name: '',
            CredentialTypeID: '',
            Values: '',
            NewRecord: vi.fn(),
            Save: vi.fn(async () => true),
            Delete: vi.fn(async () => {
                deleteOrder.push('credential');
                return true;
            }),
        };

        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params) => {
            if (params.EntityName === 'MJ: Credentials') {
                return { Success: true, Results: [] } as never;
            }
            if (params.EntityName === 'MJ: Credential Types') {
                return {
                    Success: true,
                    Results: [{ ID: '00000000-0000-0000-0000-000000000404' }],
                } as never;
            }
            return { Success: true, Results: [] } as never;
        });
        vi.spyOn(FileStorageEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(CredentialEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(AIEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(AIEngine.Instance, 'Agents', 'get').mockReturnValue([
            { ID: '00000000-0000-0000-0000-000000000505', Name: 'Video Studio' } as never,
        ]);
        vi.spyOn(AIEngine.Instance, 'ResolveAgentStorageAccountID').mockReturnValue(accountEntity.ID);
        vi.spyOn(AIEngine.Instance, 'ResolveAgentStorageAccount').mockReturnValue({
            AccountID: accountEntity.ID,
            Source: 'Fallback',
            Ambiguous: false,
        });

        const ctx = {
            User: { ID: '00000000-0000-0000-0000-000000000999' },
            Provider: {
                GetEntityObject: vi.fn(async (entityName: string) => {
                    if (entityName === 'MJ: File Storage Providers') {
                        return providerEntity;
                    }
                    if (entityName === 'MJ: File Storage Accounts') {
                        return accountEntity;
                    }
                    if (entityName === 'MJ: Credentials') {
                        return credentialEntity;
                    }
                    throw new Error(`Unexpected entity '${entityName}'`);
                }),
            },
        } as never;

        try {
            const handle = await UseMemoryStorage(ctx);
            if (typeof handle === 'string') {
                throw new Error(`UseMemoryStorage returned a skip reason instead of a handle: ${handle}`);
            }

            expect(providerEntity.IsActive).toBe(true);
            expect(providerEntity.Name).toContain('mj-integration-test — safe to delete');
            expect(providerEntity.Name.length).toBeLessThanOrEqual(50);
            expect(providerEntity.Description).toContain('mj-integration-test — safe to delete');
            expect(providerEntity.ServerDriverKey).toMatch(/^MJITMemoryStorage-/);
            expect(providerEntity.ClientDriverKey).toBe(providerEntity.ServerDriverKey);
            expect(accountEntity.ProviderID).toBe(providerEntity.ID);

            const resolvedDriver = MJGlobal.Instance.ClassFactory.CreateInstance<FileStorageBase>(
                FileStorageBase,
                handle.DriverKey,
            );
            expect(resolvedDriver).toBe(handle.Driver);

            const s3After = MJGlobal.Instance.ClassFactory.GetRegistration(
                FileStorageBase,
                'AWS S3 Storage',
            );
            expect(s3After).toBe(s3Before);

            handle.Fixture.Permissions.push({
                Delete: vi.fn(async () => {
                    deleteOrder.push('permission');
                    return true;
                }),
            } as never);

            await handle.restore();

            expect(deleteOrder).toEqual(['permission', 'account', 'credential', 'provider']);
        } finally {
            vi.restoreAllMocks();
        }
    });

    it('UseMemoryStorage returns the reason and deletes its provider when no storage account fixture can be created', async () => {
        const deleteOrder: string[] = [];
        const providerEntity = {
            ID: '00000000-0000-0000-0000-000000000111',
            Name: '',
            Description: '',
            ServerDriverKey: '',
            ClientDriverKey: '',
            Priority: 0,
            IsActive: false,
            SupportsSearch: false,
            RequiresOAuth: false,
            NewRecord: vi.fn(),
            Save: vi.fn(async () => true),
            Delete: vi.fn(async () => {
                deleteOrder.push('provider');
                return true;
            }),
        };
        // CI has no credential to reuse, and saving one throws because no encryption key is configured.
        const credentialEntity = {
            ID: '',
            Name: '',
            CredentialTypeID: '',
            Values: '',
            LatestResult: undefined,
            NewRecord: vi.fn(),
            Save: vi.fn(async () => {
                throw new Error('Failed to encrypt field "Values" on entity "MJ: Credentials".');
            }),
            Delete: vi.fn(async () => {
                deleteOrder.push('credential');
                return true;
            }),
        };

        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params) => {
            if (params.EntityName === 'MJ: Credential Types') {
                return {
                    Success: true,
                    Results: [{ ID: '00000000-0000-0000-0000-000000000404' }],
                } as never;
            }
            return { Success: true, Results: [] } as never;
        });
        vi.spyOn(FileStorageEngine.Instance, 'Config').mockResolvedValue(undefined);

        const ctx = {
            User: { ID: '00000000-0000-0000-0000-000000000999' },
            Provider: {
                GetEntityObject: vi.fn(async (entityName: string) => {
                    if (entityName === 'MJ: File Storage Providers') {
                        return providerEntity;
                    }
                    if (entityName === 'MJ: Credentials') {
                        return credentialEntity;
                    }
                    throw new Error(`Unexpected entity '${entityName}'`);
                }),
            },
        } as never;

        try {
            const result = await UseMemoryStorage(ctx);

            expect(typeof result).toBe('string');
            expect(result).toContain('fixture credential save failed');
            expect(result).toContain('Failed to encrypt field "Values"');
            expect(deleteOrder).toEqual(['provider']);
        } finally {
            vi.restoreAllMocks();
        }
    });

    it('UseMemoryStorage throws, after deleting its provider, when the storage account itself fails to save', async () => {
        const deleteOrder: string[] = [];
        const providerEntity = {
            ID: '00000000-0000-0000-0000-000000000121',
            Name: '',
            Description: '',
            ServerDriverKey: '',
            ClientDriverKey: '',
            Priority: 0,
            IsActive: false,
            SupportsSearch: false,
            RequiresOAuth: false,
            NewRecord: vi.fn(),
            Save: vi.fn(async () => true),
            Delete: vi.fn(async () => {
                deleteOrder.push('provider');
                return true;
            }),
        };
        const accountEntity = {
            ID: '',
            Name: '',
            ProviderID: '',
            CredentialID: '',
            IncludeInGlobalSearch: false,
            LatestResult: { CompleteMessage: 'account insert rejected' },
            NewRecord: vi.fn(),
            Save: vi.fn(async () => false),
            Delete: vi.fn(async () => true),
        };

        // An existing credential is reused, so only the account save can fail.
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params) => {
            if (params.EntityName === 'MJ: Credentials') {
                return { Success: true, Results: [{ ID: '00000000-0000-0000-0000-000000000313' }] } as never;
            }
            return { Success: true, Results: [] } as never;
        });
        vi.spyOn(FileStorageEngine.Instance, 'Config').mockResolvedValue(undefined);

        const ctx = {
            User: { ID: '00000000-0000-0000-0000-000000000999' },
            Provider: {
                GetEntityObject: vi.fn(async (entityName: string) => {
                    if (entityName === 'MJ: File Storage Providers') {
                        return providerEntity;
                    }
                    if (entityName === 'MJ: File Storage Accounts') {
                        return accountEntity;
                    }
                    throw new Error(`Unexpected entity '${entityName}'`);
                }),
            },
        } as never;

        try {
            await expect(UseMemoryStorage(ctx)).rejects.toThrow('fixture account save failed: account insert rejected');
            expect(deleteOrder).toEqual(['provider']);
        } finally {
            vi.restoreAllMocks();
        }
    });

    it('FirstFailedOrRetryStep given steps [ok, refused, failed] returns the refused step', () => {
        const ok: StepDiagnosticInput = {
            StepName: 'Prompt - Step 1',
            StepNumber: 1,
            StepType: 'Prompt',
            Status: 'Completed',
            ErrorMessage: null,
            InputData: JSON.stringify({ context: { agentHierarchy: ['Video Studio'] } }),
            OutputData: JSON.stringify({
                nextStep: { step: 'Sub-Agent', subAgent: { name: 'Video Studio - Director' } },
            }),
        };
        const refused: StepDiagnosticInput = {
            StepName: 'Prompt - Step 3',
            StepNumber: 3,
            StepType: 'Prompt',
            Status: 'Completed',
            ErrorMessage: null,
            InputData: JSON.stringify({ context: { agentHierarchy: ['Video Studio'] } }),
            OutputData: JSON.stringify({
                nextStep: {
                    step: 'Retry',
                    retryInstructions:
                        'Cannot advance to "Video Studio - Art Director": Mandatory Gate G1 (Brief Gate) FAILED',
                    errorMessage:
                        'Cannot advance to "Video Studio - Art Director": Mandatory Gate G1 (Brief Gate) FAILED',
                },
            }),
        };
        const failed: StepDiagnosticInput = {
            StepName: 'Prompt - Step 15',
            StepNumber: 15,
            StepType: 'Prompt',
            Status: 'Failed',
            ErrorMessage: 'video-studio-production: TestLLM script exhausted (13 step(s) configured)',
            InputData: JSON.stringify({ context: { agentHierarchy: ['Video Studio'] } }),
            OutputData: null,
        };

        const result = FirstFailedOrRetryStep({
            Agent: 'Video Studio',
            Steps: [ok, refused, failed],
        });

        expect(result).toEqual({
            StepName: 'Prompt - Step 3',
            Agent: 'Video Studio',
            Message:
                'Cannot advance to "Video Studio - Art Director": Mandatory Gate G1 (Brief Gate) FAILED',
        });
    });

    it('video-studio-production uses a combined Teardown so no active fixture storage account leaks under noTeardown', async () => {
        const lifecycle = IntegrationCheckRegistry.Instance.GetLifecycle('video-studio-production');
        expect(lifecycle).toBeDefined();
        expect(lifecycle?.ResourceTeardown).toBeUndefined();
        expect(lifecycle?.SupportsPreserveData).not.toBe(true);

        // Under MJ_ESTATE_CERTIFICATION=1, ResolveNoTeardown is true, so combined Teardown MUST run.
        const noTeardown = ResolveNoTeardown(undefined, { MJ_ESTATE_CERTIFICATION: '1' });
        expect(noTeardown.NoTeardown).toBe(true);
        const supportsPreserveData = Boolean(
            lifecycle?.ResourceTeardown || lifecycle?.SupportsPreserveData === true,
        );
        expect(supportsPreserveData).toBe(false);

        const activeAccounts = new Set<string>();
        const deleteOrder: string[] = [];
        const providerEntity = {
            ID: '00000000-0000-0000-0000-000000000601',
            Name: '',
            Description: '',
            ServerDriverKey: '',
            ClientDriverKey: '',
            Priority: 0,
            IsActive: false,
            SupportsSearch: false,
            RequiresOAuth: false,
            NewRecord: vi.fn(),
            Save: vi.fn(async () => true),
            Delete: vi.fn(async () => {
                deleteOrder.push('provider');
                return true;
            }),
        };
        const accountEntity = {
            ID: '00000000-0000-0000-0000-000000000602',
            Name: '',
            ProviderID: '',
            CredentialID: '',
            IncludeInGlobalSearch: false,
            NewRecord: vi.fn(),
            Save: vi.fn(async () => {
                activeAccounts.add(accountEntity.ID);
                return true;
            }),
            Delete: vi.fn(async () => {
                activeAccounts.delete(accountEntity.ID);
                deleteOrder.push('account');
                return true;
            }),
        };
        const relationshipEntity = {
            ID: '00000000-0000-0000-0000-000000000609',
            AgentID: '',
            SubAgentID: '',
            Status: '',
            SubAgentInputMapping: '',
            SubAgentOutputMapping: '',
            SubAgentContextPaths: '',
            ChatHandlingOption: '',
            ConfigurationPresetID: '',
            NewRecord: vi.fn(),
            Save: vi.fn(async () => true),
            Delete: vi.fn(async () => true),
        };
        const videoStudioAgent = { ID: '00000000-0000-0000-0000-000000000604', Name: 'Video Studio' };
        const callerAgent = { ID: '00000000-0000-0000-0000-000000000605', Name: 'IT: VS Data Caller' };
        const queryBuilderAgent = { ID: '00000000-0000-0000-0000-000000000606', Name: 'Query Builder' };

        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params) => {
            if (params.EntityName === 'MJ: Credentials') {
                return { Success: true, Results: [{ ID: '00000000-0000-0000-0000-000000000603' }] } as never;
            }
            return { Success: true, Results: [] } as never;
        });
        vi.spyOn(FileStorageEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(AIEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(AIEngineBase.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(AIEngine.Instance, 'Agents', 'get').mockReturnValue([
            videoStudioAgent,
            callerAgent,
            queryBuilderAgent,
        ] as never);
        vi.spyOn(AIEngine.Instance, 'AgentRelationships', 'get').mockReturnValue([
            {
                ID: '00000000-0000-0000-0000-000000000607',
                AgentID: queryBuilderAgent.ID,
                SubAgentID: videoStudioAgent.ID,
                SubAgentInputMapping: '{}',
                SubAgentOutputMapping: '{}',
                SubAgentContextPaths: '[]',
                ChatHandlingOption: 'Separate',
                ConfigurationPresetID: '00000000-0000-0000-0000-000000000608',
            },
        ] as never);
        vi.spyOn(AIEngine.Instance, 'AgentConfigurations', 'get').mockReturnValue([
            {
                AgentID: videoStudioAgent.ID,
                Name: 'Standard',
                Status: 'Active',
                AIConfigurationID: '00000000-0000-0000-0000-000000000610',
            },
        ] as never);
        vi.spyOn(AIEngine.Instance, 'ResolveAgentStorageAccountID').mockReturnValue(accountEntity.ID);
        vi.spyOn(AIEngine.Instance, 'ResolveAgentStorageAccount').mockReturnValue({
            AccountID: accountEntity.ID,
            Source: 'Fallback',
            Ambiguous: false,
        });
        const ctx = {
            User: { ID: '00000000-0000-0000-0000-000000000999' },
            PreserveData: noTeardown.NoTeardown && supportsPreserveData,
            Provider: {
                GetEntityObject: vi.fn(async (entityName: string) => {
                    if (entityName === 'MJ: AI Agent Relationships') {
                        return relationshipEntity;
                    }
                    if (entityName === 'MJ: File Storage Providers') {
                        return providerEntity;
                    }
                    if (entityName === 'MJ: File Storage Accounts') {
                        return accountEntity;
                    }
                    throw new Error(`Unexpected entity '${entityName}'`);
                }),
            },
        } as never;

        try {
            await lifecycle!.Setup!(ctx);
            expect(activeAccounts.has(accountEntity.ID)).toBe(true);
            await lifecycle!.Teardown!(ctx);
            expect(activeAccounts.size).toBe(0);
            expect(deleteOrder).toEqual(['account', 'provider']);
        } finally {
            vi.restoreAllMocks();
        }
    });

    it('DeleteTrackedFixtureFiles deletes dependent MJ: File Entity Record Links before MJ: Files across tracked IDs and fixture provider rows', async () => {
        const deleteOrder: string[] = [];
        const trackedFileId = '00000000-0000-0000-0000-000000000701';
        const providerOnlyFileId = '00000000-0000-0000-0000-000000000702';
        const fixtureProviderId = '00000000-0000-0000-0000-000000000799';

        const linkFilterSeen: string[] = [];
        const fileDeleteFilterSeen: string[] = [];

        const makeRunViewResult = <T>(results: T[]): Awaited<ReturnType<RunView['RunView']>> => ({
            Success: true,
            Results: results,
            UserViewRunID: '',
            RowCount: results.length,
            TotalRowCount: results.length,
            ExecutionTime: 0,
            ErrorMessage: '',
        });

        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params) => {
            if (params.EntityName === 'MJ: Files' && params.ResultType === 'simple') {
                return makeRunViewResult([{ ID: trackedFileId }, { ID: providerOnlyFileId }]);
            }
            if (params.EntityName === 'MJ: File Entity Record Links') {
                linkFilterSeen.push(params.ExtraFilter ?? '');
                return makeRunViewResult([
                    {
                        Delete: vi.fn(async () => {
                            deleteOrder.push('link:1');
                            return true;
                        }),
                    },
                    {
                        Delete: vi.fn(async () => {
                            deleteOrder.push('link:2');
                            return true;
                        }),
                    },
                ]);
            }
            if (params.EntityName === 'MJ: Files' && params.ResultType === 'entity_object') {
                fileDeleteFilterSeen.push(params.ExtraFilter ?? '');
                return makeRunViewResult([
                    {
                        Delete: vi.fn(async () => {
                            deleteOrder.push('file:1');
                            return true;
                        }),
                    },
                    {
                        Delete: vi.fn(async () => {
                            deleteOrder.push('file:2');
                            return true;
                        }),
                    },
                ]);
            }
            return makeRunViewResult([]);
        });

        const ctx = {
            User: { ID: '00000000-0000-0000-0000-000000000999' },
            Provider: {},
        } as Parameters<typeof DeleteTrackedFixtureFiles>[0];

        const providerStub = {
            ID: fixtureProviderId,
        } as NonNullable<Parameters<typeof DeleteTrackedFixtureFiles>[2]>['Provider'];

        try {
            await DeleteTrackedFixtureFiles(ctx, [trackedFileId, trackedFileId.toUpperCase()], {
                Driver: new MemoryFileStorageDriver(),
                Provider: providerStub,
            });

            expect(deleteOrder).toEqual(['link:1', 'link:2', 'file:1', 'file:2']);
            expect(linkFilterSeen).toHaveLength(1);
            expect(linkFilterSeen[0].toLowerCase()).toContain(trackedFileId);
            expect(linkFilterSeen[0].toLowerCase()).toContain(providerOnlyFileId);
            expect(fileDeleteFilterSeen).toHaveLength(1);
            expect(fileDeleteFilterSeen[0]).toContain(`ProviderID='${fixtureProviderId}'`);
        } finally {
            vi.restoreAllMocks();
        }
    });
});
