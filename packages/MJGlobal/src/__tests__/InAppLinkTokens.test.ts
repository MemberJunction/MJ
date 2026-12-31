import { describe, it, expect } from 'vitest';
import {
    DeleteBackwardAtSourceOffset,
    DeleteForwardAtSourceOffset,
    ExtractRecordLinkKeys,
    FindTokenAtRenderedOffset,
    FindTokenAtSourceOffset,
    HasInAppLinkTokens,
    HasUnsafeLinkScheme,
    InAppLinkTokensToPlainText,
    InsertAtSourceOffset,
    IsSafeInAppLinkIdentifier,
    ParseInAppLinkTokens,
    RemoveInAppLinkToken,
    RenderedToSourceOffset,
    ReplaceRenderedRange,
    ReplaceSourceRange,
    SerializeAppLinkToken,
    SerializeMentionToken,
    SerializeRecordLinkToken,
    SnapSourceOffset,
    SnapToCodePointBoundary,
    SourceToRenderedOffset,
    SplitInAppLinkSegments,
    type InAppLinkParseResult,
} from '../inAppLinks';

const REC = SerializeRecordLinkToken('Accounts', 'Acme Corp', { ID: 'a1' });
const APP = SerializeAppLinkToken({ AppNameOrID: 'Inbox', NavItemName: 'Calendar', QueryParams: { view: 'week' }, Label: 'Open Calendar' })!;

/** Asserts every token's source/rendered slices are self-consistent. */
function expectConsistentOffsets(r: InAppLinkParseResult): void {
    for (const t of r.Tokens) {
        expect(r.SourceText.slice(t.SourceStart, t.SourceEnd)).toBe(t.RawToken);
        expect(r.RenderedText.slice(t.RenderedStart, t.RenderedEnd)).toBe(t.RenderedText);
    }
}

