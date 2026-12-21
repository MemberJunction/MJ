import { describe, expect, it, vi } from 'vitest';
import { EntityInfo, ServerOperationScopeManager, UserInfo } from '@memberjunction/core';
import {
    MJSplitTestEntityServer,
    MJSplitTestGoalEntityServer,
    MJSplitTestSnapshotEntityServer,
    MJSplitTestVariantEntityServer,
} from '../custom/MJSplitTestAIGuards.server';

function makeUser(id = 'user-a'): UserInfo {
    const u = new UserInfo();
    u.ID = id;
    u.Name = 'Test User';
    u.Email = 'test@example.com';
    return u;
}

function makeEntityInfo(name: string, extraFields: string[] = []): EntityInfo {
    const fields = ['ID', 'Configuration', ...extraFields];
    return new EntityInfo({
        ID: `entity-${name}`,
        Name: name,
        Fields: fields.map((f) => ({
            Name: f,
            Type: f === 'EvaluatedDenominator' ? 'int' : f.endsWith('ID') ? 'uniqueidentifier' : 'nvarchar',
            IsPrimaryKey: f === 'ID',
            AllowsNull: f !== 'ID',
            AllowUpdateAPI: f !== 'ID',
        })),
    });
}

describe('MJSplitTestAIGuards.server (P1-02)', () => {
    it('blocks creating, removing aiExperiment marker, or deleting AI-canary SplitTests outside authorized scope', async () => {
        const user = makeUser();
        const info = makeEntityInfo('MJ: Split Tests', ['TargetKind', 'Status']);
        const entity = new MJSplitTestEntityServer(info);
        entity.NewRecord();
        entity.ContextCurrentUser = user;
        entity.Configuration = JSON.stringify({
            aiExperiment: {
                targetType: 'Prompt',
                targetId: 't1',
                eligibilitySuiteRunId: 's1',
                sampleRatePct: 10,
                stickinessScope: 'User',
                excludeSharedConversations: true,
                authoritativeKillCheck: true,
            },
        });

        expect(await entity.Save()).toBe(false);
        expect(entity.LatestResult.Errors.map((e) => e.Message).join(' ')).toMatch(/Testing\.CreateCanaryDraft/);

        // Persisted AI-canary: attempting to strip aiExperiment marker must fail closed
        const persisted = new MJSplitTestEntityServer(info);
        await persisted.LoadFromData({
            ID: 'st-1',
            Configuration: JSON.stringify({ aiExperiment: { targetType: 'Agent' } }),
        });
        persisted.ContextCurrentUser = user;
        persisted.Configuration = JSON.stringify({});
        expect(await persisted.Save()).toBe(false);
        expect(await persisted.Delete()).toBe(false);
    });

    it('blocks unauthorized aiOverride variant, AI-managed goal, and AI-managed snapshot mutations (including marker removal)', async () => {
        const user = makeUser();

        const variant = new MJSplitTestVariantEntityServer(makeEntityInfo('MJ: Split Test Variants', ['SplitTestID']));
        variant.NewRecord();
        variant.ContextCurrentUser = user;
        variant.Configuration = JSON.stringify({ aiOverride: { modelId: 'm1' } });
        expect(await variant.Save()).toBe(false);

        const goal = new MJSplitTestGoalEntityServer(makeEntityInfo('MJ: Split Test Goals', ['SplitTestID']));
        await goal.LoadFromData({
            ID: 'g-1',
            SplitTestID: 'st-plain',
            Configuration: JSON.stringify({ managedBy: 'AIExperimentScoring' }),
        });
        goal.ContextCurrentUser = user;
        goal.Configuration = JSON.stringify({});
        expect(await goal.Save()).toBe(false);
        expect(await goal.Delete()).toBe(false);

        const snapshot = new MJSplitTestSnapshotEntityServer(
            makeEntityInfo('MJ: Split Test Snapshots', ['SplitTestID', 'EvaluatedDenominator']),
        );
        snapshot.NewRecord();
        snapshot.ContextCurrentUser = user;
        snapshot.EvaluatedDenominator = 42;
        expect(await snapshot.Save()).toBe(false);
    });

    it('allows mutations inside authorized ServerOperationScopeManager scope', async () => {
        const user = makeUser();
        const info = makeEntityInfo('MJ: Split Test Goals', ['SplitTestID']);
        const goal = new MJSplitTestGoalEntityServer(info);
        goal.NewRecord();
        goal.ContextCurrentUser = user;
        goal.Configuration = JSON.stringify({ managedBy: 'AIExperimentScoring' });

        const superSave = vi.spyOn(Object.getPrototypeOf(MJSplitTestGoalEntityServer.prototype), 'Save').mockResolvedValue(true);
        const ok = await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: 'AIExperimentScoring.RecordScore',
                source: 'RemoteOperation',
                allowedEntities: ['MJ: Split Test Goals'],
            },
            () => goal.Save(),
        );
        expect(ok).toBe(true);
        expect(superSave).toHaveBeenCalledTimes(1);
        superSave.mockRestore();
    });

    it('allows ordinary non-AI split tests and fails closed when parent lookup throws', async () => {
        const user = makeUser();
        const plain = new MJSplitTestEntityServer(makeEntityInfo('MJ: Split Tests', ['TargetKind', 'Status']));
        plain.NewRecord();
        plain.ContextCurrentUser = user;
        plain.Configuration = JSON.stringify({ BanditMinWeightFloor: 0.05 });

        const superSavePlain = vi.spyOn(Object.getPrototypeOf(MJSplitTestEntityServer.prototype), 'Save').mockResolvedValue(true);
        expect(await plain.Save()).toBe(true);
        expect(superSavePlain).toHaveBeenCalledTimes(1);
        superSavePlain.mockRestore();

        const variant = new MJSplitTestVariantEntityServer(makeEntityInfo('MJ: Split Test Variants', ['SplitTestID']));
        variant.NewRecord();
        variant.ContextCurrentUser = user;
        variant.SplitTestID = 'st-parent-err';
        variant.Configuration = JSON.stringify({});
        Object.defineProperty(variant, 'ProviderToUse', {
            configurable: true,
            value: {
                Entities: [],
                GetEntityObject: async () => ({
                    Load: async () => {
                        throw new Error('simulated DB error');
                    },
                }),
            },
        });
        expect(await variant.Save()).toBe(false);
    });
});
