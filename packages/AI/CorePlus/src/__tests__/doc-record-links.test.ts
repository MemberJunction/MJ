/**
 * Unit tests for doc-record-links.ts — record-mention tokens in document Markdown.
 */
import { describe, it, expect } from 'vitest';
import { ConversationUtility } from '../conversation-utility';
import { ExtractDocRecordLinks, StripDocRecordLinksToPlainText } from '../doc-record-links';

describe('doc-record-links', () => {
    it('strips record-mention tokens to their stored display labels for export while leaving plain text intact', () => {
        const token = ConversationUtility.CreateRecordLink('MJ: Artifacts', 'Pricing Policy', { ID: 'art-1' });
        const markdown = `# Overview\n\nSee ${token} and plain [[Not A Link]].`;
        expect(StripDocRecordLinksToPlainText(markdown)).toBe('# Overview\n\nSee Pricing Policy and plain [[Not A Link]].');
    });

    it('reads the entity, label and keys of each link, and skips links inside code', () => {
        const token = ConversationUtility.CreateRecordLink('MJ: Artifacts', 'Pricing Policy', { ID: 'art-1' });
        const markdown = `See ${token}.\n\n\`\`\`\n${token}\n\`\`\``;

        const links = ExtractDocRecordLinks(markdown);

        expect(links.map((link) => ({ EntityName: link.EntityName, Label: link.Label, Keys: link.Keys }))).toEqual([
            { EntityName: 'MJ: Artifacts', Label: 'Pricing Policy', Keys: { ID: 'art-1' } },
        ]);
    });
});
