import { BaseLLM, ChatMessageRole, ChatParams, ErrorAnalyzer } from '@memberjunction/ai';
import { MJGlobal } from '@memberjunction/global';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AntigravityHarnessLLM } from '../AntigravityHarnessLLM.js';
import { BaseHarnessLLM } from '../BaseHarnessLLM.js';
import { ClaudeCodeHarnessLLM } from '../ClaudeCodeHarnessLLM.js';
import { CliProcessPool } from '../CliProcessPool.js';
import { CodexHarnessLLM } from '../CodexHarnessLLM.js';
import { ClassifyCliFailure, CliHarnessQuotaError, CliHarnessUnavailableError } from '../errors.js';
import { GrokHarnessLLM } from '../GrokHarnessLLM.js';
import type { CliInvocationSpec, CliProcessResult, CliProcessRunner } from '../types.js';

function createMockRunner(options: {
    OneShotResult?: Partial<CliProcessResult>;
    OneShotError?: Error;
    StreamLines?: string[];
    StreamResult?: Partial<CliProcessResult>;
}): { Runner: CliProcessRunner; Specs: CliInvocationSpec[] } {
    const specs: CliInvocationSpec[] = [];
    const runner: CliProcessRunner = {
        RunOneShot: async (spec: CliInvocationSpec): Promise<CliProcessResult> => {
            specs.push(spec);
            if (options.OneShotError) {
                throw options.OneShotError;
            }
            return {
                ExitCode: 0,
                Signal: null,
                Stdout: '',
                Stderr: '',
                TimedOut: false,
                ...options.OneShotResult,
            };
        },
        RunStream: async (
            spec: CliInvocationSpec,
            onLine: (line: string) => void
        ): Promise<CliProcessResult> => {
            specs.push(spec);
            for (const line of options.StreamLines ?? []) {
                onLine(line);
            }
            return {
                ExitCode: 0,
                Signal: null,
                Stdout: (options.StreamLines ?? []).join('\n'),
                Stderr: '',
                TimedOut: false,
                ...options.StreamResult,
            };
        },
    };
    return { Runner: runner, Specs: specs };
}

function makeParams(model: string, userText: string, options?: Partial<ChatParams>): ChatParams {
    const params = new ChatParams();
    params.model = model;
    params.effortLevel = options?.effortLevel;
    params.streaming = options?.streaming ?? false;
    params.streamingCallbacks = options?.streamingCallbacks;
    params.messages = options?.messages ?? [
        { role: ChatMessageRole.system, content: 'Be concise.' },
        { role: ChatMessageRole.user, content: userText },
    ];
    return params;
}

