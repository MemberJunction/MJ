/**
 * The `contents` a native tool loop's third request sends, through the driver's conversion and the
 * real `@google/genai` chat (only `models.generateContent`, the network call, is stubbed).
 *
 * The shape is the Skip Query Writer's: a system prompt, two parallel calls and their results, one
 * more call and its result, then the agent's per-turn runtime-state message. Vertex AI refused it
 * with 400 "Requests ending with a model turn are not supported" because the results and the
 * runtime-state text went out as one user turn.
 */
import { describe, it, expect } from 'vitest';
import { GoogleGenAI, type Content, type GenerateContentParameters } from '@google/genai';
import { ChatParams, type ChatMessage } from '@memberjunction/ai';
import { GeminiLLM, GEMINI_LEADING_USER_TURN_TEXT, GEMINI_TRAILING_USER_TURN_TEXT, GEMINI_USER_TURN_SEPARATOR_TEXT } from '../index';
import { WithoutCacheAnchor } from './cache-anchor-test-helpers';

/** The Query Writer's third request, as MJ stored it. Only the first call of each turn is signed. */
function QueryWriterThirdRequest(origin: string): ChatMessage[] {
    const signed = { thoughtSignature: 'c2lnLTE=', thoughtSignatureOrigin: origin };
    return [
        { role: 'system', content: 'You write SQL for the user.' },
        {
            role: 'assistant', content: '', toolCalls: [
                { id: 'c1', name: 'get_entity_fields', arguments: { entity: 'Members' }, providerMetadata: signed },
                { id: 'c2', name: 'get_entity_fields', arguments: { entity: 'Events' } }
            ]
        },
        {
            role: 'tool', content: [
                { type: 'tool_result', toolCallId: 'c1', toolName: 'get_entity_fields', content: 'ID, Name' },
                { type: 'tool_result', toolCallId: 'c2', toolName: 'get_entity_fields', content: 'ID, Title' }
            ]
        },
        { role: 'assistant', content: '', toolCalls: [{ id: 'c3', name: 'run_query', arguments: { sql: 'SELECT 1' }, providerMetadata: signed }] },
        { role: 'tool', content: [{ type: 'tool_result', toolCallId: 'c3', toolName: 'run_query', content: '[{"n":1}]' }] },
        { role: 'user', content: 'Turn 3 of 10.' }
    ];
}

