import { describe, expect, it, vi } from 'vitest';
import {
    BaseEntity,
    CompositeFilterSQLCompiler,
    EntityField,
    EntityFieldInfo,
    EntityInfo,
    FieldSecurityError,
    FieldSecuritySQLGate,
    RecordChangeFieldSecurityProjector,
    UserInfo,
    WellKnownUserSource,
    type IMetadataProvider,
    type RunViewParams,
    type RunViewResult,
} from '@memberjunction/core';
import { MJQueryEntityExtended } from '@memberjunction/core-entities';
import { CheckSingleRecordChangeReadAccess, EnforceRecordChangeDirectLoadVisibility } from '../custom/RecordChangesReadSecurityHook';
import {
    MJPageEntityServer,
    PagePasswordPostRunViewHook,
    PagePasswordRecordChangePostRunViewHook,
    PAGES_ENTITY_NAME,
    RedactSinglePageRecordPasswordHash,
    RunWithPagePasswordHashRead,
    RunWithPagePasswordMutation,
    ScrubPagePasswordHashFromJsonString,
} from '../custom/MJPageEntityServer.server';

const SAMPLE_HASH = 'scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
const PAGE_ID = '11111111-1111-1111-1111-111111111111';
const PAGES_ENTITY_ID = '52917BEB-69A2-4CE1-97ED-10730CB5FD1C';

const OWNER_USER = new UserInfo(undefined, {
    ID: 'U1111111-1111-1111-1111-111111111111',
    Name: 'Page Owner',
    Email: 'owner@example.org',
    Type: 'Owner',
    IsActive: true,
});

const DEV_USER = new UserInfo(undefined, {
    ID: 'U2222222-2222-2222-2222-222222222222',
    Name: 'Page Developer',
    Email: 'dev@example.org',
    Type: 'User',
    IsActive: true,
});

function makePageField(name: string, value: unknown): EntityField {
    const field = Object.create(EntityField.prototype) as EntityField;
    let current = value;
    let oldVal = value;
    Object.defineProperties(field, {
        Name: { value: name, enumerable: true },
        Value: {
            get: () => current,
            set: (v: unknown) => {
                current = v;
            },
            enumerable: true,
        },
        OldValue: {
            get: () => oldVal,
            enumerable: true,
        },
        Dirty: {
            get: () => current !== oldVal,
            enumerable: true,
        },
        ResetOldValue: {
            value: () => {
                oldVal = current;
            },
        },
    });
    return field;
}

function makeServerPageInstance(opts: {
    user: UserInfo;
    isSaved: boolean;
    fields: Record<string, unknown>;
    persistedRow?: Record<string, unknown> | null;
    onBaseSave?: () => Promise<boolean>;
}): { entity: MJPageEntityServer; fieldMap: Map<string, EntityField>; superSaveSpy: ReturnType<typeof vi.fn> } {
    const entity = Object.create(MJPageEntityServer.prototype) as MJPageEntityServer;
    const fieldMap = new Map<string, EntityField>();
    const defaults: Record<string, unknown> = {
        ID: PAGE_ID,
        Name: 'Executive Briefing',
        Slug: 'executive-briefing',
        IsPasswordProtected: false,
        PasswordHash: null,
        PasswordHint: null,
        PasswordUpdatedAt: null,
        ...opts.fields,
    };
    for (const [k, v] of Object.entries(defaults)) {
        fieldMap.set(k, makePageField(k, v));
    }

    const provider = {
        ProviderType: 'Database',
        EntityByName: (name: string) => (name === PAGES_ENTITY_NAME ? ({ ID: PAGES_ENTITY_ID, Name: PAGES_ENTITY_NAME } as EntityInfo) : undefined),
        RunView: vi.fn(async () => ({
            Success: true,
            Results: opts.persistedRow ? [opts.persistedRow] : [],
            RowCount: opts.persistedRow ? 1 : 0,
            TotalRowCount: opts.persistedRow ? 1 : 0,
            ExecutionTime: 1,
            ErrorMessage: '',
        })),
    } as unknown as IMetadataProvider;

    Object.defineProperties(entity, {
        ContextCurrentUser: { value: opts.user, writable: true },
        IsSaved: { value: opts.isSaved, writable: true },
        ProviderToUse: { value: provider, writable: true },
        ResultHistory: { value: [], writable: true },
        Fields: { value: Array.from(fieldMap.values()), writable: true },
        GetFieldByName: { value: (name: string) => fieldMap.get(name) ?? null, configurable: true },
        Get: { value: (name: string) => fieldMap.get(name)?.Value ?? null, configurable: true },
        Set: {
            value: (name: string, val: unknown) => {
                const f = fieldMap.get(name);
                if (f) f.Value = val;
            },
        },
        LatestResult: {
            get: () => {
                const hist = (entity as unknown as { ResultHistory: Array<{ Message?: string }> }).ResultHistory;
                return hist.length > 0 ? hist[hist.length - 1] : null;
            },
        },
    });

    const superSaveSpy = vi.fn(opts.onBaseSave ?? (async () => true));
    vi.spyOn(BaseEntity.prototype, 'Save').mockImplementation(superSaveSpy);

    return { entity, fieldMap, superSaveSpy };
}