describe('ParseInAppLinkTokens — token recognition (Chat syntax parity)', () => {
    it('returns the input unchanged when there are no tokens', () => {
        const r = ParseInAppLinkTokens('plain text, no chips');
        expect(r.Tokens).toHaveLength(0);
        expect(r.RenderedText).toBe('plain text, no chips');
        expect(ParseInAppLinkTokens(null).RenderedText).toBe('');
        expect(ParseInAppLinkTokens(undefined).Tokens).toEqual([]);
    });

    it('parses a canonical JSON record token with exact source and rendered offsets', () => {
        const text = `See ${REC} now`;
        const r = ParseInAppLinkTokens(text);
        expect(r.Tokens).toHaveLength(1);
        const t = r.Tokens[0];
        expect(t).toMatchObject({
            Kind: 'record',
            Syntax: 'json',
            EntityName: 'Accounts',
            RecordID: 'a1',
            Keys: { ID: 'a1' },
            DisplayLabel: 'Acme Corp',
            HasExplicitLabel: true,
            SourceStart: 4,
            SourceEnd: 4 + REC.length,
            RenderedStart: 4,
            RenderedEnd: 4 + 'Acme Corp'.length,
        });
        expect(r.RenderedText).toBe('See Acme Corp now');
        expectConsistentOffsets(r);
    });

    it('parses strict JSON and relaxed unquoted-key app tokens', () => {
        const relaxed = '@{type:"app", app:"Inbox", nav:"Inbox", params:{"view":"calendar"}, label:"Open Calendar"}';
        const r = ParseInAppLinkTokens(`a ${APP} b ${relaxed}`);
        expect(r.Tokens.map(t => t.Kind)).toEqual(['app', 'app']);
        expect(r.Tokens[0]).toMatchObject({ AppNameOrID: 'Inbox', NavItemName: 'Calendar', QueryParams: { view: 'week' }, DisplayLabel: 'Open Calendar' });
        expect(r.Tokens[1]).toMatchObject({ AppNameOrID: 'Inbox', NavItemName: 'Inbox', QueryParams: { view: 'calendar' } });
        expect(r.RenderedText).toBe('a Open Calendar b Open Calendar');
        expectConsistentOffsets(r);
    });

    it('parses wiki record and wiki app tokens', () => {
        const text = 'Ref [[Accounts|42|Acme]] and [[Contacts|7]] then [[app:Inbox|Inbox|view=calendar|Calendar]].';
        const r = ParseInAppLinkTokens(text);
        expect(r.Tokens.map(t => `${t.Kind}:${t.Syntax}`)).toEqual(['record:wiki', 'record:wiki', 'app:wiki']);
        expect(r.Tokens[0]).toMatchObject({ EntityName: 'Accounts', RecordID: '42', DisplayLabel: 'Acme', HasExplicitLabel: true });
        expect(r.Tokens[1]).toMatchObject({ EntityName: 'Contacts', DisplayLabel: 'Contacts', HasExplicitLabel: false });
        expect(r.Tokens[2]).toMatchObject({ AppNameOrID: 'Inbox', NavItemName: 'Inbox', QueryParams: { view: 'calendar' } });
        expect(r.RenderedText).toBe('Ref Acme and Contacts then Calendar.');
        expectConsistentOffsets(r);
    });

    it('renders agent/user mentions with @ and entity/query mentions with # (ToPlainText parity)', () => {
        const text = [
            SerializeMentionToken('agent', 'g1', 'Sage'),
            SerializeMentionToken('user', 'u1', 'Ann Lee'),
            SerializeMentionToken('entity', 'e1', 'Accounts'),
            SerializeMentionToken('query', 'q1', 'Top Deals'),
            '@{"type":"skill","id":"s1","name":"Summarize"}',
        ].join(' ');
        const r = ParseInAppLinkTokens(text);
        expect(r.Tokens.map(t => t.Kind)).toEqual(['agent', 'user', 'entity', 'query', 'mention']);
        expect(r.Tokens[4].MentionType).toBe('skill');
        expect(r.RenderedText).toBe('@Sage @Ann Lee #Accounts #Top Deals @Summarize');
        expectConsistentOffsets(r);
    });

    it('keeps tokens inside fenced code and inline code spans as literal text', () => {
        const text = `\`${REC}\`\n\`\`\`\n[[Accounts|1|X]]\n\`\`\`\nlive ${REC}`;
        const r = ParseInAppLinkTokens(text);
        expect(r.Tokens).toHaveLength(1);
        expect(r.Tokens[0].SourceStart).toBe(text.lastIndexOf(REC));
        const all = ParseInAppLinkTokens(text, { IncludeCodeRanges: true });
        expect(all.Tokens).toHaveLength(3); // inline-code JSON, fenced wiki, live JSON
        expect(all.Tokens[0].SourceStart).toBe(1);
        expectConsistentOffsets(all);
    });

    it('accepts the double-braced @{{...}} form exactly like Chat parseToken', () => {
        const r = ParseInAppLinkTokens('hi @{{"type":"agent","id":"1","name":"Bob"}} there');
        expect(r.Tokens).toHaveLength(1);
        expect(r.RenderedText).toBe('hi @Bob there');
        expectConsistentOffsets(r);
    });

    it('only structurally valid form / attachment tokens block nested tokens (Chat parseToken parity)', () => {
        for (const outer of [
            '@{"_mode":"custom","note":"[[Accounts|1|Acme]]"}',
            '@{"_mode":"form","note":"[[Accounts|1|Acme]]"}',
            '@{"_mode":"attachment","id":"x","note":"[[Accounts|1|Acme]]"}',
        ]) {
            const r = ParseInAppLinkTokens(outer);
            expect(r.Tokens).toHaveLength(1);
            expect(r.Tokens[0].EntityName).toBe('Accounts');
        }
        const attachment = '@{"_mode":"attachment","id":"x","type":"image","mimeType":"image/png","note":"[[Accounts|1|Acme]]"}';
        expect(ParseInAppLinkTokens(attachment).Tokens).toHaveLength(0);
    });

    it('uses a numeric top-level id as the record ID (integer PKs)', () => {
        const t = ParseInAppLinkTokens('@{"type":"record","entityName":"Accounts","id":42,"name":"Acme"}').Tokens[0];
        expect(t.Keys).toEqual({ ID: 42 });
        expect(t.RecordID).toBe('42');
    });

    it('in-code non-app @{...} spans never block an enclosing wiki citation', () => {
        for (const inner of ['@{"type":"record","entityName":"Contacts","ID":"2"}', '@{"type":"agent","id":"1","name":"Bob"}', '@{"_mode":"attachment","id":"1","type":"Image","mimeType":"image/png"}']) {
            const r = ParseInAppLinkTokens(`@{ broken\n[[Accounts|1|See \`${inner}\`]]`);
            expect(r.Tokens.map(t => t.EntityName)).toEqual(['Accounts']);
        }
    });

    it('in-code app tokens never occupy a range (a wiki citation around them survives)', () => {
        const r = ParseInAppLinkTokens('@{ broken\n[[Accounts|1|Use `@{type:"app", app:"Inbox"}` here]]');
        expect(r.Tokens.map(t => t.EntityName)).toEqual(['Accounts']);
    });

    it('lets an @{...} record win over an overlapping [[Entity|ID]] citation (Chat precedence)', () => {
        const inner = '@{"type":"record","entityName":"Contacts","ID":"2","name":"Bob"}';
        const r = ParseInAppLinkTokens(`[[Accounts|1|See ${inner}]]`);
        expect(r.Tokens).toHaveLength(1);
        expect(r.Tokens[0].EntityName).toBe('Contacts');
        expectConsistentOffsets(r);
    });

    it('treats form/attachment tokens as occupied (no phantom chips nested inside) but never as chips', () => {
        const form = '@{"_mode":"form","action":"submit","fields":[{"name":"note","value":"[[Accounts|1|Nested]]"}]}';
        const r = ParseInAppLinkTokens(`x ${form} y`);
        expect(r.Tokens).toHaveLength(0);
        expect(r.RenderedText).toBe(`x ${form} y`);
    });

    it('drops tokens nested inside an outer token (outer wins)', () => {
        const text = `[[app:Inbox|Inbox|view=a|Label ${'@{"type":"agent","id":"g","name":"N"}'}]]`;
        const r = ParseInAppLinkTokens(text);
        expect(r.Tokens.every(t => t.Kind !== 'agent')).toBe(true);
    });

    it('filters by Kinds but still respects occupied ranges', () => {
        const text = `${REC} ${APP} ${SerializeMentionToken('agent', 'g1', 'Sage')}`;
        const r = ParseInAppLinkTokens(text, { Kinds: ['record', 'app'] });
        expect(r.Tokens.map(t => t.Kind)).toEqual(['record', 'app']);
        expect(r.RenderedText.endsWith(SerializeMentionToken('agent', 'g1', 'Sage'))).toBe(true);
        expectConsistentOffsets(r);
    });

    it('supports composite and reserved-name primary keys', () => {
        const token = SerializeRecordLinkToken('Order Lines', 'Line 3', { OrderID: 'o9', LineNo: 3, id: 'collide' });
        const t = ParseInAppLinkTokens(token).Tokens[0];
        // Reserved `id` nests under `keys`; only a TOP-LEVEL `id` aliases to `ID` (RecordLinkKeyMap parity)
        expect(t.Keys).toEqual({ OrderID: 'o9', LineNo: 3, id: 'collide' });
        expect(token).toContain('"keys":{"id":"collide"}');
        expect(t.RecordID).toBe('id=collide;LineNo=3;OrderID=o9');
    });

    it('falls back to the entity name for icon-only record pills', () => {
        const t = ParseInAppLinkTokens(SerializeRecordLinkToken('Accounts', '', { ID: '1' })).Tokens[0];
        expect(t.DisplayLabel).toBe('Accounts');
        expect(t.HasExplicitLabel).toBe(false);
    });

    it('HasInAppLinkTokens / InAppLinkTokensToPlainText / SplitInAppLinkSegments', () => {
        const text = `a ${REC} b`;
        expect(HasInAppLinkTokens(text)).toBe(true);
        expect(HasInAppLinkTokens('a @{not json} [[nope]] b')).toBe(false);
        expect(InAppLinkTokensToPlainText(text)).toBe('a Acme Corp b');
        const segs = SplitInAppLinkSegments(ParseInAppLinkTokens(text));
        expect(segs.map(s => s.Kind)).toEqual(['text', 'token', 'text']);
        expect(segs.map(s => (s.Kind === 'text' ? s.Text : s.Token.RawToken)).join('')).toBe(text);
    });
});

