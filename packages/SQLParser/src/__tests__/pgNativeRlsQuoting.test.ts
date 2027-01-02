import { describe, expect, it } from 'vitest';
import {
    RewriteFilterForNativeEnforcement,
    type RLSFilterCatalog,
    type RLSFilterEntitySchema,
} from '../rlsFilterClassifier.js';

const CONVERSATION_ENTITY: RLSFilterEntitySchema = {
    EntityName: 'MJ: Conversations',
    SchemaName: '__mj',
    BaseTable: 'Conversation',
    BaseView: 'vwConversations',
    BaseTableColumns: ['ID', 'UserID', 'ExternalID', '__mj_DeletedAt'],
    ViewOnlyColumns: ['User'],
    ColumnTypes: {
        id: 'uuid',
        userid: 'uuid',
        externalid: 'text',
        __mj_deletedat: 'datetime',
    },
};

const SESSION_ENTITY: RLSFilterEntitySchema = {
    EntityName: 'MJ: AI Agent Sessions',
    SchemaName: '__mj',
    BaseTable: 'AIAgentSession',
    BaseView: 'vwAIAgentSessions',
    BaseTableColumns: ['ID', 'UserID', 'ConversationID'],
    ViewOnlyColumns: [],
    ColumnTypes: { id: 'uuid', userid: 'uuid', conversationid: 'uuid' },
};

const SESSION_CHANNEL_ENTITY: RLSFilterEntitySchema = {
    EntityName: 'MJ: AI Agent Session Channels',
    SchemaName: '__mj',
    BaseTable: 'AIAgentSessionChannel',
    BaseView: 'vwAIAgentSessionChannels',
    BaseTableColumns: ['ID', 'AgentSessionID'],
    ViewOnlyColumns: [],
    ColumnTypes: { id: 'uuid', agentsessionid: 'uuid' },
};

const MAGIC_LINK_ENTITY: RLSFilterEntitySchema = {
    EntityName: 'MJ: Magic Link Invites',
    SchemaName: '__mj',
    BaseTable: 'MagicLinkInvite',
    BaseView: 'vwMagicLinkInvites',
    BaseTableColumns: ['ID', 'ApplicationID', 'RoleID', 'IdentityMode', 'ResourceID'],
    ViewOnlyColumns: [],
    ColumnTypes: {
        id: 'uuid',
        applicationid: 'uuid',
        roleid: 'uuid',
        identitymode: 'text',
        resourceid: 'text',
    },
};

const APPLICATION_ENTITY: RLSFilterEntitySchema = {
    EntityName: 'MJ: Applications',
    SchemaName: '__mj',
    BaseTable: 'Application',
    BaseView: 'vwApplications',
    BaseTableColumns: ['ID', 'Name'],
    ViewOnlyColumns: [],
    ColumnTypes: { id: 'uuid', name: 'text' },
};

const CATALOG: RLSFilterCatalog = {
    DefaultSchema: '__mj',
    Entities: [
        CONVERSATION_ENTITY,
        SESSION_ENTITY,
        SESSION_CHANNEL_ENTITY,
        MAGIC_LINK_ENTITY,
        APPLICATION_ENTITY,
    ],
};

describe('PostgreSQL Native RLS DDL column identifier quoting (White Hat #3)', () => {
    it('quotes unquoted ID and mixed-case columns on MJ: AI Agent Session Channels', () => {
        const sql =
            "AgentSessionID IN (SELECT ID FROM __mj.vwAIAgentSessions WHERE UserID = '{{UserID}}')";
        const pg = RewriteFilterForNativeEnforcement(sql, 'postgresql', SESSION_CHANNEL_ENTITY, CATALOG);

        expect(pg.SQL).toContain('"AgentSessionID" IN (SELECT "ID" FROM "__mj"."AIAgentSession" WHERE "UserID" =');
        expect(pg.SQL).not.toMatch(/SELECT\s+ID\s+FROM/);
    });

    it('quotes unquoted ID and mixed-case columns on MJ: AI Agent Sessions', () => {
        const sql =
            "ConversationID IN (SELECT ID FROM __mj.vwConversations WHERE ExternalID = '{{ScopeResourceID}}')";
        const pg = RewriteFilterForNativeEnforcement(sql, 'postgresql', SESSION_ENTITY, CATALOG);

        expect(pg.SQL).toContain('"ConversationID" IN (SELECT "ID" FROM "__mj"."Conversation" WHERE "ExternalID" =');
        expect(pg.SQL).not.toMatch(/SELECT\s+ID\s+FROM/);
    });

    it('quotes unquoted ID and mixed-case columns on MJ: Magic Link Invites', () => {
        const sql =
            "ApplicationID IN (SELECT ID FROM __mj.vwApplications WHERE Name = 'Caliber') AND IdentityMode = 'anonymous'";
        const pg = RewriteFilterForNativeEnforcement(sql, 'postgresql', MAGIC_LINK_ENTITY, CATALOG);

        expect(pg.SQL).toContain('"ApplicationID" IN (SELECT "ID" FROM "__mj"."Application" WHERE "Name" =');
        expect(pg.SQL).toContain('"IdentityMode" = \'anonymous\'');
    });

    it('preserves already-quoted identifiers and lowercase PostgreSQL column names without double-quoting', () => {
        const sql = '"AgentSessionID" IN (SELECT s."ID" FROM "__mj"."AIAgentSession" s WHERE s.id IS NOT NULL)';
        const pg = RewriteFilterForNativeEnforcement(sql, 'postgresql', SESSION_CHANNEL_ENTITY, CATALOG);

        expect(pg.SQL).toBe(sql);
    });

    it('does not clobber outer column replacements in PL/pgSQL helper mode', () => {
        const sql = "AgentSessionID IN (SELECT ID FROM __mj.vwAIAgentSessions WHERE UserID = '{{UserID}}')";
        const pg = RewriteFilterForNativeEnforcement(sql, 'postgresql', SESSION_CHANNEL_ENTITY, CATALOG, {
            OuterColumnReplacements: { agentsessionid: 'p_agentsessionid' },
        });

        expect(pg.SQL).toContain('p_agentsessionid IN (SELECT "ID" FROM "__mj"."AIAgentSession" WHERE "UserID" =');
    });
});
