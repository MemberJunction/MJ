import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { UserInfo, IMetadataProvider, RunViewParams, RunViewResult } from '@memberjunction/core';
import { DatabaseProviderBase, ProviderType } from '@memberjunction/core';
import type { ExecuteAgentResult, MJAIAgentEntityExtended } from '@memberjunction/ai-core-plus';

const engineAgents: Array<{ ID: string; Name: string; ArtifactCreationMode?: string; DefaultArtifactTypeID?: string }> = [];
vi.mock('@memberjunction/aiengine', () => ({
    AIEngine: {
        get Instance() {
            return {
                Config: vi.fn(async () => undefined),
                get Agents() { return engineAgents; },
            };
        },
    },
}));

import * as mjCore from '@memberjunction/core';
import { ArtifactMetadataEngine } from '@memberjunction/core-entities';
import { FileStorageEngine } from '@memberjunction/storage';
import { AgentRunner } from '../AgentRunner';
import {
    IsTransientArtifactSaveError,
    SaveEntityWithTransientRetry,
    ExecuteWithArtifactSaveRetry,
} from '../artifact-save-retry';

const DEADLOCK_1205_MSG =
    'Transaction (Process ID 62) was deadlocked on lock resources with another process and has been chosen as the deadlock victim. Rerun the transaction.';

interface FakeEntity {
    [key: string]: unknown;
    ID: string;
    LatestResult?: { CompleteMessage?: string; Message?: string; Success?: boolean };
    Save: ReturnType<typeof vi.fn>;
    Load: ReturnType<typeof vi.fn>;
    NewRecord: ReturnType<typeof vi.fn>;
    EnsureSaveComplete: ReturnType<typeof vi.fn>;
}

function makeFakeEntity(id: string, overrides: Partial<FakeEntity> = {}): FakeEntity {
    return {
        ID: id,
        LatestResult: { Success: true, Message: '', CompleteMessage: '' },
        Save: vi.fn(async () => true),
        Load: vi.fn(async () => true),
        NewRecord: vi.fn(),
        EnsureSaveComplete: vi.fn(async () => undefined),
        ...overrides,
    };
}

const CONTEXT_USER = {
    ID: '11111111-0001-4000-8000-000000000001',
    Email: 'u@example.com',
    Name: 'Test User',
} as unknown as UserInfo;

const CONVERSATION_UUID = 'aaaaaaaa-1111-4222-8333-444455556666';
const DETAIL_UUID = 'dddd0000-1111-4222-8333-444455556666';
const RUN_UUID = 'bbbb0000-1111-4222-8333-444455556666';
const JSON_TYPE_ID = 'ae674c7e-ea0d-49ea-89e4-0649f5eb20d4';

function makeResult(overrides: Partial<ExecuteAgentResult> = {}): ExecuteAgentResult {
    return {
        success: true,
        payload: { sql: 'SELECT TOP 10 * FROM Orders', rowCount: 10 },
        agentRun: {
            ID: RUN_UUID,
            AgentID: 'agent-1',
            ConversationID: CONVERSATION_UUID,
            Status: 'Completed',
            Message: 'Here is your query result.',
        },
        ...overrides,
    } as unknown as ExecuteAgentResult;
}

class ResilienceTestAgentRunner extends AgentRunner {
    public override async FindPreviousArtifactForMessage(): Promise<{ artifactId: string; versionNumber: number } | null> {
        return null;
    }
    protected override async GetArtifactTypeIDForArtifact(): Promise<string | null> {
        return JSON_TYPE_ID;
    }
}

type EngineTypes = { _artifactTypes: Array<{ ID: string; Name: string; ContentType: string }> };
let priorEngineTypes: EngineTypes['_artifactTypes'];

beforeEach(() => {
    vi.useFakeTimers();
    engineAgents.length = 0;
    engineAgents.push({ ID: 'agent-1', Name: 'Query Builder', ArtifactCreationMode: 'Always' });
    vi.spyOn(ArtifactMetadataEngine.Instance, 'Config').mockResolvedValue(undefined);
    const internals = ArtifactMetadataEngine.Instance as unknown as EngineTypes;
    priorEngineTypes = internals._artifactTypes;
    internals._artifactTypes = [
        { ID: JSON_TYPE_ID, Name: 'JSON', ContentType: 'application/json' },
    ];
});