describe('Serialization round-trip', () => {
    it('record token round-trips byte-for-byte through parse → RawToken', () => {
        const text = `x ${REC} y`;
        const t = ParseInAppLinkTokens(text).Tokens[0];
        expect(t.RawToken).toBe(REC);
        expect(SerializeRecordLinkToken(t.EntityName!, t.DisplayLabel, t.Keys!)).toBe(REC);
    });

    it('app token round-trips to the same payload', () => {
        const t = ParseInAppLinkTokens(APP).Tokens[0];
        const again = SerializeAppLinkToken({ AppNameOrID: t.AppNameOrID!, NavItemName: t.NavItemName, QueryParams: t.QueryParams, Label: t.DisplayLabel });
        expect(again).toBe(APP);
    });

    it('labels with quotes, braces, brackets, and emoji survive serialization', () => {
        const nasty = 'He said "hi" {x} [[y]] 😀 \\ end';
        const token = SerializeRecordLinkToken('Accounts', nasty, { ID: '1' });
        const r = ParseInAppLinkTokens(`pre ${token} post`);
        expect(r.Tokens).toHaveLength(1);
        expect(r.Tokens[0].DisplayLabel).toBe(nasty);
        expect(r.RenderedText).toBe(`pre ${nasty} post`);
        expectConsistentOffsets(r);
    });

    it('rejects unsafe app targets at serialization time', () => {
        expect(SerializeAppLinkToken({ AppNameOrID: 'javascript:alert(1)' })).toBeNull();
        expect(SerializeAppLinkToken({ AppNameOrID: '' })).toBeNull();
        expect(SerializeAppLinkToken({ AppNameOrID: 'Inbox', NavItemName: 'data:text/html,x' })).toBeNull();
    });

    it('ExtractRecordLinkKeys maps id → ID and ignores reserved keys', () => {
        expect(ExtractRecordLinkKeys({ _mode: 'mention', type: 'record', entityName: 'X', name: 'n', id: 'abc' })).toEqual({ ID: 'abc' });
    });
});

