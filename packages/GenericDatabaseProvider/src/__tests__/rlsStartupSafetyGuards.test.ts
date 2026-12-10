import { describe, expect, it } from 'vitest';
import { EntityInfo, EntityPermissionInfo, RowLevelSecurityFilterInfo, UserInfo } from '@memberjunction/core';
import { SQLServerDialect } from '@memberjunction/sql-dialect';
import { GenericDatabaseProvider, type RLSLiveEnforcementState } from '../GenericDatabaseProvider';

class StartupSafetyTestProvider extends GenericDatabaseProvider {
    public LiveState: RLSLiveEnforcementState = {
        LoginName: 'mj_api_svc',
        LoginExempt: false,
        ActivePolicyCount: 0,
        PolicyHashes: new Map(),
        ViewHashes: new Map(),
        ExistingIndexSignatures: new Set(),
    };
    private _entities: EntityInfo[] = [];
    private _filters: RowLevelSecurityFilterInfo[] = [];
    private _sysUser = new UserInfo(null, {
        ID: 'ecafccac-69b1-48ed-9c12-b570f4f5c762',
        Name: 'System',
        Email: 'system@memberjunction.org',
        Type: 'Owner',
    });

    public SetTestMetadata(entities: EntityInfo[], filters: RowLevelSecurityFilterInfo[]): void {
        this._entities = entities;
        this._filters = filters;
    }

    public override get PlatformKey(): 'sqlserver' {
        return 'sqlserver';
    }
    public override get Dialect(): SQLServerDialect {
        return new SQLServerDialect();
    }
    public override get Entities(): EntityInfo[] {
        return this._entities;
    }
    public override get RowLevelSecurityFilters(): RowLevelSecurityFilterInfo[] {
        return this._filters;
    }
    public override get CurrentUser(): UserInfo {
        return this._sysUser;
    }
    public override QuoteIdentifier(name: string): string {
        return `[${name}]`;
    }
    public override QuoteSchemaAndView(schemaName: string, objectName: string): string {
        return `[${schemaName}].[${objectName}]`;
    }
    protected override async IntrospectLiveRLSEnforcementState(): Promise<RLSLiveEnforcementState> {
        return this.LiveState;
    }
    public override async ExecuteSQL<T>(): Promise<Array<T>> {
        return [];
    }
}

function makeSensitiveConversationEntity(): { entity: EntityInfo; filter: RowLevelSecurityFilterInfo } {
    const entityId = 'aaaaaaaa-1111-4111-8111-111111111111';
    const roleId = 'bbbbbbbb-2222-4222-8222-222222222222';
    const filterId = 'cccccccc-3333-4333-8333-333333333333';
    const filter = new RowLevelSecurityFilterInfo({
        ID: filterId,
        Name: 'OwnerOnly',
        FilterText: "UserID = '{{UserID}}'",
    });
    const entity = new EntityInfo({
        ID: entityId,
        Name: 'MJ: Conversations',
        SchemaName: '__mj',
        BaseTable: 'Conversation',
        BaseView: 'vwConversations',
    });
    Object.defineProperty(entity, 'Fields', {
        value: [
            { Name: 'ID', IsVirtual: false, IsPrimaryKey: true, SQLFullType: 'UNIQUEIDENTIFIER', Type: 'uniqueidentifier' },
            { Name: 'UserID', IsVirtual: false, IsPrimaryKey: false, SQLFullType: 'UNIQUEIDENTIFIER', Type: 'uniqueidentifier' },
        ],
        configurable: true,
    });
    Object.defineProperty(entity, 'Permissions', {
        value: [
            new EntityPermissionInfo({
                EntityID: entityId,
                RoleID: roleId,
                CanRead: true,
                ReadRLSFilterID: filterId,
            }),
        ],
        configurable: true,
    });
    return { entity, filter };
}

describe('VerifyRLSEnforcementRuntimeHealth startup safety guards (#7528)', () => {
    it('flags misconfigured when active policies exist while mode=off even if PolicyHashes is empty due to CatalogWarning', async () => {
        const provider = new StartupSafetyTestProvider();
        const { entity, filter } = makeSensitiveConversationEntity();
        provider.SetTestMetadata([entity], [filter]);
        provider.ConfigureRLSEnforcementRollout({ Mode: 'off' });
        provider.LiveState = {
            LoginName: 'MJ_Connect',
            LoginExempt: false,
            ActivePolicyCount: 64,
            PolicyHashes: new Map(),
            ViewHashes: new Map(),
            ExistingIndexSignatures: new Set(),
            CatalogWarning: 'lacks VIEW DEFINITION',
        };

        const report = await provider.VerifyRLSEnforcementRuntimeHealth();
        expect(report.ActivePolicyCount).toBe(64);
        expect(report.Status).toBe('misconfigured');
        expect(report.Errors.some((e) => e.includes('64 active MJ RLS polic(ies)') && e.includes('0 rows'))).toBe(true);
        expect(report.FixHint).toContain('mj rls reconcile --mode off');
    });

    it('surfaces HasElevatedDDLPrivilege on report and marks status degraded so verified-native optimization stays disabled', async () => {
        const provider = new StartupSafetyTestProvider();
        const { entity, filter } = makeSensitiveConversationEntity();
        provider.SetTestMetadata([entity], [filter]);
        provider.ConfigureRLSEnforcementRollout({ Mode: 'sensitive' });
        provider.LiveState = {
            LoginName: 'dbo',
            LoginExempt: false,
            ActivePolicyCount: 1,
            PolicyHashes: new Map([['__mj.conversation', null]]),
            ViewHashes: new Map(),
            ExistingIndexSignatures: new Set(),
            HasElevatedDDLPrivilege: true,
            ElevatedDDLPrivilegeReason: "SQL Server 'db_owner'/'dbo' database ownership",
        };

        const report = await provider.VerifyRLSEnforcementRuntimeHealth();
        expect(report.HasElevatedDDLPrivilege).toBe(true);
        expect(report.ElevatedDDLPrivilegeReason).toContain('db_owner');
        expect(report.Status).not.toBe('healthy');
        expect(report.Warnings.some((w) => w.includes("login 'dbo'") && w.includes('db_owner'))).toBe(true);
    });
});
