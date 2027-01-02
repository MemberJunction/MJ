import { describe, expect, it, vi } from 'vitest';
import { EntityInfo } from '@memberjunction/core';
import type { MJUserConnectedAccountBindingEntity } from '@memberjunction/core-entities';
import { CreateFakeProvider } from '@memberjunction/ng-test-utils';
import type { BindingChangeOperation } from '@memberjunction/connected-accounts-core';
import {
    CommitConnectedAccountBindingBatch,
    MergeCommittedBindingsIntoList,
} from './connected-accounts-api';

interface FakeBindingEntity {
    ID: string;
    UserConnectedAccountID: string;
    UserID: string;
    TargetEntityID: string;
    TargetEntity: string;
    TargetRecordID: string;
    IsEnabled: boolean;
    AllowedScopesJSON: string | null;
    LatestResult: { CompleteMessage: string } | null;
    Load: ReturnType<typeof vi.fn>;
    Save: ReturnType<typeof vi.fn>;
    Delete: ReturnType<typeof vi.fn>;
    Revert: ReturnType<typeof vi.fn>;
}

function makeFakeBinding(overrides: Partial<FakeBindingEntity>): FakeBindingEntity {
    return {
        ID: 'bind-1',
        UserConnectedAccountID: 'acct-1',
        UserID: 'user-1',
        TargetEntityID: 'ent-agents',
        TargetEntity: 'MJ: AI Agents',
        TargetRecordID: 'agent-1',
        IsEnabled: true,
        AllowedScopesJSON: null,
        LatestResult: null,
        Load: vi.fn(async () => true),
        Save: vi.fn(async () => true),
        Delete: vi.fn(async () => true),
        Revert: vi.fn(),
        ...overrides,
    };
}

