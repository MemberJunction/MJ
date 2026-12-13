import { describe, expect, it, vi } from 'vitest';
import { Subject } from 'rxjs';
import {
    BaseEntity,
    CompositeKey,
    EntityFieldInfo,
    EntityInfo,
    LocalCacheManager,
    RunView,
    UserInfo,
    UserRoleInfo,
} from '@memberjunction/core';
import type { IMetadataProvider, PermissionAction, PostCommitToken, RunViewParams, RunViewResult } from '@memberjunction/core';
import {
    GraphAccessPolicyRegistry,
    GraphEngine,
    NeutralGraphNodeLabel,
    type BaseGraphNodeAccessPolicy,
    type GraphNodeView,
} from '@memberjunction/core-entities';
import {
    BuildGraphLinkTargetFilter,
    EvaluateGraphLinkWriteAccess,
    GRAPH_LINK_ACCESS_DENIED_MESSAGE,
    IsGraphLinkAdminUser,
    IsGraphLinkMetadataProvider,
    MAX_GRAPH_LINK_RECORD_ID_LENGTH,
    MJGraphLinkEntityServer,
    ValidateGraphLinkInvariants,
    VerifyGraphLinkTargetReadable,
} from '../custom/MJGraphLinkEntityServer.server';
import {
    GRAPH_PERMISSION_DEPENDENT_ENTITIES,
    InvalidateDependentGraphCaches,
    MJGraphPermissionEntityServer,
} from '../custom/MJGraphPermissionEntityServer.server';
import { MJUserRoleEntityServer } from '../custom/MJUserRoleEntityServer.server';

const GRAPH_A = '11111111-1111-4000-8000-000000000001';
const GRAPH_B = '11111111-1111-4000-8000-000000000002';
const ENTITY_ID = '22222222-2222-4000-8000-000000000001';
const COMPOSITE_ENTITY_ID = '22222222-2222-4000-8000-000000000002';

function makeUser(opts: { id?: string; type?: string; isActive?: boolean; roles?: string[] } = {}): UserInfo {
    const userId = opts.id ?? '33333333-3333-4000-8000-000000000001';
    return new UserInfo(null, {
        ID: userId,
        Name: 'Test User',
        Email: 'test@example.com',
        Type: opts.type ?? 'User',
        IsActive: opts.isActive ?? true,
        UserRoles: (opts.roles ?? ['UI']).map(
            (roleName, i) =>
                new UserRoleInfo({
                    UserID: userId,
                    RoleID: `44444444-4444-4000-8000-00000000000${i + 1}`,
                    Role: roleName,
                }),
        ),
    });
}

function makeEntityInfo(id: string, name: string, pkNames: string[]): EntityInfo {
    const fields = pkNames.map(
        (pkName, index) =>
            new EntityFieldInfo({
                ID: `55555555-5555-4000-8000-00000000000${index + 1}`,
                EntityID: id,
                Name: pkName,
                IsPrimaryKey: true,
                Sequence: index + 1,
            }),
    );
    return new EntityInfo({
        ID: id,
        Name: name,
        BaseTable: name.replace(/[^A-Za-z0-9]/g, ''),
        BaseView: `vw${name.replace(/[^A-Za-z0-9]/g, '')}`,
        Fields: fields,
    });
}

function makeMetadataProvider(entities: EntityInfo[]): IMetadataProvider {
    const byId = new Map<string, EntityInfo>(entities.map((e) => [e.ID.toLowerCase(), e]));
    const byName = new Map<string, EntityInfo>(entities.map((e) => [e.Name.toLowerCase(), e]));
    const stub: Pick<IMetadataProvider, 'Entities' | 'EntityByID' | 'EntityByName'> = {
        Entities: entities,
        EntityByID: (id: string) => byId.get(id.toLowerCase()),
        EntityByName: (name: string) => byName.get(name.toLowerCase()),
    };
    return stub as IMetadataProvider;
}