afterEach(() => {
    (ArtifactMetadataEngine.Instance as unknown as EngineTypes)._artifactTypes = priorEngineTypes;
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe('IsTransientArtifactSaveError', () => {
    it('recognizes SQL Server 1205 deadlocks across error shapes and message fallbacks', () => {
        expect(IsTransientArtifactSaveError(Object.assign(new Error('deadlock'), { number: 1205 }))).toBe(true);
        expect(IsTransientArtifactSaveError({ originalError: { info: { number: 1205 } } })).toBe(true);
        expect(IsTransientArtifactSaveError({ precedingErrors: [{ number: 1205 }] })).toBe(true);
        expect(IsTransientArtifactSaveError({ CompleteMessage: DEADLOCK_1205_MSG })).toBe(true);
        expect(IsTransientArtifactSaveError(DEADLOCK_1205_MSG)).toBe(true);
    });

    it('recognizes PostgreSQL deadlock/serialization and dropped-connection errors', () => {
        expect(IsTransientArtifactSaveError({ code: '40P01', message: 'deadlock detected' })).toBe(true);
        expect(IsTransientArtifactSaveError({ code: '40001', message: 'could not serialize access' })).toBe(true);
        expect(IsTransientArtifactSaveError({ code: 'ECONNRESET', message: 'socket reset' })).toBe(true);
    });

    it('returns false for non-transient validation/constraint/permission errors and echoed query literals', () => {
        expect(IsTransientArtifactSaveError(Object.assign(new Error('PK violation'), { number: 2627 }))).toBe(false);
        expect(IsTransientArtifactSaveError(Object.assign(new Error('FK violation'), { number: 547 }))).toBe(false);
        expect(IsTransientArtifactSaveError('Permission denied on object Artifact')).toBe(false);
        expect(IsTransientArtifactSaveError(
            "Error executing SQL\n    Error: Validation failed\n    Query: INSERT INTO t VALUES ('deadlock victim')"
        )).toBe(false);
    });
});

describe('SaveEntityWithTransientRetry', () => {
    it('retries when Save() returns false with a deadlock CompleteMessage and succeeds on attempt 2', async () => {
        let attempts = 0;
        const entity = makeFakeEntity('ent-1', {
            Save: vi.fn(async () => {
                attempts++;
                if (attempts === 1) {
                    entity.LatestResult = { Success: false, CompleteMessage: DEADLOCK_1205_MSG };
                    return false;
                }
                entity.LatestResult = { Success: true, CompleteMessage: '' };
                return true;
            }),
        });

        const promise = SaveEntityWithTransientRetry(
            entity as unknown as Pick<mjCore.BaseEntity, 'Save' | 'LatestResult'>,
            'Failed to save entity',
            { DelayFn: async () => undefined }
        );
        await expect(promise).resolves.toBeUndefined();
        expect(entity.Save).toHaveBeenCalledTimes(2);
    });

    it('fails fast without retrying when Save() returns false with a non-transient error', async () => {
        const entity = makeFakeEntity('ent-2', {
            LatestResult: { Success: false, CompleteMessage: 'Name is required' },
            Save: vi.fn(async () => false),
        });

        await expect(
            SaveEntityWithTransientRetry(
                entity as unknown as Pick<mjCore.BaseEntity, 'Save' | 'LatestResult'>,
                'Failed to save artifact',
                { DelayFn: async () => undefined }
            )
        ).rejects.toThrow('Failed to save artifact: Name is required');
        expect(entity.Save).toHaveBeenCalledTimes(1);
    });
});

describe('AgentRunner.ProcessAgentArtifacts — 3-step deadlock retry without duplicating rows', () => {
    function buildProvider(entities: {
        artifacts: FakeEntity[];
        versions: FakeEntity[];
        junctions: FakeEntity[];
    }): { provider: IMetadataProvider; requested: string[] } {
        const requested: string[] = [];
        let artIdx = 0;
        let verIdx = 0;
        let juncIdx = 0;
        const provider = {
            GetEntityObject: vi.fn(async (entityName: string) => {
                requested.push(entityName);
                if (entityName === 'MJ: Artifacts') {
                    return entities.artifacts[artIdx++] ?? makeFakeEntity(`art-extra-${artIdx}`);
                }
                if (entityName === 'MJ: Artifact Versions') {
                    return entities.versions[verIdx++] ?? makeFakeEntity(`ver-extra-${verIdx}`);
                }
                if (entityName === 'MJ: Conversation Detail Artifacts') {
                    return entities.junctions[juncIdx++] ?? makeFakeEntity(`junc-extra-${juncIdx}`);
                }
                return makeFakeEntity(`other-${entityName}`);
            }),
            RunView: vi.fn(async (): Promise<RunViewResult> => ({ Success: true, Results: [] }) as unknown as RunViewResult),
            RunViews: vi.fn(async (params: RunViewParams[]): Promise<RunViewResult[]> =>
                params.map(() => ({ Success: true, Results: [] }) as unknown as RunViewResult)
            ),
        } as unknown as IMetadataProvider;
        return { provider, requested };
    }

    it('retries Artifact header save on transient 1205 deadlock and succeeds without creating duplicate Artifacts', async () => {
        let artAttempts = 0;
        const artifact = makeFakeEntity('art-1', {
            Save: vi.fn(async () => {
                artAttempts++;
                if (artAttempts === 1) {
                    artifact.LatestResult = { Success: false, CompleteMessage: DEADLOCK_1205_MSG };
                    return false;
                }
                artifact.LatestResult = { Success: true, CompleteMessage: '' };
                return true;
            }),
        });
        const version = makeFakeEntity('ver-1');
        const junction = makeFakeEntity('junc-1');
        const { provider, requested } = buildProvider({
            artifacts: [artifact],
            versions: [version],
            junctions: [junction],
        });
        const runner = new ResilienceTestAgentRunner(provider);

        const promise = runner.ProcessAgentArtifacts(makeResult(), DETAIL_UUID, undefined, CONTEXT_USER, provider);
        await vi.runAllTimersAsync();
        const info = await promise;

        expect(info).toEqual({ artifactId: 'art-1', versionId: 'ver-1', versionNumber: 1 });
        expect(requested.filter((e) => e === 'MJ: Artifacts')).toHaveLength(1);
        expect(artifact.Save).toHaveBeenCalledTimes(2);
        expect(version.Save).toHaveBeenCalledTimes(1);
        expect(junction.Save).toHaveBeenCalledTimes(1);
    });

    it('reuses already-saved Artifact.ID when ArtifactVersion deadlocks (1205) — never creates duplicate Artifact rows', async () => {
        const artifact = makeFakeEntity('art-saved-once');
        let versionAttempts = 0;
        const version = makeFakeEntity('ver-1', {
            Save: vi.fn(async () => {
                versionAttempts++;
                if (versionAttempts <= 2) {
                    version.LatestResult = { Success: false, CompleteMessage: DEADLOCK_1205_MSG };
                    return false;
                }
                version.LatestResult = { Success: true, CompleteMessage: '' };
                return true;
            }),
        });
        const junction = makeFakeEntity('junc-1');
        const { provider, requested } = buildProvider({
            artifacts: [artifact],
            versions: [version],
            junctions: [junction],
        });
        const runner = new ResilienceTestAgentRunner(provider);

        const promise = runner.ProcessAgentArtifacts(makeResult(), DETAIL_UUID, undefined, CONTEXT_USER, provider);
        await vi.runAllTimersAsync();
        const info = await promise;

        expect(info).toEqual({ artifactId: 'art-saved-once', versionId: 'ver-1', versionNumber: 1 });
        // Artifact header was created and saved ONCE — zero duplicate Artifact rows!
        expect(requested.filter((e) => e === 'MJ: Artifacts')).toHaveLength(1);
        expect(artifact.Save).toHaveBeenCalledTimes(1);
        // Version retried 3 total times using the same ArtifactID
        expect(version.Save).toHaveBeenCalledTimes(3);
        expect(version.ArtifactID).toBe('art-saved-once');
        // Junction linked once to the persisted version
        expect(junction.Save).toHaveBeenCalledTimes(1);
        expect(junction.ArtifactVersionID).toBe('ver-1');
    });

    it('reuses already-saved Artifact.ID and ArtifactVersion.ID when ConversationDetailArtifact deadlocks (1205)', async () => {
        const artifact = makeFakeEntity('art-once');
        const version = makeFakeEntity('ver-once');
        let junctionAttempts = 0;
        const junction = makeFakeEntity('junc-1', {
            Save: vi.fn(async () => {
                junctionAttempts++;
                if (junctionAttempts === 1) {
                    throw Object.assign(new Error(DEADLOCK_1205_MSG), { number: 1205 });
                }
                return true;
            }),
        });
        const { provider, requested } = buildProvider({
            artifacts: [artifact],
            versions: [version],
            junctions: [junction],
        });
        const runner = new ResilienceTestAgentRunner(provider);

        const promise = runner.ProcessAgentArtifacts(makeResult(), DETAIL_UUID, undefined, CONTEXT_USER, provider);
        await vi.runAllTimersAsync();
        const info = await promise;

        expect(info).toEqual({ artifactId: 'art-once', versionId: 'ver-once', versionNumber: 1 });
        expect(requested.filter((e) => e === 'MJ: Artifacts')).toHaveLength(1);
        expect(requested.filter((e) => e === 'MJ: Artifact Versions')).toHaveLength(1);
        expect(artifact.Save).toHaveBeenCalledTimes(1);
        expect(version.Save).toHaveBeenCalledTimes(1);
        expect(junction.Save).toHaveBeenCalledTimes(2);
        expect(junction.ArtifactVersionID).toBe('ver-once');
        expect(junction.ConversationDetailID).toBe(DETAIL_UUID);
    });

    it('logs structured context (conversationId, conversationDetailId, agentRunId) and invokes onArtifactError when retries are exhausted', async () => {
        const logErrorSpy = vi.spyOn(mjCore, 'LogError').mockImplementation(() => undefined);
        const artifact = makeFakeEntity('art-fail', {
            LatestResult: { Success: false, CompleteMessage: DEADLOCK_1205_MSG },
            Save: vi.fn(async () => false),
        });
        const { provider } = buildProvider({
            artifacts: [artifact],
            versions: [],
            junctions: [],
        });
        const runner = new ResilienceTestAgentRunner(provider);
        const onArtifactError = vi.fn();

        const promise = runner.ProcessAgentArtifacts(
            makeResult(),
            DETAIL_UUID,
            undefined,
            CONTEXT_USER,
            provider,
            onArtifactError
        );
        await vi.runAllTimersAsync();
        const info = await promise;

        expect(info).toBeUndefined();
        expect(artifact.Save).toHaveBeenCalledTimes(4); // 1 initial + 3 retries
        expect(onArtifactError).toHaveBeenCalledTimes(1);
        expect(onArtifactError.mock.calls[0][0]).toContain('deadlock victim');

        const structuredLog = logErrorSpy.mock.calls
            .map((args) => String(args[0]))
            .find((msg) => msg.includes('Failed to process agent artifacts'));
        expect(structuredLog).toBeDefined();
        expect(structuredLog).toContain(`conversationId=${CONVERSATION_UUID}`);
        expect(structuredLog).toContain(`conversationDetailId=${DETAIL_UUID}`);
        expect(structuredLog).toContain(`agentRunId=${RUN_UUID}`);
        expect(structuredLog).toContain('deadlock victim');
    });

    it('surfaces permanent artifact failure on ConversationDetail.Error and return payload in RunAgentInConversation while keeping Status=Complete', async () => {
        vi.spyOn(mjCore, 'LogError').mockImplementation(() => undefined);
        const artifact = makeFakeEntity('art-fail', {
            LatestResult: { Success: false, CompleteMessage: DEADLOCK_1205_MSG },
            Save: vi.fn(async () => false),
        });
        const { provider } = buildProvider({
            artifacts: [artifact],
            versions: [],
            junctions: [],
        });
        const replyDetail = makeFakeEntity(DETAIL_UUID, {
            ConversationID: CONVERSATION_UUID,
            ParentID: 'parent-1',
            Status: 'In-Progress',
            Message: '',
            Error: null,
        });

        const runner = new ResilienceTestAgentRunner(provider);
        vi.spyOn(runner, 'RunAgent').mockResolvedValue(makeResult());

        const runPromise = runner.RunAgentInConversation(
            {
                agent: { ID: 'agent-1', Name: 'Query Builder', ArtifactCreationMode: 'Always' } as unknown as MJAIAgentEntityExtended,
                conversationMessages: [{ role: 'user', content: 'run query' }],
                contextUser: CONTEXT_USER,
                provider,
            },
            {
                conversationId: CONVERSATION_UUID,
                agentResponseDetail: replyDetail as unknown as Parameters<AgentRunner['RunAgentInConversation']>[1]['agentResponseDetail'],
                createArtifacts: true,
            }
        );
        await vi.runAllTimersAsync();
        const runOutput = await runPromise;

        expect(runOutput.artifactInfo).toBeUndefined();
        expect(runOutput.artifactCreationError).toContain('deadlock victim');
        // Reply remains Complete so the user still sees the text response, while Error records the artifact failure
        expect(replyDetail.Status).toBe('Complete');
        expect(String(replyDetail.Error)).toContain('Artifact persistence failed:');
        expect(String(replyDetail.Error)).toContain('deadlock victim');
    });
});

describe('AgentRunner.ProcessFileArtifacts — transactional deadlock retry', () => {
    it('retries the entire rolled-back transaction when outermost createArtifactWithVersion hits 1205 deadlock', async () => {
        vi.spyOn(FileStorageEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(FileStorageEngine.Instance, 'HasStorageAccounts', 'get').mockReturnValue(false);
        const internals = ArtifactMetadataEngine.Instance as unknown as EngineTypes;
        internals._artifactTypes = [
            { ID: JSON_TYPE_ID, Name: 'JSON', ContentType: 'application/json' },
            { ID: 'pdf-type-id', Name: 'PDF', ContentType: 'application/pdf' },
        ];
        vi.spyOn(ArtifactMetadataEngine.Instance, 'GetArtifactTypeByMimeType').mockReturnValue({
            ID: 'pdf-type-id',
            Name: 'PDF',
            ContentType: 'application/pdf',
        } as unknown as ReturnType<typeof ArtifactMetadataEngine.Instance.GetArtifactTypeByMimeType>);

        let versionAttempts = 0;
        const beginSpy = vi.fn(async () => undefined);
        const commitSpy = vi.fn(async () => undefined);
        const rollbackSpy = vi.fn(async () => undefined);

        const fakeDbProvider = Object.create(DatabaseProviderBase.prototype) as DatabaseProviderBase & {
            TransactionDepth: number;
            ProviderType: ProviderType;
            BeginTransaction: typeof beginSpy;
            CommitTransaction: typeof commitSpy;
            RollbackTransaction: typeof rollbackSpy;
            GetEntityObject: ReturnType<typeof vi.fn>;
        };
        Object.defineProperty(fakeDbProvider, 'ProviderType', { get: () => ProviderType.Database });
        Object.defineProperty(fakeDbProvider, 'TransactionDepth', { get: () => 0 });
        fakeDbProvider.BeginTransaction = beginSpy;
        fakeDbProvider.CommitTransaction = commitSpy;
        fakeDbProvider.RollbackTransaction = rollbackSpy;
        fakeDbProvider.GetEntityObject = vi.fn(async (entityName: string) => {
            if (entityName === 'MJ: Artifact Versions') {
                return makeFakeEntity(`ver-${versionAttempts + 1}`, {
                    Save: vi.fn(async () => {
                        versionAttempts++;
                        if (versionAttempts === 1) {
                            throw Object.assign(new Error(DEADLOCK_1205_MSG), { number: 1205 });
                        }
                        return true;
                    }),
                });
            }
            return makeFakeEntity(`${entityName}-id`);
        });

        const runner = new AgentRunner(fakeDbProvider);
        const promise = runner.ProcessFileArtifacts(
            [{ fileName: 'report.pdf', mimeType: 'application/pdf', fileData: Buffer.from('pdf').toString('base64') }],
            DETAIL_UUID,
            CONTEXT_USER,
            undefined,
            fakeDbProvider,
            true
        );
        await vi.runAllTimersAsync();
        const created = await promise;

        expect(created).toHaveLength(1);
        expect(beginSpy).toHaveBeenCalledTimes(2);
        expect(rollbackSpy).toHaveBeenCalledTimes(1);
        expect(commitSpy).toHaveBeenCalledTimes(1);
    });

    it('does NOT retry createArtifactWithVersion on 1205 when nested inside an outer transaction (TransactionDepth > 0)', async () => {
        vi.spyOn(FileStorageEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(FileStorageEngine.Instance, 'HasStorageAccounts', 'get').mockReturnValue(false);
        vi.spyOn(ArtifactMetadataEngine.Instance, 'GetArtifactTypeByMimeType').mockReturnValue({
            ID: 'pdf-type-id',
            Name: 'PDF',
            ContentType: 'application/pdf',
        } as unknown as ReturnType<typeof ArtifactMetadataEngine.Instance.GetArtifactTypeByMimeType>);
        vi.spyOn(mjCore, 'LogError').mockImplementation(() => undefined);

        const beginSpy = vi.fn(async () => undefined);
        const commitSpy = vi.fn(async () => undefined);
        const rollbackSpy = vi.fn(async () => undefined);

        const fakeDbProvider = Object.create(DatabaseProviderBase.prototype) as DatabaseProviderBase & {
            TransactionDepth: number;
            ProviderType: ProviderType;
            BeginTransaction: typeof beginSpy;
            CommitTransaction: typeof commitSpy;
            RollbackTransaction: typeof rollbackSpy;
            GetEntityObject: ReturnType<typeof vi.fn>;
        };
        Object.defineProperty(fakeDbProvider, 'ProviderType', { get: () => ProviderType.Database });
        Object.defineProperty(fakeDbProvider, 'TransactionDepth', { get: () => 1 });
        fakeDbProvider.BeginTransaction = beginSpy;
        fakeDbProvider.CommitTransaction = commitSpy;
        fakeDbProvider.RollbackTransaction = rollbackSpy;
        fakeDbProvider.GetEntityObject = vi.fn(async (entityName: string) => {
            if (entityName === 'MJ: Artifact Versions') {
                return makeFakeEntity('ver-nested', {
                    Save: vi.fn(async () => {
                        throw Object.assign(new Error(DEADLOCK_1205_MSG), { number: 1205 });
                    }),
                });
            }
            return makeFakeEntity(`${entityName}-id`);
        });

        const runner = new AgentRunner(fakeDbProvider);
        const created = await runner.ProcessFileArtifacts(
            [{ fileName: 'nested.pdf', mimeType: 'application/pdf', fileData: Buffer.from('pdf').toString('base64') }],
            DETAIL_UUID,
            CONTEXT_USER,
            undefined,
            fakeDbProvider,
            true
        );

        expect(created).toEqual([]);
        // Executed exactly once — zero retries when nested in an outer transaction
        expect(beginSpy).toHaveBeenCalledTimes(1);
        expect(rollbackSpy).toHaveBeenCalledTimes(1);
        expect(commitSpy).not.toHaveBeenCalled();
    });

    it('ExecuteWithArtifactSaveRetry stops immediately on non-transient errors', async () => {
        let calls = 0;
        await expect(
            ExecuteWithArtifactSaveRetry(
                async () => {
                    calls++;
                    throw new Error('Unsupported MIME type');
                },
                { DelayFn: async () => undefined }
            )
        ).rejects.toThrow('Unsupported MIME type');
        expect(calls).toBe(1);
    });
});