describe('CLI Harness LLM Subclasses', () => {
    const originalEnv = { ...process.env };

    afterEach(() => {
        for (const key of Object.keys(process.env)) {
            if (!(key in originalEnv)) {
                delete process.env[key];
            }
        }
        Object.assign(process.env, originalEnv);
    });

    describe('ClassFactory registration & static capability flags', () => {
        it.each([
            ['AntigravityHarnessLLM', AntigravityHarnessLLM, true],
            ['ClaudeCodeHarnessLLM', ClaudeCodeHarnessLLM, false],
            ['CodexHarnessLLM', CodexHarnessLLM, false],
            ['GrokHarnessLLM', GrokHarnessLLM, false],
        ] as const)(
            'registers %s on BaseLLM with RequiresAPIKey=false and RequiresExplicitVendorOptIn=true',
            (driverClass, expectedCtor, expectedWarmPooling) => {
                const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseLLM>(
                    BaseLLM,
                    driverClass,
                    ''
                );
                expect(instance).toBeInstanceOf(expectedCtor);
                expect(instance).toBeInstanceOf(BaseHarnessLLM);
                expect(expectedCtor.RequiresAPIKey).toBe(false);
                expect(expectedCtor.RequiresExplicitVendorOptIn).toBe(true);
                expect(instance!.RequiresAPIKey).toBe(false);
                expect(instance!.RequiresExplicitVendorOptIn).toBe(true);
                expect((instance as BaseHarnessLLM).SupportsWarmPooling).toBe(expectedWarmPooling);
            }
        );
    });

    describe('AntigravityHarnessLLM', () => {
        it('builds verified one-shot argv with -p immediately before prompt, effort mapping, and JSON parsing', async () => {
            const { Runner, Specs } = createMockRunner({
                OneShotResult: {
                    Stdout: JSON.stringify({
                        response: 'Antigravity answer',
                        model: 'gemini-4-neon',
                        usage_metadata: { prompt_token_count: 120, candidates_token_count: 45 },
                    }),
                },
            });

            const llm = new AntigravityHarnessLLM(
                JSON.stringify({ WarmPoolEnabled: false }),
                Runner,
                CliProcessPool.CreateIsolated()
            );
            const result = await llm.ChatCompletion(makeParams('gemini-4-neon', 'Explain MJ', { effortLevel: '80' }));

            expect(result.success).toBe(true);
            expect(result.data.choices[0].message.content).toBe('Antigravity answer');
            expect(result.data.usage?.promptTokens).toBe(120);
            expect(result.data.usage?.completionTokens).toBe(45);

            const spec = Specs[0];
            expect(spec.Command).toBe('agy');
            expect(spec.Args.slice(0, 7)).toEqual([
                '--mode',
                'plan',
                '--disable-slash-commands',
                '--output-format',
                'json',
                '--model',
                'gemini-4-neon',
            ]);
            expect(spec.Args).toContain('--effort');
            expect(spec.Args[spec.Args.indexOf('--effort') + 1]).toBe('high');
            // Critical invariant: `-p` must be the penultimate arg with the prompt immediately after it
            expect(spec.Args[spec.Args.length - 2]).toBe('-p');
            expect(spec.Args[spec.Args.length - 1]).toContain('Explain MJ');
            expect(spec.Stdin).toBeUndefined();
        });

        it('switches oversized prompts (>64 KiB) to stream-json stdin handoff', async () => {
            const hugePrompt = 'X'.repeat(70 * 1024);
            const { Runner, Specs } = createMockRunner({
                OneShotResult: {
                    Stdout: [
                        JSON.stringify({ type: 'step_update', step_update: { step_type: 'agent_response', text_delta: 'Handled huge prompt' } }),
                        JSON.stringify({ type: 'result', usage_metadata: { prompt_token_count: 5000, candidates_token_count: 10 } }),
                    ].join('\n'),
                },
            });

            const llm = new AntigravityHarnessLLM(
                JSON.stringify({ WarmPoolEnabled: false }),
                Runner,
                CliProcessPool.CreateIsolated()
            );
            const result = await llm.ChatCompletion(makeParams('gemini-4-carbon', hugePrompt));

            expect(result.success).toBe(true);
            expect(result.data.choices[0].message.content).toBe('Handled huge prompt');
            const spec = Specs[0];
            expect(spec.Args).toContain('--input-format');
            expect(spec.Args).toContain('stream-json');
            expect(spec.Args[spec.Args.length - 2]).toBe('-p');
            expect(spec.Args[spec.Args.length - 1]).toBe('');
            expect(spec.Stdin).toBeDefined();
            const parsedStdin = JSON.parse(spec.Stdin!.trim()) as { event: string; message: { content: string } };
            expect(parsedStdin.event).toBe('user');
            expect(parsedStdin.message.content).toContain(hugePrompt);
        });

        it('streams step_update & usage events and invokes OnContent callbacks', async () => {
            const { Runner } = createMockRunner({
                StreamLines: [
                    JSON.stringify({ type: 'step_update', step_update: { step_type: 'agent_response', text_delta: 'Hello ' } }),
                    JSON.stringify({ type: 'step_update', step_update: { step_type: 'agent_response', text_delta: 'Sage!' } }),
                    JSON.stringify({ type: 'usage', usage_metadata: { prompt_token_count: 33, candidates_token_count: 7 } }),
                    JSON.stringify({ type: 'result', result: { response: 'Hello Sage!' } }),
                ],
            });
            const chunks: string[] = [];
            const onComplete = vi.fn();

            const llm = new AntigravityHarnessLLM('', Runner, CliProcessPool.CreateIsolated());
            const result = await llm.ChatCompletion(makeParams('gemini-4-hydrogen', 'Say hi', {
                streaming: true,
                streamingCallbacks: {
                    OnContent: (chunk, done) => {
                        if (!done && chunk) chunks.push(chunk);
                    },
                    OnComplete: onComplete,
                },
            }));

            expect(result.success).toBe(true);
            expect(chunks).toEqual(['Hello ', 'Sage!']);
            expect(result.data.choices[0].message.content).toBe('Hello Sage!');
            expect(result.data.usage?.promptTokens).toBe(33);
            expect(result.data.usage?.completionTokens).toBe(7);
            expect(onComplete).toHaveBeenCalledTimes(1);
        });

        it('strips Gemini/Google/Antigravity API keys and applies HOME / XDG_CONFIG_HOME slot isolation', async () => {
            process.env['GEMINI_API_KEY'] = 'secret-gemini';
            process.env['GOOGLE_API_KEY'] = 'secret-google';
            process.env['ANTIGRAVITY_API_KEY'] = 'secret-agy';

            const { Runner, Specs } = createMockRunner({
                OneShotResult: { Stdout: JSON.stringify({ response: 'isolated-ok' }) },
            });

            const llm = new AntigravityHarnessLLM(
                JSON.stringify({
                    WarmPoolEnabled: false,
                    HomeDir: '/tmp/slot-a',
                    XdgConfigHome: '/tmp/slot-a/.config',
                    EnvOverrides: { CUSTOM_SLOT_TAG: 'slot-a' },
                }),
                Runner,
                CliProcessPool.CreateIsolated()
            );

            await llm.ChatCompletion(makeParams('claude-opus-5-5', 'ping'));

            const env = Specs[0].Env;
            expect(env['GEMINI_API_KEY']).toBeUndefined();
            expect(env['GOOGLE_API_KEY']).toBeUndefined();
            expect(env['ANTIGRAVITY_API_KEY']).toBeUndefined();
            expect(env['HOME']).toBe('/tmp/slot-a');
            expect(env['XDG_CONFIG_HOME']).toBe('/tmp/slot-a/.config');
            expect(env['CUSTOM_SLOT_TAG']).toBe('slot-a');
        });

        it('maps effort-agnostic APIName + dynamic effortLevel (low/medium/high/xhigh/omitted) and normalizes pre-suffixed slugs gracefully', async () => {
            const { Runner, Specs } = createMockRunner({
                OneShotResult: { Stdout: JSON.stringify({ response: 'ok' }) },
            });
            const llm = new AntigravityHarnessLLM(
                JSON.stringify({ WarmPoolEnabled: false }),
                Runner,
                CliProcessPool.CreateIsolated()
            );

            // 1. Base model with omitted effortLevel -> no --effort flag
            await llm.ChatCompletion(makeParams('gemini-4-neon', 'a'));
            expect(Specs[0].Args[Specs[0].Args.indexOf('--model') + 1]).toBe('gemini-4-neon');
            expect(Specs[0].Args).not.toContain('--effort');

            // 2. Base model with numeric low / medium / xhigh effortLevel
            await llm.ChatCompletion(makeParams('gemini-4-hydrogen', 'b', { effortLevel: '20' }));
            expect(Specs[1].Args[Specs[1].Args.indexOf('--model') + 1]).toBe('gemini-4-hydrogen');
            expect(Specs[1].Args[Specs[1].Args.indexOf('--effort') + 1]).toBe('low');

            await llm.ChatCompletion(makeParams('gemini-4-carbon', 'c', { effortLevel: '50' }));
            expect(Specs[2].Args[Specs[2].Args.indexOf('--model') + 1]).toBe('gemini-4-carbon');
            expect(Specs[2].Args[Specs[2].Args.indexOf('--effort') + 1]).toBe('medium');

            await llm.ChatCompletion(makeParams('gemini-4-neon', 'd', { effortLevel: '95' }));
            expect(Specs[3].Args[Specs[3].Args.indexOf('--model') + 1]).toBe('gemini-4-neon');
            expect(Specs[3].Args[Specs[3].Args.indexOf('--effort') + 1]).toBe('xhigh');

            // 3. Pre-suffixed slug without explicit effortLevel extracts base model + suffix effort
            await llm.ChatCompletion(makeParams('claude-opus-5-5-high', 'e'));
            expect(Specs[4].Args[Specs[4].Args.indexOf('--model') + 1]).toBe('claude-opus-5-5');
            expect(Specs[4].Args[Specs[4].Args.indexOf('--effort') + 1]).toBe('high');

            // 4. Pre-suffixed slug with explicit effortLevel lets explicit effortLevel win
            await llm.ChatCompletion(makeParams('gemini-4-neon-high', 'f', { effortLevel: 'low' }));
            expect(Specs[5].Args[Specs[5].Args.indexOf('--model') + 1]).toBe('gemini-4-neon');
            expect(Specs[5].Args[Specs[5].Args.indexOf('--effort') + 1]).toBe('low');
        });
    });

    describe('ClaudeCodeHarnessLLM', () => {
        it('builds stateless --no-session-persistence --tools "" argv with stdin prompt and parses JSON output', async () => {
            process.env['ANTHROPIC_API_KEY'] = 'sk-ant-should-be-stripped';
            const { Runner, Specs } = createMockRunner({
                OneShotResult: {
                    Stdout: JSON.stringify({
                        type: 'result',
                        result: 'Opus 5.5 answer',
                        is_error: false,
                        usage: { input_tokens: 200, output_tokens: 80 },
                    }),
                },
            });

            const llm = new ClaudeCodeHarnessLLM(
                JSON.stringify({ ClaudeConfigDir: '/tmp/claude-slot-1', HomeDir: '/tmp/home-1' }),
                Runner,
                CliProcessPool.CreateIsolated()
            );
            const result = await llm.ChatCompletion(makeParams('claude-opus-5-5', 'Summarize architecture', { effortLevel: '90' }));

            expect(result.success).toBe(true);
            expect(result.data.choices[0].message.content).toBe('Opus 5.5 answer');
            expect(result.data.usage?.promptTokens).toBe(200);
            expect(result.data.usage?.completionTokens).toBe(80);

            const spec = Specs[0];
            expect(spec.Command).toBe('claude');
            expect(spec.Args).toEqual([
                '-p',
                '--output-format',
                'json',
                '--tools',
                '',
                '--no-session-persistence',
                '--model',
                'claude-opus-5-5',
                '--effort',
                'high',
                '--system-prompt',
                'Be concise.',
            ]);
            expect(spec.Stdin).toBe('Summarize architecture');
            expect(spec.Env['ANTHROPIC_API_KEY']).toBeUndefined();
            expect(spec.Env['CLAUDE_CONFIG_DIR']).toBe('/tmp/claude-slot-1');
            expect(spec.Env['HOME']).toBe('/tmp/home-1');
        });

        it('streams stream-json events with --verbose and forwards deltas via OnContent without duplicating summary assistant event', async () => {
            const { Runner, Specs } = createMockRunner({
                StreamLines: [
                    JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'Part 1 ' } }),
                    JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'Part 2' } }),
                    JSON.stringify({ type: 'assistant', message: { model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Part 1 Part 2' }] } }),
                    JSON.stringify({ type: 'result', result: 'Part 1 Part 2', is_error: false, usage: { input_tokens: 40, output_tokens: 15 } }),
                ],
            });
            const received: string[] = [];

            const llm = new ClaudeCodeHarnessLLM('', Runner, CliProcessPool.CreateIsolated());
            const result = await llm.ChatCompletion(makeParams('claude-opus-5-5', 'stream test', {
                streaming: true,
                streamingCallbacks: {
                    OnContent: (chunk, done) => {
                        if (!done && chunk) received.push(chunk);
                    },
                },
            }));

            expect(Specs[0].Args).toContain('--verbose');
            expect(Specs[0].Args).toContain('stream-json');
            expect(result.success).toBe(true);
            expect(received).toEqual(['Part 1 ', 'Part 2']);
            expect(result.data.choices[0].message.content).toBe('Part 1 Part 2');
            expect(result.data.usage?.promptTokens).toBe(40);
            expect(result.data.usage?.completionTokens).toBe(15);
        });
    });

    describe('CodexHarnessLLM', () => {
        it('builds codex exec --json --sandbox read-only --skip-git-repo-check argv with stdin "-" and parses NDJSON', async () => {
            process.env['OPENAI_API_KEY'] = 'sk-openai-should-be-stripped';
            const { Runner, Specs } = createMockRunner({
                OneShotResult: {
                    Stdout: [
                        JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'Astra response' } }),
                        JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 150, output_tokens: 60 } }),
                    ].join('\n'),
                },
            });

            const llm = new CodexHarnessLLM(
                JSON.stringify({ CodexHome: '/tmp/codex-slot-2' }),
                Runner,
                CliProcessPool.CreateIsolated()
            );
            const result = await llm.ChatCompletion(makeParams('gpt-6.3-astra', 'Review diff'));

            expect(result.success).toBe(true);
            expect(result.data.choices[0].message.content).toBe('Astra response');
            expect(result.data.usage?.promptTokens).toBe(150);
            expect(result.data.usage?.completionTokens).toBe(60);

            const spec = Specs[0];
            expect(spec.Command).toBe('codex');
            expect(spec.Args).toEqual([
                'exec',
                '--json',
                '--sandbox',
                'read-only',
                '--skip-git-repo-check',
                '--model',
                'gpt-6.3-astra',
                '-',
            ]);
            expect(spec.Stdin).toContain('Review diff');
            expect(spec.Env['OPENAI_API_KEY']).toBeUndefined();
            expect(spec.Env['CODEX_HOME']).toBe('/tmp/codex-slot-2');
        });

        it('streams Codex NDJSON events via OnContent', async () => {
            const { Runner } = createMockRunner({
                StreamLines: [
                    JSON.stringify({ type: 'assistant_message', text: 'Chunk A ' }),
                    JSON.stringify({ type: 'agent_message', text: 'Chunk B' }),
                    JSON.stringify({ type: 'token_count', usage: { input_tokens: 22, output_tokens: 11 } }),
                    JSON.stringify({ type: 'task_complete', last_agent_message: 'Chunk A Chunk B' }),
                ],
            });
            const chunks: string[] = [];

            const llm = new CodexHarnessLLM('', Runner, CliProcessPool.CreateIsolated());
            const result = await llm.ChatCompletion(makeParams('gpt-6.3-astra', 'stream codex', {
                streaming: true,
                streamingCallbacks: {
                    OnContent: (chunk, done) => {
                        if (!done && chunk) chunks.push(chunk);
                    },
                },
            }));

            expect(result.success).toBe(true);
            expect(chunks).toEqual(['Chunk A ', 'Chunk B']);
            expect(result.data.usage?.promptTokens).toBe(22);
            expect(result.data.usage?.completionTokens).toBe(11);
        });
    });

    describe('GrokHarnessLLM', () => {
        it('builds grok argv with --tools "" and defaults high/max effort to xhigh for grok-4.7', async () => {
            process.env['XAI_API_KEY'] = 'xai-secret';
            process.env['GROK_API_KEY'] = 'grok-secret';
            const { Runner, Specs } = createMockRunner({
                OneShotResult: {
                    Stdout: JSON.stringify({
                        response: 'Grok 4.7 answer',
                        model: 'grok-4.7',
                        usage: { prompt_tokens: 90, completion_tokens: 30 },
                    }),
                },
            });

            const llm = new GrokHarnessLLM(
                JSON.stringify({ HomeDir: '/tmp/grok-home', XdgConfigHome: '/tmp/grok-xdg' }),
                Runner,
                CliProcessPool.CreateIsolated()
            );
            const result = await llm.ChatCompletion(makeParams('grok-4.7', 'Analyze metrics', { effortLevel: 'high' }));

            expect(result.success).toBe(true);
            expect(result.data.choices[0].message.content).toBe('Grok 4.7 answer');
            expect(result.data.usage?.promptTokens).toBe(90);
            expect(result.data.usage?.completionTokens).toBe(30);

            const spec = Specs[0];
            expect(spec.Command).toBe('grok');
            expect(spec.Args[0]).toBe('-p');
            expect(spec.Args[1]).toContain('Analyze metrics');
            expect(spec.Args.slice(2)).toEqual([
                '--model',
                'grok-4.7',
                '--reasoning-effort',
                'xhigh',
                '--tools',
                '',
                '--output-format',
                'json',
            ]);
            expect(spec.Env['XAI_API_KEY']).toBeUndefined();
            expect(spec.Env['GROK_API_KEY']).toBeUndefined();
            expect(spec.Env['HOME']).toBe('/tmp/grok-home');
            expect(spec.Env['XDG_CONFIG_HOME']).toBe('/tmp/grok-xdg');
        });

        it('hands oversized Grok prompts via stdin using -p - and streams stream-json deltas', async () => {
            const hugePrompt = 'G'.repeat(70 * 1024);
            const { Runner, Specs } = createMockRunner({
                StreamLines: [
                    JSON.stringify({ type: 'text_delta', delta: 'Grok ' }),
                    JSON.stringify({ type: 'text_delta', delta: 'streamed' }),
                    JSON.stringify({ type: 'result', response: 'Grok streamed', usage: { input_tokens: 55, output_tokens: 12 } }),
                ],
            });
            const chunks: string[] = [];

            const llm = new GrokHarnessLLM('', Runner, CliProcessPool.CreateIsolated());
            const result = await llm.ChatCompletion(makeParams('grok-4.7', hugePrompt, {
                effortLevel: 'low',
                streaming: true,
                streamingCallbacks: {
                    OnContent: (chunk, done) => {
                        if (!done && chunk) chunks.push(chunk);
                    },
                },
            }));

            expect(Specs[0].Args[0]).toBe('-p');
            expect(Specs[0].Args[1]).toBe('-');
            expect(Specs[0].Args).toContain('low');
            expect(Specs[0].Args).toContain('stream-json');
            expect(Specs[0].Stdin).toContain(hugePrompt);
            expect(result.success).toBe(true);
            expect(chunks).toEqual(['Grok ', 'streamed']);
            expect(result.data.usage?.promptTokens).toBe(55);
            expect(result.data.usage?.completionTokens).toBe(12);
        });
    });

    describe('Error classification & ErrorAnalyzer failover contract', () => {
        it('classifies ENOENT as CliHarnessUnavailableError with cli_not_installed and immediate vendor failover', async () => {
            const spawnErr: NodeJS.ErrnoException = Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' });
            const { Runner } = createMockRunner({ OneShotError: spawnErr });
            const llm = new ClaudeCodeHarnessLLM('', Runner, CliProcessPool.CreateIsolated());

            const result = await llm.ChatCompletion(makeParams('claude-opus-5-5', 'hello'));

            expect(result.success).toBe(false);
            expect(result.errorInfo?.errorType).toBe('ServiceUnavailable');
            expect(result.errorInfo?.severity).toBe('Retriable');
            expect(result.errorInfo?.canFailover).toBe(true);
            expect(result.errorInfo?.providerErrorCode).toBe('cli_not_installed');
            expect(result.errorInfo?.context?.skipVendorInFailover).toBe(true);
            expect(result.errorInfo?.context?.immediateFailover).toBe(true);
        });

        it('classifies unauthenticated CLI errors as CliHarnessUnavailableError with cli_not_authenticated', () => {
            const err = ClassifyCliFailure('Antigravity CLI', 1, 'Error: User is not logged in (401 Unauthorized)', '');
            expect(err).toBeInstanceOf(CliHarnessUnavailableError);
            expect(err.Reason).toBe('not_authenticated');

            const analyzed = ErrorAnalyzer.AnalyzeError(err, 'Antigravity CLI');
            expect(analyzed.errorType).toBe('ServiceUnavailable');
            expect(analyzed.canFailover).toBe(true);
            expect(analyzed.providerErrorCode).toBe('cli_not_authenticated');
            expect(analyzed.context?.skipVendorInFailover).toBe(true);
            expect(analyzed.context?.immediateFailover).toBe(true);
        });

        it('classifies 429 / quota exhausted errors as CliHarnessQuotaError with immediate failover and 0s retry delay', async () => {
            const { Runner } = createMockRunner({
                OneShotResult: {
                    ExitCode: 1,
                    Stderr: 'HTTP 429: Subscription usage limit reached — quota exceeded',
                },
            });
            const llm = new CodexHarnessLLM('', Runner, CliProcessPool.CreateIsolated());

            const result = await llm.ChatCompletion(makeParams('gpt-6.3-astra', 'hello'));

            expect(result.success).toBe(false);
            expect(result.errorInfo?.httpStatusCode).toBe(429);
            expect(result.errorInfo?.errorType).toBe('RateLimit');
            expect(result.errorInfo?.severity).toBe('Retriable');
            expect(result.errorInfo?.suggestedRetryDelaySeconds).toBe(0);
            expect(result.errorInfo?.canFailover).toBe(true);
            expect(result.errorInfo?.providerErrorCode).toBe('cli_quota_exhausted');
            expect(result.errorInfo?.context?.skipVendorInFailover).toBe(true);
            expect(result.errorInfo?.context?.immediateFailover).toBe(true);

            const direct = ClassifyCliFailure('Codex CLI', 1, 'rate limit exceeded (429)', '');
            expect(direct).toBeInstanceOf(CliHarnessQuotaError);
        });

        it('classifies subprocess timeouts as retriable NetworkError with cli_timeout', async () => {
            const { Runner } = createMockRunner({
                OneShotResult: {
                    ExitCode: null,
                    Signal: 'SIGTERM',
                    TimedOut: true,
                    Stderr: '',
                },
            });
            const llm = new GrokHarnessLLM('', Runner, CliProcessPool.CreateIsolated());

            const result = await llm.ChatCompletion(makeParams('grok-4.7', 'slow query'));

            expect(result.success).toBe(false);
            expect(result.errorInfo?.errorType).toBe('NetworkError');
            expect(result.errorInfo?.canFailover).toBe(true);
            expect(result.errorInfo?.providerErrorCode).toBe('cli_timeout');
        });
    });

    describe('Audit regression tests (noise-resilient JSON, 2x streaming dedupe, error classification, env stripping)', () => {
        it('P1-2: extracts single-line and multi-line JSON surrounded by banner noise on Claude, Antigravity, and Grok', async () => {
            const claudeNoisy = 'Warning: CLI update available\n{\n  "type": "result",\n  "result": "Clean Claude",\n  "is_error": false\n}\nGoodbye';
            const agyNoisy = '[info] loading workspace {default}\n{"response":"Clean Agy","model":"gemini-4-neon"}\nDone.';
            const grokNoisy = 'Notice: leader.sock connected\n{\n  "response": "Clean Grok",\n  "model": "grok-4.7"\n}';

            const claudeRes = await new ClaudeCodeHarnessLLM('', createMockRunner({ OneShotResult: { Stdout: claudeNoisy } }).Runner, CliProcessPool.CreateIsolated())
                .ChatCompletion(makeParams('claude-opus-5-5', 'hi'));
            const agyRes = await new AntigravityHarnessLLM(JSON.stringify({ WarmPoolEnabled: false }), createMockRunner({ OneShotResult: { Stdout: agyNoisy } }).Runner, CliProcessPool.CreateIsolated())
                .ChatCompletion(makeParams('gemini-4-neon', 'hi'));
            const grokRes = await new GrokHarnessLLM('', createMockRunner({ OneShotResult: { Stdout: grokNoisy } }).Runner, CliProcessPool.CreateIsolated())
                .ChatCompletion(makeParams('grok-4.7', 'hi'));

            expect(claudeRes.success).toBe(true);
            expect(claudeRes.data.choices[0].message.content).toBe('Clean Claude');
            expect(agyRes.success).toBe(true);
            expect(agyRes.data.choices[0].message.content).toBe('Clean Agy');
            expect(grokRes.success).toBe(true);
            expect(grokRes.data.choices[0].message.content).toBe('Clean Grok');
        });

        it('P1-2: noisy stdout with {"is_error":true,"error":"Rate limit exceeded"} triggers CliHarnessQuotaError instead of assistant text', async () => {
            const noisyQuotaStdout = 'CLI banner line\n{"is_error":true,"error":"Rate limit exceeded"}\n';

            const drivers = [
                new ClaudeCodeHarnessLLM('', createMockRunner({ OneShotResult: { Stdout: noisyQuotaStdout } }).Runner, CliProcessPool.CreateIsolated()),
                new AntigravityHarnessLLM(JSON.stringify({ WarmPoolEnabled: false }), createMockRunner({ OneShotResult: { Stdout: noisyQuotaStdout } }).Runner, CliProcessPool.CreateIsolated()),
                new GrokHarnessLLM('', createMockRunner({ OneShotResult: { Stdout: noisyQuotaStdout } }).Runner, CliProcessPool.CreateIsolated()),
            ];

            for (const llm of drivers) {
                const res = await llm.ChatCompletion(makeParams('test-model', 'hi'));
                expect(res.success).toBe(false);
                expect(res.errorInfo?.errorType).toBe('RateLimit');
                expect(res.errorInfo?.providerErrorCode).toBe('cli_quota_exhausted');
                const innerErr = (res.exception as { exception?: unknown } | null)?.exception ?? res.exception;
                expect(innerErr).toBeInstanceOf(CliHarnessQuotaError);
            }
        });

        it('P1-3: eliminates 2x streaming delta duplication when summary assistant/message event follows delta chunks on Claude & Antigravity', async () => {
            const claudeChunks: string[] = [];
            const claudeLlm = new ClaudeCodeHarnessLLM(
                '',
                createMockRunner({
                    StreamLines: [
                        JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hello ' } }),
                        JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'world' } }),
                        JSON.stringify({ type: 'assistant', message: { model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Hello world' }] } }),
                        JSON.stringify({ type: 'result', result: 'Hello world', is_error: false }),
                    ],
                }).Runner,
                CliProcessPool.CreateIsolated()
            );
            const claudeResult = await claudeLlm.ChatCompletion(makeParams('claude-opus-5-5', 'greet', {
                streaming: true,
                streamingCallbacks: { OnContent: (c, done) => { if (!done && c) claudeChunks.push(c); } },
            }));
            expect(claudeResult.success).toBe(true);
            expect(claudeChunks).toEqual(['Hello ', 'world']);
            expect(claudeResult.data.choices[0].message.content).toBe('Hello world');

            const agyChunks: string[] = [];
            const agyLlm = new AntigravityHarnessLLM(
                '',
                createMockRunner({
                    StreamLines: [
                        JSON.stringify({ type: 'step_update', step_update: { step_type: 'agent_response', text_delta: 'Hello ' } }),
                        JSON.stringify({ type: 'step_update', step_update: { step_type: 'agent_response', text_delta: 'world' } }),
                        JSON.stringify({ type: 'assistant', model: 'gemini-4-neon', text: 'Hello world' }),
                        JSON.stringify({ type: 'result', result: { response: 'Hello world' } }),
                    ],
                }).Runner,
                CliProcessPool.CreateIsolated()
            );
            const agyResult = await agyLlm.ChatCompletion(makeParams('gemini-4-neon', 'greet', {
                streaming: true,
                streamingCallbacks: { OnContent: (c, done) => { if (!done && c) agyChunks.push(c); } },
            }));
            expect(agyResult.success).toBe(true);
            expect(agyChunks).toEqual(['Hello ', 'world']);
            expect(agyResult.data.choices[0].message.content).toBe('Hello world');
        });

        it('P1-6: classifies explicit timeout despite non-empty stderr, avoids false 429 matches, and scopes ENOENT to spawnError or exitCode 127', () => {
            // Explicit timedOut=true overrides warning/auth/ENOENT text in stderr
            const timeoutErr = ClassifyCliFailure(
                'Grok Build CLI',
                null,
                'WARN: unauthorized plugin skipped; ENOENT optional cache file',
                '',
                undefined,
                true
            );
            expect(timeoutErr.Reason).toBe('timeout');
            expect(timeoutErr.errorInfo.errorType).toBe('NetworkError');
            expect(timeoutErr.errorInfo.providerErrorCode).toBe('cli_timeout');

            // Unbounded 429 substrings ("duration_ms": 1429 or UUID containing 429) must NOT trigger CliHarnessQuotaError
            const durationErr = ClassifyCliFailure('Codex CLI', 1, '', '{"duration_ms": 1429, "request_id": "a429b-1111"}');
            expect(durationErr).not.toBeInstanceOf(CliHarnessQuotaError);
            expect(durationErr.Reason).toBe('process_error');

            // Exit code 1 with ENOENT file-open error is process_error, NOT not_installed
            const fileEnoent = ClassifyCliFailure('Claude Code CLI', 1, "ENOENT: no such file or directory, open '/tmp/foo'", '');
            expect(fileEnoent.Reason).toBe('process_error');
            expect(fileEnoent).not.toBeInstanceOf(CliHarnessUnavailableError);

            // Exit code 127 with no such file or directory IS not_installed
            const exit127 = ClassifyCliFailure('Claude Code CLI', 127, '/bin/sh: claude: no such file or directory', '');
            expect(exit127.Reason).toBe('not_installed');
            expect(exit127).toBeInstanceOf(CliHarnessUnavailableError);
        });

        it('P2-8: strips CODEX_API_KEY in CodexHarnessLLM and ANTHROPIC_AUTH_TOKEN in ClaudeCodeHarnessLLM', async () => {
            process.env['CODEX_API_KEY'] = 'codex-secret';
            process.env['ANTHROPIC_AUTH_TOKEN'] = 'anthropic-auth-token';

            const codexRunner = createMockRunner({
                OneShotResult: { Stdout: JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'ok' } }) },
            });
            await new CodexHarnessLLM('', codexRunner.Runner, CliProcessPool.CreateIsolated())
                .ChatCompletion(makeParams('gpt-6.3-astra', 'ping'));
            expect(codexRunner.Specs[0].Env['CODEX_API_KEY']).toBeUndefined();

            const claudeRunner = createMockRunner({
                OneShotResult: { Stdout: JSON.stringify({ type: 'result', result: 'ok', is_error: false }) },
            });
            await new ClaudeCodeHarnessLLM('', claudeRunner.Runner, CliProcessPool.CreateIsolated())
                .ChatCompletion(makeParams('claude-opus-5-5', 'ping'));
            expect(claudeRunner.Specs[0].Env['ANTHROPIC_AUTH_TOKEN']).toBeUndefined();
        });
    });
});