describe('MJGraphLinkEntityServer invariants & access gate (D70, Findings 265, 294, 295)', () => {
    const rolesEntity = makeEntityInfo(ENTITY_ID, 'MJ: Roles', ['ID']);
    const orderLineEntity = makeEntityInfo(COMPOSITE_ENTITY_ID, 'Order Lines', ['OrderID', 'LineNo']);
    const provider = makeMetadataProvider([rolesEntity, orderLineEntity]);

    it('validates RecordID non-empty & <= 700 chars, valid EntityID, and JSON Metadata', () => {
        expect(
            ValidateGraphLinkInvariants(
                { GraphID: GRAPH_A, EntityID: ENTITY_ID, RecordID: 'R1', Metadata: '{"source":"test"}' },
                provider,
            ),
        ).toEqual([]);

        const blankErr = ValidateGraphLinkInvariants(
            { GraphID: GRAPH_A, EntityID: ENTITY_ID, RecordID: '   ', Metadata: null },
            provider,
        );
        expect(blankErr).toHaveLength(1);
        expect(blankErr[0].Source).toBe('RecordID');

        const longErr = ValidateGraphLinkInvariants(
            {
                GraphID: GRAPH_A,
                EntityID: ENTITY_ID,
                RecordID: 'x'.repeat(MAX_GRAPH_LINK_RECORD_ID_LENGTH + 1),
                Metadata: null,
            },
            provider,
        );
        expect(longErr).toHaveLength(1);
        expect(longErr[0].Source).toBe('RecordID');

        const exact700 = ValidateGraphLinkInvariants(
            {
                GraphID: GRAPH_A,
                EntityID: ENTITY_ID,
                RecordID: 'x'.repeat(MAX_GRAPH_LINK_RECORD_ID_LENGTH),
                Metadata: null,
            },
            provider,
        );
        expect(exact700).toEqual([]);

        const badEntity = ValidateGraphLinkInvariants(
            { GraphID: GRAPH_A, EntityID: '99999999-9999-4000-8000-000000000009', RecordID: 'R1', Metadata: null },
            provider,
        );
        expect(badEntity.some((e) => e.Source === 'EntityID')).toBe(true);

        const badJson = ValidateGraphLinkInvariants(
            { GraphID: GRAPH_A, EntityID: ENTITY_ID, RecordID: 'R1', Metadata: '{not-json' },
            provider,
        );
        expect(badJson.some((e) => e.Source === 'Metadata')).toBe(true);
    });

    it('allows Owner and Administrator users without consulting GraphPermissionProvider', async () => {
        const checker = vi.fn(async () => false);
        expect(IsGraphLinkAdminUser(makeUser({ type: 'Owner' }))).toBe(true);
        expect(IsGraphLinkAdminUser(makeUser({ roles: ['UI', 'Administrator'] }))).toBe(true);
        expect(IsGraphLinkAdminUser(makeUser({ roles: ['UI'] }))).toBe(false);

        const ownerRes = await EvaluateGraphLinkWriteAccess(makeUser({ type: 'Owner' }), [GRAPH_A], provider, checker);
        expect(ownerRes.Allowed).toBe(true);
        expect(checker).not.toHaveBeenCalled();

        const adminRes = await EvaluateGraphLinkWriteAccess(
            makeUser({ roles: ['System Administrator'] }),
            [GRAPH_A],
            provider,
            checker,
        );
        expect(adminRes.Allowed).toBe(true);
        expect(checker).not.toHaveBeenCalled();
    });

    it('refuses inactive users, missing users, and users lacking Execute (Use/Approve) rights with neutral message', async () => {
        const checker = vi.fn(async (_u: UserInfo, _g: string, _a: PermissionAction) => false);

        const noUser = await EvaluateGraphLinkWriteAccess(null, [GRAPH_A], provider, checker);
        expect(noUser).toEqual({ Allowed: false, Reason: GRAPH_LINK_ACCESS_DENIED_MESSAGE });

        const inactive = await EvaluateGraphLinkWriteAccess(makeUser({ isActive: false }), [GRAPH_A], provider, checker);
        expect(inactive).toEqual({ Allowed: false, Reason: GRAPH_LINK_ACCESS_DENIED_MESSAGE });

        const denied = await EvaluateGraphLinkWriteAccess(makeUser({ roles: ['UI'] }), [GRAPH_A], provider, checker);
        expect(denied).toEqual({ Allowed: false, Reason: GRAPH_LINK_ACCESS_DENIED_MESSAGE });
        expect(checker).toHaveBeenCalledWith(expect.anything(), GRAPH_A, 'Execute', provider);
    });

    it('checks BOTH old and new GraphID when reparenting a link, denying if caller lacks rights on either', async () => {
        const checker = vi.fn(async (_u: UserInfo, graphId: string) => graphId === GRAPH_A);

        const allowedSame = await EvaluateGraphLinkWriteAccess(
            makeUser({ roles: ['UI'] }),
            [GRAPH_A, GRAPH_A.toUpperCase()],
            provider,
            checker,
        );
        expect(allowedSame.Allowed).toBe(true);
        expect(checker).toHaveBeenCalledTimes(1);

        checker.mockClear();
        const deniedReparent = await EvaluateGraphLinkWriteAccess(
            makeUser({ roles: ['UI'] }),
            [GRAPH_A, GRAPH_B],
            provider,
            checker,
        );
        expect(deniedReparent).toEqual({ Allowed: false, Reason: GRAPH_LINK_ACCESS_DENIED_MESSAGE });
        expect(checker).toHaveBeenCalledTimes(2);
    });

    it('verifies linked target record exists and is readable by caller for scalar and composite PKs (Finding 294)', async () => {
        const user = makeUser({ roles: ['UI'] });
        const seenKeys: CompositeKey[] = [];
        const readableChecker = vi.fn(async (entity: EntityInfo, key: CompositeKey) => {
            seenKeys.push(key);
            if (entity.ID === ENTITY_ID) {
                return key.GetValueByFieldName('ID') === 'R-READABLE';
            }
            if (entity.ID === COMPOSITE_ENTITY_ID) {
                return key.GetValueByFieldName('OrderID') === '11055' && key.GetValueByFieldName('LineNo') === '3';
            }
            return false;
        });

        // Readable bare scalar PK
        const bareOk = await VerifyGraphLinkTargetReadable(user, ENTITY_ID, 'R-READABLE', provider, readableChecker);
        expect(bareOk).toEqual({ Allowed: true });

        // Readable prefixed scalar PK
        const prefixedOk = await VerifyGraphLinkTargetReadable(
            user,
            ENTITY_ID,
            'ID|R-READABLE',
            provider,
            readableChecker,
        );
        expect(prefixedOk).toEqual({ Allowed: true });

        // Readable composite PK
        const compositeOk = await VerifyGraphLinkTargetReadable(
            user,
            COMPOSITE_ENTITY_ID,
            'OrderID|11055||LineNo|3',
            provider,
            readableChecker,
        );
        expect(compositeOk).toEqual({ Allowed: true });
        expect(seenKeys).toHaveLength(3);

        // Missing or unreadable record -> exact same neutral refusal message
        const missing = await VerifyGraphLinkTargetReadable(user, ENTITY_ID, 'R-MISSING', provider, readableChecker);
        expect(missing).toEqual({ Allowed: false, Reason: GRAPH_LINK_ACCESS_DENIED_MESSAGE });

        // Malformed composite key (bare string for 2-column PK) -> neutral refusal without calling checker
        readableChecker.mockClear();
        const badComposite = await VerifyGraphLinkTargetReadable(
            user,
            COMPOSITE_ENTITY_ID,
            'bare-value',
            provider,
            readableChecker,
        );
        expect(badComposite).toEqual({ Allowed: false, Reason: GRAPH_LINK_ACCESS_DENIED_MESSAGE });
        expect(readableChecker).not.toHaveBeenCalled();

        // Unknown EntityID -> neutral refusal without calling checker
        const unknownEntity = await VerifyGraphLinkTargetReadable(
            user,
            '99999999-9999-4000-8000-000000000009',
            'R-READABLE',
            provider,
            readableChecker,
        );
        expect(unknownEntity).toEqual({ Allowed: false, Reason: GRAPH_LINK_ACCESS_DENIED_MESSAGE });
        expect(readableChecker).not.toHaveBeenCalled();

        // Checker error -> fail closed with neutral refusal
        const throwingChecker = vi.fn(async () => {
            throw new Error('permission denied');
        });
        const errored = await VerifyGraphLinkTargetReadable(user, ENTITY_ID, 'R-READABLE', provider, throwingChecker);
        expect(errored).toEqual({ Allowed: false, Reason: GRAPH_LINK_ACCESS_DENIED_MESSAGE });
    });

    it('enforces target-record readability on Save() create/change and fails closed when ProviderToUse is not IMetadataProvider', async () => {
        expect(IsGraphLinkMetadataProvider(provider)).toBe(true);
        expect(IsGraphLinkMetadataProvider({})).toBe(false);
        expect(IsGraphLinkMetadataProvider(null)).toBe(false);

        const saveSpy = vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);
        const fakeRunView = new RunView(null);
        const rvMock = vi.spyOn(fakeRunView, 'RunView').mockImplementation(
            async (_params: RunViewParams): Promise<RunViewResult<Record<string, string>>> => ({
                Success: true,
                Results: [],
                UserViewRunID: '',
                RowCount: 0,
                TotalRowCount: 0,
                ExecutionTime: 0,
                ErrorMessage: '',
            }),
        );
        const fromMdSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue(fakeRunView);

        try {
            const ownerUser = makeUser({ type: 'Owner' });
            const createLink = (prov: IMetadataProvider | null, isSaved: boolean, dirtyFields: Set<string>) => {
                const inst = Object.create(MJGraphLinkEntityServer.prototype) as MJGraphLinkEntityServer;
                Object.defineProperty(inst, 'ProviderToUse', { get: () => prov, configurable: true });
                Object.defineProperty(inst, 'ContextCurrentUser', { get: () => ownerUser, configurable: true });
                Object.defineProperty(inst, 'IsSaved', { get: () => isSaved, configurable: true });
                Object.defineProperty(inst, 'GraphID', { get: () => GRAPH_A, configurable: true });
                Object.defineProperty(inst, 'EntityID', { get: () => ENTITY_ID, configurable: true });
                Object.defineProperty(inst, 'RecordID', { get: () => 'R-123', configurable: true });
                const results: Array<{ Message: string }> = [];
                Object.defineProperty(inst, 'GetFieldByName', {
                    value: (name: string) => ({ Name: name, Dirty: dirtyFields.has(name), OldValue: null }),
                    configurable: true,
                });
                Object.defineProperty(inst, 'RegisterResultHistoryEntry', {
                    value: (entry: { Message: string }) => results.push(entry),
                    configurable: true,
                });
                return { inst, results };
            };

            // 1. Missing metadata provider -> fail closed on Save and Delete (Finding 295)
            const noProv = createLink(null, false, new Set());
            expect(await noProv.inst.Save()).toBe(false);
            expect(noProv.results[0].Message).toBe(GRAPH_LINK_ACCESS_DENIED_MESSAGE);
            expect(await noProv.inst.Delete()).toBe(false);
            expect(noProv.results[1].Message).toBe(GRAPH_LINK_ACCESS_DENIED_MESSAGE);
            expect(saveSpy).not.toHaveBeenCalled();

            // 2. Create with unreadable/missing target (0 rows) -> refused with neutral message
            const unreadable = createLink(provider, false, new Set(['EntityID', 'RecordID']));
            expect(await unreadable.inst.Save()).toBe(false);
            expect(unreadable.results[0].Message).toBe(GRAPH_LINK_ACCESS_DENIED_MESSAGE);
            expect(rvMock).toHaveBeenCalledTimes(1);
            expect(saveSpy).not.toHaveBeenCalled();

            // 3. Create with readable target (1 row) -> allowed
            rvMock.mockResolvedValueOnce({
                Success: true,
                Results: [{ ID: 'R-123' }],
                UserViewRunID: '',
                RowCount: 1,
                TotalRowCount: 1,
                ExecutionTime: 0,
                ErrorMessage: '',
            });
            const readable = createLink(provider, false, new Set(['EntityID', 'RecordID']));
            expect(await readable.inst.Save()).toBe(true);
            expect(saveSpy).toHaveBeenCalledTimes(1);

            // 4. Existing saved link with only Description dirty -> does NOT re-query target record
            rvMock.mockClear();
            const descOnly = createLink(provider, true, new Set(['Description']));
            expect(await descOnly.inst.Save()).toBe(true);
            expect(rvMock).not.toHaveBeenCalled();

            // 5. Moving a saved link to another graph (GraphID dirty) -> re-checks target readability (Finding 336)
            rvMock.mockClear();
            const moveDenied = createLink(provider, true, new Set(['GraphID']));
            expect(await moveDenied.inst.Save()).toBe(false);
            expect(moveDenied.results[0].Message).toBe(GRAPH_LINK_ACCESS_DENIED_MESSAGE);
            expect(rvMock).toHaveBeenCalledTimes(1);

            // 6. Node access policy returns a redacted view (neutral label, even with non-null description) -> refused (Finding 336 / Wave 2 Review 18 note #2)
            rvMock.mockResolvedValueOnce({
                Success: true,
                Results: [{ ID: 'R-123' }],
                UserViewRunID: '',
                RowCount: 1,
                TotalRowCount: 1,
                ExecutionTime: 0,
                ErrorMessage: '',
            });
            const stubPolicy = {} as BaseGraphNodeAccessPolicy;
            const policySpy = vi.spyOn(GraphAccessPolicyRegistry, 'GetNodePolicy').mockReturnValue(stubPolicy);
            const redactedView: GraphNodeView = {
                EntityName: 'MJ: Roles',
                EntityID: ENTITY_ID,
                RecordID: 'R-123',
                Label: NeutralGraphNodeLabel('MJ: Roles', 'R-123'),
                Description: 'Non-null redacted placeholder description',
            };
            const filterSpy = vi
                .spyOn(GraphEngine.Instance, 'FilterNodesForUser')
                .mockResolvedValueOnce(new Map([['mj: roles|r-123', redactedView]]));
            try {
                const redacted = createLink(provider, false, new Set(['EntityID', 'RecordID']));
                expect(await redacted.inst.Save()).toBe(false);
                expect(redacted.results[0].Message).toBe(GRAPH_LINK_ACCESS_DENIED_MESSAGE);
            } finally {
                policySpy.mockRestore();
                filterSpy.mockRestore();
            }
        } finally {
            saveSpy.mockRestore();
            fromMdSpy.mockRestore();
        }
    });

    it('builds safe SQL filters with escaping, case-normalized PK names, SQL Server N prefix, and non-key refusal (Findings 337, 338)', () => {
        // SQL Server Unicode prefix + single-quote escaping + case-insensitive PK lookup
        const injectedKey = new CompositeKey([{ FieldName: 'id', Value: "x' OR 1=1 --" }]);
        expect(BuildGraphLinkTargetFilter(rolesEntity, injectedKey, 'sqlserver')).toBe(
            "[ID] = N'x'' OR 1=1 --'",
        );

        // PostgreSQL omits N prefix
        expect(BuildGraphLinkTargetFilter(rolesEntity, injectedKey, 'postgresql')).toBe(
            "[ID] = 'x'' OR 1=1 --'",
        );

        // Composite PK with mixed casing normalizes to canonical entity PK column names
        const compKey = new CompositeKey([
            { FieldName: 'orderid', Value: '11055' },
            { FieldName: 'LINENO', Value: '3' },
        ]);
        expect(BuildGraphLinkTargetFilter(orderLineEntity, compKey, 'sqlserver')).toBe(
            "[OrderID] = N'11055' AND [LineNo] = N'3'",
        );

        // Non-PK field name is refused (returns null)
        const nonKey = new CompositeKey([{ FieldName: 'Name', Value: 'Admin' }]);
        expect(BuildGraphLinkTargetFilter(rolesEntity, nonKey, 'sqlserver')).toBeNull();
    });
});

