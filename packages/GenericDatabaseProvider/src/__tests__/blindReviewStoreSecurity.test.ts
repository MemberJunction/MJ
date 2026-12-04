import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EntityInfo, UserInfo, WellKnownUserSource } from '@memberjunction/core';
import { PostgreSQLDialect, SQLServerDialect } from '@memberjunction/sql-dialect';
import { ClientClauseScreen } from '../clientClauseScreen';
import { GenericDatabaseProvider } from '../GenericDatabaseProvider';

const MSSQL = new SQLServerDialect();
const PG = new PostgreSQLDialect();

const OWNER_USER = {
    ID: '11111111-1111-4111-8111-111111111111',
    Name: 'Owner Alice',
    Email: 'owner@example.com',
    Type: 'Owner',
    UserRoles: [],
} as unknown as UserInfo;

const STEWARD_USER = {
    ID: '22222222-2222-4222-8222-222222222222',
    Name: 'Steward Bob',
    Email: 'steward@example.com',
    Type: 'User',
    UserRoles: [],
} as unknown as UserInfo;

const SYSTEM_USER = {
    ID: '33333333-3333-4333-8333-333333333333',
    Name: 'System',
    Email: 'system@example.com',
    Type: 'Owner',
    UserRoles: [],
} as unknown as UserInfo;

const BLIND_ENTITY_ID = 'eeeeeeee-0000-4000-8000-000000000001';
const BLIND_ENTITY = {
    ID: BLIND_ENTITY_ID,
    Name: 'MJ: AI Agent Proposal Blind Reviews',
    SchemaName: '__mj',
    BaseTable: 'AIAgentProposalBlindReview',
    BaseView: 'vwAIAgentProposalBlindReviews',
    IncludeInAPI: true,
    Fields: [],
    CheckPermissions: () => true,
    GetUserPermisions: () => ({ CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true }),
    GetEffectiveRowFilterWhereClause: () => '',
    GetDeniedReadFields: () => new Set<string>(),
} as unknown as EntityInfo;

const RC_ENTITY = {
    ID: 'eeeeeeee-0000-4000-8000-000000000002',
    Name: 'MJ: Record Changes',
    SchemaName: '__mj',
    BaseTable: 'RecordChange',
    BaseView: 'vwRecordChanges',
    IncludeInAPI: true,
    Fields: [],
    CheckPermissions: () => true,
    GetUserPermisions: () => ({ CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true }),
    GetEffectiveRowFilterWhereClause: () => '',
    GetDeniedReadFields: () => new Set<string>(),
} as unknown as EntityInfo;

