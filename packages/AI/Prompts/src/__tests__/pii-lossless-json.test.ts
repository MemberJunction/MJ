import { describe, expect, it } from 'vitest';
import { ChatResult } from '@memberjunction/ai';
import { PIIVault } from '@memberjunction/pii-protection';
import { PIIEgressInterceptor } from '../PIIEgressInterceptor.js';
import { GetPIIAudit, RehydrateCompletion } from '../PIIPromptMessages.js';

const EMAIL = 'client@example.org';
const TOKEN = '[[PII:EMAIL_ADDRESS_1]]';
const NAME = 'Robert "Bob" Smith';
const PEM = '-----BEGIN PRIVATE KEY-----\nsynthetic\\fixture\r\n-----END PRIVATE KEY-----';
const ID = '12345678901234567891'; // Exceeds Number.MAX_SAFE_INTEGER and changes under JSON.parse/stringify.
const FENCE = '```json\n';
const END_FENCE = '\n```';

function reply(content: string): ChatResult {
    const result = new ChatResult(true, new Date(), new Date());
    result.data = { choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }] };
    return result;
}

async function interceptor(mode: 'Redact' | 'Pseudonymize' | 'BlockOnDetect' = 'Pseudonymize') {
    const policy = await PIIEgressInterceptor.Create({ piiPolicy: mode });
    if (!policy) throw new Error('Expected an active PII policy');
    return policy;
}