describe('Graph RLS cache invalidation on MJGraphPermissionEntityServer & MJUserRoleEntityServer (Finding 295)', () => {
    const provider = makeMetadataProvider([makeEntityInfo(ENTITY_ID, 'MJ: Graph Links', ['ID'])]);

    it('passes ProviderToUse directly to LocalCacheManager.InvalidateEntityCaches on GraphPermission Save and Delete', async () => {
        const saveSpy = vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);
        const delSpy = vi.spyOn(BaseEntity.prototype, 'Delete').mockResolvedValue(true);
        const invSpy = vi.spyOn(LocalCacheManager.Instance, 'InvalidateEntityCaches').mockResolvedValue(undefined);
        try {
            const ownerUser = makeUser({ type: 'Owner' });
            const inst = Object.create(MJGraphPermissionEntityServer.prototype) as MJGraphPermissionEntityServer;
            Object.defineProperty(inst, 'ProviderToUse', { get: () => provider, configurable: true });
            Object.defineProperty(inst, 'ContextCurrentUser', { get: () => ownerUser, configurable: true });
            Object.defineProperty(inst, 'TransactionGroup', { get: () => null, configurable: true });
            expect(await inst.Save()).toBe(true);
            for (const name of GRAPH_PERMISSION_DEPENDENT_ENTITIES) {
                expect(invSpy).toHaveBeenCalledWith(name, provider);
            }
            invSpy.mockClear();
            expect(await inst.Delete()).toBe(true);
            for (const name of GRAPH_PERMISSION_DEPENDENT_ENTITIES) {
                expect(invSpy).toHaveBeenCalledWith(name, provider);
            }
        } finally {
            saveSpy.mockRestore();
            delSpy.mockRestore();
            invSpy.mockRestore();
        }
    });

    it('invalidates all 4 graph RLS entity caches with ProviderToUse on MJUserRoleEntityServer Save and Delete', async () => {
        const saveSpy = vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);
        const delSpy = vi.spyOn(BaseEntity.prototype, 'Delete').mockResolvedValue(true);
        const invSpy = vi.spyOn(LocalCacheManager.Instance, 'InvalidateEntityCaches').mockResolvedValue(undefined);
        try {
            const ownerUser = makeUser({ type: 'Owner' });
            const inst = Object.create(MJUserRoleEntityServer.prototype) as MJUserRoleEntityServer;
            Object.defineProperty(inst, 'ProviderToUse', { get: () => provider, configurable: true });
            Object.defineProperty(inst, 'ContextCurrentUser', { get: () => ownerUser, configurable: true });
            Object.defineProperty(inst, 'ActiveUser', { get: () => ownerUser, configurable: true });
            Object.defineProperty(inst, 'IsSaved', { get: () => false, configurable: true });
            Object.defineProperty(inst, 'UserID', { get: () => '33333333-3333-4000-8000-000000000099', configurable: true });
            Object.defineProperty(inst, 'RoleID', { get: () => '44444444-4444-4000-8000-000000000099', configurable: true });
            Object.defineProperty(inst, 'TransactionGroup', { get: () => null, configurable: true });
            Object.defineProperty(inst, 'GetFieldByName', { value: () => ({ Dirty: false, OldValue: null }), configurable: true });

            expect(await inst.Save()).toBe(true);
            for (const name of GRAPH_PERMISSION_DEPENDENT_ENTITIES) {
                expect(invSpy).toHaveBeenCalledWith(name, provider);
            }
            invSpy.mockClear();
            expect(await inst.Delete()).toBe(true);
            for (const name of GRAPH_PERMISSION_DEPENDENT_ENTITIES) {
                expect(invSpy).toHaveBeenCalledWith(name, provider);
            }

            // Finding 332: missing/invalid provider MUST NOT fall back to global `undefined`
            invSpy.mockClear();
            await InvalidateDependentGraphCaches(null, 'TestCaller');
            await InvalidateDependentGraphCaches({}, 'TestCaller');
            expect(invSpy).not.toHaveBeenCalled();
        } finally {
            saveSpy.mockRestore();
            delSpy.mockRestore();
            invSpy.mockRestore();
        }
    });

    it('defers graph RLS cache invalidation until commit for TransactionGroups and ambient transactions, skipping rollback (Finding 334)', async () => {
        const saveSpy = vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);
        const invSpy = vi.spyOn(LocalCacheManager.Instance, 'InvalidateEntityCaches').mockResolvedValue(undefined);
        try {
            // 1. TransactionGroup: no invalidation until TransactionNotifications$ emits success=true
            const commitNotifier = new Subject<{ success: boolean }>();
            const tgCommit = { TransactionNotifications$: commitNotifier.asObservable() };
            const gpCommit = Object.create(MJGraphPermissionEntityServer.prototype) as MJGraphPermissionEntityServer;
            Object.defineProperty(gpCommit, 'ProviderToUse', { get: () => provider, configurable: true });
            Object.defineProperty(gpCommit, 'TransactionGroup', { get: () => tgCommit, configurable: true });

            expect(await gpCommit.Save()).toBe(true);
            expect(invSpy).not.toHaveBeenCalled();

            commitNotifier.next({ success: true });
            await new Promise((resolve) => setTimeout(resolve, 0));
            for (const name of GRAPH_PERMISSION_DEPENDENT_ENTITIES) {
                expect(invSpy).toHaveBeenCalledWith(name, provider);
            }

            // 2. TransactionGroup rollback: success=false MUST NOT invalidate
            invSpy.mockClear();
            const rollbackNotifier = new Subject<{ success: boolean }>();
            const tgRollback = { TransactionNotifications$: rollbackNotifier.asObservable() };
            const gpRollback = Object.create(MJGraphPermissionEntityServer.prototype) as MJGraphPermissionEntityServer;
            Object.defineProperty(gpRollback, 'ProviderToUse', { get: () => provider, configurable: true });
            Object.defineProperty(gpRollback, 'TransactionGroup', { get: () => tgRollback, configurable: true });

            expect(await gpRollback.Save()).toBe(true);
            rollbackNotifier.next({ success: false });
            await Promise.resolve();
            expect(invSpy).not.toHaveBeenCalled();

            // 3. Ambient DB transaction: captured PostCommitToken defers via provider.RunAfterCommit
            invSpy.mockClear();
            const queuedTasks: Array<{ task: () => void | Promise<void>; token?: PostCommitToken }> = [];
            const activeToken: PostCommitToken = { Epoch: 7, FrameIds: [1] };
            const txProvider = Object.assign({}, provider, {
                CapturePostCommitToken: () => activeToken,
                RunAfterCommit: (task: () => void | Promise<void>, _desc?: string, token?: PostCommitToken) => {
                    queuedTasks.push({ task, token });
                },
            });
            const gpAmbient = Object.create(MJGraphPermissionEntityServer.prototype) as MJGraphPermissionEntityServer;
            Object.defineProperty(gpAmbient, 'ProviderToUse', { get: () => txProvider, configurable: true });
            Object.defineProperty(gpAmbient, 'TransactionGroup', { get: () => null, configurable: true });

            expect(await gpAmbient.Save()).toBe(true);
            expect(invSpy).not.toHaveBeenCalled();
            expect(queuedTasks).toHaveLength(1);
            expect(queuedTasks[0].token).toBe(activeToken);

            await queuedTasks[0].task();
            for (const name of GRAPH_PERMISSION_DEPENDENT_ENTITIES) {
                expect(invSpy).toHaveBeenCalledWith(name, txProvider);
            }
        } finally {
            saveSpy.mockRestore();
            invSpy.mockRestore();
        }
    });
});
