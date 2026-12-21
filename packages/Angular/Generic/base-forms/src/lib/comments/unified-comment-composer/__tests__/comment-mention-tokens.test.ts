import { describe, expect, it } from 'vitest';
import {
    CommentMentionItem,
    ExtractCommentMentionsByType,
    FormatCommentMentionsPlainText,
    FormatCommentMentionWireToken,
    ParseCommentMentionTokens,
    SerializeCommentMentionsToWire
} from '../comment-mention-tokens';

describe('comment-mention-tokens', () => {
    const alice: CommentMentionItem = {
        Type: 'user',
        ID: 'U0000000-0000-0000-0000-000000000001',
        Name: 'Alice Smith'
    };

    const trickyUser: CommentMentionItem = {
        Type: 'user',
        ID: 'U0000000-0000-0000-0000-000000000002',
        Name: 'Bob {Ops} "Lead"'
    };

    const sageAgent: CommentMentionItem = {
        Type: 'agent',
        ID: 'A0000000-0000-0000-0000-000000000001',
        Name: 'Sage'
    };

    it('parses user and agent wire tokens including braces and escaped quotes in names', () => {
        const aliceToken = FormatCommentMentionWireToken(alice);
        const trickyToken = FormatCommentMentionWireToken(trickyUser);
        const sageToken = FormatCommentMentionWireToken(sageAgent);

        const wire = `Hey ${aliceToken}, please ask ${sageToken} and ${trickyToken} to review.`;
        const segments = ParseCommentMentionTokens(wire);

        expect(segments).toEqual([
            { Kind: 'text', Text: 'Hey ' },
            { Kind: 'mention', Mention: { Type: 'user', ID: alice.ID, Name: alice.Name } },
            { Kind: 'text', Text: ', please ask ' },
            { Kind: 'mention', Mention: { Type: 'agent', ID: sageAgent.ID, Name: sageAgent.Name } },
            { Kind: 'text', Text: ' and ' },
            { Kind: 'mention', Mention: { Type: 'user', ID: trickyUser.ID, Name: trickyUser.Name } },
            { Kind: 'text', Text: ' to review.' }
        ]);
    });

    it('treats malformed @{ tokens safely as plain text without throwing', () => {
        const input = 'Broken @{not json} and @{unclosed {"type":"agent"';
        const segments = ParseCommentMentionTokens(input);
        expect(segments).toEqual([{ Kind: 'text', Text: input }]);
    });

    it('ignores wire tokens whose type is neither user nor agent', () => {
        const input = 'Test @{"type":"system","id":"1","name":"Bot"} end';
        expect(ParseCommentMentionTokens(input)).toEqual([{ Kind: 'text', Text: input }]);
    });

    it('round-trips draft mentions to wire format without double-encoding existing wire tokens', () => {
        const existingAgentWire = FormatCommentMentionWireToken(sageAgent);
        const draft = `${existingAgentWire} check with @Alice Smith and @Bob {Ops} "Lead"!`;
        const serialized = SerializeCommentMentionsToWire(draft, [alice, trickyUser, sageAgent]);

        expect(serialized).toBe(
            `${existingAgentWire} check with ${FormatCommentMentionWireToken(alice)} and ${FormatCommentMentionWireToken(trickyUser)}!`
        );
        expect(FormatCommentMentionsPlainText(serialized)).toBe(
            '@Sage check with @Alice Smith and @Bob {Ops} "Lead"!'
        );
    });

    it('prefers longest matching mention name when one name prefixes another', () => {
        const shortAlice: CommentMentionItem = {
            Type: 'user',
            ID: 'U0000000-0000-0000-0000-000000000009',
            Name: 'Alice'
        };
        const serialized = SerializeCommentMentionsToWire('Ping @Alice Smith and @Alice', [shortAlice, alice]);
        const { UserMentions, AgentMentions } = ExtractCommentMentionsByType(serialized);

        expect(AgentMentions).toEqual([]);
        expect(UserMentions.map((u) => u.ID)).toEqual([alice.ID, shortAlice.ID]);
    });

    it('separates and deduplicates @User and @Agent mentions', () => {
        const wire = [
            FormatCommentMentionWireToken(alice),
            FormatCommentMentionWireToken(sageAgent),
            FormatCommentMentionWireToken({ ...alice, ID: alice.ID.toLowerCase() }),
            FormatCommentMentionWireToken(sageAgent)
        ].join(' ');

        const result = ExtractCommentMentionsByType(wire);
        expect(result.UserMentions).toHaveLength(1);
        expect(result.UserMentions[0].Name).toBe('Alice Smith');
        expect(result.AgentMentions).toHaveLength(1);
        expect(result.AgentMentions[0].Name).toBe('Sage');
    });
});