describe('lossless JSON egress and audit', () => {
    describe.each(['Redact', 'Pseudonymize', 'BlockOnDetect'] as const)('%s with contextual identifiers', mode => {
        it.each([
            ['Patient SSN: [123456789]', '123456789', 'US_SSN'],
            ['Record: {"type":"SSN","value":"123456789"}', '"123456789"', 'US_SSN'],
            ['Lookup of patient social security number returned:\n' + FENCE + '{"result": "123456789"}' + END_FENCE, '"123456789"', 'US_SSN'],
            ['Passport number: ["A12345678"]', '"A12345678"', 'US_PASSPORT'],
            ['Driver license: ["D1234567"]', '"D1234567"', 'US_DRIVER_LICENSE'],
            ['NPI: [1234567893]', '1234567893', 'US_NPI'],
            ['EIN: ["123456789"]', '"123456789"', 'US_EIN'],
            ['ABA routing number: ["021000021"]', '"021000021"', 'US_ABA_ROUTING'],
            ['Phone numbers: ["5552345678"]', '"5552345678"', 'PHONE_NUMBER'],
            ['{"ssnList":{"123456789":{"name":"x"}}}', '"123456789"', 'US_SSN'],
            ['{"phones":{"5552345678":"home"}}', '"5552345678"', 'PHONE_NUMBER'],
            ['{"value":"123456789","type":"SSN"}', '"123456789"', 'US_SSN'],
            ['{"type":"\\u0053SN","value":"123456789"}', '"123456789"', 'US_SSN'],
            ['SSNs: [123456789]', '123456789', 'US_SSN'],
            ['{"phones":[{"5552345678":"work"}]}', '"5552345678"', 'PHONE_NUMBER']
        ])('protects %s on the wire and in fresh model output', async (content, literal, entity) => {
            const policy = await interceptor(mode);
            const marker = mode === 'Pseudonymize' ? `[[PII:${entity}_1]]` : `[REDACTED_${entity}]`;
            const expected = content.replace(literal, JSON.stringify(marker));
            const wire = await policy.ScrubOutboundChatMessages([{ role: 'user', content }]);
            expect(wire).toMatchObject({ FindingsCount: 1, EntityCounts: { [entity]: 1 }, Blocked: mode === 'BlockOnDetect' });
            expect(wire.Messages).toEqual(mode === 'BlockOnDetect' ? [] : [{ role: 'user', content: expected }]);
            const fresh = await policy.Complete(reply(content));
            expect(GetPIIAudit(fresh)?.Result).toBe(expected);
            if (mode === 'Pseudonymize') {
                const echo = await policy.Complete(reply(expected));
                // Vault values are strings, including numeric identifiers that may have leading zeros.
                const restored = literal.startsWith('"') ? content : content.replace(literal, JSON.stringify(literal));
                expect(echo.data.choices[0].message.content).toBe(restored);
                expect(GetPIIAudit(echo)?.Result).toBe(expected);
            }
        });

        it.each([
            ['Patient SSN [1]: 123456789', '123456789', 'US_SSN'],
            ['Patient SSN []: 123456789', '123456789', 'US_SSN'],
            ['Patient SSN {}: 123456789', '123456789', 'US_SSN'],
            ['The passport number on file [2] is A12345678.', 'A12345678', 'US_PASSPORT'],
            ['Driver license [3]: D1234567', 'D1234567', 'US_DRIVER_LICENSE'],
            ['NPI [1]: 1234567893', '1234567893', 'US_NPI'],
            ['EIN [1]: 123456789', '123456789', 'US_EIN'],
            ['ABA routing number [1]: 021000021', '021000021', 'US_ABA_ROUTING'],
            ['Phone [1] 5552345678', '5552345678', 'PHONE_NUMBER'],
            ['Extracted {"field":"SSN"} with value 123456789', '123456789', 'US_SSN'],
            ['Extracted {"field":"\\u0053SN"} with value 123456789', '123456789', 'US_SSN'],
            ['123456789 [1] (SSN)', '123456789', 'US_SSN']
        ])('preserves prose context across brackets and inline JSON for %s', async (content, rawValue, entity) => {
            const policy = await interceptor(mode);
            const marker = mode === 'Pseudonymize' ? `[[PII:${entity}_1]]` : `[REDACTED_${entity}]`;
            const expected = content.replace(rawValue, marker);
            const wire = await policy.ScrubOutboundChatMessages([{ role: 'user', content }]);
            expect(wire).toMatchObject({ FindingsCount: 1, EntityCounts: { [entity]: 1 }, Blocked: mode === 'BlockOnDetect' });
            expect(wire.Messages).toEqual(mode === 'BlockOnDetect' ? [] : [{ role: 'user', content: expected }]);
            const fresh = await policy.Complete(reply(content));
            expect(GetPIIAudit(fresh)?.Result).toBe(expected);
            if (mode === 'Pseudonymize') {
                const echo = await policy.Complete(reply(expected));
                expect(echo.data.choices[0].message.content).toBe(content);
                expect(GetPIIAudit(echo)?.Result).toBe(expected);
            }
        });

        it('does not leak preceding label beyond the 80-char context window after a citation bracket', async () => {
            const policy = await interceptor(mode);
            const content = 'Passport [1]: ' + ' '.repeat(90) + 'A12345678';
            const wire = await policy.ScrubOutboundChatMessages([{ role: 'user', content }]);
            expect(wire).toMatchObject({ FindingsCount: 0, Blocked: false, Messages: [{ content }] });
            expect(GetPIIAudit(await policy.Complete(reply(content)))?.Result).toBe(content);
        });

        it('leaves a large OrderID and identifiers outside the context window untouched', async () => {
            const policy = await interceptor(mode);
            const content = 'Passport: ' + ' '.repeat(80) + '{"OrderID": ' + ID + ',"value":"A12345678"}' + ' '.repeat(40) + 'Passport';
            const wire = await policy.ScrubOutboundChatMessages([{ role: 'user', content }]);
            expect(wire).toMatchObject({ FindingsCount: 0, Blocked: false, Messages: [{ content }] });
            expect(GetPIIAudit(await policy.Complete(reply(content)))?.Result).toBe(content);
        });

        it.each([
            '-----BEGIN PRIVATE KEY-----\nowner bob@example.com ssn 123-45-6789 [1] more\n-----END PRIVATE KEY-----',
            'Format: -----BEGIN PRIVATE KEY----- {"n":1} contact bob@example.com, then -----END PRIVATE KEY-----'
        ])('clips high-priority spans crossing brackets or inline JSON instead of dropping them (S-1): %s', async (content) => {
            const policy = await interceptor(mode);
            const wire = await policy.ScrubOutboundChatMessages([{ role: 'user', content }]);
            expect(wire.Blocked).toBe(mode === 'BlockOnDetect');
            expect(wire.FindingsCount).toBeGreaterThan(0);
            if (mode !== 'BlockOnDetect') {
                const sent = String(wire.Messages[0].content);
                expect(sent).not.toContain('bob@example.com');
                expect(sent).not.toContain('123-45-6789');
                expect(sent).not.toContain('BEGIN PRIVATE KEY');
                if (mode === 'Pseudonymize') {
                    const echo = await policy.Complete(reply(sent));
                    expect(echo.data.choices[0].message.content).toBe(content);
                }
            }
            const fresh = await policy.Complete(reply(content));
            const audited = GetPIIAudit(fresh)?.Result ?? '';
            expect(audited).not.toContain('bob@example.com');
            expect(audited).not.toContain('123-45-6789');
            expect(audited).not.toContain('BEGIN PRIVATE KEY');
        });

        it('does not let negative JSON schema keys suppress neighboring prose detections (S-3)', async () => {
            const policy = await interceptor(mode);
            const content = 'Login from 8.8.4.4 {"version":2}';
            const wire = await policy.ScrubOutboundChatMessages([{ role: 'user', content }]);
            expect(wire.Blocked).toBe(mode === 'BlockOnDetect');
            expect(wire.FindingsCount).toBe(1);
            expect(wire.EntityCounts).toEqual({ IP_ADDRESS: 1 });
            if (mode !== 'BlockOnDetect') {
                expect(String(wire.Messages[0].content)).not.toContain('8.8.4.4');
            }
        });
    });

    it('reserves existing placeholders across all messages and JSON strings before assigning mixed-prose tokens (S-2)', async () => {
        const policy = await interceptor('Pseudonymize');
        const wire = await policy.ScrubOutboundChatMessages([
            { role: 'user', content: 'Earlier: [[PII:US_SSN_1]] on file' },
            { role: 'user', content: 'See [1]: SSN 123-45-6789' }
        ]);
        expect(wire.Messages[0].content).toBe('Earlier: [[PII:US_SSN_1]] on file');
        expect(wire.Messages[1].content).toBe('See [1]: SSN [[PII:US_SSN_2]]');
        const echo = await policy.Complete(reply('Earlier: [[PII:US_SSN_1]] and now [[PII:US_SSN_2]]'));
        expect(echo.data.choices[0].message.content).toBe('Earlier: [[PII:US_SSN_1]] and now 123-45-6789');

        const policy2 = await interceptor('Pseudonymize');
        const wire2 = await policy2.ScrubOutboundChatMessages([
            { role: 'user', content: '{"note":"[[PII:US_SSN_1]]"} SSN 123-45-6789' }
        ]);
        expect(wire2.Messages[0].content).toBe('{"note":"[[PII:US_SSN_1]]"} SSN [[PII:US_SSN_2]]');
    });

    it.each([
        ['', ''],
        [FENCE, END_FENCE],
        ['🔎 Here is the record ', ' (end)']
    ])('preserves number lexemes, order, escapes and whitespace around a replacement in %j', async (prefix, suffix) => {
        const policy = await interceptor();
        const document = ' { "id": ' + ID + ', "2": [-0,1.00, 1.20E+07,1e900,true,false,null],\n' +
            '  "raw": "\\u0061\\/b", "contact" : "client\\u0040example.org" } ';
        const content = prefix + document + suffix;
        const expected = content.replace('client\\u0040example.org', TOKEN);
        const wire = await policy.ScrubOutboundChatMessages([{ role: 'user', content }]);
        expect(wire.Messages[0].content).toBe(expected);
        const result = await policy.Complete(reply(expected));
        expect(result.data.choices[0].message.content).toBe(expected.replace(TOKEN, EMAIL));
        expect(GetPIIAudit(result)?.Result).toBe(expected);
        const fresh = await policy.Complete(reply(content));
        expect(GetPIIAudit(fresh)?.Result).toBe(expected);
        expect(fresh.data.choices[0].message.content).toBe(content);
    });

    it('preserves a 64-bit OrderID exactly beside both tokenized keys and values', async () => {
        const policy = await interceptor();
        const source = '{ "OrderID": ' + ID + ', "' + EMAIL + '": "' + EMAIL + '" }';
        const wire = await policy.ScrubOutboundChatMessages([{ role: 'user', content: source }]);
        const expected = source.replaceAll(EMAIL, TOKEN);
        expect(wire.Messages[0].content).toBe(expected);
        const result = await policy.Complete(reply(expected));
        expect(result.data.choices[0].message.content).toBe(source);
        expect(GetPIIAudit(result)?.Result).toBe(expected);
    });

    it('retains numeric PII context, including padded array IDs and escaped field names', async () => {
        const policy = await interceptor('Redact');
        const content = '{"\\u0073sn":123456789,"ssnList":[[12345678]],"orderNumber":123456789,"card":4111111111111111,"id":' + ID + '}';
        const wire = await policy.ScrubOutboundChatMessages([{ role: 'tool', content: [{ type: 'tool_result', content, toolCallId: 'id' }] }]);
        expect(wire.FindingsCount).toBe(3);
        expect(wire.Messages[0].content).toEqual([{ type: 'tool_result', toolCallId: 'id',
            content: '{"\\u0073sn":"[REDACTED_US_SSN]","ssnList":[["[REDACTED_US_SSN]"]],"orderNumber":123456789,"card":"[REDACTED_CREDIT_CARD]","id":' + ID + '}' }]);
    });

    it('scans every occurrence of duplicate keys before a JSON parser could discard them', async () => {
        const policy = await interceptor('BlockOnDetect');
        const content = 'Note ' + FENCE + '{"id":"client\\u0040example.org","id":"ok"}' + END_FENCE;
        expect(await policy.ScrubOutboundChatMessages([{ role: 'user', content }])).toMatchObject({
            Blocked: true, FindingsCount: 1, Messages: []
        });
    });

    it('round trips a multi-line PEM literal in a JSON fence and retains a neighboring trailing backslash', async () => {
        const policy = await interceptor();
        const content = FENCE + JSON.stringify({ path: 'folder\\', key: PEM }) + END_FENCE;
        const wire = await policy.ScrubOutboundChatMessages([{ role: 'user', content }]);
        const expected = content.replace(JSON.stringify(PEM), '"[[PII:PEM_PRIVATE_KEY_1]]"');
        expect(wire.Messages[0].content).toBe(expected);
        const result = await policy.Complete(reply(expected));
        expect(result.data.choices[0].message.content).toBe(content);
    });

    it('reserves unchanged redaction keys before suffixing colliding names in source order', async () => {
        const policy = await interceptor('Redact');
        const content = '{"client@example.org":1,"other@example.org":2,"[REDACTED_EMAIL_ADDRESS]":3}';
        const wire = await policy.ScrubOutboundChatMessages([{ role: 'user', content }]);
        expect(wire.Messages[0].content).toBe('{"[REDACTED_EMAIL_ADDRESS]_2":1,"[REDACTED_EMAIL_ADDRESS]_3":2,"[REDACTED_EMAIL_ADDRESS]":3}');
    });

    it('scrubs prose before, between and after JSON and leaves malformed text intact around replacements', async () => {
        const policy = await interceptor();
        const content = '[Note] ' + EMAIL + ' {"x":"' + EMAIL + '"} ' + EMAIL + ' ["' + EMAIL + '"] {bad ' + EMAIL;
        const wire = await policy.ScrubOutboundChatMessages([{ role: 'user', content }]);
        expect(wire.Messages[0].content).toBe(content.replaceAll(EMAIL, TOKEN));
    });
});

