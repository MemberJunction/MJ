import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
    BuildRLSSessionStamp,
    EMPTY_RLS_SESSION_STAMP,
    EntityInfo,
    RLS_SESSION_KEYS,
    RowLevelSecurityFilterInfo,
    UserInfo,
} from '@memberjunction/core';
import {
    BuildRLSAllowedExpression,
    ComputeRLSEntityRuleHash,
    ExtractRLSRuleHashFromSQL,
    RLS_RULE_HASH_MARKER_PREFIX,
    SanitizeSQLBlockComment,
    type RLSDialectPrimitives,
    type RLSEntityEnforcementRules,
    type RLSOperationEnforcementRule,
} from '../rlsEnforcementDriver.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../../../..');

describe('Sensitive RLS filter generator, formatting, rule hashing, and SupportScope isolation (W3, W5, W7, #1005)', () => {
    it('W7: checked-in .sensitive-entity-rls-filters.json matches generate-sensitive-rls-filters.mjs (ignoring sync metadata)', async () => {
        const generatorPath = path.join(REPO_ROOT, 'metadata/row-level-security-filters/generate-sensitive-rls-filters.mjs');
        const targetPath = path.join(REPO_ROOT, 'metadata/row-level-security-filters/.sensitive-entity-rls-filters.json');
        const mod = (await import(pathToFileURL(generatorPath).href)) as {
            BuildSensitiveRLSFilterRecords: () => unknown[];
        };
        const expected = `${JSON.stringify(mod.BuildSensitiveRLSFilterRecords(), null, 2)}\n`;
        const parsedActual = (
            JSON.parse(fs.readFileSync(targetPath, 'utf8')) as Array<{
                fields: Record<string, unknown>;
                primaryKey: { ID: string };
            }>
        ).map(({ fields, primaryKey }) => ({
            fields,
            primaryKey: { ID: String(primaryKey.ID).toUpperCase() },
        }));
        const actual = `${JSON.stringify(parsedActual, null, 2)}\n`;
        expect(actual).toBe(expected);
    });

    it('W7 + W3: Support & Compliance filters use dedicated {{SupportScopeUserID}} / {{SupportScopeConversationID}} tokens only', () => {
        const targetPath = path.join(REPO_ROOT, 'metadata/row-level-security-filters/.sensitive-entity-rls-filters.json');
        const records = JSON.parse(fs.readFileSync(targetPath, 'utf8')) as Array<{
            fields: { Name: string; FilterText: string; PlatformVariants: string };
        }>;
        const supportFilters = records.filter(r => r.fields.Name.startsWith('Support Compliance:'));
        expect(supportFilters.length).toBe(4);
        for (const f of supportFilters) {
            expect(f.fields.FilterText).toContain('{{SupportScopeUserID}}');
            expect(f.fields.FilterText).toContain('{{SupportScopeConversationID}}');
            expect(f.fields.FilterText).not.toContain('{{ActingPersonID}}');
            expect(f.fields.FilterText).not.toContain('{{ScopeResourceID}}');
            expect(f.fields.PlatformVariants).toContain('{{SupportScopeUserID}}');
            expect(f.fields.PlatformVariants).toContain('{{SupportScopeConversationID}}');
            expect(f.fields.PlatformVariants).not.toContain('{{ActingPersonID}}');
            expect(f.fields.PlatformVariants).not.toContain('{{ScopeResourceID}}');
        }
    });

    it('W3: ordinary MagicLinkScope and APIKeyActingContext NEVER populate SupportScopeUserID or SupportScopeConversationID', () => {
        const user = new UserInfo(undefined, {
            ID: '11111111-1111-4111-8111-111111111111',
            Name: 'Support Tester',
            Email: 'support@example.com',
            UserRoles: [{ UserID: '11111111-1111-4111-8111-111111111111', RoleID: '9b3e6d14-2f7c-4a85-b1d9-4c7e2a915f02', Role: 'Support & Compliance' }],
        });
        user.MagicLinkScope = {
            ResourceType: 'SupportComplianceConversation',
            ResourceID: '22222222-2222-4222-8222-222222222222',
        };
        user.APIKeyActingContext = {
            ActingPersonID: '33333333-3333-4333-8333-333333333333',
        };

        const stamp = BuildRLSSessionStamp(user);
        expect(stamp.SupportScopeUserID).toBeNull();
        expect(stamp.SupportScopeConversationID).toBeNull();
        expect(EMPTY_RLS_SESSION_STAMP.SupportScopeUserID).toBeNull();
        expect(EMPTY_RLS_SESSION_STAMP.SupportScopeConversationID).toBeNull();
        expect(RLS_SESSION_KEYS.SupportScopeUserID).toBe('mj.support_scope_user_id');
        expect(RLS_SESSION_KEYS.SupportScopeConversationID).toBe('mj.support_scope_conversation_id');

        const filter = new RowLevelSecurityFilterInfo({
            ID: 'bd7674b5-b7f7-4ab6-b171-e1c824c66c48',
            Name: 'Support Compliance: Scoped Conversations',
            FilterText: "([UserID] = '{{SupportScopeUserID}}' OR [ID] = '{{SupportScopeConversationID}}')",
        });
        // Without SupportAccessScope, both whole-literal tokens render as SQL NULL (match nothing).
        const renderedUnscoped = filter.MarkupFilterText(user);
        expect(renderedUnscoped).toBe('([UserID] = NULL OR [ID] = NULL)');

        // With SupportAccessScope, only the explicit audited UUIDs substitute.
        user.SupportAccessScope = {
            UserID: '44444444-4444-4444-8444-444444444444',
        };
        const scopedStamp = BuildRLSSessionStamp(user);
        expect(scopedStamp.SupportScopeUserID).toBe('44444444-4444-4444-8444-444444444444');
        expect(scopedStamp.SupportScopeConversationID).toBeNull();
        expect(filter.MarkupFilterText(user)).toBe("([UserID] = '44444444-4444-4444-8444-444444444444' OR [ID] = NULL)");
    });

    it('#1005: SanitizeSQLBlockComment prevents comment breakout and BuildRLSAllowedExpression formats multi-line SQL with role & filter comments', () => {
        expect(SanitizeSQLBlockComment('Support */ DROP TABLE /* Admin')).toBe('Support * / DROP TABLE / * Admin');
        expect(SanitizeSQLBlockComment('Nested /*/*/ breakout\nline2')).not.toContain('/*');
        expect(SanitizeSQLBlockComment('Nested /*/*/ breakout\nline2')).not.toContain('*/');
        expect(SanitizeSQLBlockComment('Nested /*/*/ breakout\nline2')).not.toContain('\n');

        const primitives: RLSDialectPrimitives = {
            Platform: 'sqlserver',
            RenderBypassRoleCheck: (r) => `IS_MEMBER(N'${r}') = 1`,
            RenderUserPresentCheck: () => `SESSION_CONTEXT(N'mj.user_id') IS NOT NULL`,
            RenderAnyRoleMatch: (ids) => `ROLE_IN(${ids.join(',')})`,
            RenderSingleRoleMatch: (id) => `ROLE_EQ(${id})`,
            RenderNullSafeAllow: (e) => `(${e})`,
            QuoteIdent: (n) => `[${n}]`,
        };

        const opRule: RLSOperationEnforcementRule = {
            Operation: 'Read',
            DeniedRoleIDs: ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'],
            DeniedRoles: [{ RoleID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', RoleName: 'Blocked */ Role' }],
            ExemptRoleIDs: ['d372ee5d-e56d-472c-b2e7-3d26b81548c1'],
            ExemptRoles: [{ RoleID: 'd372ee5d-e56d-472c-b2e7-3d26b81548c1', RoleName: 'System' }],
            FilteredRoles: [
                {
                    RoleID: 'e0afccec-6a37-ef11-86d4-000d3a4e707e',
                    RoleName: 'UI',
                    FilterID: '3b30ec22-0e54-45f1-9f3a-a6b7100662a4',
                    FilterName: 'UI: Accessible Conversations',
                    RawFilterText: "[UserID] = '{{UserID}}'",
                    RewrittenFilterSQL: "[UserID] = SESSION_CONTEXT(N'mj.user_id')",
                    ViewWrapperFilterSQL: "[UserID] = SESSION_CONTEXT(N'mj.user_id')",
                    Classification: {
                        Platform: 'sqlserver',
                        Layer: 'Native',
                        Reasons: [],
                        ReferencedObjects: [],
                        ReferencedColumns: [],
                        Tokens: ['UserID'],
                        BaseTableColumnsUsed: ['UserID'],
                        RequiredParentJoins: [],
                        RewritableViews: [],
                        RequiredIndexes: [],
                        RequiresSelfReferenceHelper: false,
                    },
                },
            ],
            HasAnyFilter: true,
            HasAnyGrant: true,
            EffectiveLayer: 'Native',
            RequiresSelfReferenceHelper: false,
        };

        const rules = {
            Platform: 'sqlserver',
            EntityName: 'MJ: Conversations',
            SchemaName: '__mj',
            BaseTable: 'Conversation',
            BaseView: 'vwConversations',
            EntitySchema: {
                EntityName: 'MJ: Conversations',
                SchemaName: '__mj',
                BaseTable: 'Conversation',
                BaseView: 'vwConversations',
                BaseTableColumns: ['ID', 'UserID'],
                ViewOnlyColumns: [],
            },
            Catalog: { DefaultSchema: '__mj', Entities: [] },
            Operations: { Read: opRule, Create: opRule, Update: opRule, Delete: opRule },
            NativeOperations: ['Read', 'Create', 'Update', 'Delete'],
            ViewOperations: [],
            AppLayerOnlyOperations: [],
            DependentViews: [],
            HasAnyRLSFilter: true,
            EffectiveLayer: 'Native',
            BaseTableColumnsUsed: ['UserID'],
            RequiredParentJoins: [],
            RequiredIndexes: [],
            RequiresSelfReferenceHelper: false,
        } as RLSEntityEnforcementRules;

        const expr = BuildRLSAllowedExpression(primitives, {
            Entity: { FirstPrimaryKey: { Name: 'ID' } } as never,
            Rules: rules,
            OperationRule: opRule,
            BypassRoleName: 'mj_rls_bypass',
        });

        expect(expr).toContain('/* Bypass role: mj_rls_bypass */');
        expect(expr).toContain('/* Denied Role(s): Blocked * / Role */');
        expect(expr).toContain('/* Role: System (exempt — no filter) */');
        expect(expr).toContain('/* Role: UI | Filter: UI: Accessible Conversations */');
        expect(expr.split('\n').length).toBeGreaterThan(8);

        // W5: Rule hash is deterministic and round-trips through ExtractRLSRuleHashFromSQL
        const hash1 = ComputeRLSEntityRuleHash(rules, 'mj_rls_bypass');
        const hash2 = ComputeRLSEntityRuleHash(rules, 'mj_rls_bypass');
        expect(hash1).toBe(hash2);
        expect(hash1).toMatch(/^[a-f0-9]{64}$/);
        expect(ExtractRLSRuleHashFromSQL(`-- ${RLS_RULE_HASH_MARKER_PREFIX} ${hash1}\nSELECT 1`)).toBe(hash1);

        // Role grouping: multiple roles bound to the exact same FilterID emit the predicate SQL ONCE
        const multiRoleOp: RLSOperationEnforcementRule = {
            ...opRule,
            DeniedRoleIDs: [],
            DeniedRoles: [],
            ExemptRoleIDs: [],
            ExemptRoles: [],
            FilteredRoles: [
                opRule.FilteredRoles[0],
                {
                    ...opRule.FilteredRoles[0],
                    RoleID: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
                    RoleName: 'Developer',
                },
                {
                    ...opRule.FilteredRoles[0],
                    RoleID: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
                    RoleName: 'Integration',
                },
            ],
        };
        const mockEntity = new EntityInfo({ ID: '33333333-3333-4333-8333-333333333333', Name: 'MJ: Conversations', SchemaName: '__mj', BaseTable: 'Conversation', BaseView: 'vwConversations' });
        Object.defineProperty(mockEntity, 'Fields', { value: [{ ID: 'f1', Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' }], configurable: true });
        const groupedExpr = BuildRLSAllowedExpression(primitives, {
            Entity: mockEntity,
            Rules: { ...rules, Operations: { ...rules.Operations, Read: multiRoleOp } },
            OperationRule: multiRoleOp,
            BypassRoleName: 'mj_rls_bypass',
        });
        expect(groupedExpr).toContain('/* Roles: UI, Developer, Integration | Filter: UI: Accessible Conversations */');
        expect(groupedExpr).toContain('ROLE_IN(e0afccec-6a37-ef11-86d4-000d3a4e707e,bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb,cccccccc-cccc-4ccc-8ccc-cccccccccccc)');
        expect(groupedExpr.split("[UserID] = SESSION_CONTEXT(N'mj.user_id')").length - 1).toBe(1);
    });
});
