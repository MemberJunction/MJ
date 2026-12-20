/**
 * `ClientClauseScreen.AssertUnscopedRead` for entities whose row-level reads a server RunView hook
 * decides (`RegisterEntityScopedPostRunViewHook`). A client clause that names such an entity's
 * base view is refused for every user other than the system user; reading the entity with RunView
 * is the supported path.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { ClearAllDataHooks, RegisterEntityScopedPostRunViewHook, SetSystemUserLookup, type EntityInfo, type PostRunViewHook, type UserInfo } from '@memberjunction/core';
import { PostgreSQLDialect, SQLServerDialect, type SQLParserDialect } from '@memberjunction/sql-dialect';
import { ClientClauseScreen } from '../clientClauseScreen';

const MSSQL = new SQLServerDialect();
const PG = new PostgreSQLDialect();

/** An entity the user may read with no row filter and no denied fields. */
function entity(name: string, baseView: string): EntityInfo {
    return {
        Name: name,
        SchemaName: '__mj',
        BaseView: baseView,
        GetUserPermisions: () => ({ CanRead: true }),
        GetUserRowLevelSecurityWhereClause: () => '',
    } as unknown as EntityInfo;
}

const CONVERSATIONS = entity('MJ: Conversations', 'vwConversations');
const DETAILS = entity('MJ: Conversation Details', 'vwConversationDetails');
const ACCOUNTS = entity('Accounts', 'vwAccounts');
const ENTITIES = [CONVERSATIONS, DETAILS, ACCOUNTS];

const USER = { ID: 'u-1' } as UserInfo;
const SYSTEM_USER = { ID: 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E' } as UserInfo;

const passThroughHook: PostRunViewHook = async (_params, results) => results;

const screen = (clause: string, label: string, user: UserInfo, dialect: SQLParserDialect = MSSQL) =>
    () => ClientClauseScreen.AssertClauseUsesEntityBaseViews(clause, label, ENTITIES, dialect, user, label === 'Aggregate' ? { LeaveUnparseableToProvider: true } : undefined);

const CLAUSES: ReadonlyArray<{ label: string; view: string; clause: string }> = [
    { label: 'ExtraFilter', view: 'vwConversations', clause: "ID IN (SELECT ID FROM __mj.vwConversations WHERE EnvironmentID = 'e1')" },
    { label: 'ExtraFilter', view: 'vwConversationDetails', clause: 'EXISTS (SELECT 1 FROM __mj.vwConversationDetails d WHERE d.ConversationID = ID)' },
    { label: 'OrderBy', view: 'vwConversations', clause: '(SELECT MAX(c.Name) FROM __mj.vwConversations c WHERE c.ID = ID) DESC' },
    { label: 'OrderBy', view: 'vwConversationDetails', clause: '(SELECT COUNT(*) FROM __mj.vwConversationDetails d WHERE d.ConversationID = ID)' },
    { label: 'Aggregate', view: 'vwConversations', clause: 'SUM((SELECT COUNT(*) FROM __mj.vwConversations))' },
    { label: 'Aggregate', view: 'vwConversationDetails', clause: 'MAX((SELECT COUNT(*) FROM __mj.vwConversationDetails))' },
];

describe('ClientClauseScreen — entities with server read hooks', () => {
    beforeEach(() => {
        ClearAllDataHooks();
        RegisterEntityScopedPostRunViewHook(passThroughHook, ['MJ: Conversations', 'MJ: Conversation Details']);
        SetSystemUserLookup(() => ({ ID: 'ecafccec-6a37-ef11-86d4-000d3a4e707e' }) as UserInfo);
    });

    afterEach(() => {
        ClearAllDataHooks();
        SetSystemUserLookup(null);
    });

    it('refuses AssertUnscopedRead for each entity for a named user, with the RunView hint', () => {
        expect(() => ClientClauseScreen.AssertUnscopedRead(CONVERSATIONS, USER, 'ExtraFilter')).toThrow(
            "Invalid ExtraFilter: entity 'MJ: Conversations' enforces row-level access in server RunView hooks — SQL that reads its base view directly cannot apply them; read that entity with RunView",
        );
        expect(() => ClientClauseScreen.AssertUnscopedRead(DETAILS, USER, 'OrderBy')).toThrow(/entity 'MJ: Conversation Details' enforces row-level access/);
    });

    for (const { label, view, clause } of CLAUSES) {
        it(`refuses a ${label} subquery over ${view} for a named user, on both platforms`, () => {
            expect(screen(clause, label, USER, MSSQL)).toThrow(/enforces row-level access in server RunView hooks/);
            expect(screen(clause, label, USER, PG)).toThrow(/enforces row-level access in server RunView hooks/);
        });

        it(`allows a ${label} subquery over ${view} for the system user`, () => {
            expect(screen(clause, label, SYSTEM_USER, MSSQL)).not.toThrow();
            expect(screen(clause, label, SYSTEM_USER, PG)).not.toThrow();
        });
    }

    it('refuses the system user too when no system user lookup is registered', () => {
        SetSystemUserLookup(null);
        expect(screen(CLAUSES[0].clause, 'ExtraFilter', SYSTEM_USER)).toThrow(/enforces row-level access in server RunView hooks/);
    });

    it('still allows a subquery over an entity without a read hook', () => {
        expect(screen("ID IN (SELECT ID FROM __mj.vwAccounts WHERE Name = 'a')", 'ExtraFilter', USER)).not.toThrow();
    });

    it('allows the same subqueries once no read hook guards the entities', () => {
        ClearAllDataHooks();
        for (const { label, clause } of CLAUSES) {
            expect(screen(clause, label, USER)).not.toThrow();
        }
    });
});
