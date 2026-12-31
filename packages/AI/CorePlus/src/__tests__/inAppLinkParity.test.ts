import { describe, it, expect } from 'vitest';
import { FindMarkdownCodeRanges, IsIndexInCodeRange, ParseInAppLinkTokens, SerializeAppLinkToken, SerializeRecordLinkToken } from '@memberjunction/global';
import { ConversationUtility, ParseMessageCitations, type MentionContent } from '../index';

/**
 * Parity guard: the shared UI-agnostic parser in `@memberjunction/global` (used by form fields,
 * comments, tasks, MobileApp) must recognize EXACTLY the same chips Chat does via
 * `ConversationUtility.ParseSpecialContent` / `ParseMessageCitations`. If this fails, a token would
 * render as a chip on one surface and as raw text on another.
 */
const CORPUS: string[] = [
    `Plain ${ConversationUtility.CreateRecordLink('Accounts', 'Acme', { ID: 'a1' })} text`,
    ConversationUtility.CreateRecordLink('Order Lines', '', { OrderID: 'o1', LineNo: 3, id: 'collide' }),
    `${ConversationUtility.CreateMention('agent', 'g1', 'Sage')} and ${ConversationUtility.CreateMention('user', 'u1', 'Ann')}`,
    `${ConversationUtility.CreateMention('entity', 'e1', 'Accounts')} ${ConversationUtility.CreateMention('query', 'q1', 'Top')}`,
    '@{type:"app", app:"Inbox", nav:"Inbox", params:{"view":"calendar"}, label:"Open Calendar"}',
    '@{"_mode":"mention","type":"app","app":"Inbox","label":"Inbox"}',
    '@{type:"agent", id:"1", name:"relaxed non-app is rejected by both"}',
    '@{"_mode":"form","action":"submit","fields":[{"name":"x","value":"[[Accounts|1|Nested]]"}]}',
    '`@{"type":"record","entityName":"Accounts","ID":"1"}` inline code',
    '```\n@{"type":"record","entityName":"Accounts","ID":"1"}\n```\nafter',
    '@{ broken "quote\n@{"type":"record","entityName":"Accounts","ID":"2","name":"Recovered"}',
    '@{"type":"app","app":"javascript:alert(1)"}',
    '[[Accounts|42|Acme]] [[Contacts|7]] [[app:Inbox|Inbox|view=calendar|Calendar]]',
    '@{"_mode":"custom","note":"[[Accounts|1|Acme]]"}',
    '@{"_mode":"form","note":"[[Accounts|3|Malformed form leaves nested chip live]]"}',
    '[[Accounts|1|See @{"type":"record","entityName":"Contacts","ID":"2","name":"Bob"}]]',
    '@{"type":"record","entityName":"javascript:alert(1)","ID":"1"}',
    '[[javascript:alert(1)|1|Click]] [[file:///etc/passwd|1|x]] [[Accounts|5|Safe]]',
    'hi @{{"type":"agent","id":"1","name":"Bob"}} there',
    '@{"type":"record","entityName":"Accounts","id":42,"name":"Integer PK"}',
    '@{ broken\n[[Accounts|1|Use `@{type:"app", app:"Inbox"}` here]]',
    '@{ broken\n`@{"type":"record","entityName":"Accounts","ID":"1","name":"Acme"}`',
    '@{ broken\n```\n@{"type":"record","entityName":"Accounts","ID":"1","name":"Acme"}\n```',
    '@{ broken\n`@{"type":"record","entityName":"Contacts","ID":"2","name":"a` [[Accounts|1|Acme]] `"}`',
    '@{"type":"app","app":"file:///etc/passwd"} [[app:java script:alert(1)|x]]',
    `emoji 👋🏽 ${SerializeRecordLinkToken('Accounts', 'Café 😀', { ID: 'x' })} ${SerializeAppLinkToken({ AppNameOrID: 'CRM' })}`,
];

