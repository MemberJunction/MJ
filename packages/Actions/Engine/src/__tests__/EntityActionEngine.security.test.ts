import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
    AuthorizationInfo,
    AuthorizationRoleInfo,
    BaseEntity,
    IMetadataProvider,
    IRunViewProvider,
    Metadata,
    RunView,
    RunViewParams,
    RunViewResult,
    UserInfo,
    UserRoleInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import { MJActionEntityExtended, MJEntityActionEntityExtended, type EntityActionInvocationParams } from '@memberjunction/actions-base';
import { EntityActionEngineServer } from '../entity-actions/EntityActionEngine';
import {
    EntityActionInvocationMultipleRecords,
    EntityActionInvocationSingleRecord,
} from '../entity-actions/EntityActionInvocationTypes';
import { ActionEngineServer } from '../generic/ActionEngine';

const ACTION_ID = 'A11C0000-0000-4000-8000-000000000101';
const AUTH_ID = 'A11C0000-0000-4000-8000-0000000001A1';
const ALLOWED_ROLE_ID = 'A11C0000-0000-4000-8000-0000000001R1';
const OTHER_ROLE_ID = 'A11C0000-0000-4000-8000-0000000001R2';
const ENTITY_A_ID = 'E1111111-1111-4111-8111-111111111111';
const ENTITY_B_ID = 'E2222222-2222-4222-8222-222222222222';
const VIEW_ID = '55555555-5555-4555-8555-555555555555';

const makeUser = (id: string, type: 'User' | 'Owner', roleIDs: string[]): UserInfo =>
    new UserInfo(null, {
        ID: id,
        Name: id,
        Email: `${id}@example.com`,
        Type: type,
        UserRoles: roleIDs.map((RoleID) => new UserRoleInfo({ UserID: id, RoleID })),
    });

