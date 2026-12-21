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

    it('P1-02a: fails closed when parent Load() returns false or provider cannot load parent (incl. re-parenting)', async () => {
        const user = makeUser();
        const variantInfo = makeEntityInfo('MJ: Split Test Variants', ['SplitTestID']);
        const goalInfo = makeEntityInfo('MJ: Split Test Goals', ['SplitTestID']);

        // Load() returns false on both Save and Delete
        const vMissing = new MJSplitTestVariantEntityServer(variantInfo);
        vMissing.NewRecord();
        vMissing.ContextCurrentUser = user;
        vMissing.SplitTestID = 'st-missing';
        vMissing.Configuration = JSON.stringify({});
        Object.defineProperty(vMissing, 'ProviderToUse', {
            configurable: true,
            value: {
                Entities: [],
                GetEntityObject: async () => ({
                    Load: async () => false,
                }),
            },
        });
        expect(await vMissing.Save()).toBe(false);

        const gMissing = new MJSplitTestGoalEntityServer(goalInfo);
        await gMissing.LoadFromData({
            ID: 'g-missing',
            SplitTestID: 'st-missing',
            Configuration: JSON.stringify({}),
        });
        gMissing.ContextCurrentUser = user;
        Object.defineProperty(gMissing, 'ProviderToUse', {
            configurable: true,
            value: {
                Entities: [],
                GetEntityObject: async () => ({
                    Load: async () => false,
                }),
            },
        });
        expect(await gMissing.Save()).toBe(false);
        expect(await gMissing.Delete()).toBe(false);

        // Unsupported provider (no GetEntityObject / Entities) fails closed
        const vNoProvider = new MJSplitTestVariantEntityServer(variantInfo);
        vNoProvider.NewRecord();
        vNoProvider.ContextCurrentUser = user;
        vNoProvider.SplitTestID = 'st-opaque';
        vNoProvider.Configuration = JSON.stringify({});
        Object.defineProperty(vNoProvider, 'ProviderToUse', {
            configurable: true,
            value: {},
        });
        expect(await vNoProvider.Save()).toBe(false);

        // Re-parenting from ordinary parent to unreadable parent fails closed
        const vReparent = new MJSplitTestVariantEntityServer(variantInfo);
        await vReparent.LoadFromData({
            ID: 'v-reparent',
            SplitTestID: 'st-plain',
            Configuration: JSON.stringify({}),
        });
        vReparent.ContextCurrentUser = user;
        vReparent.SplitTestID = 'st-unreadable';
        Object.defineProperty(vReparent, 'ProviderToUse', {
            configurable: true,
            value: {
                Entities: [],
                GetEntityObject: async () => ({
                    Load: async (id: string) => id === 'st-plain',
                    Configuration: JSON.stringify({}),
                }),
            },
        });
        expect(await vReparent.Save()).toBe(false);
    });

    it('P1-02b: flushes retained ConfigurationObject mutations before validating all 4 guard classes', async () => {
        const user = makeUser();
        const plainParentProvider = {
            Entities: [],
            GetEntityObject: async () => ({
                Load: async () => true,
                Configuration: JSON.stringify({}),
            }),
            RunView: async () => ({
                Success: true,
                Results: [{ SplitTestID: 'st-plain', Configuration: JSON.stringify({}), EvaluatedDenominator: null }],
            }),
        };

        // 1. SplitTest
        const st = new MJSplitTestEntityServer(makeEntityInfo('MJ: Split Tests', ['TargetKind', 'Status']));
        st.NewRecord();
        st.ContextCurrentUser = user;
        const stCfg: Record<string, unknown> = { BanditMinWeightFloor: 0.05 };
        st.ConfigurationObject = stCfg;
        stCfg['aiExperiment'] = { targetType: 'Prompt', targetId: 'p1' };
        expect(await st.Save()).toBe(false);

        // 2. Variant
        const v = new MJSplitTestVariantEntityServer(makeEntityInfo('MJ: Split Test Variants', ['SplitTestID']));
        v.NewRecord();
        v.ContextCurrentUser = user;
        v.SplitTestID = 'st-plain';
        Object.defineProperty(v, 'ProviderToUse', { configurable: true, value: plainParentProvider });
        const vCfg: Record<string, unknown> = {};
        v.ConfigurationObject = vCfg;
        vCfg['aiOverride'] = { modelId: 'm1' };
        expect(await v.Save()).toBe(false);

        // 3. Goal
        const g = new MJSplitTestGoalEntityServer(makeEntityInfo('MJ: Split Test Goals', ['SplitTestID']));
        g.NewRecord();
        g.ContextCurrentUser = user;
        g.SplitTestID = 'st-plain';
        Object.defineProperty(g, 'ProviderToUse', { configurable: true, value: plainParentProvider });
        const gCfg: Record<string, unknown> = {};
        g.ConfigurationObject = gCfg;
        gCfg['managedBy'] = 'AIExperimentScoring';
        expect(await g.Save()).toBe(false);

        // 4. Snapshot
        const s = new MJSplitTestSnapshotEntityServer(
            makeEntityInfo('MJ: Split Test Snapshots', ['SplitTestID', 'EvaluatedDenominator']),
        );
        s.NewRecord();
        s.ContextCurrentUser = user;
        s.SplitTestID = 'st-plain';
        Object.defineProperty(s, 'ProviderToUse', { configurable: true, value: plainParentProvider });
        const sCfg: Record<string, unknown> = {};
        s.ConfigurationObject = sCfg;
        sCfg['managedBy'] = 'AIExperimentScoring';
        expect(await s.Save()).toBe(false);
    });

    it('P1-02c: rejects Snapshot updates/deletes when DB holds AI-managed row despite spoofed OldValues___', async () => {
        const user = makeUser();
        const snapId = 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAA9';
        const snap = new MJSplitTestSnapshotEntityServer(
            makeEntityInfo('MJ: Split Test Snapshots', ['SplitTestID', 'EvaluatedDenominator']),
        );
        await snap.LoadFromData({
            ID: snapId,
            SplitTestID: 'st-plain',
            Configuration: JSON.stringify({}),
            EvaluatedDenominator: null,
        });
        snap.ContextCurrentUser = user;

        const bypassCalls: Array<Record<string, unknown>> = [];
        Object.defineProperty(snap, 'ProviderToUse', {
            configurable: true,
            value: {
                Entities: [],
                GetEntityObject: async () => ({
                    Load: async () => true,
                    Configuration: JSON.stringify({}),
                }),
                RunView: async (params: Record<string, unknown>) => {
                    bypassCalls.push(params);
                    return {
                        Success: true,
                        Results: [
                            {
                                SplitTestID: 'st-plain',
                                Configuration: JSON.stringify({ managedBy: 'AIExperimentScoring' }),
                                EvaluatedDenominator: 42,
                            },
                        ],
                    };
                },
            },
        });

        // Client claims OldValue is clean/null, but DB says AI-managed
        expect(await snap.Save()).toBe(false);
        expect(bypassCalls[0]?.['BypassCache']).toBe(true);
        expect(await snap.Delete()).toBe(false);
        expect(bypassCalls[1]?.['BypassCache']).toBe(true);
    });

    it('P1-02c (FLS): fails closed when RunView omits any authoritative Snapshot field, while allowing explicit SQL NULL', async () => {
        const user = makeUser();
        const snapId = 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAA8';
        const makeSnapshot = async () => {
            const snap = new MJSplitTestSnapshotEntityServer(
                makeEntityInfo('MJ: Split Test Snapshots', ['SplitTestID', 'EvaluatedDenominator']),
            );
            await snap.LoadFromData({
                ID: snapId,
                SplitTestID: 'st-plain',
                Configuration: JSON.stringify({}),
                EvaluatedDenominator: null,
            });
            snap.ContextCurrentUser = user;
            return snap;
        };

        const baseProvider = {
            Entities: [],
            GetEntityObject: async () => ({
                Load: async () => true,
                Configuration: JSON.stringify({}),
            }),
        };

        const incompleteRows: Array<Record<string, unknown>> = [
            { SplitTestID: 'st-plain', EvaluatedDenominator: null }, // Configuration omitted
            { SplitTestID: 'st-plain', Configuration: null }, // EvaluatedDenominator omitted
            { Configuration: null, EvaluatedDenominator: null }, // SplitTestID omitted
        ];

        const superSave = vi.spyOn(Object.getPrototypeOf(MJSplitTestSnapshotEntityServer.prototype), 'Save').mockResolvedValue(true);
        const superDelete = vi.spyOn(Object.getPrototypeOf(MJSplitTestSnapshotEntityServer.prototype), 'Delete').mockResolvedValue(true);

        for (const row of incompleteRows) {
            const snap = await makeSnapshot();
            Object.defineProperty(snap, 'ProviderToUse', {
                configurable: true,
                value: {
                    ...baseProvider,
                    RunView: async () => ({ Success: true, Results: [row] }),
                },
            });
            expect(await snap.Save()).toBe(false);
            expect(await snap.Delete()).toBe(false);
        }
        expect(superSave).not.toHaveBeenCalled();
        expect(superDelete).not.toHaveBeenCalled();

        // Explicit SQL NULL on all three own properties is accepted for ordinary non-AI snapshot
        const cleanSnap = await makeSnapshot();
        Object.defineProperty(cleanSnap, 'ProviderToUse', {
            configurable: true,
            value: {
                ...baseProvider,
                RunView: async () => ({
                    Success: true,
                    Results: [{ SplitTestID: 'st-plain', Configuration: null, EvaluatedDenominator: null }],
                }),
            },
        });
        expect(await cleanSnap.Save()).toBe(true);
        expect(await cleanSnap.Delete()).toBe(true);
        expect(superSave).toHaveBeenCalledTimes(1);
        expect(superDelete).toHaveBeenCalledTimes(1);

        superSave.mockRestore();
        superDelete.mockRestore();
    });
});