/** Points a driver at a real SDK client whose network call records the request instead. */
function CaptureRequests(llm: GeminiLLM, client: GoogleGenAI): GenerateContentParameters[] {
    const sent: GenerateContentParameters[] = [];
    client.models.generateContent = async (req: GenerateContentParameters) => {
        sent.push(req);
        return { candidates: [{ content: { role: 'model', parts: [{ text: 'Done.' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 } } as never;
    };
    (llm as unknown as { _gemini: GoogleGenAI })._gemini = client;
    return sent;
}

/** What is wrong with a request's turns: it ends with a model turn, a model turn is empty, or text follows function responses in one turn. */
function TurnProblems(contents: Content[]): string[] {
    const problems: string[] = [];
    if (contents[contents.length - 1]?.role !== 'user') problems.push('the request ends with a model turn');
    contents.forEach((c, i) => {
        const parts = c.parts ?? [];
        if (c.role === 'model' && parts.every((p) => !p.functionCall && !p.thought && !p.thoughtSignature && !p.text)) {
            problems.push(`turn ${i} is an empty model turn`);
        }
        const lastResponse = parts.map((p) => !!p.functionResponse).lastIndexOf(true);
        if (c.role === 'user' && lastResponse >= 0 && parts.slice(lastResponse + 1).some((p) => !p.functionResponse)) {
            problems.push(`turn ${i} has text after its function responses`);
        }
    });
    return problems;
}

function ToolParams(messages: ChatMessage[]): ChatParams {
    const params = new ChatParams();
    params.model = 'gemini-3.8-flash';
    params.messages = messages;
    params.tools = [
        { name: 'get_entity_fields', inputSchema: { type: 'object', properties: { entity: { type: 'string' } } } },
        { name: 'run_query', inputSchema: { type: 'object', properties: { sql: { type: 'string' } } } }
    ];
    return params;
}

describe('GeminiLLM — the turns a native tool loop sends', () => {
    it('sends the Query Writer\'s third request ending with a user turn, with no empty model turn and no text after function responses', async () => {
        const llm = new GeminiLLM('test-key');
        const sent = CaptureRequests(llm, new GoogleGenAI({ apiKey: 'test-key' }));

        const result = await llm.ChatCompletion(ToolParams(QueryWriterThirdRequest('gemini-api:gemini-3.8-flash')));

        expect(result.success).toBe(true);
        const contents = sent[0].contents as Content[];
        expect(TurnProblems(contents)).toEqual([]);
        expect(contents.map((c) => c.role)).toEqual(['user', 'model', 'user', 'model', 'user', 'user']);
        expect(contents[5].parts).toEqual([{ text: 'Turn 3 of 10.' }]);
    });

    it('keeps a trailing assistant turn as a model turn and asks the model to continue', async () => {
        const llm = new GeminiLLM('test-key');
        const sent = CaptureRequests(llm, new GoogleGenAI({ apiKey: 'test-key' }));
        const messages: ChatMessage[] = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Hi' }, { role: 'assistant', content: 'Hello.' }];

        await llm.ChatCompletion(ToolParams(messages));

        const contents = WithoutCacheAnchor(sent[0].contents as Content[]);
        expect(contents.map((c) => c.role)).toEqual(['user', 'model', 'user']);
        expect(contents[1].parts).toEqual([{ text: 'Hello.' }]);
        expect(contents[2].parts).toEqual([{ text: GEMINI_TRAILING_USER_TURN_TEXT }]);
    });

    it('drops an empty assistant turn instead of sending an empty model turn', async () => {
        const llm = new GeminiLLM('test-key');
        const sent = CaptureRequests(llm, new GoogleGenAI({ apiKey: 'test-key' }));
        const messages: ChatMessage[] = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Hi' }, { role: 'assistant', content: '' }, { role: 'user', content: 'Still there?' }];

        await llm.ChatCompletion(ToolParams(messages));

        const contents = WithoutCacheAnchor(sent[0].contents as Content[]);
        expect(TurnProblems(contents)).toEqual([]);
        // The two user messages stay apart behind a separator model turn (a cache boundary), not an empty one.
        expect(contents.map((c) => c.role)).toEqual(['user', 'model', 'user']);
        expect(contents[1].parts).toEqual([{ text: GEMINI_USER_TURN_SEPARATOR_TEXT }]);
    });
});

describe('GeminiLLM — the prompt-cache anchor', () => {
    it('opens every request with the fixed user turn and a separator, so two calls of one loop share it', async () => {
        const llm = new GeminiLLM('test-key');
        const sent = CaptureRequests(llm, new GoogleGenAI({ apiKey: 'test-key' }));
        // A loop's first call carries only per-turn state; its second call replaces that state.
        await llm.ChatCompletion(ToolParams([{ role: 'system', content: 'sys' }, { role: 'user', content: 'Turn 1 of 10.' }]));
        await llm.ChatCompletion(ToolParams([
            { role: 'system', content: 'sys' },
            { role: 'user', content: '[Action results] 42 rows' },
            { role: 'user', content: 'Turn 2 of 10.' },
        ]));

        const [first, second] = sent.map((r) => r.contents as Content[]);
        const anchor = [{ role: 'user', parts: [{ text: GEMINI_LEADING_USER_TURN_TEXT }] }, { role: 'model', parts: [{ text: GEMINI_USER_TURN_SEPARATOR_TEXT }] }];
        expect(first.slice(0, 2)).toEqual(anchor);
        expect(second.slice(0, 2)).toEqual(anchor);
        expect(first.map((c) => c.role)).toEqual(['user', 'model', 'user']);
    });

    it('does not add it again when the conversation already opens with the fixed turn', async () => {
        const llm = new GeminiLLM('test-key');
        const sent = CaptureRequests(llm, new GoogleGenAI({ apiKey: 'test-key' }));
        // Opens with a model turn, so the driver puts the fixed user turn first itself.
        await llm.ChatCompletion(ToolParams([{ role: 'system', content: 'sys' }, { role: 'assistant', content: 'Hello.' }, { role: 'user', content: 'Hi' }]));

        const contents = sent[0].contents as Content[];
        expect(contents.filter((c) => (c.parts ?? []).some((p) => p.text === GEMINI_LEADING_USER_TURN_TEXT))).toHaveLength(1);
        expect(contents[0].parts).toEqual([{ text: GEMINI_LEADING_USER_TURN_TEXT }]);
    });
});

describe('GeminiLLM — an empty user message', () => {
    it('is dropped, so the request never ends on the anchor model turn (Gemini rejects that)', async () => {
        const llm = new GeminiLLM('test-key');
        const sent = CaptureRequests(llm, new GoogleGenAI({ apiKey: 'test-key' }));
        // A prompt that renders everything into the system message and sends an empty user message.
        await llm.ChatCompletion(ToolParams([{ role: 'system', content: 'sys' }, { role: 'user', content: '' }]));

        const contents = sent[0].contents as Content[];
        const last = contents[contents.length - 1];
        expect(last.role).toBe('user');
        expect((last.parts ?? []).some((p) => !!p.text)).toBe(true);
        expect(TurnProblems(contents)).toEqual([]);
    });
});

describe('GeminiLLM — trailing volatile runtime state', () => {
    it('merges a volatileState message into the preceding user question instead of inserting a synthetic OK model turn', async () => {
        const llm = new GeminiLLM('test-key');
        const sent = CaptureRequests(llm, new GoogleGenAI({ apiKey: 'test-key' }));
        const messages: ChatMessage[] = [
            { role: 'system', content: 'You are an investigation loop agent.' },
            { role: 'user', content: 'Earlier question' },
            { role: 'assistant', content: 'Earlier answer' },
            { role: 'user', content: 'can I show my horse in VRH ranch conformation if I do not ride it' },
            { role: 'user', content: '<mj-runtime-state>{"RetrievedContent":[]}</mj-runtime-state>', metadata: { volatileState: true, turnAdded: 0 } },
        ];

        const params = new ChatParams();
        params.model = 'gemini-3.5-flash-lite';
        params.messages = messages;
        await llm.ChatCompletion(params);

        const contents = WithoutCacheAnchor(sent[0].contents as Content[]);
        expect(TurnProblems(contents)).toEqual([]);
        expect(contents.map((c) => c.role)).toEqual(['user', 'model', 'user']);
        expect(contents[2].parts).toEqual([
            { text: 'can I show my horse in VRH ranch conformation if I do not ride it' },
            { text: '<mj-runtime-state>{"RetrievedContent":[]}</mj-runtime-state>' },
        ]);
        expect(contents.some((c) => c.role === 'model' && (c.parts ?? []).some((p) => p.text === GEMINI_USER_TURN_SEPARATOR_TEXT))).toBe(false);
    });

    it('also merges volatileState into the preceding user question on the streaming path', async () => {
        const llm = new GeminiLLM('test-key');
        const client = new GoogleGenAI({ apiKey: 'test-key' });
        const sent: GenerateContentParameters[] = [];
        client.models.generateContentStream = async (req: GenerateContentParameters) => {
            sent.push(req);
            return (async function* () {
                yield { candidates: [{ content: { role: 'model', parts: [{ text: '{}' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 } };
            })() as never;
        };
        (llm as unknown as { _gemini: GoogleGenAI })._gemini = client;

        const params = new ChatParams();
        params.model = 'gemini-3.5-flash-lite';
        params.streaming = true;
        params.streamingCallbacks = { OnContent: () => {}, OnComplete: () => {} };
        params.messages = [
            { role: 'system', content: 'sys' },
            { role: 'user', content: 'First question' },
            { role: 'assistant', content: 'First answer' },
            { role: 'user', content: 'Follow-up question' },
            { role: 'user', content: '<mj-runtime-state>state</mj-runtime-state>', metadata: { volatileState: true } },
        ];
        await llm.ChatCompletion(params);

        const contents = WithoutCacheAnchor(sent[0].contents as Content[]);
        expect(contents.map((c) => c.role)).toEqual(['user', 'model', 'user']);
        expect(contents[2].parts).toEqual([
            { text: 'Follow-up question' },
            { text: '<mj-runtime-state>state</mj-runtime-state>' },
        ]);
    });

    it('still keeps a volatileState message separate after a functionResponse turn (Vertex AI compatibility)', async () => {
        const llm = new GeminiLLM('test-key');
        const sent = CaptureRequests(llm, new GoogleGenAI({ apiKey: 'test-key' }));
        const signed = { thoughtSignature: 'c2lnLTE=', thoughtSignatureOrigin: 'gemini-api:gemini-3.8-flash' };
        const messages: ChatMessage[] = [
            { role: 'system', content: 'sys' },
            { role: 'user', content: 'Question' },
            { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'run_query', arguments: { sql: 'SELECT 1' }, providerMetadata: signed }] },
            { role: 'tool', content: [{ type: 'tool_result', toolCallId: 'c1', toolName: 'run_query', content: '[{"n":1}]' }] },
            { role: 'user', content: '<mj-runtime-state>state</mj-runtime-state>', metadata: { volatileState: true } },
        ];

        await llm.ChatCompletion(ToolParams(messages));

        const contents = WithoutCacheAnchor(sent[0].contents as Content[]);
        expect(TurnProblems(contents)).toEqual([]);
        expect(contents.map((c) => c.role)).toEqual(['user', 'model', 'user', 'user']);
        expect(contents[3].parts).toEqual([{ text: '<mj-runtime-state>state</mj-runtime-state>' }]);
    });

    it('still separates consecutive non-volatile user messages with the cache-boundary separator', async () => {
        const llm = new GeminiLLM('test-key');
        const sent = CaptureRequests(llm, new GoogleGenAI({ apiKey: 'test-key' }));
        const messages: ChatMessage[] = [
            { role: 'system', content: 'sys' },
            { role: 'user', content: 'Initial user question' },
            { role: 'user', content: '[Action result 1]' },
            { role: 'user', content: '<mj-runtime-state>state</mj-runtime-state>', metadata: { volatileState: true } },
        ];

        const params = new ChatParams();
        params.model = 'gemini-3.8-flash';
        params.messages = messages;
        await llm.ChatCompletion(params);

        const contents = WithoutCacheAnchor(sent[0].contents as Content[]);
        expect(contents.map((c) => c.role)).toEqual(['user', 'model', 'user']);
        expect(contents[0].parts).toEqual([{ text: 'Initial user question' }]);
        expect(contents[1].parts).toEqual([{ text: GEMINI_USER_TURN_SEPARATOR_TEXT }]);
        expect(contents[2].parts).toEqual([
            { text: '[Action result 1]' },
            { text: '<mj-runtime-state>state</mj-runtime-state>' },
        ]);
    });

    it('merges untagged <mj-runtime-state> and <mj-agent-specialization> user messages without requiring metadata.volatileState', async () => {
        const llm = new GeminiLLM('test-key');
        const sent = CaptureRequests(llm, new GoogleGenAI({ apiKey: 'test-key' }));

        for (const tagBody of [
            '<mj-runtime-state>{"step":1}</mj-runtime-state>',
            '  \n<mj-agent-specialization># Specialist</mj-agent-specialization>\n<mj-runtime-state>state</mj-runtime-state>',
        ]) {
            const params = new ChatParams();
            params.model = 'gemini-3.5-flash-lite';
            params.messages = [
                { role: 'system', content: 'sys' },
                { role: 'user', content: 'Can I show my horse?' },
                { role: 'user', content: tagBody },
            ];
            await llm.ChatCompletion(params);
        }

        expect(sent).toHaveLength(2);
        for (const req of sent) {
            const contents = WithoutCacheAnchor(req.contents as Content[]);
            expect(TurnProblems(contents)).toEqual([]);
            expect(contents.map((c) => c.role)).toEqual(['user']);
            expect(contents[0].parts).toHaveLength(2);
        }
    });

    it('respects explicit metadata.volatileState=false even when content starts with <mj-runtime-state>', async () => {
        const llm = new GeminiLLM('test-key');
        const sent = CaptureRequests(llm, new GoogleGenAI({ apiKey: 'test-key' }));
        const params = new ChatParams();
        params.model = 'gemini-3.5-flash-lite';
        params.messages = [
            { role: 'system', content: 'sys' },
            { role: 'user', content: 'First user turn' },
            { role: 'user', content: '<mj-runtime-state>literal user text</mj-runtime-state>', metadata: { volatileState: false } },
        ];
        await llm.ChatCompletion(params);

        const contents = WithoutCacheAnchor(sent[0].contents as Content[]);
        expect(contents.map((c) => c.role)).toEqual(['user', 'model', 'user']);
        expect(contents[1].parts).toEqual([{ text: GEMINI_USER_TURN_SEPARATOR_TEXT }]);
    });

    it('merges multimodal volatileState messages after plain user text and keeps them separate after functionResponse', async () => {
        const llm = new GeminiLLM('test-key');
        const sent = CaptureRequests(llm, new GoogleGenAI({ apiKey: 'test-key' }));
        const multimodalVolatile: ChatMessage = {
            role: 'user',
            content: [
                { type: 'image_url', content: 'data:image/png;base64,AAAA', mimeType: 'image/png' },
                { type: 'text', content: '<mj-runtime-state>state</mj-runtime-state>' },
            ],
            metadata: { volatileState: true },
        };

        // After plain user question: merged into single user turn
        const plainParams = new ChatParams();
        plainParams.model = 'gemini-3.5-flash-lite';
        plainParams.messages = [
            { role: 'system', content: 'sys' },
            { role: 'user', content: 'What is in this chart?' },
            multimodalVolatile,
        ];
        await llm.ChatCompletion(plainParams);

        const merged = WithoutCacheAnchor(sent[0].contents as Content[]);
        expect(merged.map((c) => c.role)).toEqual(['user']);
        expect(merged[0].parts).toHaveLength(3);

        // After functionResponse: kept separate for Vertex AI compatibility
        const signed = { thoughtSignature: 'c2lnLTE=', thoughtSignatureOrigin: 'gemini-api:gemini-3.8-flash' };
        await llm.ChatCompletion(ToolParams([
            { role: 'system', content: 'sys' },
            { role: 'user', content: 'Question' },
            { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'run_query', arguments: {}, providerMetadata: signed }] },
            { role: 'tool', content: [{ type: 'tool_result', toolCallId: 'c1', toolName: 'run_query', content: 'ok' }] },
            multimodalVolatile,
        ]));

        const afterTool = WithoutCacheAnchor(sent[1].contents as Content[]);
        expect(TurnProblems(afterTool)).toEqual([]);
        expect(afterTool.map((c) => c.role)).toEqual(['user', 'model', 'user', 'user']);
        expect(afterTool[3].parts).toHaveLength(2);
    });

    it('drops a preceding empty user turn and merges consecutive volatileState turns cleanly', async () => {
        const llm = new GeminiLLM('test-key');
        const sent = CaptureRequests(llm, new GoogleGenAI({ apiKey: 'test-key' }));

        const afterEmpty = new ChatParams();
        afterEmpty.model = 'gemini-3.5-flash-lite';
        afterEmpty.messages = [
            { role: 'system', content: 'sys' },
            { role: 'user', content: '' },
            { role: 'user', content: '<mj-runtime-state>state</mj-runtime-state>', metadata: { volatileState: true } },
        ];
        await llm.ChatCompletion(afterEmpty);

        const emptyContents = WithoutCacheAnchor(sent[0].contents as Content[]);
        expect(TurnProblems(emptyContents)).toEqual([]);
        expect(emptyContents.map((c) => c.role)).toEqual(['user']);
        expect(emptyContents[0].parts).toEqual([{ text: '<mj-runtime-state>state</mj-runtime-state>' }]);

        const appendOnly = new ChatParams();
        appendOnly.model = 'gemini-3.5-flash-lite';
        appendOnly.messages = [
            { role: 'system', content: 'sys' },
            { role: 'user', content: 'User question' },
            { role: 'user', content: '<mj-runtime-state>turn 1</mj-runtime-state>', metadata: { volatileState: true, turnAdded: 1 } },
            { role: 'user', content: '<mj-runtime-state>turn 2</mj-runtime-state>', metadata: { volatileState: true, turnAdded: 2 } },
        ];
        await llm.ChatCompletion(appendOnly);

        const appendContents = WithoutCacheAnchor(sent[1].contents as Content[]);
        expect(TurnProblems(appendContents)).toEqual([]);
        expect(appendContents.map((c) => c.role)).toEqual(['user']);
        expect(appendContents[0].parts).toEqual([
            { text: 'User question' },
            { text: '<mj-runtime-state>turn 1</mj-runtime-state>' },
            { text: '<mj-runtime-state>turn 2</mj-runtime-state>' },
        ]);
    });
});