describe('CommitConnectedAccountBindingBatch & MergeCommittedBindingsIntoList (H2 + H3 + L4)', () => {
    function createProvider(getEntityObj: () => FakeBindingEntity) {
        const provider = CreateFakeProvider({
            currentUser: { ID: 'user-1', Name: 'Alex', Email: 'alex.morgan@northstar.example', Type: 'Owner' },
            entityByName: (name: string) =>
                new EntityInfo({
                    ID: name === 'MJ: AI Agents' ? 'ent-agents' : 'ent-apps',
                    Name: name,
                    Fields: [],
                }),
        });
        Object.assign(provider, {
            GetEntityObject: vi.fn(async () => getEntityObj()),
        });
        return provider;
    }

    it('loads missing BindingId from DB on unbind and NEVER silently succeeds when Load fails (H2)', async () => {
        const loadedRow = makeFakeBinding({ ID: 'bind-remote-1' });
        const providerOk = createProvider(() => loadedRow);

        const unbindOp: BindingChangeOperation = {
            Key: 'acct-1|agent:agent-1',
            Action: 'unbind',
            Kind: 'agent',
            AccountId: 'acct-1',
            TargetId: 'agent-1',
            BindingId: 'bind-remote-1',
            IsEnabled: false,
            AllowedScopes: null,
            ScopesChanged: false,
            DeltaCount: 1,
        };

        // Even with an EMPTY local existingBindings list, Load('bind-remote-1') fetches & deletes it!
        const okRes = await CommitConnectedAccountBindingBatch(providerOk, [], [unbindOp]);
        expect(okRes.Success).toBe(true);
        expect(loadedRow.Load).toHaveBeenCalledWith('bind-remote-1');
        expect(loadedRow.Delete).toHaveBeenCalledTimes(1);
        expect(okRes.DeletedBindingIds).toEqual(['bind-remote-1']);

        // When Load() returns false, unbind MUST FAIL (never silently report success without deleting!)
        const missingRow = makeFakeBinding({
            ID: 'bind-missing',
            Load: vi.fn(async () => false),
        });
        const providerMissing = createProvider(() => missingRow);
        const failRes = await CommitConnectedAccountBindingBatch(providerMissing, [], [unbindOp]);
        expect(failRes.Success).toBe(false);
        expect(failRes.ErrorMessage).toContain('Could not locate existing binding');
        expect(missingRow.Delete).not.toHaveBeenCalled();
    });

    it('preserves AllowedScopesJSON untouched on Pause/Resume (ScopesChanged=false) and rejects invalid scopes client-side (H3 + L4)', async () => {
        const corruptRow = makeFakeBinding({
            ID: 'bind-corrupt',
            IsEnabled: true,
            AllowedScopesJSON: '{"not":"an-array"}',
        });
        const provider = createProvider(() => makeFakeBinding({}));

        const pauseOp: BindingChangeOperation = {
            Key: 'acct-1|agent:agent-1',
            Action: 'update',
            Kind: 'agent',
            AccountId: 'acct-1',
            TargetId: 'agent-1',
            BindingId: 'bind-corrupt',
            IsEnabled: false,
            AllowedScopes: [],
            ScopesChanged: false,
            DeltaCount: 1,
        };

        const res = await CommitConnectedAccountBindingBatch(
            provider,
            [corruptRow as unknown as MJUserConnectedAccountBindingEntity],
            [pauseOp]
        );
        expect(res.Success).toBe(true);
        expect(corruptRow.IsEnabled).toBe(false);
        // Must NOT overwrite or widen corrupt AllowedScopesJSON when only IsEnabled changed!
        expect(corruptRow.AllowedScopesJSON).toBe('{"not":"an-array"}');

        // Attempting to persist wildcard '*' is rejected client-side before Save() is called
        const badScopeOp: BindingChangeOperation = {
            ...pauseOp,
            AllowedScopes: ['*'],
            ScopesChanged: true,
        };
        const badRes = await CommitConnectedAccountBindingBatch(
            provider,
            [corruptRow as unknown as MJUserConnectedAccountBindingEntity],
            [badScopeOp]
        );
        expect(badRes.Success).toBe(false);
        expect(badRes.ErrorMessage).toContain('Invalid OAuth scope');
    });

    it('reverts failed updates, reports partial success, and merges created/deleted entities cleanly', async () => {
        const failRow = makeFakeBinding({
            ID: 'bind-fail',
            TargetRecordID: 'agent-fail',
            Save: vi.fn(async () => false),
            LatestResult: { CompleteMessage: 'DB constraint error' },
        });
        const newRow = makeFakeBinding({
            ID: 'bind-created-2',
            TargetRecordID: 'agent-new',
        });
        const provider = createProvider(() => newRow);

        const ops: BindingChangeOperation[] = [
            {
                Key: 'acct-1|agent:agent-fail',
                Action: 'update',
                Kind: 'agent',
                AccountId: 'acct-1',
                TargetId: 'agent-fail',
                BindingId: 'bind-fail',
                IsEnabled: false,
                AllowedScopes: null,
                ScopesChanged: false,
                DeltaCount: 1,
            },
            {
                Key: 'acct-1|agent:agent-new',
                Action: 'bind',
                Kind: 'agent',
                AccountId: 'acct-1',
                TargetId: 'agent-new',
                BindingId: null,
                IsEnabled: true,
                AllowedScopes: ['Mail.Read'],
                ScopesChanged: true,
                DeltaCount: 1,
            },
        ];

        const res = await CommitConnectedAccountBindingBatch(
            provider,
            [failRow as unknown as MJUserConnectedAccountBindingEntity],
            ops
        );
        expect(res.Success).toBe(false);
        expect(res.ErrorMessage).toContain('DB constraint error');
        expect(failRow.Revert).toHaveBeenCalledTimes(1);
        expect(res.CommittedOperationKeys).toEqual(['acct-1|agent:agent-new']);
        expect(res.UpdatedBindingIds?.get('acct-1|agent:agent-new')).toBe('bind-created-2');

        const merged = MergeCommittedBindingsIntoList(
            [failRow as unknown as MJUserConnectedAccountBindingEntity],
            res
        );
        expect(merged.map((b) => b.ID)).toEqual(['bind-fail', 'bind-created-2']);
    });

    it('rejects BindingId belonging to a different TargetRecordID or AccountId on both cached and DB-loaded paths (M4)', async () => {
        const otherAgentBinding = makeFakeBinding({
            ID: 'bind-of-agent-other',
            UserConnectedAccountID: 'acct-1',
            TargetRecordID: 'agent-other',
        });
        const provider = createProvider(() => otherAgentBinding);

        const mismatchedOp: BindingChangeOperation = {
            Key: 'acct-1|agent:agent-1',
            Action: 'unbind',
            Kind: 'agent',
            AccountId: 'acct-1',
            TargetId: 'agent-1',
            BindingId: 'bind-of-agent-other',
            IsEnabled: false,
            AllowedScopes: null,
            ScopesChanged: false,
            DeltaCount: 1,
        };

        // Cached path: must reject and NEVER delete agent-other's binding
        const cachedRes = await CommitConnectedAccountBindingBatch(
            provider,
            [otherAgentBinding as unknown as MJUserConnectedAccountBindingEntity],
            [mismatchedOp]
        );
        expect(cachedRes.Success).toBe(false);
        expect(cachedRes.ErrorMessage).toContain('does not match the target');
        expect(otherAgentBinding.Delete).not.toHaveBeenCalled();

        // DB Load path (cache miss): must ALSO reject and NEVER delete agent-other's binding
        const loadedRes = await CommitConnectedAccountBindingBatch(provider, [], [mismatchedOp]);
        expect(loadedRes.Success).toBe(false);
        expect(loadedRes.ErrorMessage).toContain('does not match the target');
        expect(otherAgentBinding.Delete).not.toHaveBeenCalled();
    });
});
