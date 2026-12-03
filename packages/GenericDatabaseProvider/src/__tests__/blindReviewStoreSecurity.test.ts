import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EntityInfo, UserInfo, WellKnownUserSource } from '@memberjunction/core';
import { PostgreSQLDialect, SQLServerDialect } from '@memberjunction/sql-dialect';
import { ClientClauseScreen } from '../clientClauseScreen';

const MSSQL = new SQLServerDialect();
const PG = new PostgreSQLDialect();

const OWNER_USER = {
    ID: '11111111-1111-4111-8111-111111111111',
    Name: 'Owner Alice',
    Type: 'Owner',
    UserRoles: [],
} as unknown as UserInfo;

const STEWARD_USER = {
    ID: '22222222-2222-4222-8222-222222222222',
    Name: 'Steward Bob',
    Type: 'User',
    UserRoles: [],
} as unknown as UserInfo;

const SYSTEM_USER = {
    ID: '33333333-3333-4333-8333-333333333333',
    Name: 'System',
    Type: 'Owner',
    UserRoles: [],
} as unknown as UserInfo;

const BLIND_ENTITY = {
    ID: 'eeeeeeee-0000-4000-8000-000000000001',
    Name: 'MJ: AI Agent Proposal Blind Reviews',
    SchemaName: '__mj',
    BaseTable: 'AIAgentProposalBlindReview',
    BaseView: 'vwAIAgentProposalBlindReviews',
    IncludeInAPI: false,
    Fields: [],
    CheckPermissions: () => true,
    GetUserPermisions: () => ({ CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true }),
    GetEffectiveRowFilterWhereClause: () => '',
    GetDeniedReadFields: () => new Set<string>(),
} as unknown as EntityInfo;

describe('Finding 771: System-only blind review store refusal in ClientClauseScreen', () => {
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
                ClientClauseScreen.AssertClauseUsesEntityBaseViews(
                    sqlServerViewSubquery,
                    'ExtraFilter',
                    entities,
                    MSSQL,
                    caller,
                ),
            ).toThrow(/server-only|Decision A50/i);

            expect(() =>
                ClientClauseScreen.AssertClauseUsesEntityBaseViews(
                    sqlServerTableSubquery,
                    'ExtraFilter',
                    entities,
                    MSSQL,
                    caller,
                ),
            ).toThrow(/entity base view|server-only|Decision A50/i);

            expect(() =>
                ClientClauseScreen.AssertClauseUsesEntityBaseViews(
                    pgViewSubquery,
                    'ExtraFilter',
                    entities,
                    PG,
                    caller,
                ),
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

        // System user IS allowed on the view
        expect(() =>
            ClientClauseScreen.AssertClauseUsesEntityBaseViews(
                sqlServerViewSubquery,
                'ExtraFilter',
                entities,
                MSSQL,
                SYSTEM_USER,
            ),
        ).not.toThrow();
    });

    it('refuses AssertUnscopedRead for Owner and steward even when entity grants CanRead=true, while allowing system user', () => {
        for (const caller of [OWNER_USER, STEWARD_USER]) {
            expect(() =>
                ClientClauseScreen.AssertUnscopedRead(BLIND_ENTITY, caller, 'ExtraFilter'),
            ).toThrow(/server-only|Decision A50/i);
        }
        expect(() =>
            ClientClauseScreen.AssertUnscopedRead(BLIND_ENTITY, SYSTEM_USER, 'ExtraFilter'),
        ).not.toThrow();
    });
});