describe('lossless completion rehydration', () => {
    it.each([['  ', ' '], [FENCE, END_FENCE]])('recognizes escaped tokens in standalone JSON strings with prefix %j', (prefix, suffix) => {
        const vault = new PIIVault();
        const name = vault.GetOrCreateToken('PERSON', NAME);
        const result = reply(prefix + '"' + name.replaceAll('[', '\\u005b') + '"' + suffix);
        RehydrateCompletion(result, vault, () => false);
        expect(result.data.choices[0].message.content).toBe(prefix + JSON.stringify(NAME) + suffix);
    });

    it('escapes quoted names, multi-line PEM, backslashes and controls in fenced and embedded JSON only', () => {
        const vault = new PIIVault();
        const name = vault.GetOrCreateToken('PERSON', NAME);
        const pem = vault.GetOrCreateToken('PEM_PRIVATE_KEY', PEM);
        const controls = vault.GetOrCreateToken('PERSON', 'A\tB\b\f\u0000');
        const prefix = '👋 ' + name + '\n' + FENCE;
        const body = '{ "name": "' + name + '", "pem": "' + pem + '", "id": ' + ID + ' }';
        const result = reply(prefix + body + END_FENCE + ' Other ["' + controls + '"] ' + pem);
        RehydrateCompletion(result, vault, () => false);
        const text = result.data.choices[0].message.content;
        expect(text).toBe('👋 ' + NAME + '\n' + FENCE +
            body.replace('"' + name + '"', JSON.stringify(NAME)).replace('"' + pem + '"', JSON.stringify(PEM)) +
            END_FENCE + ' Other ["A\\tB\\b\\f\\u0000"] ' + PEM);
        expect(JSON.parse(text.split(FENCE)[1].split(END_FENCE)[0])).toMatchObject({ name: NAME, pem: PEM });
    });

    it('restores tokenized keys, including escaped placeholders, without overwriting literal siblings', () => {
        const vault = new PIIVault();
        const token = vault.GetOrCreateToken('EMAIL_ADDRESS', EMAIL);
        const content = '{"' + token + '":1,"' + EMAIL + '":2,"' + EMAIL + '_2":3,"nested":{"' +
            token.replaceAll('[', '\\u005b') + '":4}}';
        const result = reply(content);
        RehydrateCompletion(result, vault, () => false);
        expect(result.data.choices[0].message.content).toBe('{"' + EMAIL + '_3":1,"' + EMAIL + '":2,"' +
            EMAIL + '_2":3,"nested":{"' + EMAIL + '":4}}');
    });

    it('round trips an email used as both a key and a value', async () => {
        const policy = await interceptor();
        const content = '{ "' + EMAIL + '" : ["' + EMAIL + '", ' + ID + '] }';
        const wire = await policy.ScrubOutboundChatMessages([{ role: 'user', content }]);
        expect(wire.Messages[0].content).toBe(content.replaceAll(EMAIL, TOKEN));
        const result = await policy.Complete(reply(content.replaceAll(EMAIL, TOKEN)));
        expect(result.data.choices[0].message.content).toBe(content);
    });

    it('restores nested tool keys and values only for allowed tools and preserves sibling data', () => {
        const vault = new PIIVault();
        const token = vault.GetOrCreateToken('EMAIL_ADDRESS', EMAIL);
        const proto = vault.GetOrCreateToken('PERSON', '__proto__');
        const argumentsIn = { [token]: [{ [token]: token, [proto]: 'safe' }], [EMAIL]: 'existing' };
        const result = reply('done');
        const message = result.data.choices[0].message;
        message.toolCalls = ['allow', 'deny'].map(name => ({ id: name, name, arguments: argumentsIn }));
        RehydrateCompletion(result, vault, name => name === 'allow');
        const restored = message.toolCalls[0].arguments;
        expect(restored).toEqual({ [EMAIL + '_2']: [{ [EMAIL]: EMAIL, ['__proto__']: 'safe' }], [EMAIL]: 'existing' });
        expect(message.toolCalls[1].arguments).toBe(argumentsIn);
        expect(argumentsIn[token][0][token]).toBe(token);
    });

    it('keeps unknown-token redaction collision-safe, including keys with escaped quotes and brackets', () => {
        const vault = new PIIVault();
        const name = vault.GetOrCreateToken('PERSON', NAME);
        const result = reply('{"[[PII:PERSON_9]]":"} \\" [","[[PII:PERSON_8]]":"' + name + '"}');
        RehydrateCompletion(result, vault, () => false, 'Redact');
        expect(JSON.parse(result.data.choices[0].message.content)).toEqual({
            '[REDACTED_UNKNOWN]': '} " [', '[REDACTED_UNKNOWN]_2': NAME
        });
    });
});