describe('Unicode / emoji surrogate safety', () => {
    const emojiText = `👋🏽 hi ${REC} 🎉 end`;

    it('offsets are UTF-16 code units and stay consistent around emoji', () => {
        const r = ParseInAppLinkTokens(emojiText);
        expect(r.Tokens[0].SourceStart).toBe(emojiText.indexOf('@{'));
        expect(r.RenderedText).toBe('👋🏽 hi Acme Corp 🎉 end');
        expectConsistentOffsets(r);
    });

    it('SnapToCodePointBoundary never splits a surrogate pair', () => {
        const s = 'a😀b';
        expect(SnapToCodePointBoundary(s, 2, 'before')).toBe(1);
        expect(SnapToCodePointBoundary(s, 2, 'after')).toBe(3);
        expect(SnapToCodePointBoundary(s, 1)).toBe(1);
        expect(SnapToCodePointBoundary(s, -5)).toBe(0);
        expect(SnapToCodePointBoundary(s, 99)).toBe(s.length);
    });

    it('backspace after an emoji removes the whole code point', () => {
        const s = 'x😀';
        expect(DeleteBackwardAtSourceOffset(s, s.length)).toEqual({ Text: 'x', Cursor: 1 });
        expect(DeleteForwardAtSourceOffset(s, 1)).toEqual({ Text: 'x', Cursor: 1 });
    });

    it('inserting mid-surrogate snaps to a boundary', () => {
        const s = 'a😀b';
        expect(InsertAtSourceOffset(s, 2, 'Z').Text).toBe('a😀Zb');
        expect(InsertAtSourceOffset(s, 2, 'Z', 'before').Text).toBe('aZ😀b');
    });
});

