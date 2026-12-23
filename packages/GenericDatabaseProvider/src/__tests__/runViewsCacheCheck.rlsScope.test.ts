/**
 * Regression test for #6060:
 * `RunViewsWithCacheCheck` must account for the caller's row-level security (RLS) scope so a
 * cached empty result is never falsely returned as fresh after the user gains access via a
 * related table (e.g. a MeetingAttendees row granting access to a Private meeting).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('sql-formatter', () => ({ format: (sql: string) => sql }));
vi.mock('@memberjunction/encryption', () => ({
    EncryptionEngine: {
        Instance: {
            Config: async () => {},
            EncryptValue: async (v: unknown) => v,
            DecryptValue: async (v: unknown) => v,
        },
    },
}));

import { GenericDatabaseProviderTestBase } from './helpers/GenericDatabaseProviderTestBase';
import {
    EntityInfo,
    EntityPermissionInfo,
    InMemoryLocalStorageProvider,
    LocalCacheManager,
    RowLevelSecurityFilterInfo,
    RunViewParams,
    RunViewResult,
    UserInfo,
    UserRoleInfo,
} from '@memberjunction/core';
import type { SaveSQLResult, DeleteSQLResult } from '../GenericDatabaseProvider';
import { GetGlobalObjectStore } from '@memberjunction/global';

const MEMBER_ROLE_ID = 'a1000000-0000-0000-0000-000000000001';
const ADMIN_ROLE_ID = 'a1000000-0000-0000-0000-000000000002';
const MEETINGS_ENTITY_ID = 'e1000000-0000-0000-0000-000000000001';
const TRACKED_MEETINGS_ENTITY_ID = 'e1000000-0000-0000-0000-000000000002';
const PUBLIC_NOTES_ENTITY_ID = 'e1000000-0000-0000-0000-000000000003';
const ATTENDEE_FILTER_ID = 'f1000000-0000-0000-0000-000000000001';
const MEETING_1_ID = 'm1000000-0000-0000-0000-000000000001';
const MEETING_2_ID = 'm1000000-0000-0000-0000-000000000002';
const T_OLDER = '2026-01-10T09:00:00.000Z';
const T_NEWER = '2026-01-10T10:00:00.000Z';

interface MeetingRow {
    ID: string;
    Title: string;
    Visibility: 'Public' | 'Private';
    __mj_CreatedAt: string;
    __mj_UpdatedAt: string;
}

function buildUser(roleIds: string[], id: string): UserInfo {
    const u = new UserInfo();
    u.ID = id;
    u.Name = id;
    u.Email = `${id}@example.com`;
    u.IsActive = true;
    (u as unknown as { _UserRoles: UserRoleInfo[] })._UserRoles = roleIds.map(
        (roleId) => new UserRoleInfo({ UserID: id, RoleID: roleId, Role: `Role-${roleId}` }),
    );
    return u;
}

function buildAttendeeFilter(): RowLevelSecurityFilterInfo {
    return new RowLevelSecurityFilterInfo({
        ID: ATTENDEE_FILTER_ID,
        Name: 'Meeting Attendee Access',
        FilterText: `Visibility = 'Public' OR EXISTS (SELECT 1 FROM dbo.MeetingAttendees ma WHERE ma.MeetingID = ID AND ma.UserID = '{{UserID}}')`,
    });
}

function buildMeetingsEntity(options: { id: string; name: string; trackRecordChanges: boolean }): EntityInfo {
    const filter = buildAttendeeFilter();
    const entity = new EntityInfo({
        ID: options.id,
        Name: options.name,
        SchemaName: 'dbo',
        BaseTable: 'Meeting',
        BaseView: 'vwMeetings',
        AllowCaching: true,
        TrackRecordChanges: options.trackRecordChanges,
        EntityFields: [
            { ID: `${options.id}-id`, EntityID: options.id, Sequence: 1, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
            { ID: `${options.id}-title`, EntityID: options.id, Sequence: 2, Name: 'Title', Type: 'nvarchar' },
            { ID: `${options.id}-vis`, EntityID: options.id, Sequence: 3, Name: 'Visibility', Type: 'nvarchar' },
            { ID: `${options.id}-created`, EntityID: options.id, Sequence: 4, Name: '__mj_CreatedAt', Type: 'datetimeoffset' },
            { ID: `${options.id}-updated`, EntityID: options.id, Sequence: 5, Name: '__mj_UpdatedAt', Type: 'datetimeoffset', IsUpdatedAtField: true },
        ],
    });
    const memberPerm = new EntityPermissionInfo({
        EntityID: options.id,
        RoleID: MEMBER_ROLE_ID,
        CanRead: true,
        ReadRLSFilterID: ATTENDEE_FILTER_ID,
        CanCreate: false,
        CanUpdate: false,
        CanDelete: false,
    });
    Object.defineProperty(memberPerm, 'ReadRLSFilterObject', { value: filter, configurable: true });
    const adminPerm = new EntityPermissionInfo({
        EntityID: options.id,
        RoleID: ADMIN_ROLE_ID,
        CanRead: true,
        CanCreate: false,
        CanUpdate: false,
        CanDelete: false,
    });
    Object.defineProperty(entity, 'Permissions', { value: [memberPerm, adminPerm], configurable: true });
    return entity;
}

function buildPublicNotesEntity(): EntityInfo {
    const entity = new EntityInfo({
        ID: PUBLIC_NOTES_ENTITY_ID,
        Name: 'Public Notes',
        SchemaName: 'dbo',
        BaseTable: 'PublicNote',
        BaseView: 'vwPublicNotes',
        AllowCaching: true,
        TrackRecordChanges: false,
        EntityFields: [
            { ID: 'pn-id', EntityID: PUBLIC_NOTES_ENTITY_ID, Sequence: 1, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
            { ID: 'pn-title', EntityID: PUBLIC_NOTES_ENTITY_ID, Sequence: 2, Name: 'Title', Type: 'nvarchar' },
            { ID: 'pn-updated', EntityID: PUBLIC_NOTES_ENTITY_ID, Sequence: 3, Name: '__mj_UpdatedAt', Type: 'datetimeoffset', IsUpdatedAtField: true },
        ],
    });
    const memberPerm = new EntityPermissionInfo({
        EntityID: PUBLIC_NOTES_ENTITY_ID,
        RoleID: MEMBER_ROLE_ID,
        CanRead: true,
        CanCreate: false,
        CanUpdate: false,
        CanDelete: false,
    });
    Object.defineProperty(entity, 'Permissions', { value: [memberPerm], configurable: true });
    return entity;
}

class RLSCacheCheckProvider extends GenericDatabaseProviderTestBase {
    private static readonly _uuidPattern = /^\s*(gen_random_uuid|uuid_generate_v4)\s*\(\s*\)\s*$/i;
    private static readonly _defaultPattern = /^\s*(now|current_timestamp)\s*\(\s*\)\s*$/i;

    protected get UUIDFunctionPattern(): RegExp { return RLSCacheCheckProvider._uuidPattern; }
    protected get DBDefaultFunctionPattern(): RegExp { return RLSCacheCheckProvider._defaultPattern; }
    public QuoteIdentifier(name: string): string { return `"${name}"`; }
    public QuoteSchemaAndView(schema: string, obj: string): string { return `"${schema}"."${obj}"`; }
    protected BuildChildDiscoverySQL(): string { return ''; }
    protected BuildHardLinkDependencySQL(): string { return ''; }
    protected BuildSoftLinkDependencySQL(): string { return ''; }
    protected async GenerateSaveSQL(): Promise<SaveSQLResult> { return { fullSQL: '' }; }
    protected GenerateDeleteSQL(): DeleteSQLResult { return { fullSQL: '' }; }
    protected BuildRecordChangeSQL(): { sql: string; parameters?: unknown[] } | null { return null; }
    protected BuildSiblingRecordChangeSQL(): string { return ''; }
    protected BuildPaginationSQL(maxRows: number, startRow: number): string { return `LIMIT ${maxRows} OFFSET ${startRow}`; }
    async BeginTransaction(): Promise<void> {}
    async CommitTransaction(): Promise<void> {}
    async RollbackTransaction(): Promise<void> {}

    private readonly _entities: EntityInfo[] = [
        buildMeetingsEntity({ id: MEETINGS_ENTITY_ID, name: 'Meetings', trackRecordChanges: false }),
        buildMeetingsEntity({ id: TRACKED_MEETINGS_ENTITY_ID, name: 'Tracked Meetings', trackRecordChanges: true }),
        buildPublicNotesEntity(),
    ];

    public MeetingsTable: MeetingRow[] = [
        { ID: MEETING_1_ID, Title: 'Private Strategy', Visibility: 'Private', __mj_CreatedAt: T_OLDER, __mj_UpdatedAt: T_OLDER },
    ];
    /** Sibling attendee join table: map from MeetingID -> set of UserIDs granted access. */
    public AttendeeGrants = new Map<string, Set<string>>();

    public FullViewReads: Array<{ entityName: string; userId: string }> = [];
    public StatusSQLQueries: string[] = [];
    public ExecutedSQL: string[] = [];

    public override get Entities(): EntityInfo[] { return this._entities; }
    public override EntityByName(name: string): EntityInfo | undefined {
        return this._entities.find((e) => e.Name.toLowerCase() === name?.toLowerCase());
    }
    public override EntityByID(id: string): EntityInfo | undefined {
        return this._entities.find((e) => e.ID === id);
    }
    public override get InstanceConnectionString(): string { return 'rls-cache-check-test'; }
    public override get TrustLocalCacheCompletely(): boolean { return true; }

    public GrantAttendeeAccess(meetingId: string, userId: string): void {
        const users = this.AttendeeGrants.get(meetingId) ?? new Set<string>();
        users.add(userId);
        this.AttendeeGrants.set(meetingId, users);
    }

    public RevokeAttendeeAccess(meetingId: string, userId: string): void {
        this.AttendeeGrants.get(meetingId)?.delete(userId);
    }

    private visibleMeetingsFor(user: UserInfo): MeetingRow[] {
        const isAdmin = (user.UserRoles ?? []).some((ur) => ur.RoleID === ADMIN_ROLE_ID);
        if (isAdmin) {
            return [...this.MeetingsTable];
        }
        return this.MeetingsTable.filter(
            (m) => m.Visibility === 'Public' || (this.AttendeeGrants.get(m.ID)?.has(user.ID) ?? false),
        );
    }

    public override async ExecuteSQL<T = Record<string, unknown>>(
        sql: string,
        _parameters?: unknown[],
        _options?: unknown,
        contextUser?: UserInfo,
    ): Promise<T[]> {
        this.ExecutedSQL.push(sql);
        if (sql.includes('vwRecordChanges')) {
            return [] as T[];
        }
        if (sql.includes('COUNT(*)')) {
            this.StatusSQLQueries.push(sql);
            const user = contextUser ?? this.CurrentUser;
            const visible = sql.includes('vwMeetings') && user
                ? this.visibleMeetingsFor(user)
                : [];
            const maxUpdatedAt = visible.reduce<string | null>(
                (max, row) => (!max || row.__mj_UpdatedAt > max ? row.__mj_UpdatedAt : max),
                null,
            );
            return [{ TotalRows: visible.length, MaxUpdatedAt: maxUpdatedAt }] as unknown as T[];
        }
        if (sql.includes('vwMeetings') && contextUser) {
            return this.visibleMeetingsFor(contextUser) as unknown as T[];
        }
        return [] as T[];
    }

    protected override async InternalRunView<T = unknown>(
        params: RunViewParams,
        contextUser?: UserInfo,
    ): Promise<RunViewResult<T>> {
        const user = contextUser ?? this.CurrentUser;
        this.FullViewReads.push({ entityName: params.EntityName, userId: user.ID });
        const rows = params.EntityName === 'Public Notes'
            ? [{ ID: 'pn-1', Title: 'Hello', __mj_UpdatedAt: T_OLDER }]
            : this.visibleMeetingsFor(user);
        return {
            Success: true,
            Results: rows as unknown as T[],
            UserViewRunID: '',
            RowCount: rows.length,
            TotalRowCount: rows.length,
            ExecutionTime: 0,
            ErrorMessage: '',
        } as RunViewResult<T>;
    }
}

