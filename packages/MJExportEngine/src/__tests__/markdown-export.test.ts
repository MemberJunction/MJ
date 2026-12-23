/**
 * Unit tests for markdown-export.ts — the Markdown text of a document file.
 */
import { describe, it, expect } from 'vitest';
import { ConversationUtility } from '@memberjunction/ai-core-plus';
import { DocumentLiveBlockEngine, type DocumentBlockSpec } from '@memberjunction/core-entities';
import { CleanMarkdownForExport } from '../markdown-export';

describe('CleanMarkdownForExport', () => {
    it('leaves out block ID and lock lines, keeps comment lines in code, and turns record links into labels', () => {
        const link = ConversationUtility.CreateRecordLink('MJ: Artifacts', 'Pricing Policy', { ID: 'art-9' });
        const markdown = [
            '# Plan', '', '<!-- mj-block-id: blk-1 -->', `See ${link}.`, '<!-- mj-lock: user-1 -->', '',
            '```html', '<!-- keep -->', '```',
        ].join('\n');

        expect(CleanMarkdownForExport(markdown)).toBe(['# Plan', '', 'See Pricing Policy.', '', '```html', '<!-- keep -->', '```'].join('\n'));
    });

    it('projects frozen entity snapshots inside :::mj-block directives for the viewer and omits restricted fields', () => {
        const block: DocumentBlockSpec = {
            BlockID: 'blk-fls-md',
            Kind: 'EntityView',
            Mode: 'Frozen',
            Title: 'Members',
            EntityName: 'Members',
            FrozenSnapshot: {
                FrozenAt: '2026-11-30T10:00:00.000Z',
                FrozenByUserID: 'user-admin',
                FrozenByUserName: 'Admin',
                EntityName: 'Members',
                Columns: [
                    { Name: 'Name', DisplayName: 'Member Name' },
                    { Name: 'SecretCode', DisplayName: 'Secret Code' },
                ],
                Rows: [{ Name: 'Ana', SecretCode: 'TOP-SECRET-42' }],
                TotalRowCount: 1,
                SecurityWarningAcknowledged: true,
            },
        };
        const viewer = { ID: 'user-ui', Name: 'Viewer', UserRoles: [{ Role: 'UI', RoleID: 'role-ui' }] } as never;
        const membersEntity = {
            Name: 'Members',
            FieldLevelSecurityApplies: true,
            EffectiveReadFieldSecurityApplies: true,
            GetDeniedReadFields: () => new Set(['SecretCode']),
            GetEffectiveDeniedReadFields: () => new Set(['SecretCode']),
            Fields: [
                { Name: 'Name', DisplayName: 'Member Name', GetUserPermissions: () => ({ CanRead: true }) },
                { Name: 'SecretCode', DisplayName: 'Secret Code', GetUserPermissions: () => ({ CanRead: false }) },
            ],
            GetUserPermisions: () => ({ CanRead: true }),
            GetUserPermissions: () => ({ CanRead: true }),
        };
        const provider = {
            Entities: [membersEntity],
            EntityByName: (name: string) => (name === 'Members' ? membersEntity : undefined),
        } as never;

        const markdown = ['# Report', '', DocumentLiveBlockEngine.Instance.SerializeBlockToMarkdownDirective(block)].join('\n');
        const cleaned = CleanMarkdownForExport(markdown, { ContextUser: viewer, Provider: provider });

        expect(cleaned).toContain('Ana');
        expect(cleaned).not.toContain('TOP-SECRET-42');
        expect(cleaned).not.toContain('SecretCode');
    });

    it('scrubs frozen snapshot columns and rows when projection is refused', () => {
        const block: DocumentBlockSpec = {
            BlockID: 'blk-fls-md-restricted',
            Kind: 'EntityView',
            Mode: 'Frozen',
            Title: 'Secret Members',
            EntityName: 'UnknownEntity',
            FrozenSnapshot: {
                FrozenAt: '2026-11-30T10:00:00.000Z',
                FrozenByUserID: 'user-admin',
                FrozenByUserName: 'Admin',
                EntityName: 'UnknownEntity',
                Columns: [
                    { Name: 'Name', DisplayName: 'Member Name' },
                    { Name: 'SecretCode', DisplayName: 'Secret Code' },
                ],
                Rows: [{ Name: 'Ana', SecretCode: 'TOP-SECRET-42' }],
                TotalRowCount: 1,
                SecurityWarningAcknowledged: true,
            },
        };
        const viewer = { ID: 'user-ui', Name: 'Viewer', UserRoles: [{ Role: 'UI', RoleID: 'role-ui' }] } as never;
        const emptyProvider = { Entities: [], EntityByName: () => undefined } as never;

        const markdown = ['# Report', '', DocumentLiveBlockEngine.Instance.SerializeBlockToMarkdownDirective(block)].join('\n');
        const cleaned = CleanMarkdownForExport(markdown, { ContextUser: viewer, Provider: emptyProvider });

        expect(cleaned).not.toContain('Ana');
        expect(cleaned).not.toContain('TOP-SECRET-42');
        expect(cleaned).not.toContain('SecretCode');
        const parsed = DocumentLiveBlockEngine.Instance.ParseMarkdownDirectives(cleaned);
        const blockSeg = parsed.find((s) => s.Type === 'mj-block');
        expect(blockSeg?.BlockSpec?.FrozenSnapshot?.Columns).toEqual([]);
        expect(blockSeg?.BlockSpec?.FrozenSnapshot?.Rows).toEqual([]);
        expect(blockSeg?.BlockSpec?.FrozenSnapshot?.TotalRowCount).toBe(0);
    });
});
