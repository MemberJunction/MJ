/**
 * Unit tests for markdown-export.ts — the Markdown text of a document file.
 */
import { describe, it, expect } from 'vitest';
import { ConversationUtility } from '@memberjunction/ai-core-plus';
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
});
