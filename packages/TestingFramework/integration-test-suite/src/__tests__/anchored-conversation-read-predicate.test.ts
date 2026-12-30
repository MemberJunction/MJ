/**
 * The read predicates the anchored-conversation PreRunView hook ANDs onto `ExtraFilter` pass each
 * database provider's own ExtraFilter preparation and screens, and come out in that platform's
 * identifier quoting.
 */
import { describe, expect, it } from 'vitest';
import type { EntityInfo, IMetadataProvider } from '@memberjunction/core';
import {
    BuildCandidatePredicate,
    BuildCheckedPredicate,
    BuildConversationReadScope,
    BuildDirectPredicate,
    BuildReadablePredicate,
    NO_ROWS_PREDICATE,
    type AnchoredScopeKind,
    type ConversationReadScope
} from '@memberjunction/core-entities-server';
import { PostgreSQLDataProvider } from '@memberjunction/postgresql-dataprovider';
import { SQLServerDataProvider } from '@memberjunction/sqlserver-dataprovider';

/** The protected ExtraFilter steps a provider runs on every RunView. */
type ExtraFilterSurface = {
    PrepareExtraFilterSQL(extraFilter: string, entityInfo: EntityInfo): string;
    AssertClauseFragmentIsSingleStatement(clause: string, label: string): void;
    ValidateUserProvidedSQLClause(clause: string): boolean;
};

const READABLE_IDS = ['20000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000002'];
const UNREADABLE_IDS = ['21000000-0000-4000-8000-000000000001', '21000000-0000-4000-8000-000000000002', '21000000-0000-4000-8000-000000000003'];
const OWNER_ID = '30000000-0000-4000-8000-000000000001';
const SHARED_ID = '40000000-0000-4000-8000-000000000001';
const FOLDER_ID = '50000000-0000-4000-8000-000000000001';
const ENTITY_ID = '60000000-0000-4000-8000-000000000001';
const OWNERS: Array<string | null> = [OWNER_ID, null];

const CONVERSATIONS = {
    Name: 'MJ: Conversations',
    SchemaName: '__mj',
    BaseView: 'vwConversations',
    Fields: ['ID', 'UserID', 'AnchorType', 'LinkedEntityID', 'LinkedRecordID', 'ProjectID', 'AdditionalData'].map((Name) => ({ Name, TSType: 'string' }))
} as unknown as EntityInfo;

const DETAILS = {
    Name: 'MJ: Conversation Details',
    SchemaName: '__mj',
    BaseView: 'vwConversationDetails',
    Fields: ['ID', 'ConversationID', 'Role'].map((Name) => ({ Name, TSType: 'string' }))
} as unknown as EntityInfo;

/** Entity metadata as the predicates read it, on one platform. */
function metadataFor(platformKey: string): IMetadataProvider {
    return {
        PlatformKey: platformKey,
        EntityByName: (name: string) => [CONVERSATIONS, DETAILS].find((e) => e.Name === name)
    } as unknown as IMetadataProvider;
}

const PROVIDERS: Array<[string, () => ExtraFilterSurface, RegExp, IMetadataProvider]> = [
    ['SQL Server', () => new SQLServerDataProvider() as unknown as ExtraFilterSurface, /\[__mj\]\.\[vwConversations\]/, metadataFor('sqlserver')],
    ['PostgreSQL', () => new PostgreSQLDataProvider() as unknown as ExtraFilterSurface, /"__mj"\."vwConversations"/, metadataFor('postgresql')]
];

/** The readable IDs as the readable predicate names them: one JSON array literal per platform (joined in on SQL Server). */
const READABLE_JSON = JSON.stringify(READABLE_IDS);
const READABLE_SOURCE: Record<string, string> = {
    'SQL Server': `LEFT HASH JOIN OPENJSON(N'${READABLE_JSON}') WITH ([ID] UNIQUEIDENTIFIER '$') _mj_n ON _mj_n.[ID] = _mj_c.[ID]`,
    PostgreSQL: `_mj_c."ID" IN (SELECT CAST(_mj_r."value" AS UUID) FROM jsonb_array_elements_text(CAST('${READABLE_JSON}' AS JSONB)) _mj_r)`
};