describe('Cursor / offset mapping', () => {
    const text = `ab ${REC} cd ${APP} ef`;
    const r = ParseInAppLinkTokens(text);
    const [rec, app] = r.Tokens;

    it('maps offsets before, between, and after tokens', () => {
        expect(SourceToRenderedOffset(r, 0)).toBe(0);
        expect(SourceToRenderedOffset(r, 2)).toBe(2);
        expect(SourceToRenderedOffset(r, rec.SourceStart)).toBe(rec.RenderedStart);
        expect(SourceToRenderedOffset(r, rec.SourceEnd)).toBe(rec.RenderedEnd);
        expect(SourceToRenderedOffset(r, rec.SourceEnd + 2)).toBe(rec.RenderedEnd + 2);
        expect(SourceToRenderedOffset(r, text.length)).toBe(r.RenderedText.length);
    });

    it('snaps offsets inside a token to its boundaries by affinity', () => {
        const mid = rec.SourceStart + 5;
        expect(SourceToRenderedOffset(r, mid, 'before')).toBe(rec.RenderedStart);
        expect(SourceToRenderedOffset(r, mid, 'after')).toBe(rec.RenderedEnd);
        const midR = app.RenderedStart + 3;
        expect(RenderedToSourceOffset(r, midR, 'before')).toBe(app.SourceStart);
        expect(RenderedToSourceOffset(r, midR, 'after')).toBe(app.SourceEnd);
    });

    it('is a bijection on every non-token boundary offset', () => {
        for (let o = 0; o <= text.length; o++) {
            if (FindTokenAtSourceOffset(r, o)) continue;
            const rendered = SourceToRenderedOffset(r, o);
            expect(RenderedToSourceOffset(r, rendered)).toBe(o);
        }
    });

    it('finds the token at an offset (strictly inside)', () => {
        expect(FindTokenAtSourceOffset(r, rec.SourceStart)).toBeNull();
        expect(FindTokenAtSourceOffset(r, rec.SourceStart + 1)).toBe(rec);
        expect(FindTokenAtSourceOffset(r, rec.SourceEnd)).toBeNull();
        expect(FindTokenAtRenderedOffset(r, app.RenderedStart + 1)).toBe(app);
    });

    it('clamps out-of-range and non-finite offsets', () => {
        expect(SourceToRenderedOffset(r, -10)).toBe(0);
        expect(SourceToRenderedOffset(r, Number.NaN)).toBe(0);
        expect(RenderedToSourceOffset(r, 1e9)).toBe(text.length);
    });
});

describe('Atomic edit helpers', () => {
    it('delete helpers never orphan half of a surrogate pair', () => {
        expect(DeleteBackwardAtSourceOffset('a😀b', 2)).toEqual({ Text: 'ab', Cursor: 1 });
        expect(DeleteForwardAtSourceOffset('a😀b', 2)).toEqual({ Text: 'ab', Cursor: 1 });
    });

    it('fractional offsets that floor to the same point are a collapsed insert', () => {
        const text = `a ${REC} b`;
        expect(ReplaceSourceRange(text, 5.1, 5.9, 'X').Text).toBe(`a ${REC}X b`);
        expect(ReplaceRenderedRange(text, 3.1, 3.9, 'X').Text).toBe(`a ${REC}X b`);
    });

    it('collapsed replace inserts at a boundary and never widens over a chip or emoji', () => {
        const text = `a ${REC} b`;
        const mid = 2 + Math.floor(REC.length / 2);
        expect(ReplaceSourceRange(text, mid, mid, 'X').Text).toBe(`a ${REC}X b`);
        expect(ReplaceSourceRange('a😀b', 2, 2, 'X').Text).toBe('a😀Xb');
        const r = ParseInAppLinkTokens(text);
        const inLabel = r.Tokens[0].RenderedStart + 1;
        expect(ReplaceRenderedRange(text, inLabel, inLabel, 'X').Text).toBe(`a ${REC}X b`);
        expect(ReplaceSourceRange(text, 2, 2, '\n').Text).toBe(`a \n${REC} b`);
    });

    const text = `hi ${REC} there`;
    const rec = ParseInAppLinkTokens(text).Tokens[0];

    it('inserts outside tokens and positions the caret after the insertion', () => {
        const res = InsertAtSourceOffset(text, rec.SourceStart + 3, APP);
        expect(res.Text).toBe(`hi ${REC}${APP} there`);
        expect(res.Cursor).toBe(rec.SourceEnd + APP.length);
        expect(ParseInAppLinkTokens(res.Text).Tokens).toHaveLength(2);
        expect(SnapSourceOffset(text, rec.SourceStart + 3, 'before')).toBe(rec.SourceStart);
    });

    it('replacing a range that partially overlaps a token removes the whole token', () => {
        const res = ReplaceSourceRange(text, 1, rec.SourceStart + 4, 'X');
        expect(res.Text).toBe('hX there');
        expect(res.Cursor).toBe(2);
        // reversed range is normalized; the chip inside it is removed whole
        expect(ReplaceSourceRange(text, rec.SourceEnd + 3, 1, '')).toEqual({ Text: 'here', Cursor: 1 });
    });

    it('ReplaceRenderedRange maps a rendered selection that cuts a chip', () => {
        const r = ParseInAppLinkTokens(text);
        const res = ReplaceRenderedRange(text, r.Tokens[0].RenderedStart + 2, r.Tokens[0].RenderedEnd + 3, '!');
        expect(res.Text).toBe('hi !ere');
    });

    it('backspace / delete remove a whole token atomically', () => {
        expect(DeleteBackwardAtSourceOffset(text, rec.SourceEnd)).toEqual({ Text: 'hi  there', Cursor: rec.SourceStart });
        expect(DeleteForwardAtSourceOffset(text, rec.SourceStart)).toEqual({ Text: 'hi  there', Cursor: rec.SourceStart });
        expect(DeleteBackwardAtSourceOffset(text, rec.SourceStart + 2).Text).toBe('hi  there');
        expect(DeleteBackwardAtSourceOffset(text, 0)).toEqual({ Text: text, Cursor: 0 });
        expect(DeleteForwardAtSourceOffset(text, text.length)).toEqual({ Text: text, Cursor: text.length });
    });

    it('RemoveInAppLinkToken relocates a stale token and is a no-op when it is gone', () => {
        const shifted = `XX${text}`;
        expect(RemoveInAppLinkToken(shifted, rec).Text).toBe('XXhi  there');
        expect(RemoveInAppLinkToken('nothing', rec)).toEqual({ Text: 'nothing', Cursor: 7 });
    });
});