describe('MJPageEntityServer security controls', () => {
    it('redacts PasswordHash on RunView PostRunView and single-record GraphQL reads for non-system users including Owners', async () => {
        const provider = {
            ProviderType: 'Database',
            EntityByName: (name: string) => (name === PAGES_ENTITY_NAME ? ({ ID: PAGES_ENTITY_ID, Name: PAGES_ENTITY_NAME } as EntityInfo) : undefined),
        } as unknown as IMetadataProvider;

        const rvParams: RunViewParams = { EntityName: PAGES_ENTITY_NAME, ResultType: 'simple' };
        const rawResults: RunViewResult = {
            Success: true,
            Results: [{ ID: PAGE_ID, Name: 'Secret Page', IsPasswordProtected: true, PasswordHash: SAMPLE_HASH, PasswordHint: 'Welcome card' }],
            RowCount: 1,
            TotalRowCount: 1,
            ExecutionTime: 1,
            ErrorMessage: '',
            UserViewRunID: '',
        };

        // Owner still cannot read PasswordHash
        const ownerResult = await PagePasswordPostRunViewHook(rvParams, rawResults, OWNER_USER, provider);
        expect((ownerResult.Results[0] as Record<string, unknown>)['PasswordHash']).toBeNull();
        expect((ownerResult.Results[0] as Record<string, unknown>)['IsPasswordProtected']).toBe(true);
        expect((ownerResult.Results[0] as Record<string, unknown>)['PasswordHint']).toBe('Welcome card');

        // Trusted server verification scope CAN read PasswordHash
        const trustedResult = await RunWithPagePasswordHashRead(() => PagePasswordPostRunViewHook(rvParams, rawResults, DEV_USER, provider));
        expect((trustedResult.Results[0] as Record<string, unknown>)['PasswordHash']).toBe(SAMPLE_HASH);

        // Single-record GraphQL read checker strips PasswordHash in place
        const singleRecord: Record<string, unknown> = { ID: PAGE_ID, PasswordHash: SAMPLE_HASH, IsPasswordProtected: true };
        await RedactSinglePageRecordPasswordHash(provider, OWNER_USER, PAGES_ENTITY_NAME, singleRecord);
        expect(singleRecord['PasswordHash']).toBeNull();
    });

    it('scrubs PasswordHash from MJ: Record Changes JSON payloads for MJ: Pages', async () => {
        const fullJson = JSON.stringify({ ID: PAGE_ID, Name: 'VIP Page', PasswordHash: SAMPLE_HASH, IsPasswordProtected: true });
        const changesJson = JSON.stringify([{ field: 'PasswordHash', oldValue: null, newValue: SAMPLE_HASH }]);
        expect(ScrubPagePasswordHashFromJsonString(fullJson)).not.toContain(SAMPLE_HASH);
        expect(ScrubPagePasswordHashFromJsonString(changesJson)).not.toContain(SAMPLE_HASH);

        const provider = {
            ProviderType: 'Database',
            EntityByName: (name: string) => (name === PAGES_ENTITY_NAME ? ({ ID: PAGES_ENTITY_ID, Name: PAGES_ENTITY_NAME } as EntityInfo) : undefined),
        } as unknown as IMetadataProvider;

        const rcResult = await PagePasswordRecordChangePostRunViewHook(
            { EntityName: 'MJ: Record Changes', ResultType: 'simple' },
            {
                Success: true,
                Results: [{ ID: 'RC-1', EntityID: PAGES_ENTITY_ID, FullRecordJSON: fullJson, ChangesJSON: changesJson }],
                RowCount: 1,
                TotalRowCount: 1,
                ExecutionTime: 1,
                ErrorMessage: '',
                UserViewRunID: '',
            },
            OWNER_USER,
            provider,
        );
        const row = rcResult.Results[0] as Record<string, string>;
        expect(row['FullRecordJSON']).not.toContain(SAMPLE_HASH);
        expect(row['ChangesJSON']).not.toContain(SAMPLE_HASH);
    });

    it('rejects direct client writes to PasswordHash, IsPasswordProtected, and PasswordUpdatedAt on create and update', async () => {
        // Create with PasswordHash
        const createWithHash = makeServerPageInstance({
            user: DEV_USER,
            isSaved: false,
            fields: { PasswordHash: SAMPLE_HASH },
        });
        expect(await createWithHash.entity.Save()).toBe(false);
        expect(createWithHash.superSaveSpy).not.toHaveBeenCalled();

        // Create with IsPasswordProtected=true
        const createProtected = makeServerPageInstance({
            user: OWNER_USER,
            isSaved: false,
            fields: { IsPasswordProtected: true },
        });
        expect(await createProtected.entity.Save()).toBe(false);
        expect(createProtected.superSaveSpy).not.toHaveBeenCalled();

        // Update attempting to set PasswordHash directly
        const updateHash = makeServerPageInstance({
            user: OWNER_USER,
            isSaved: true,
            fields: { IsPasswordProtected: true, PasswordHash: null },
            persistedRow: { ID: PAGE_ID, IsPasswordProtected: true, PasswordHash: SAMPLE_HASH, PasswordUpdatedAt: '2026-12-30T10:00:00.000Z' },
        });
        updateHash.entity.PasswordHash = SAMPLE_HASH;
        expect(await updateHash.entity.Save()).toBe(false);
        expect(updateHash.superSaveSpy).not.toHaveBeenCalled();

        // Update attempting to flip IsPasswordProtected off directly
        const flipProtected = makeServerPageInstance({
            user: OWNER_USER,
            isSaved: true,
            fields: { IsPasswordProtected: true, PasswordHash: null, PasswordUpdatedAt: '2026-12-30T10:00:00.000Z' },
            persistedRow: { ID: PAGE_ID, IsPasswordProtected: true, PasswordHash: SAMPLE_HASH, PasswordUpdatedAt: '2026-12-30T10:00:00.000Z' },
        });
        flipProtected.entity.IsPasswordProtected = false;
        expect(await flipProtected.entity.Save()).toBe(false);
        expect(flipProtected.superSaveSpy).not.toHaveBeenCalled();
    });

    it('preserves persisted PasswordHash during ordinary edits without retaining it in memory afterwards', async () => {
        let hashDuringSave: unknown = null;
        const normalEdit = makeServerPageInstance({
            user: DEV_USER,
            isSaved: true,
            fields: { IsPasswordProtected: true, PasswordHash: null, PasswordUpdatedAt: '2026-12-30T10:00:00.000Z' },
            persistedRow: { ID: PAGE_ID, IsPasswordProtected: true, PasswordHash: SAMPLE_HASH, PasswordUpdatedAt: '2026-12-30T10:00:00.000Z' },
            onBaseSave: async function (this: MJPageEntityServer) {
                hashDuringSave = this.PasswordHash;
                return true;
            },
        });
        normalEdit.entity.Name = 'Renamed Briefing';

        expect(await normalEdit.entity.Save()).toBe(true);
        expect(hashDuringSave).toBe(SAMPLE_HASH);
        // Immediately stripped back to null before returning to caller
        expect(normalEdit.entity.PasswordHash).toBeNull();
    });

    it('allows valid scrypt password writes inside RunWithPagePasswordMutation and rejects invalid invariants', async () => {
        const validMutation = makeServerPageInstance({
            user: DEV_USER,
            isSaved: true,
            fields: { IsPasswordProtected: false, PasswordHash: null, PasswordUpdatedAt: null },
        });
        validMutation.entity.IsPasswordProtected = true;
        validMutation.entity.PasswordHash = SAMPLE_HASH;
        validMutation.entity.PasswordUpdatedAt = new Date('2026-12-30T12:00:00.000Z');

        const saved = await RunWithPagePasswordMutation(PAGE_ID, () => validMutation.entity.Save());
        expect(saved).toBe(true);
        expect(validMutation.superSaveSpy).toHaveBeenCalledTimes(1);

        // Plaintext password inside mutation scope still fails invariant check
        const plaintextMutation = makeServerPageInstance({
            user: DEV_USER,
            isSaved: true,
            fields: { IsPasswordProtected: false, PasswordHash: null, PasswordUpdatedAt: null },
        });
        plaintextMutation.entity.IsPasswordProtected = true;
        plaintextMutation.entity.PasswordHash = 'not-a-scrypt-hash';
        plaintextMutation.entity.PasswordUpdatedAt = new Date('2026-12-30T12:00:00.000Z');

        const failed = await RunWithPagePasswordMutation(PAGE_ID, () => plaintextMutation.entity.Save());
        expect(failed).toBe(false);
        expect(plaintextMutation.superSaveSpy).not.toHaveBeenCalled();
    });

    it('refuses SQL filters, aggregates, OrderBy, and structured filters referencing PasswordHash outside trusted read scope (C1)', async () => {
        const pageEntity = new EntityInfo({
            ID: PAGES_ENTITY_ID,
            Name: PAGES_ENTITY_NAME,
            BaseView: 'vwPages',
            BaseTable: 'Page',
            SchemaName: '__mj',
        });
        const fields = [
            new EntityFieldInfo({ Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true }),
            new EntityFieldInfo({ Name: 'Name', Type: 'nvarchar' }),
            new EntityFieldInfo({ Name: 'PasswordHash', Type: 'nvarchar' }),
        ];
        Object.defineProperty(pageEntity, 'Fields', { value: fields, configurable: true });

        // Both SQL Server and PostgreSQL dialects refuse MAX(PasswordHash), SUBSTRING(PasswordHash,...), and ORDER BY PasswordHash
        for (const dialect of ['sqlserver', 'postgresql'] as const) {
            const ctx = { User: OWNER_USER, Dialect: dialect, Catalog: [pageEntity], TargetEntity: pageEntity };
            expect(FieldSecuritySQLGate.FindViolation('MAX(PasswordHash)', ctx)?.Kind).toBe('DeniedField');
            expect(FieldSecuritySQLGate.FindViolation("SUBSTRING(PasswordHash, 20, 1) = 'A'", ctx)?.Kind).toBe('DeniedField');
            expect(FieldSecuritySQLGate.FindSortViolation('PasswordHash ASC', ctx)?.Kind).toBe('DeniedField');
            expect(FieldSecuritySQLGate.FindViolation("Name = 'VIP'", ctx)).toBeNull();
        }

        // Structured filter referencing PasswordHash throws FieldSecurityError
        expect(() =>
            CompositeFilterSQLCompiler.AssertFieldsAllowed(
                { logic: 'and', filters: [{ field: 'PasswordHash', operator: 'isnotnull', value: null }] },
                pageEntity,
                OWNER_USER,
            ),
        ).toThrow(FieldSecurityError);

        // Inside RunWithPagePasswordHashRead, server verification queries are allowed
        await RunWithPagePasswordHashRead(async () => {
            const ctx = { User: OWNER_USER, Dialect: 'sqlserver' as const, Catalog: [pageEntity], TargetEntity: pageEntity };
            expect(FieldSecuritySQLGate.FindViolation('PasswordHash IS NOT NULL', ctx)).toBeNull();
        });
    });

    it('scrubs PasswordHash in-place on single-record MJ: Record Changes reads and direct InnerLoad even for Owner (C2)', async () => {
        const pageEntity = new EntityInfo({ ID: PAGES_ENTITY_ID, Name: PAGES_ENTITY_NAME, BaseView: 'vwPages', BaseTable: 'Page' });
        const provider = {
            ProviderType: 'Database',
            Entities: [pageEntity],
            EntityByID: (id: string) => (id === PAGES_ENTITY_ID ? pageEntity : undefined),
            EntityByName: (name: string) => (name === PAGES_ENTITY_NAME ? pageEntity : undefined),
        } as unknown as IMetadataProvider;

        const fullJson = JSON.stringify({ ID: PAGE_ID, Name: 'VIP', PasswordHash: SAMPLE_HASH, IsPasswordProtected: true });
        const changesJson = JSON.stringify({ PasswordHash: { oldValue: null, newValue: SAMPLE_HASH } });

        // RecordChangeFieldSecurityProjector strips PasswordHash even when entity has no FLS rows
        const projector = new RecordChangeFieldSecurityProjector(provider, OWNER_USER);
        const projected = projector.ProjectRow({ ID: 'RC-1', EntityID: PAGES_ENTITY_ID, FullRecordJSON: fullJson, ChangesJSON: changesJson, ChangesDescription: 'Updated PasswordHash' });
        expect(projected.FullRecordJSON).not.toContain(SAMPLE_HASH);
        expect(projected.ChangesJSON).not.toContain(SAMPLE_HASH);

        // CheckSingleRecordChangeReadAccess mutates the row IN PLACE even for exempt Owner
        const singleRow: Record<string, unknown> = {
            ID: 'RC-1',
            EntityID: PAGES_ENTITY_ID,
            RecordID: `ID|${PAGE_ID}`,
            FullRecordJSON: fullJson,
            ChangesJSON: changesJson,
            ChangesDescription: 'Updated PasswordHash',
        };
        const allowed = await CheckSingleRecordChangeReadAccess(provider, OWNER_USER, 'MJ: Record Changes', singleRow);
        expect(allowed).toBe(true);
        expect(String(singleRow['FullRecordJSON'] ?? '')).not.toContain(SAMPLE_HASH);
        expect(String(singleRow['ChangesJSON'] ?? '')).not.toContain(SAMPLE_HASH);

        // EnforceRecordChangeDirectLoadVisibility scrubs entity IN PLACE even for exempt Owner
        const rcFields = new Map<string, EntityField>([
            ['ID', makePageField('ID', 'RC-1')],
            ['EntityID', makePageField('EntityID', PAGES_ENTITY_ID)],
            ['RecordID', makePageField('RecordID', `ID|${PAGE_ID}`)],
            ['FullRecordJSON', makePageField('FullRecordJSON', fullJson)],
            ['ChangesJSON', makePageField('ChangesJSON', changesJson)],
            ['ChangesDescription', makePageField('ChangesDescription', 'Updated PasswordHash')],
        ]);
        const rcEntity = Object.create(BaseEntity.prototype) as BaseEntity;
        Object.defineProperties(rcEntity, {
            Fields: { value: Array.from(rcFields.values()) },
            GetFieldByName: { value: (n: string) => rcFields.get(n) ?? null },
            Get: { value: (n: string) => rcFields.get(n)?.Value ?? null },
            NewRecord: { value: vi.fn() },
        });
        const directAllowed = await EnforceRecordChangeDirectLoadVisibility(rcEntity, OWNER_USER, provider);
        expect(directAllowed).toBe(true);
        expect(String(rcFields.get('FullRecordJSON')?.Value ?? '')).not.toContain(SAMPLE_HASH);
        expect(String(rcFields.get('ChangesJSON')?.Value ?? '')).not.toContain(SAMPLE_HASH);
    });

    it('allows SystemUser to save unrelated edits on a password-protected page while preserving the stored hash (M1)', async () => {
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation((u) => u?.ID === OWNER_USER.ID);
        let hashDuringSave: unknown = null;
        try {
            const sysEdit = makeServerPageInstance({
                user: OWNER_USER,
                isSaved: true,
                fields: { IsPasswordProtected: true, PasswordHash: null, PasswordUpdatedAt: '2026-12-30T10:00:00.000Z' },
                persistedRow: { ID: PAGE_ID, IsPasswordProtected: true, PasswordHash: SAMPLE_HASH, PasswordUpdatedAt: '2026-12-30T10:00:00.000Z' },
                onBaseSave: async function (this: MJPageEntityServer) {
                    hashDuringSave = this.PasswordHash;
                    return true;
                },
            });
            sysEdit.entity.Name = 'System Renamed Page';
            expect(await sysEdit.entity.Save()).toBe(true);
            expect(hashDuringSave).toBe(SAMPLE_HASH);
            expect(sysEdit.entity.PasswordHash).toBeNull();
        } finally {
            vi.restoreAllMocks();
        }
    });

    it('blocks role-listed saved queries reading PasswordHash or SELECT * on MJ: Pages while keeping unrelated queries and CatalogHasDenialsForUser unaffected (C1-R2, H1-R2)', () => {
        const pageEntity = new EntityInfo({
            ID: PAGES_ENTITY_ID,
            Name: PAGES_ENTITY_NAME,
            BaseView: 'vwPages',
            BaseTable: 'Page',
            SchemaName: '__mj',
        });
        const fields = [
            new EntityFieldInfo({ Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true }),
            new EntityFieldInfo({ Name: 'Name', Type: 'nvarchar' }),
            new EntityFieldInfo({ Name: 'PasswordHash', Type: 'nvarchar' }),
        ];
        Object.defineProperty(pageEntity, 'Fields', { value: fields, configurable: true });

        // H1-R2: CatalogHasDenialsForUser remains false when no declarative FLS applies
        expect(FieldSecuritySQLGate.CatalogHasDenialsForUser([pageEntity], OWNER_USER)).toBe(false);
        expect(FieldSecuritySQLGate.UserCarriesDenials([pageEntity], OWNER_USER)).toBe(false);

        // H1-R2: Unrelated PostgreSQL / SQL Server queries (jsonb_array_elements, pg_attribute, alternate base views) pass with RefuseUnknownRelations=true
        for (const [dialect, sql] of [
            ['postgresql', "SELECT * FROM jsonb_array_elements('[]'::jsonb) AS x"],
            ['postgresql', 'SELECT attname FROM pg_catalog.pg_attribute'],
            ['sqlserver', 'SELECT ID FROM __mj.vwUsersActive CROSS APPLY STRING_SPLIT(Name, \',\')'],
        ] as const) {
            expect(
                FieldSecuritySQLGate.FindViolation(sql, {
                    User: OWNER_USER,
                    Dialect: dialect,
                    Catalog: [pageEntity],
                    RefuseUnknownRelations: true,
                }),
            ).toBeNull();
        }

        // C1-R2: Role-listed saved query cannot read PasswordHash or SELECT * from vwPages
        const query = Object.create(MJQueryEntityExtended.prototype) as MJQueryEntityExtended;
        Object.defineProperties(query, {
            QueryPermissions: { value: [{ RoleID: 'ROLE-DEV' }] },
            QueryEntities: { value: [] },
            UserHasRunPermissions: { value: () => true },
        });
        const selectHash = query.UserCanRunRenderedSQL(DEV_USER, 'SELECT ID, PasswordHash FROM __mj.vwPages', [pageEntity], 'sqlserver');
        expect(selectHash.canRun).toBe(false);
        expect(selectHash.fieldSecurityViolation?.Kind).toBe('DeniedField');

        const selectStar = query.UserCanRunRenderedSQL(DEV_USER, 'SELECT * FROM __mj.vwPages', [pageEntity], 'postgresql');
        expect(selectStar.canRun).toBe(false);
        expect(selectStar.fieldSecurityViolation?.Kind).toBe('WholeRow');

        const selectSafe = query.UserCanRunRenderedSQL(DEV_USER, 'SELECT ID, Name FROM __mj.vwPages', [pageEntity], 'sqlserver');
        expect(selectSafe.canRun).toBe(true);

        // H1-R3: Column/alias named `Page` on other entities (like MJ: Page Versions) is NOT falsely flagged as a table reference
        const pageVersionEntity = new EntityInfo({
            ID: '62917BEB-69A2-4CE1-97ED-10730CB5FD1C',
            Name: 'MJ: Page Versions',
            BaseView: 'vwPageVersions',
            BaseTable: 'PageVersion',
            SchemaName: '__mj',
        });
        for (const dialect of ['sqlserver', 'postgresql'] as const) {
            expect(
                FieldSecuritySQLGate.FindSortViolation('Page ASC', {
                    User: OWNER_USER,
                    Dialect: dialect,
                    Catalog: [pageEntity, pageVersionEntity],
                    TargetEntity: pageVersionEntity,
                }),
            ).toBeNull();
            expect(
                FieldSecuritySQLGate.FindViolation("Page LIKE '%x%'", {
                    User: OWNER_USER,
                    Dialect: dialect,
                    Catalog: [pageEntity, pageVersionEntity],
                    TargetEntity: pageVersionEntity,
                }),
            ).toBeNull();
            expect(
                query.UserCanRunRenderedSQL(DEV_USER, 'SELECT ID, Page FROM __mj.vwPageVersions', [pageEntity, pageVersionEntity], dialect).canRun,
            ).toBe(true);
            expect(
                query.UserCanRunRenderedSQL(DEV_USER, 'SELECT h.ID AS Page FROM __mj.vwPageVersions h', [pageEntity, pageVersionEntity], dialect).canRun,
            ).toBe(true);
            // Qualified `Page` column on other entities (`v.Page`, `vwPageVersions.Page`, `l.Page`) MUST NOT collide with `__mj.Page`
            expect(
                query.UserCanRunRenderedSQL(DEV_USER, 'SELECT v.Page FROM __mj.vwPageVersions v', [pageEntity, pageVersionEntity], dialect).canRun,
            ).toBe(true);
            expect(
                FieldSecuritySQLGate.FindViolation("vwPageVersions.Page = 'x'", {
                    User: OWNER_USER,
                    Dialect: dialect,
                    Catalog: [pageEntity, pageVersionEntity],
                    TargetEntity: pageVersionEntity,
                }),
            ).toBeNull();
            expect(
                query.UserCanRunRenderedSQL(DEV_USER, 'SELECT l.ID, l.Page FROM dbo.vwWebLogs l', [pageEntity, pageVersionEntity], dialect).canRun,
            ).toBe(true);
        }

        // H2-R3: Unclassifiable SQL (e.g. T-SQL `1eq` lexer evasion) fails closed as Unresolvable even without QueryEntities
        const evasion = query.UserCanRunRenderedSQL(DEV_USER, 'SELECT 1eq, PasswordHash FROM __mj.vwPages', [pageEntity], 'sqlserver');
        expect(evasion.canRun).toBe(false);
        expect(evasion.fieldSecurityViolation?.Kind).toBe('Unresolvable');

        // PostgreSQL `TABLE __mj."vwPages"` relation target is caught as WholeRow
        const pgTable = query.UserCanRunRenderedSQL(DEV_USER, 'TABLE __mj."vwPages"', [pageEntity], 'postgresql');
        expect(pgTable.canRun).toBe(false);

        // H1-R3 regression: WITHIN GROUP, JOIN ... ON comma join, DISTINCT ON, and keyword aliases MUST still catch vwPages
        const withinGroup = query.UserCanRunRenderedSQL(
            DEV_USER,
            "SELECT STRING_AGG(PasswordHash, ',') WITHIN GROUP (ORDER BY ID) FROM __mj.vwPages",
            [pageEntity, pageVersionEntity],
            'sqlserver',
        );
        expect(withinGroup.canRun).toBe(false);

        const commaAfterJoinOn = query.UserCanRunRenderedSQL(
            DEV_USER,
            'SELECT p.PasswordHash FROM __mj.vwPageVersions v JOIN __mj.vwPageVersions h ON v.ID=h.ID, __mj.vwPages p',
            [pageEntity, pageVersionEntity],
            'sqlserver',
        );
        expect(commaAfterJoinOn.canRun).toBe(false);

        const distinctOn = query.UserCanRunRenderedSQL(
            DEV_USER,
            'SELECT DISTINCT ON ("ID") * FROM __mj."vwPages"',
            [pageEntity, pageVersionEntity],
            'postgresql',
        );
        expect(distinctOn.canRun).toBe(false);

        const keywordAlias = query.UserCanRunRenderedSQL(
            DEV_USER,
            'SELECT "PasswordHash" AS order FROM __mj."vwPages"',
            [pageEntity, pageVersionEntity],
            'postgresql',
        );
        expect(keywordAlias.canRun).toBe(false);

        // H1-R3 (second-pass): IS [NOT] DISTINCT FROM in SELECT / ExtraFilter subquery and `1 AS as FROM` comma join MUST be refused
        const distinctFromSelect = query.UserCanRunRenderedSQL(
            DEV_USER,
            'SELECT CASE WHEN ID IS DISTINCT FROM NULL THEN 1 END AS x, PasswordHash AS h FROM __mj.vwPages',
            [pageEntity, pageVersionEntity],
            'sqlserver',
        );
        expect(distinctFromSelect.canRun).toBe(false);

        const distinctFromFilter = FieldSecuritySQLGate.FindViolation(
            "1 = (SELECT CASE WHEN p.ID IS DISTINCT FROM NULL AND p.PasswordHash LIKE 'scrypt%' THEN 1 END FROM __mj.vwPages p)",
            {
                User: DEV_USER,
                Dialect: 'sqlserver',
                Catalog: [pageEntity, pageVersionEntity],
                TargetEntity: pageVersionEntity,
            },
        );
        expect(distinctFromFilter?.Kind).toBe('DeniedField');

        const asAsCommaJoin = query.UserCanRunRenderedSQL(
            DEV_USER,
            'SELECT p."PasswordHash" AS h, 1 AS as FROM __mj."vwPageVersions" v, __mj."vwPages" p',
            [pageEntity, pageVersionEntity],
            'postgresql',
        );
        expect(asAsCommaJoin.canRun).toBe(false);
    });

    it('supports ordinary page saves when declarative FLS hides PasswordHash/IsPasswordProtected/PasswordUpdatedAt as NotLoaded with null values (M1-R2, M1-R3)', async () => {
        let hashDuringSave: unknown = null;
        const flsPage = makeServerPageInstance({
            user: DEV_USER,
            isSaved: true,
            fields: { IsPasswordProtected: null, PasswordHash: null, PasswordUpdatedAt: null },
            persistedRow: { ID: PAGE_ID, IsPasswordProtected: true, PasswordHash: SAMPLE_HASH, PasswordUpdatedAt: '2026-12-30T10:00:00.000Z' },
            onBaseSave: async function (this: MJPageEntityServer) {
                hashDuringSave = this.GetFieldByName('PasswordHash')?.Value;
                return true;
            },
        });
        // Real FLS clears denied fields to null AND marks them NotLoaded = true, while BaseEntity.Get throws FieldSecurityError
        for (const fName of ['PasswordHash', 'IsPasswordProtected', 'PasswordUpdatedAt']) {
            const f = flsPage.fieldMap.get(fName)!;
            Object.defineProperty(f, 'NotLoaded', { value: true, configurable: true });
        }
        const origGet = flsPage.entity.Get.bind(flsPage.entity);
        Object.defineProperty(flsPage.entity, 'Get', {
            value: (name: string) => {
                if (name === 'PasswordHash' || name === 'IsPasswordProtected' || name === 'PasswordUpdatedAt') {
                    throw new FieldSecurityError(`Field '${name}' is denied by FLS`);
                }
                return origGet(name);
            },
        });

        flsPage.entity.Name = 'Renamed Under FLS';
        expect(await flsPage.entity.Save()).toBe(true);
        expect(hashDuringSave).toBe(SAMPLE_HASH);
        expect(flsPage.fieldMap.get('PasswordHash')?.Value).toBeNull();
    });
});