const CASES: Array<[AnchoredScopeKind, EntityInfo, string]> = [
    ['conversations', CONVERSATIONS, "UserID='U1'"],
    ['details', DETAILS, "[ConversationID]='20000000-0000-4000-8000-000000000001' AND [Role]='User'"]
];

describe('anchored conversation read predicates through the database providers', () => {
    for (const [platform, create, viewPattern, METADATA] of PROVIDERS) {
        for (const [kind, entity, callerFilter] of CASES) {
            for (const [label, predicate] of OWNERS.flatMap((owner) => {
                const who = owner ? 'owner' : 'every owner';
                const scope: ConversationReadScope = BuildConversationReadScope(METADATA, kind, {
                    OwnerUserID: owner,
                    SharedConversationIds: [SHARED_ID],
                    SharedFolderIds: [FOLDER_ID],
                    ReadableEntityIds: [ENTITY_ID],
                    UnreadableEntityIds: [OWNER_ID, SHARED_ID]
                });
                const readable = BuildReadablePredicate(METADATA, scope, { Readable: READABLE_IDS, Unreadable: UNREADABLE_IDS, Complete: true });
                const incomplete = BuildReadablePredicate(METADATA, scope, { Readable: READABLE_IDS, Unreadable: UNREADABLE_IDS, Complete: false });
                return [
                    [`readable (${who})`, readable],
                    [`readable from an incomplete scan (${who})`, incomplete],
                    [`candidate (${who})`, BuildCandidatePredicate(METADATA, scope)],
                    [`checked (${who})`, BuildCheckedPredicate(METADATA, scope)],
                    [`direct (${who})`, BuildDirectPredicate(METADATA, scope)]
                ] as const;
            })) {
                it(`${platform}: the ${label} predicate on ${entity.Name} passes ExtraFilter preparation`, () => {
                    const provider = create();
                    const filter = `(${callerFilter}) AND (${predicate})`;
                    const prepared = provider.PrepareExtraFilterSQL(filter, entity);
                    expect(() => provider.AssertClauseFragmentIsSingleStatement(prepared, 'ExtraFilter')).not.toThrow();
                    expect(provider.ValidateUserProvidedSQLClause(prepared)).toBe(true);
                    if (platform === 'PostgreSQL') {
                        // No bracket identifiers left; the JSON array literal is data.
                        expect(prepared.replace(READABLE_JSON, '')).not.toMatch(/\[/);
                        expect(prepared).toMatch(/"AnchorType" IS (NOT )?NULL/);
                        if (kind === 'details') {
                            expect(prepared).toMatch(/_mj_c\."AnchorType"/);
                        }
                    }
                    if (label.startsWith('checked (owner)') || label.startsWith('candidate (owner)')) {
                        // The folder-inheritance text survives each platform's preparation unchanged.
                        expect(prepared).toContain(`LIKE '%"inheritFolderAccess":true%'`);
                    }
                    if (kind === 'details') {
                        expect(prepared).toMatch(viewPattern);
                    }
                    if (label.includes('(owner)')) {
                        expect(prepared).toContain(`'${OWNER_ID}'`);
                    }
                    if (label.startsWith('readable')) {
                        // The readable IDs survive preparation byte for byte; the unreadable ones are never named.
                        expect(prepared).toContain(READABLE_SOURCE[platform]);
                        for (const id of UNREADABLE_IDS) {
                            expect(prepared).not.toContain(id);
                        }
                    }
                    if (label.includes('(owner)') && !label.startsWith('direct') && !label.startsWith('readable')) {
                        expect(prepared).toMatch(/vwProjects/);
                    }
                });
            }
        }
    }

    for (const [platform, create] of PROVIDERS) {
        it(`${platform}: the predicate of a run whose check cannot finish passes ExtraFilter preparation`, () => {
            const provider = create();
            const prepared = provider.PrepareExtraFilterSQL(`(UserID='U1') AND (${NO_ROWS_PREDICATE})`, CONVERSATIONS);
            expect(() => provider.AssertClauseFragmentIsSingleStatement(prepared, 'ExtraFilter')).not.toThrow();
            expect(provider.ValidateUserProvidedSQLClause(prepared)).toBe(true);
            expect(prepared).toContain('1 = 0');
        });
    }
});