describe('SEC-09: EntityActionEngineServer & EntityActionInvocationTypes security gates', () => {
    const authInfo = new AuthorizationInfo({ ID: AUTH_ID, Name: 'Run Protected Action', IsActive: true });
    const allowGrant = new AuthorizationRoleInfo({
        ID: 'grant-1',
        AuthorizationID: AUTH_ID,
        RoleID: ALLOWED_ROLE_ID,
        Type: 'Allow',
    });

    const regularDeniedUser = makeUser('user-denied', 'User', [OTHER_ROLE_ID]);
    const regularAllowedUser = makeUser('user-allowed', 'User', [ALLOWED_ROLE_ID]);
    const ownerUser = makeUser('user-owner', 'Owner', []);
    const systemUser = makeUser('user-system', 'User', []);

    let prevRV: IRunViewProvider;
    let prevMD: IMetadataProvider;

    beforeEach(() => {
        vi.restoreAllMocks();
        prevRV = RunView.Provider;
        prevMD = Metadata.Provider;
    });

    it('awaits ValidateParams in EntityActionInvocationSingleRecord.InvokeAction and rejects when EntityObject is missing', async () => {
        const invocation = new EntityActionInvocationSingleRecord();
        const params = {
            EntityAction: { ID: 'ea-1', ActionID: ACTION_ID, EntityID: ENTITY_A_ID, Filters: [], Params: [] },
            InvocationType: { Name: 'SingleRecord' },
            EntityObject: null,
            ContextUser: ownerUser,
        } as unknown as EntityActionInvocationParams;

        await expect(invocation.InvokeAction(params)).rejects.toThrow(/EntityObject is required/);
    });

    it('awaits ValidateParams in EntityActionInvocationMultipleRecords.InvokeAction and rejects when ViewID/ListID is missing', async () => {
        const invocation = new EntityActionInvocationMultipleRecords();
        const viewParams = {
            EntityAction: { ID: 'ea-1', ActionID: ACTION_ID, EntityID: ENTITY_A_ID, Filters: [], Params: [] },
            InvocationType: { Name: 'View' },
            ViewID: null,
            ContextUser: ownerUser,
        } as unknown as EntityActionInvocationParams;

        await expect(invocation.InvokeAction(viewParams)).rejects.toThrow(/ViewID is required/);

        const listParams = {
            EntityAction: { ID: 'ea-1', ActionID: ACTION_ID, EntityID: ENTITY_A_ID, Filters: [], Params: [] },
            InvocationType: { Name: 'List' },
            ListID: null,
            ContextUser: ownerUser,
        } as unknown as EntityActionInvocationParams;

        await expect(invocation.InvokeAction(listParams)).rejects.toThrow(/ListID is required/);
    });

    it('refuses a View whose EntityID does not match EntityAction.EntityID', async () => {
        const fakeProvider = {
            EntityByID: () => undefined,
            EntityByName: () => undefined,
            RunView: vi.fn(async <T>(p: RunViewParams): Promise<RunViewResult<T>> => {
                if (p.EntityName === 'MJ: User Views') {
                    return {
                        Success: true,
                        Results: [{ ID: VIEW_ID, EntityID: ENTITY_B_ID }] as T[],
                        RowCount: 1,
                        TotalRowCount: 1,
                        ExecutionTime: 0,
                        ErrorMessage: '',
                        UserViewRunID: '',
                    };
                }
                return {
                    Success: true,
                    Results: [] as T[],
                    RowCount: 0,
                    TotalRowCount: 0,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                    UserViewRunID: '',
                };
            }),
        };
        RunView.Provider = fakeProvider as unknown as IRunViewProvider;
        Metadata.Provider = fakeProvider as unknown as IMetadataProvider;
        vi.spyOn(ActionEngineServer.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(ActionEngineServer.Instance, 'Actions', 'get').mockReturnValue([
            { ID: ACTION_ID, Name: 'Test Action', Type: 'Custom', Status: 'Active', DriverClass: null } as unknown as MJActionEntityExtended,
        ]);

        try {
            const invocation = new EntityActionInvocationMultipleRecords();
            const params = {
                EntityAction: { ID: 'ea-1', ActionID: ACTION_ID, EntityID: ENTITY_A_ID },
                InvocationType: { Name: 'View' },
                ViewID: VIEW_ID,
                ContextUser: ownerUser,
            } as unknown as EntityActionInvocationParams;

            await expect(invocation.InvokeAction(params)).rejects.toThrow(/does not belong to the target entity/);
        } finally {
            RunView.Provider = prevRV;
            Metadata.Provider = prevMD;
        }
    });

    it('enforces EvaluateActionRunAuthorization in EntityActionEngineServer.RunEntityAction while respecting system and Owner callers', async () => {
        const fakeAction = { ID: ACTION_ID, Name: 'Protected Action', Type: 'Custom', Status: 'Active', DriverClass: null } as unknown as MJActionEntityExtended;
        const fakeEntityAction = {
            ID: 'ea-auth-1',
            ActionID: ACTION_ID,
            EntityID: ENTITY_A_ID,
            Status: 'Active',
            Filters: [],
            Params: [],
        } as unknown as MJEntityActionEntityExtended;

        const fakeProvider = {
            Authorizations: [authInfo],
            AuthorizationRoles: [allowGrant],
            RunView: vi.fn(async <T>(p: RunViewParams): Promise<RunViewResult<T>> => {
                if (p.EntityName === 'MJ: Action Authorizations') {
                    return {
                        Success: true,
                        Results: [{ AuthorizationID: AUTH_ID }] as T[],
                        RowCount: 1,
                        TotalRowCount: 1,
                        ExecutionTime: 0,
                        ErrorMessage: '',
                        UserViewRunID: '',
                    };
                }
                return {
                    Success: true,
                    Results: [] as T[],
                    RowCount: 0,
                    TotalRowCount: 0,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                    UserViewRunID: '',
                };
            }),
        } as unknown as IMetadataProvider & IRunViewProvider;

        vi.spyOn(ActionEngineServer.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(ActionEngineServer.Instance, 'Actions', 'get').mockReturnValue([fakeAction]);
        vi.spyOn(ActionEngineServer.Instance, 'ActionAuthorizesCaller').mockReturnValue(false);
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation((u) => u?.ID === systemUser.ID);
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(systemUser);

        const stubEntityObject = { ProviderToUse: fakeProvider } as unknown as BaseEntity;
        const invokeSpy = vi.spyOn(EntityActionInvocationSingleRecord.prototype, 'InvokeAction').mockResolvedValue({
            Success: true,
            Message: 'executed',
            RunParams: null,
            LogEntry: null,
        });

        // 1. Unauthorized regular user is refused before invoking
        await expect(
            EntityActionEngineServer.Instance.RunEntityAction({
                EntityAction: fakeEntityAction,
                InvocationType: { Name: 'SingleRecord' } as EntityActionInvocationParams['InvocationType'],
                EntityObject: stubEntityObject,
                ContextUser: regularDeniedUser,
            }),
        ).rejects.toThrow(/Not authorized to run action/i);
        expect(invokeSpy).not.toHaveBeenCalled();

        // 2. Inactive EntityAction is refused even for Owner
        await expect(
            EntityActionEngineServer.Instance.RunEntityAction({
                EntityAction: { ...fakeEntityAction, Status: 'Disabled' } as unknown as MJEntityActionEntityExtended,
                InvocationType: { Name: 'SingleRecord' } as EntityActionInvocationParams['InvocationType'],
                EntityObject: stubEntityObject,
                ContextUser: ownerUser,
            }),
        ).rejects.toThrow(/not active/i);

        // 3. Authorized regular user succeeds
        const allowedRes = await EntityActionEngineServer.Instance.RunEntityAction({
            EntityAction: fakeEntityAction,
            InvocationType: { Name: 'SingleRecord' } as EntityActionInvocationParams['InvocationType'],
            EntityObject: stubEntityObject,
            ContextUser: regularAllowedUser,
        });
        expect(allowedRes?.Success).toBe(true);

        // 4. System user bypasses interactive authorization gate
        const sysRes = await EntityActionEngineServer.Instance.RunEntityAction({
            EntityAction: fakeEntityAction,
            InvocationType: { Name: 'SingleRecord' } as EntityActionInvocationParams['InvocationType'],
            EntityObject: stubEntityObject,
            ContextUser: systemUser,
        });
        expect(sysRes?.Success).toBe(true);

        // 5. Missing ContextUser on non-lifecycle invocation fails closed
        await expect(
            EntityActionEngineServer.Instance.RunEntityAction({
                EntityAction: fakeEntityAction,
                InvocationType: { Name: 'SingleRecord' } as EntityActionInvocationParams['InvocationType'],
                EntityObject: stubEntityObject,
                ContextUser: undefined,
            }),
        ).rejects.toThrow(/ContextUser is required/i);
    });
});
