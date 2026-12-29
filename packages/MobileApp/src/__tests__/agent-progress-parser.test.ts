import { describe, it, expect } from 'vitest';
import {
    ParseAgentProgress,
    ParseInlineMarkdownRuns,
    StripMarkdownForPreview,
} from '@/chat/progress/progress-parser';
import { ColorForAgent, Colors, ColorsDark } from '@/theme/tokens';

describe('progress-parser', () => {
    describe('ParseAgentProgress', () => {
        it('parses multi-action parallel tool execution progress without any raw markdown', () => {
            const raw = [
                'Executing **2 actions** in parallel:',
                '',
                '1. **Manage My Email Inbox and Drafts**',
                '   • **Operation**: `ListMessages`',
                '   • **Query**: `is:unread`',
                '',
                '2. **List My Connected Chat Channels**',
                '   • **Provider**: `teams`',
            ].join('\n');

            const parsed = ParseAgentProgress(raw);
            expect(parsed.Headline).toBe('Executing 2 actions in parallel');
            expect(parsed.Headline).not.toContain('**');
            expect(parsed.Headline).not.toContain('`');
            expect(parsed.Actions).toHaveLength(2);

            expect(parsed.Actions[0]).toEqual({
                Index: 1,
                Name: 'Manage My Email Inbox and Drafts',
                Params: [
                    { Key: 'Operation', Value: 'ListMessages' },
                    { Key: 'Query', Value: 'is:unread' },
                ],
            });
            expect(parsed.Actions[1]).toEqual({
                Index: 2,
                Name: 'List My Connected Chat Channels',
                Params: [{ Key: 'Provider', Value: 'teams' }],
            });
        });

        it('parses inline bullet-delimited action parameters on a single line', () => {
            const raw =
                'Executing **1 action**:\n1. **Manage My Email Inbox and Drafts** • **Operation**: `ListMessages` • **Query**: `is:unread`';
            const parsed = ParseAgentProgress(raw);
            expect(parsed.Actions).toHaveLength(1);
            expect(parsed.Actions[0].Name).toBe('Manage My Email Inbox and Drafts');
            expect(parsed.Actions[0].Params).toEqual([
                { Key: 'Operation', Value: 'ListMessages' },
                { Key: 'Query', Value: 'is:unread' },
            ]);
        });

        it('cleans single-line progress updates with bold and code spans', () => {
            const parsed = ParseAgentProgress('Running **RunView** on `MJ: Conversations`…');
            expect(parsed.Actions).toEqual([]);
            expect(parsed.Headline).toBe('Running RunView on MJ: Conversations…');
            expect(parsed.HeadlineRuns).toEqual([
                { Kind: 'text', Text: 'Running ' },
                { Kind: 'bold', Text: 'RunView' },
                { Kind: 'text', Text: ' on ' },
                { Kind: 'code', Text: 'MJ: Conversations' },
                { Kind: 'text', Text: '…' },
            ]);
        });

        it('falls back cleanly for null or blank messages', () => {
            expect(ParseAgentProgress(null).Headline).toBe('Working…');
            expect(ParseAgentProgress('   ').Headline).toBe('Working…');
        });
    });

    describe('ParseInlineMarkdownRuns', () => {
        it('never leaves stray bold or backtick markers in output runs', () => {
            const runs = ParseInlineMarkdownRuns('Checking **unclosed bold and `inline` value');
            const joined = runs.map((r) => r.Text).join('');
            expect(joined).not.toContain('**');
            expect(joined).not.toContain('`');
        });
    });

    describe('StripMarkdownForPreview', () => {
        it('strips bold, headings, inline code, links, and newlines for conversation snippets', () => {
            expect(StripMarkdownForPreview("You've got **4 unread emails** sitting in your inbox")).toBe(
                "You've got 4 unread emails sitting in your inbox",
            );
            expect(StripMarkdownForPreview('### Cash Forecast & Liquidity Briefing:\nDetails here')).toBe(
                'Cash Forecast & Liquidity Briefing: Details here',
            );
            expect(StripMarkdownForPreview('See [Report](https://example.com) for `Q4` metrics')).toBe(
                'See Report for Q4 metrics',
            );
        });
    });

    describe('ColorForAgent', () => {
        it('gives named agents like Pepper a deterministic vibrant accent instead of dull grey', () => {
            const pepperLight = ColorForAgent('Pepper', Colors);
            const pepperDark = ColorForAgent('Pepper', ColorsDark);
            expect(pepperLight).not.toBe(Colors.agentFallback);
            expect(pepperDark).not.toBe(ColorsDark.agentFallback);
            expect(ColorForAgent('Pepper', Colors)).toBe(pepperLight);
            expect(ColorForAgent('Agent', Colors)).toBe(Colors.agentFallback);
            expect(ColorForAgent(null, Colors)).toBe(Colors.agentFallback);
        });
    });
});