const MEMBER = buildUser([MEMBER_ROLE_ID], 'user-a');
const ADMIN = buildUser([ADMIN_ROLE_ID], 'admin-1');

describe('RunViewsWithCacheCheck — row-level security scope (#6060)', () => {
    let provider: RLSCacheCheckProvider;

    beforeEach(async () => {
        delete GetGlobalObjectStore()?.['___SINGLETON__LocalCacheManager'];
        provider = new RLSCacheCheckProvider();
        await LocalCacheManager.Instance.Initialize(new InMemoryLocalStorageProvider(), { verboseLogging: false });
    });

    it('returns newly granted rows instead of status=current after sibling attendee row is added', async () => {
        const params: RunViewParams = { EntityName: 'Meetings', CacheLocal: true };

        // 1. User A reads Private meeting before being invited -> empty result cached on server.
        const initial = await provider.RunViewsWithCacheCheck<MeetingRow>([{ params }], MEMBER);
        expect(initial.success).toBe(true);
        expect(initial.results[0].results).toEqual([]);

        // Read the server-cached empty slot metadata just as a client stores it.
        const cachedSlot = await LocalCacheManager.Instance.GetRunViewResult(
            provider.ComputeRunViewCacheFingerprint(params, MEMBER),
        );
        expect(cachedSlot).not.toBeNull();
        expect(cachedSlot?.rowCount).toBe(0);

        // 2. Grant User A access via the sibling MeetingAttendees table (Meetings row unchanged).
        provider.GrantAttendeeAccess(MEETING_1_ID, MEMBER.ID);

        // 3. Re-read through RunViewsWithCacheCheck within ServerCacheVerificationTTLMs.
        const afterGrant = await provider.RunViewsWithCacheCheck<MeetingRow>(
            [{
                params,
                cacheStatus: {
                    maxUpdatedAt: cachedSlot!.maxUpdatedAt,
                    rowCount: 0,
                },
            }],
            MEMBER,
        );

        expect(afterGrant.success).toBe(true);
        expect(afterGrant.results[0].status).toBe('stale');
        expect(afterGrant.results[0].results).toHaveLength(1);
        expect(afterGrant.results[0].results?.[0].ID).toBe(MEETING_1_ID);
        expect(provider.StatusSQLQueries).toHaveLength(1);
        expect(provider.StatusSQLQueries[0]).toContain('MeetingAttendees');
    });

    it('does not serve a cached empty result when re-reading without client cacheStatus after grant', async () => {
        const params: RunViewParams = { EntityName: 'Meetings', CacheLocal: true };

        const initial = await provider.RunViewsWithCacheCheck<MeetingRow>([{ params }], MEMBER);
        expect(initial.results[0].results).toEqual([]);

        provider.GrantAttendeeAccess(MEETING_1_ID, MEMBER.ID);

        const afterGrant = await provider.RunViewsWithCacheCheck<MeetingRow>([{ params }], MEMBER);

        expect(afterGrant.success).toBe(true);
        expect(afterGrant.results[0].status).toBe('stale');
        expect(afterGrant.results[0].results).toHaveLength(1);
        expect(afterGrant.results[0].results?.[0].ID).toBe(MEETING_1_ID);
        expect(provider.FullViewReads).toHaveLength(2);
    });

    it('still returns status=current without a full view query when RLS visibility has not changed', async () => {
        const params: RunViewParams = { EntityName: 'Meetings', CacheLocal: true };

        await provider.RunViewsWithCacheCheck<MeetingRow>([{ params }], MEMBER);
        const cachedSlot = await LocalCacheManager.Instance.GetRunViewResult(
            provider.ComputeRunViewCacheFingerprint(params, MEMBER),
        );

        const second = await provider.RunViewsWithCacheCheck<MeetingRow>(
            [{
                params,
                cacheStatus: {
                    maxUpdatedAt: cachedSlot!.maxUpdatedAt,
                    rowCount: 0,
                },
            }],
            MEMBER,
        );

        expect(second.success).toBe(true);
        expect(second.results[0].status).toBe('current');
        expect(provider.StatusSQLQueries).toHaveLength(1);
        expect(provider.FullViewReads).toHaveLength(1);
    });

    it('falls back to a full refresh rather than an empty differential when a tracked RLS entity swaps visible rows', async () => {
        provider.MeetingsTable = [
            { ID: MEETING_1_ID, Title: 'Old Meeting', Visibility: 'Private', __mj_CreatedAt: T_OLDER, __mj_UpdatedAt: T_OLDER },
            { ID: MEETING_2_ID, Title: 'New Meeting', Visibility: 'Private', __mj_CreatedAt: T_NEWER, __mj_UpdatedAt: T_NEWER },
        ];
        // Initially User A sees only Meeting 2 (newer); later access swaps to Meeting 1 (older).
        provider.GrantAttendeeAccess(MEETING_2_ID, MEMBER.ID);
        provider.RevokeAttendeeAccess(MEETING_2_ID, MEMBER.ID);
        provider.GrantAttendeeAccess(MEETING_1_ID, MEMBER.ID);

        const params: RunViewParams = { EntityName: 'Tracked Meetings', CacheLocal: true };
        const response = await provider.RunViewsWithCacheCheck<MeetingRow>(
            [{
                params,
                cacheStatus: { maxUpdatedAt: T_NEWER, rowCount: 1 },
            }],
            MEMBER,
        );

        expect(response.success).toBe(true);
        expect(response.results[0].status).toBe('stale');
        expect(response.results[0].results?.map((r) => r.ID)).toEqual([MEETING_1_ID]);
        expect(provider.ExecutedSQL.some((sql) => sql.includes('vwRecordChanges'))).toBe(false);
    });

    it('CONTROL: non-RLS entities keep serving current from the server cache TTL window with zero DB queries', async () => {
        const params: RunViewParams = { EntityName: 'Public Notes', CacheLocal: true };

        await provider.RunViewsWithCacheCheck([{ params }], MEMBER);
        const cachedSlot = await LocalCacheManager.Instance.GetRunViewResult(
            provider.ComputeRunViewCacheFingerprint(params, MEMBER),
        );

        const second = await provider.RunViewsWithCacheCheck(
            [{
                params,
                cacheStatus: {
                    maxUpdatedAt: cachedSlot!.maxUpdatedAt,
                    rowCount: 1,
                },
            }],
            MEMBER,
        );

        expect(second.success).toBe(true);
        expect(second.results[0].status).toBe('current');
        expect(provider.StatusSQLQueries).toHaveLength(0);
        expect(provider.FullViewReads).toHaveLength(1);
    });

    it('CONTROL: users with no read RLS filter on the entity keep serving current within the TTL window', async () => {
        const params: RunViewParams = { EntityName: 'Meetings', CacheLocal: true };

        await provider.RunViewsWithCacheCheck<MeetingRow>([{ params }], ADMIN);
        const cachedSlot = await LocalCacheManager.Instance.GetRunViewResult(
            provider.ComputeRunViewCacheFingerprint(params, ADMIN),
        );

        const second = await provider.RunViewsWithCacheCheck<MeetingRow>(
            [{
                params,
                cacheStatus: {
                    maxUpdatedAt: cachedSlot!.maxUpdatedAt,
                    rowCount: 1,
                },
            }],
            ADMIN,
        );

        expect(second.success).toBe(true);
        expect(second.results[0].status).toBe('current');
        expect(provider.StatusSQLQueries).toHaveLength(0);
        expect(provider.FullViewReads).toHaveLength(1);
    });
});