describe('Findings 771, 801, 809 & 811: System-only blind review store refusal across ClientClauseScreen & GenericDatabaseProvider', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation(
            (u) => Boolean(u && u.ID === SYSTEM_USER.ID),
        );
    });

    it('refuses AssertClauseUsesEntityBaseViews and ScreenViewClauses for Owner, steward, and undefined across SQL Server and PostgreSQL', () => {
        const entities: readonly EntityInfo[] = [BLIND_ENTITY];
        const sqlServerViewSubquery =
            "EXISTS (SELECT 1 FROM [__mj].[vwAIAgentProposalBlindReviews] WHERE [ProposalID] = '00000000-0000-0000-0000-000000000001')";
        const sqlServerTableSubquery =
            "EXISTS (SELECT 1 FROM [__mj].[AIAgentProposalBlindReview] WHERE [ProposalID] = '00000000-0000-0000-0000-000000000001')";
        const pgViewSubquery =
            'EXISTS (SELECT 1 FROM "__mj"."vwAIAgentProposalBlindReviews" WHERE "ProposalID" = \'00000000-0000-0000-0000-000000000001\')';

        for (const caller of [OWNER_USER, STEWARD_USER, undefined]) {
            expect(() =>
                ClientClauseScreen.AssertClauseUsesEntityBaseViews(sqlServerViewSubquery, 'ExtraFilter', entities, MSSQL, caller),
            ).toThrow(/server-only|Decision A50/i);
            expect(() =>
                ClientClauseScreen.AssertClauseUsesEntityBaseViews(sqlServerTableSubquery, 'ExtraFilter', entities, MSSQL, caller),
            ).toThrow(/entity base view|server-only|Decision A50/i);
            expect(() =>
                ClientClauseScreen.AssertClauseUsesEntityBaseViews(pgViewSubquery, 'ExtraFilter', entities, PG, caller),
            ).toThrow(/server-only|Decision A50/i);
            expect(() =>
                ClientClauseScreen.ScreenViewClauses(
                    { OrderBy: `(SELECT TOP 1 [AIReviewerDecision] FROM [__mj].[vwAIAgentProposalBlindReviews])` },
                    entities,
                    MSSQL,
                    caller,
                ),
            ).toThrow(/server-only|Decision A50/i);
        }

        expect(() =>
            ClientClauseScreen.AssertClauseUsesEntityBaseViews(sqlServerViewSubquery, 'ExtraFilter', entities, MSSQL, SYSTEM_USER),
        ).not.toThrow();
    });

    it('refuses AssertUnscopedRead for Owner and steward even when entity grants CanRead=true, while allowing system user', () => {
        for (const caller of [OWNER_USER, STEWARD_USER]) {
            expect(() => ClientClauseScreen.AssertUnscopedRead(BLIND_ENTITY, caller, 'ExtraFilter')).toThrow(/server-only|Decision A50/i);
        }
        expect(() => ClientClauseScreen.AssertUnscopedRead(BLIND_ENTITY, SYSTEM_USER, 'ExtraFilter')).not.toThrow();
    });

    it('Finding 809: ContainsDynamicSQL catches EXEC/EXECUTE/sp_executesql/DO while ignoring literals and normal SELECT', () => {
        expect(ClientClauseScreen.ContainsDynamicSQL("EXEC('SELECT * FROM vwAIAgentProposal' + 'BlindReviews')", MSSQL)).toBe(true);
        expect(ClientClauseScreen.ContainsDynamicSQL("EXECUTE sp_executesql N'SELECT 1'", MSSQL)).toBe(true);
        expect(ClientClauseScreen.ContainsDynamicSQL("DO $$ BEGIN PERFORM 1; END $$", PG)).toBe(true);
        expect(ClientClauseScreen.ContainsDynamicSQL("SELECT 'EXEC is just text' AS Note FROM [__mj].[vwGraphs]", MSSQL)).toBe(false);
    });

    it('Findings 801 & 811: Datasets refuse blind store even for Owner with CanRead=true, and Owner saved query on vwRecordChanges excludes blind EntityID', async () => {
        const provider = Object.create(GenericDatabaseProvider.prototype) as unknown as {
            Entities: EntityInfo[];
            PlatformKey: string;
            Dialect: SQLServerDialect;
            CurrentUser: UserInfo;
            EntityByName: (n: string) => EntityInfo | undefined;
            ValidateUserProvidedSQLClause: () => boolean;
            resolveDatasetItemScope: (
                datasetName: string,
                item: Record<string, unknown>,
                itemFilters: unknown,
                contextUser: UserInfo | undefined,
            ) => { Refusal: string | null };
            BuildRelatedRowsLoadSQL: (
                relInfo: Record<string, unknown>,
                relEntityInfo: EntityInfo,
                pkValue: unknown,
                pkNeedsQuotes: boolean,
                user: UserInfo | undefined,
            ) => string | null;
            filterRecordChangeQueryRowsIfNeeded: (
                query: Record<string, unknown>,
                renderedSQL: string,
                rows: Record<string, unknown>[],
                requestedLabel: string,
                contextUser?: UserInfo,
            ) => Promise<Record<string, unknown>[]>;
            logQueryRunRefusal: () => void;
            queryRunRefusalMessage: (label: string) => string;
        };
        Object.defineProperties(provider, {
            Entities: { value: [BLIND_ENTITY, RC_ENTITY], configurable: true },
            PlatformKey: { value: 'sqlserver', configurable: true },
            Dialect: { value: MSSQL, configurable: true },
            CurrentUser: { value: OWNER_USER, configurable: true },
            EntityByName: { value: (n: string) => [BLIND_ENTITY, RC_ENTITY].find((e) => e.Name === n), configurable: true },
            ValidateUserProvidedSQLClause: { value: () => true, configurable: true },
            logQueryRunRefusal: { value: () => {}, configurable: true },
            queryRunRefusalMessage: { value: (label: string) => `Query '${label}' refused`, configurable: true },
        });

        // Finding 801: Dataset item targeting blind review store refused for Owner, steward, and undefined!
        for (const caller of [OWNER_USER, STEWARD_USER, undefined]) {
            const scope = provider.resolveDatasetItemScope(
                'CustomDataset',
                { Code: 'BlindItem', Entity: BLIND_ENTITY.Name },
                undefined,
                caller,
            );
            expect(scope.Refusal).toMatch(/Decision A50|server-only/i);

            // Related rows load also returns null for non-system callers
            const relSql = provider.BuildRelatedRowsLoadSQL(
                { Type: 'One to Many', RelatedEntityJoinField: 'ProposalID', RelatedEntityBaseView: 'vwAIAgentProposalBlindReviews' },
                BLIND_ENTITY,
                'p-1',
                true,
                caller,
            );
            expect(relSql).toBeNull();
        }

        // System user IS allowed on Dataset
        const sysScope = provider.resolveDatasetItemScope(
            'CustomDataset',
            { Code: 'BlindItem', Entity: BLIND_ENTITY.Name },
            undefined,
            SYSTEM_USER,
        );
        expect(sysScope.Refusal).toBeNull();

        // Findings 811 & 877: Owner saved query on vwRecordChanges strips projected blind-review EntityID rows,
        // while unprojected aggregates (e.g. user-activity-summary.sql, detect-deletions.sql, SELECT COUNT(*))
        // are allowed cleanly without string-matching refusal (the blind store has TrackRecordChanges=false).
        const ownerRows = await provider.filterRecordChangeQueryRowsIfNeeded(
            { ID: 'q-rc', Name: 'RC Query', QueryEntities: [] },
            'SELECT ID, EntityID FROM __mj.vwRecordChanges',
            [
                { ID: 'rc-1', EntityID: BLIND_ENTITY_ID },
                { ID: 'rc-2', EntityID: RC_ENTITY.ID },
            ],
            'q-rc',
            OWNER_USER,
        );
        expect(ownerRows).toEqual([{ ID: 'rc-2', EntityID: RC_ENTITY.ID }]);

        const ownerAggRows = await provider.filterRecordChangeQueryRowsIfNeeded(
            { ID: 'q-rc-cnt', Name: 'RC Count', QueryEntities: [] },
            'SELECT COUNT(*) AS Total FROM __mj.vwRecordChanges',
            [{ Total: 5 }],
            'q-rc-cnt',
            OWNER_USER,
        );
        expect(ownerAggRows).toEqual([{ Total: 5 }]);
    });
});