describe('XSS / malformed-token safety', () => {
    it('rejects unsafe entity names in wiki record tokens', () => {
        for (const text of ['[[javascript:alert(1)|1|Click]]', '[[data:text/html,boom|1|x]]', '[[file:///etc/passwd|1|x]]', '[[Acc\u0000ounts|1|x]]']) {
            expect(ParseInAppLinkTokens(text).Tokens).toHaveLength(0);
        }
    });

    it('rejects file: and whitespace-obfuscated schemes on app tokens and serializers', () => {
        for (const text of [
            '@{"type":"app","app":"file:///etc/passwd"}',
            '[[app:file:///etc/passwd|Open]]',
            '@{"type":"app","app":"java script:alert(1)"}',
            '@{"type":"app","app":"Inbox","nav":"vbscript :x"}',
        ]) {
            expect(ParseInAppLinkTokens(text).Tokens).toHaveLength(0);
        }
        expect(SerializeAppLinkToken({ AppNameOrID: 'file:///etc/passwd', Label: 'x' })).toBeNull();
        expect(SerializeAppLinkToken({ AppNameOrID: 'java script:alert(1)', Label: 'x' })).toBeNull();
        expect(HasUnsafeLinkScheme('java script:alert(1)')).toBe(true);
    });

    it('rejects script-capable schemes, including obfuscated ones', () => {
        expect(HasUnsafeLinkScheme('javascript:alert(1)')).toBe(true);
        expect(HasUnsafeLinkScheme(' JaVaScRiPt:alert(1)')).toBe(true);
        expect(HasUnsafeLinkScheme('java\tscript:alert(1)')).toBe(true);
        expect(HasUnsafeLinkScheme('data:text/html;base64,xx')).toBe(true);
        expect(HasUnsafeLinkScheme('vbscript:x')).toBe(true);
        expect(HasUnsafeLinkScheme('file:///etc/passwd')).toBe(true);
        expect(HasUnsafeLinkScheme('Inbox')).toBe(false);
        expect(HasUnsafeLinkScheme(undefined)).toBe(false);
        expect(IsSafeInAppLinkIdentifier('Accounts')).toBe(true);
        expect(IsSafeInAppLinkIdentifier('  ')).toBe(false);
        expect(IsSafeInAppLinkIdentifier('Acc\u0000ounts')).toBe(false);
        expect(IsSafeInAppLinkIdentifier(null)).toBe(false);
    });

    it('does not produce chips for unsafe app/record targets', () => {
        const text = [
            '@{"type":"app","app":"javascript:alert(1)","label":"x"}',
            '[[app:javascript:alert(1)|Click]]',
            '@{"type":"record","entityName":"javascript:alert(1)","ID":"1"}',
            '[[data:text/html,boom|1|x]]',
        ].join(' ');
        expect(ParseInAppLinkTokens(text).Tokens).toHaveLength(0);
    });

    it('keeps HTML in labels as inert data (renderers must text-bind it)', () => {
        const token = SerializeRecordLinkToken('Accounts', '<img src=x onerror=alert(1)>', { ID: '1' });
        const t = ParseInAppLinkTokens(token).Tokens[0];
        expect(t.DisplayLabel).toBe('<img src=x onerror=alert(1)>');
    });

    it('ignores prototype-pollution params on app tokens', () => {
        const t = ParseInAppLinkTokens('@{"type":"app","app":"Inbox","params":{"__proto__":"x","constructor":"y","ok":"1"}}').Tokens[0];
        expect(t.QueryParams).toEqual({ ok: '1' });
        expect(Object.prototype.hasOwnProperty.call({}, 'x')).toBe(false);
    });

    it('survives malformed / unbalanced / hostile input without throwing', () => {
        const inputs = [
            '@{', '@{{{{', '@{"type":"record"', '@{"type":"record","entityName":""}', '@{"_mode":5,"type":"agent","id":"1","name":"x"}',
            '@{"_mode":"mention","type":"agent","id":"","name":"x"}', '[[', '[[|]]', '[[Accounts|]]', '[[app:]]',
            '@{type:"agent", id:"1", name:"relaxed agents are rejected"}', '@{"a":"unterminated}', '\u0000@{}\uffff',
            '@{"type":"record","entityName":"Acc\\u0000ounts","ID":"1"}',
        ];
        for (const input of inputs) {
            const r = ParseInAppLinkTokens(input);
            expect(r.Tokens).toHaveLength(0);
            expect(r.RenderedText).toBe(input);
        }
    });

    it('recovers later valid tokens after an unclosed prefix', () => {
        const text = `@{ broken "quote\n${REC}`;
        const r = ParseInAppLinkTokens(text);
        expect(r.Tokens).toHaveLength(1);
        expect(r.Tokens[0].Kind).toBe('record');
    });

    it('scales linearly on adversarial repetition', () => {
        const big = '@{'.repeat(20000) + '[['.repeat(20000) + REC;
        const start = Date.now();
        const r = ParseInAppLinkTokens(big);
        expect(Date.now() - start).toBeLessThan(2000);
        expect(r.Tokens.at(-1)?.Kind).toBe('record');
    });
});

describe('ParseInAppLinkTokens — code ranges after an unclosed @{', () => {
    it('never emits a JSON chip that starts in a fenced block or inline code span', () => {
        const json = '@{"type":"record","entityName":"Accounts","ID":"1","name":"Acme"}';
        expect(ParseInAppLinkTokens('@{ broken\n```\n' + json + '\n```').Tokens).toEqual([]);
        expect(ParseInAppLinkTokens('@{ broken\n`' + json + '`').Tokens).toEqual([]);
        expect(ParseInAppLinkTokens('@{ broken\n`' + json + '`', { IncludeCodeRanges: true }).Tokens).toHaveLength(1);
    });

    it('an in-code JSON span never swallows a live wiki citation', () => {
        const text = '@{ broken\n`@{"type":"record","entityName":"Contacts","ID":"2","name":"a` [[Accounts|1|Acme]] `"}`';
        const tokens = ParseInAppLinkTokens(text).Tokens;
        expect(tokens.map(t => t.EntityName)).toEqual(['Accounts']);
        expect(text.slice(tokens[0].SourceStart, tokens[0].SourceEnd)).toBe('[[Accounts|1|Acme]]');
    });
});