describe('In-app link parity: @memberjunction/global ⇔ Chat (ConversationUtility)', () => {
    it('recognizes the same @{...} chip spans as ParseSpecialContent', () => {
        for (const text of CORPUS) {
            // Chat's renderer (message-item transformMentionsToHTML) additionally drops spans that start in code.
            const code = FindMarkdownCodeRanges(text);
            const chat = ConversationUtility.ParseSpecialContent(text)
                .filter(t => t.mode === 'mention')
                .filter(t => !IsIndexInCodeRange(t.startIndex, code))
                .map(t => ({ Start: t.startIndex, End: t.endIndex, Type: (t.content as MentionContent).type }));
            const shared = ParseInAppLinkTokens(text).Tokens
                .filter(t => t.Syntax === 'json')
                .map(t => ({ Start: t.SourceStart, End: t.SourceEnd, Type: t.MentionType }));
            expect(shared, text).toEqual(chat);
        }
    });

    it('resolves record keys and labels identically to RecordLinkKeyMap / ResolveRecordLinkLabel', () => {
        for (const text of CORPUS) {
            const code = FindMarkdownCodeRanges(text);
            const chat = ConversationUtility.ParseSpecialContent(text)
                .filter(t => t.mode === 'mention' && (t.content as MentionContent).type === 'record')
                .filter(t => !IsIndexInCodeRange(t.startIndex, code))
                .map(t => t.content as MentionContent);
            const shared = ParseInAppLinkTokens(text).Tokens.filter(t => t.Kind === 'record' && t.Syntax === 'json');
            expect(shared.length, text).toBe(chat.length);
            shared.forEach((t, i) => {
                expect(t.Keys ?? {}).toEqual(ConversationUtility.RecordLinkKeyMap(chat[i]));
                expect(t.DisplayLabel).toBe(ConversationUtility.ResolveRecordLinkLabel(chat[i]));
            });
        }
    });

    it('recognizes the same wiki record citations as ParseMessageCitations', () => {
        for (const text of CORPUS) {
            const chat = ParseMessageCitations(text).Occurrences
                .filter(o => o.Syntax === 'wiki')
                .map(o => ({ Start: o.StartIndex, End: o.EndIndex, Entity: o.Citation.EntityName }));
            const shared = ParseInAppLinkTokens(text).Tokens
                .filter(t => t.Kind === 'record' && t.Syntax === 'wiki')
                .map(t => ({ Start: t.SourceStart, End: t.SourceEnd, Entity: t.EntityName }));
            expect(shared, text).toEqual(chat);
        }
    });

    it('rendered text matches ToPlainText for record / app / entity / query tokens', () => {
        const text = CORPUS[0] + ' ' + CORPUS[3] + ' ' + CORPUS[5];
        expect(ParseInAppLinkTokens(text).RenderedText).toBe(ConversationUtility.ToPlainText(text));
    });

    it('ToPlainText leaves @{...} spans inside code untouched after an unclosed @{ (like the parser)', () => {
        for (const text of [
            '@{ broken\n`@{"type":"record","entityName":"Accounts","ID":"1","name":"Acme"}`',
            '@{ broken\n```\n@{"type":"record","entityName":"Accounts","ID":"1","name":"Acme"}\n```',
            '@{"type":"record","entityName":"  Accounts  ","ID":"1"}',
        ]) {
            expect(ConversationUtility.ToPlainText(text), text).toBe(ParseInAppLinkTokens(text).RenderedText);
        }
    });

    it('in-code @{...} spans after an unclosed @{ never block an enclosing wiki citation (ParseMessageCitations)', () => {
        for (const text of [
            '@{ broken\n[[Accounts|1|See `@{"type":"record","entityName":"Contacts","ID":"2"}`]]',
            '@{ broken\n[[Accounts|1|See `@{"type":"agent","id":"1","name":"Bob"}`]]',
            '@{ broken\n[[Accounts|1|See `@{"_mode":"attachment","id":"1","type":"Image","mimeType":"image/png"}`]]',
        ]) {
            const chat = ParseMessageCitations(text).Occurrences.map(o => ({ Start: o.StartIndex, End: o.EndIndex, Entity: o.Citation.EntityName }));
            const shared = ParseInAppLinkTokens(text).Tokens.map(t => ({ Start: t.SourceStart, End: t.SourceEnd, Entity: t.EntityName }));
            expect(shared, text).toEqual(chat);
        }
    });

    it('CreateRecordLink delegates to the shared serializer (byte-identical)', () => {
        expect(ConversationUtility.CreateRecordLink('Accounts', ' Acme ', { ID: 'a1', type: 'x' }))
            .toBe(SerializeRecordLinkToken('Accounts', ' Acme ', { ID: 'a1', type: 'x' }));
        expect(ConversationUtility.CreateRecordLink('Accounts', ' Acme ', { ID: 'a1', type: 'x' }))
            .toBe('@{"_mode":"mention","type":"record","entityName":"Accounts","name":"Acme","ID":"a1","keys":{"type":"x"}}');
    });
});
