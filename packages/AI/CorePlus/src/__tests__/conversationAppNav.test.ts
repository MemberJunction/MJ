import { describe, it, expect } from 'vitest';
import {
    ConversationUtility,
    FindMarkdownCodeRanges,
    NormalizeAppNavPayload,
    ParseAppNavQueryString,
    ParseMessageCitations,
    QuoteUnquotedJsonObjectKeys,
    ReplaceWikiAppNavTokensWithPlainText,
    SanitizeAppNavParams,
    ScanWikiAppNavTokens,
    ScanWikiCitationTokens,
    type MentionContent,
} from '../index';
import { MAX_APP_NAV_PARAMS } from '@memberjunction/global';

describe('App Navigation Chips — parsing, sanitization & plain-text conversion', () => {
    it('parses relaxed JSON @{type:"app",...} with unquoted keys and strict JSON @{"type":"app",...}', () => {
        const relaxed =
            'Check your schedule: @{type:"app", app:"Inbox", nav:"Inbox", params:{"view":"calendar"}, label:"Open Calendar"}.';
        const strict =
            'Or open @{"_mode":"mention","type":"app","app":"Inbox","nav":"Inbox","params":{"view":"needsReply","limit":25},"label":"Needs Reply"}.';

        const relaxedTokens = ConversationUtility.ParseSpecialContent(relaxed);
        expect(relaxedTokens).toHaveLength(1);
        expect(relaxedTokens[0].mode).toBe('mention');
        expect(relaxedTokens[0].content).toEqual({
            _mode: 'mention',
            type: 'app',
            app: 'Inbox',
            nav: 'Inbox',
            params: { view: 'calendar' },
            label: 'Open Calendar',
            name: 'Open Calendar',
        });

        const strictTokens = ConversationUtility.ParseSpecialContent(strict);
        expect(strictTokens).toHaveLength(1);
        expect(strictTokens[0].content).toEqual({
            _mode: 'mention',
            type: 'app',
            app: 'Inbox',
            nav: 'Inbox',
            params: { view: 'needsReply', limit: '25' },
            label: 'Needs Reply',
            name: 'Needs Reply',
        });
    });

    it('parses bracket syntax [[app:...]] in 4-part, omitted-nav, 3-part, 2-part, and 1-part forms', () => {
        const text = [
            '[[app:Inbox|Inbox|view=calendar|Open Calendar]]',
            '[[app:Inbox||view=starred&channel=outlook|Starred Mail]]',
            '[[app:Inbox|view=snoozed;thread=thr-1|Snoozed Thread]]',
            '[[app:Data Explorer|Entities|Browse Entities]]',
            '[[app:Inbox|Open Inbox]]',
            '[[app:Inbox]]',
        ].join(' · ');

        const matches = ScanWikiAppNavTokens(text);
        expect(matches).toHaveLength(6);

        expect(matches[0].Payload).toEqual({
            AppNameOrID: 'Inbox',
            NavItemName: 'Inbox',
            QueryParams: { view: 'calendar' },
            Label: 'Open Calendar',
        });
        expect(matches[1].Payload).toEqual({
            AppNameOrID: 'Inbox',
            QueryParams: { view: 'starred', channel: 'outlook' },
            Label: 'Starred Mail',
        });
        expect(matches[2].Payload).toEqual({
            AppNameOrID: 'Inbox',
            QueryParams: { view: 'snoozed', thread: 'thr-1' },
            Label: 'Snoozed Thread',
        });
        expect(matches[3].Payload).toEqual({
            AppNameOrID: 'Data Explorer',
            NavItemName: 'Entities',
            Label: 'Browse Entities',
        });
        expect(matches[4].Payload).toEqual({
            AppNameOrID: 'Inbox',
            Label: 'Open Inbox',
        });
        expect(matches[5].Payload).toEqual({
            AppNameOrID: 'Inbox',
            Label: 'Inbox',
        });
    });

    it('never mis-parses [[app:...]] as an entity record citation', () => {
        const text =
            'See [[MJ: Inbox Threads|thr-42|Q4 Budget]] or jump to [[app:Inbox|Inbox|view=calendar|Open Calendar]].';

        const wikiRecords = ScanWikiCitationTokens(text);
        expect(wikiRecords).toHaveLength(1);
        expect(wikiRecords[0].EntityName).toBe('MJ: Inbox Threads');

        const parsedCitations = ParseMessageCitations(text);
        expect(parsedCitations.Citations).toHaveLength(1);
        expect(parsedCitations.Citations[0].EntityName).toBe('MJ: Inbox Threads');

        const wikiApps = ScanWikiAppNavTokens(text);
        expect(wikiApps).toHaveLength(1);
        expect(wikiApps[0].Payload.AppNameOrID).toBe('Inbox');
    });

    it('skips [[app:...]] inside inline code spans and fenced code blocks', () => {
        const text = [
            'Inline example: `[[app:Inbox||view=calendar|Code Span]]`',
            '```',
            '[[app:Inbox||view=calendar|Fenced Block]]',
            '```',
            'Real link: [[app:Inbox||view=calendar|Live Chip]]',
        ].join('\n');

        const matches = ScanWikiAppNavTokens(text);
        expect(matches).toHaveLength(1);
        expect(matches[0].Payload.Label).toBe('Live Chip');
    });

    it('rejects prototype-pollution keys, non-primitive values, unsafe schemes, control chars, and enforces param caps', () => {
        // Prototype pollution in JSON object
        const rawJson = JSON.parse(
            '{"__proto__":"evil","constructor":"bad","prototype":"nope","view":"calendar","nested":{"a":1},"arr":[1],"flag":true,"count":7,"ctrl":"ok\\u0000bad"}'
        ) as Record<string, unknown>;
        const sanitized = SanitizeAppNavParams(rawJson);
        expect(sanitized).toEqual({
            view: 'calendar',
            flag: 'true',
            count: '7',
        });
        expect(Object.prototype.hasOwnProperty.call(sanitized, '__proto__')).toBe(false);
        expect(Object.prototype.hasOwnProperty.call(sanitized, 'constructor')).toBe(false);
        expect(Object.prototype.hasOwnProperty.call(sanitized, 'prototype')).toBe(false);

        // Prototype pollution in bracket query string
        const fromQuery = ParseAppNavQueryString('__proto__=polluted&constructor=bad&prototype=no&view=calendar');
        expect(fromQuery).toEqual({ view: 'calendar' });

        // Param count cap
        const manyParams: Record<string, string> = {};
        for (let i = 0; i < MAX_APP_NAV_PARAMS + 15; i++) {
            manyParams[`k${i}`] = `v${i}`;
        }
        const capped = SanitizeAppNavParams(manyParams);
        expect(Object.keys(capped ?? {})).toHaveLength(MAX_APP_NAV_PARAMS);

        // Unsafe URI schemes rejected as app identifier
        expect(NormalizeAppNavPayload({ app: 'javascript:alert(1)' })).toBeNull();
        expect(NormalizeAppNavPayload({ app: 'data:text/html,<script>1</script>' })).toBeNull();
        expect(NormalizeAppNavPayload({ app: '   ' })).toBeNull();
    });

    it('preserves string contents verbatim when quoting unquoted JSON keys', () => {
        const quoted = QuoteUnquotedJsonObjectKeys(
            '{type:"app", app:"Inbox", label:"Open: Calendar, Today"}'
        );
        expect(JSON.parse(quoted)).toEqual({
            type: 'app',
            app: 'Inbox',
            label: 'Open: Calendar, Today',
        });
    });

    it('converts app chips cleanly in ToPlainText, ReplaceWikiAppNavTokensWithPlainText, and ToAgentContext', () => {
        const mixed =
            'Go to @{type:"app", app:"Inbox", nav:"Inbox", params:{"view":"calendar"}, label:"Open Calendar"} or [[app:Inbox||view=starred|Starred]].';

        expect(ConversationUtility.ToPlainText(mixed)).toBe('Go to Open Calendar or Starred.');
        expect(ReplaceWikiAppNavTokensWithPlainText('Jump to [[app:Inbox||view=sent|Sent Mail]].')).toBe(
            'Jump to Sent Mail.'
        );

        const agentCtx = ConversationUtility.ToAgentContext(
            'Use @{type:"app", app:"Inbox", nav:"Inbox", params:{"view":"calendar"}, label:"Open Calendar"}.'
        );
        expect(agentCtx).toContain('Open Calendar [app=Inbox; nav=Inbox; view=calendar]');

        // Verify MentionContent typing allows type: 'app'
        const mention: MentionContent = { type: 'app', app: 'Inbox', label: 'Inbox' };
        expect(mention.type).toBe('app');
    });

    it('keeps relaxed unquoted-key JSON parsing strictly scoped to app mentions (H5)', () => {
        expect(ConversationUtility.ContainsFormResponse('@{_mode:"form",action:"test",fields:[]}')).toBe(false);
        expect(ConversationUtility.ParseSpecialContent('@{_mode:"attachment",id:"a1",type:"Image",mimeType:"image/png"}')).toEqual([]);
        expect(ConversationUtility.ParseSpecialContent('@{type:"record",entityName:"MJ: Users",ID:"u-1"}')).toEqual([]);
        expect(ConversationUtility.ParseSpecialContent('@{type:"agent",id:"ag-1",name:"Sage"}')).toEqual([]);
        // Strict JSON still parses for all legacy modes
        expect(ConversationUtility.ContainsFormResponse('@{"_mode":"form","action":"test","fields":[]}')).toBe(true);
    });

    it('handles braces and escaped quotes inside JSON string labels without breaking subsequent tokens (M5)', () => {
        const text =
            'First @{type:"app",app:"Inbox",label:"A { B \\"quoted\\" } C"} then @{type:"app",app:"Chat",label:"Open Chat"}.';
        const tokens = ConversationUtility.ParseSpecialContent(text);
        expect(tokens).toHaveLength(2);
        expect((tokens[0].content as MentionContent).label).toBe('A { B "quoted" } C');
        expect((tokens[1].content as MentionContent).app).toBe('Chat');
        expect((tokens[1].content as MentionContent).label).toBe('Open Chat');

        // Unclosed brace does not swallow subsequent valid tokens
        const unclosed = 'Broken @{not closed then @{type:"app",app:"Inbox",label:"Still Works"}!';
        const recovered = ConversationUtility.ParseSpecialContent(unclosed);
        expect(recovered).toHaveLength(1);
        expect((recovered[0].content as MentionContent).label).toBe('Still Works');
    });

    it('converts both JSON and bracket app chips identically in ToPlainText and ToAgentContext while respecting code blocks (L1)', () => {
        const text = [
            'Inline `@{type:"app", app:"Inbox", label:"InlineJSON"}` and `[[app:Inbox|InlineWiki]]`.',
            '```',
            '@{type:"app", app:"Inbox", label:"FencedJSON"}',
            '[[app:Inbox|FencedWiki]]',
            '```',
            'Live @{type:"app", app:"Inbox", nav:"Inbox", params:{"view":"calendar"}, label:"Open Calendar"} and [[app:Inbox|Inbox|view=calendar|Open Calendar]].',
        ].join('\n');

        const plain = ConversationUtility.ToPlainText(text);
        expect(plain).toContain('`@{type:"app", app:"Inbox", label:"InlineJSON"}`');
        expect(plain).toContain('`[[app:Inbox|InlineWiki]]`');
        expect(plain).toContain('@{type:"app", app:"Inbox", label:"FencedJSON"}');
        expect(plain).toContain('[[app:Inbox|FencedWiki]]');
        expect(plain).toContain('Live Open Calendar and Open Calendar.');

        const agentCtx = ConversationUtility.ToAgentContext(text);
        expect(agentCtx).toContain('`@{type:"app", app:"Inbox", label:"InlineJSON"}`');
        expect(agentCtx).toContain('`[[app:Inbox|InlineWiki]]`');
        expect(agentCtx).toContain(
            'Live Open Calendar [app=Inbox; nav=Inbox; view=calendar] and Open Calendar [app=Inbox; nav=Inbox; view=calendar].'
        );
    });

    it('preserves submitted form JSON containing bracket app chips without secondary re-scanning (R2 M8)', () => {
        const formMsg = ConversationUtility.CreateFormResponse('saveNote', [
            { name: 'note', value: 'See [[app:Inbox||view=calendar|Open "Cal"]]' },
        ]);
        const agentCtx = ConversationUtility.ToAgentContext(formMsg);
        const prefix = 'User submitted form with: ';
        expect(agentCtx.startsWith(prefix)).toBe(true);
        const parsed = JSON.parse(agentCtx.slice(prefix.length)) as { fields: Array<{ value: string }> };
        expect(parsed.fields[0].value).toBe('See [[app:Inbox||view=calendar|Open "Cal"]]');
    });

    it('does not synthesize phantom record citations from [[Entity|ID]] embedded inside an app chip label (R2 M8)', () => {
        const msg = 'Check @{type:"app", app:"Inbox", label:"See [[MJ: Users|u1|Alice]]"} now.';
        const parsed = ParseMessageCitations(msg);
        expect(parsed.Citations).toHaveLength(0);
        expect(parsed.Occurrences).toHaveLength(0);
    });

    it('stays strictly linear (no quadratic blowup) on large inputs with thousands of unclosed @{ prefixes (R2 M9)', () => {
        const malformed = '@{'.repeat(8000) + ' @{type:"app", app:"Inbox", label:"Tail"}';
        const start = performance.now();
        const tokens = ConversationUtility.ParseSpecialContent(malformed);
        const elapsedMs = performance.now() - start;

        expect(tokens).toHaveLength(1);
        expect((tokens[0].content as MentionContent).label).toBe('Tail');
        expect(elapsedMs).toBeLessThan(1000);
    });

    it('protects blockquote-prefixed fenced code blocks and rejects non-string _mode values (R2 L1/L2)', () => {
        const quotedFence = [
            '> ```',
            '> @{type:"app", app:"Inbox", label:"QuotedJSON"}',
            '> [[app:Inbox|QuotedWiki]]',
            '> ```',
            'Outside [[app:Inbox|RealChip]].',
        ].join('\n');

        const plain = ConversationUtility.ToPlainText(quotedFence);
        expect(plain).toContain('@{type:"app", app:"Inbox", label:"QuotedJSON"}');
        expect(plain).toContain('[[app:Inbox|QuotedWiki]]');
        expect(plain).toContain('Outside RealChip.');

        // Explicit non-string _mode rejected
        expect(
            ConversationUtility.ParseSpecialContent('@{"_mode":123,"type":"user","id":"u1","name":"Alice"}')
        ).toEqual([]);
    });

    it('stays strictly O(N) linear on partially-balanced malformed @{ prefixes with many closing braces (R3 M4)', () => {
        const halfBalanced = '@{ '.repeat(16000) + '}'.repeat(8000) + ' @{type:"app", app:"Inbox", label:"StillLinear"}';
        const start = performance.now();
        const tokens = ConversationUtility.ParseSpecialContent(halfBalanced);
        const elapsedMs = performance.now() - start;

        expect(tokens).toHaveLength(1);
        expect((tokens[0].content as MentionContent).label).toBe('StillLinear');
        expect(elapsedMs).toBeLessThan(1000);
    });

    it('rejects explicitly malformed or overlength nav identifiers instead of silently dropping them (R3 L1)', () => {
        const overlong = 'N'.repeat(200);
        expect(NormalizeAppNavPayload({ app: 'Inbox', nav: 42 })).toBeNull();
        expect(NormalizeAppNavPayload({ app: 'Inbox', nav: overlong })).toBeNull();
        expect(NormalizeAppNavPayload({ app: 'Inbox', nav: 'javascript:alert(1)' })).toBeNull();
        expect(ScanWikiAppNavTokens(`[[app:Inbox|${overlong}|view=calendar|BadNav]]`)).toHaveLength(0);
        expect(ScanWikiAppNavTokens(`[[app:Inbox|javascript:alert(1)|BadNav]]`)).toHaveLength(0);

        // Genuinely omitted/empty nav still succeeds
        expect(NormalizeAppNavPayload({ app: 'Inbox', nav: '', label: 'Open Inbox' })).toEqual({
            AppNameOrID: 'Inbox',
            Label: 'Open Inbox',
        });
        expect(ScanWikiAppNavTokens('[[app:Inbox||view=calendar|Calendar]]')).toHaveLength(1);
    });

    it('does not extract phantom record citations from @{type:"record",...} nested inside a [[app:...]] label (R3 L2)', () => {
        const reverseNested =
            '[[app:Inbox|Inbox|view=calendar|Ask @{"type":"record","entityName":"MJ: Users","ID":"u1","name":"Alice"}]]';
        const parsed = ParseMessageCitations(reverseNested);
        expect(parsed.Citations).toHaveLength(0);
        expect(parsed.Occurrences).toHaveLength(0);
    });

    it('keeps ParseMessageCitations strictly linear on large alternating JSON and bracket chip streams and ignores prose braces (R4 M5/L2)', () => {
        const pairs = Array.from({ length: 4000 }, (_, i) =>
            `@{type:"app", app:"Inbox", label:"App ${i}"} [[app:Inbox|Link ${i}]]`
        ).join(' ');
        const start = performance.now();
        const parsedLarge = ParseMessageCitations(pairs);
        const elapsedMs = performance.now() - start;
        expect(parsedLarge.Citations).toHaveLength(0);
        expect(elapsedMs).toBeLessThan(1000);

        // Unmatched literal prose brace + quote must never mask a subsequent valid mention/citation
        const proseWithBrace =
            'Use { "example without closing brace and then see @{"type":"record","entityName":"MJ: Users","ID":"u-7","name":"Bob"}';
        const parsedProse = ParseMessageCitations(proseWithBrace);
        expect(parsedProse.Citations).toHaveLength(1);
        expect(parsedProse.Citations[0].DisplayName).toBe('Bob');
    });

    it('keeps code-range lookups logarithmic across thousands of alternating inline-code spans and chips (R5 L1)', () => {
        const chunk = Array.from({ length: 16000 }, (_, i) =>
            `\`c${i}\` [[app:Inbox|Item ${i}]]`
        ).join(' ');
        const start = performance.now();
        const tokens = ScanWikiAppNavTokens(chunk);
        const citations = ParseMessageCitations(chunk);
        const plain = ConversationUtility.ToPlainText(chunk);
        const elapsedMs = performance.now() - start;

        expect(tokens).toHaveLength(16000);
        expect(citations.Citations).toHaveLength(0);
        expect(plain).toContain('Item 15999');
        expect(elapsedMs).toBeLessThan(1000);
    });

    it('does not let an unterminated quote inside a malformed inline-code mention mask a valid JSON mention on the same line (R6 L4)', () => {
        const line =
            'Example `@{broken "unterminated` then real @{"type":"record","entityName":"MJ: Users","ID":"u-42","name":"Ada"} here.';
        const tokens = ConversationUtility.ParseSpecialContent(line);
        expect(tokens).toHaveLength(1);
        expect((tokens[0].content as MentionContent).name).toBe('Ada');

        const parsed = ParseMessageCitations(line);
        expect(parsed.Citations).toHaveLength(1);
        expect(parsed.Citations[0].DisplayName).toBe('Ada');
    });

    it('does not let a literal backtick inside a valid app-chip parameter corrupt subsequent Markdown code ranges (R7 L6)', () => {
        const line =
            'Jump @{type:"app", app:"Inbox", params:{"q":"a`b"}, label:"Search"} then see [[MJ: Users|u-1|Ada]] and example `[[MJ: Users|u-2|CodeOnly]]`.';
        const tokens = ConversationUtility.ParseSpecialContent(line);
        expect(tokens).toHaveLength(1);
        expect((tokens[0].content as MentionContent).params).toEqual({ q: 'a`b' });

        const parsed = ParseMessageCitations(line);
        expect(parsed.Citations).toHaveLength(1);
        expect(parsed.Citations[0].DisplayName).toBe('Ada');

        // 40,000 balanced JSON tokens on a single line with backticks stays strictly O(N) (R8 L6)
        const manyBalanced =
            Array.from({ length: 40000 }, (_, i) => `@{type:"app",app:"Inbox",label:"L${i}"}`).join(' ') +
            ' `code`';
        const start = performance.now();
        const codeRanges = FindMarkdownCodeRanges(manyBalanced);
        const elapsedMs = performance.now() - start;
        expect(codeRanges).toHaveLength(1);
        expect(elapsedMs).toBeLessThan(1000);

        // Non-JSON balanced @{ ... } wrapper must NOT suppress Markdown inline code protection (R9 L2)
        const nonJsonWrapper = 'Use @{ `[[MJ: Users|1|Code]]` } in examples.';
        expect(ParseMessageCitations(nonJsonWrapper).Citations).toHaveLength(0);
    });
});
