/**
 * Bug #27 — `spawn E2BIG`.
 *
 * Harness CLI adapters used to put the whole turn prompt on argv. A large slice diff pushed argv past
 * the OS limit (macOS ARG_MAX = 1 MiB for argv + env; Linux 128 KiB per argument) and the launch
 * failed with `Failed to launch claude: spawn E2BIG` before the CLI ever ran.
 *
 * These tests pin the contract: normal prompts keep their proven inline argv form, while any prompt
 * above HARNESS_INLINE_PROMPT_ARG_MAX_BYTES travels on stdin (which is then closed) and never on argv.
 */
import { PassThrough } from 'node:stream';
import { describe, it, expect } from 'vitest';
import { AntigravityCliAdapter } from '../adapters/AntigravityCliAdapter';
import { HARNESS_INLINE_PROMPT_ARG_MAX_BYTES } from '../adapters/BaseCliHarnessAdapter';
import { ClaudeCodeCliAdapter } from '../adapters/ClaudeCodeCliAdapter';
import { CodexAdapter } from '../adapters/CodexAdapter';
import { GeminiCliAdapter } from '../adapters/GeminiCliAdapter';
import { HarnessProcess, HarnessProcessSpec, SandboxExecutor } from '../sandbox/SandboxExecutor';
import { HarnessSessionConfig, HarnessTurnEvent } from '../types';

class StdinCapturingExecutor implements SandboxExecutor {
    public LastSpec: HarnessProcessSpec | undefined;
    public StdinText = '';
    public StdinEnded = false;

    public constructor(
        private readonly stdoutLines: string[],
        private readonly provideStdin = true,
    ) {}

    public Run(spec: HarnessProcessSpec): HarnessProcess {
        this.LastSpec = spec;
        this.StdinText = '';
        this.StdinEnded = false;
        const lines = this.stdoutLines;
        let stdin: PassThrough | undefined;
        if (this.provideStdin) {
            stdin = new PassThrough();
            stdin.setEncoding('utf8');
            stdin.on('data', (chunk: string) => {
                this.StdinText += chunk;
            });
            stdin.on('finish', () => {
                this.StdinEnded = true;
            });
        }
        return {
            Stdin: stdin,
            Stdout: (async function* () {
                for (const line of lines) {
                    yield line;
                }
            })(),
            Stderr: (async function* () {})(),
            ExitCode: Promise.resolve(0),
            Kill: () => undefined,
        };
    }
}

function config(executor: SandboxExecutor): HarnessSessionConfig {
    return {
        Executor: executor,
        WorkspacePath: '/workspace',
        Environment: {},
    };
}

async function collect(events: AsyncIterable<HarnessTurnEvent>): Promise<HarnessTurnEvent[]> {
    const out: HarnessTurnEvent[] = [];
    for await (const e of events) {
        out.push(e);
    }
    // Stream 'data' / 'finish' events on the captured stdin are delivered on later ticks.
    await new Promise<void>((resolve) => setImmediate(resolve));
    await new Promise<void>((resolve) => setImmediate(resolve));
    return out;
}

const HUGE_DIFF = `Review this slice diff:\n${'+ const changedLine = "value";\n'.repeat(12_000)}END-OF-DIFF`;
const DIFF_MARKER = 'Review this slice diff:';

const claudeResult = JSON.stringify({
    type: 'result',
    session_id: 'sess-1',
    result: '{"step":"Success"}',
    usage: { input_tokens: 10, output_tokens: 2 },
});
const agyResult = JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: '{"step":"Success"}' } });
const geminiResult = JSON.stringify({ response: '{"step":"Success"}' });

function argvBytes(spec: HarnessProcessSpec | undefined): number {
    return (spec?.Args ?? []).reduce((sum, a) => sum + Buffer.byteLength(a, 'utf8'), 0);
}

describe('Bug #27 — harness CLI prompts never overflow argv (spawn E2BIG)', () => {
    it('fixture really is larger than 300KB and the inline limit', () => {
        expect(Buffer.byteLength(HUGE_DIFF, 'utf8')).toBeGreaterThan(300 * 1024);
        expect(Buffer.byteLength(HUGE_DIFF, 'utf8')).toBeGreaterThan(HARNESS_INLINE_PROMPT_ARG_MAX_BYTES);
    });

    it('ClaudeCodeCliAdapter keeps normal prompts inline and writes nothing to stdin', async () => {
        const executor = new StdinCapturingExecutor([claudeResult]);
        const adapter = new ClaudeCodeCliAdapter();
        await adapter.StartSession(config(executor));
        await collect(adapter.RunTurn('build the thing'));

        expect(executor.LastSpec?.Args.slice(0, 2)).toEqual(['-p', 'build the thing']);
        expect(executor.StdinText).toBe('');
        expect(executor.StdinEnded).toBe(false);
    });

    it('ClaudeCodeCliAdapter sends a >300KB prompt on stdin, not argv, and closes stdin', async () => {
        const executor = new StdinCapturingExecutor([claudeResult]);
        const adapter = new ClaudeCodeCliAdapter();
        await adapter.StartSession(config(executor));
        const events = await collect(adapter.RunTurn(HUGE_DIFF));

        expect(events.some((e) => e.Type === 'session-error')).toBe(false);
        expect(executor.LastSpec?.Args[0]).toBe('-p');
        expect(executor.LastSpec?.Args[1]).toBe('--output-format');
        expect(executor.LastSpec?.Args.some((a) => a.includes(DIFF_MARKER))).toBe(false);
        expect(argvBytes(executor.LastSpec)).toBeLessThan(HARNESS_INLINE_PROMPT_ARG_MAX_BYTES);
        expect(executor.StdinText).toBe(HUGE_DIFF);
        expect(executor.StdinEnded).toBe(true);
    });

    it('ClaudeCodeCliAdapter folds an oversized system prompt into stdin instead of --append-system-prompt', async () => {
        const hugeSystemPrompt = `MJ Loop contract.\n${'rule\n'.repeat(20_000)}`;
        const executor = new StdinCapturingExecutor([claudeResult]);
        const adapter = new ClaudeCodeCliAdapter();
        await adapter.StartSession(config(executor));
        adapter.SetSystemPrompt(hugeSystemPrompt);
        await collect(adapter.RunTurn('small task'));

        expect(executor.LastSpec?.Args).not.toContain('--append-system-prompt');
        expect(argvBytes(executor.LastSpec)).toBeLessThan(HARNESS_INLINE_PROMPT_ARG_MAX_BYTES);
        expect(executor.StdinText.startsWith('<system_instructions>\nMJ Loop contract.')).toBe(true);
        expect(executor.StdinText.endsWith('\n\nsmall task')).toBe(true);
    });

    it('AntigravityCliAdapter sends a >300KB prompt as one stream-json user message on stdin', async () => {
        const executor = new StdinCapturingExecutor([agyResult]);
        const adapter = new AntigravityCliAdapter();
        await adapter.StartSession(config(executor));
        await collect(adapter.RunTurn(HUGE_DIFF));

        const args = executor.LastSpec?.Args ?? [];
        expect(args.slice(0, 2)).toEqual(['-p', '']);
        expect(args[args.indexOf('--input-format') + 1]).toBe('stream-json');
        expect(args[args.indexOf('--output-format') + 1]).toBe('stream-json');
        expect(args.some((a) => a.includes(DIFF_MARKER))).toBe(false);
        expect(argvBytes(executor.LastSpec)).toBeLessThan(HARNESS_INLINE_PROMPT_ARG_MAX_BYTES);
        expect(executor.StdinEnded).toBe(true);
        const message = JSON.parse(executor.StdinText.trim()) as { event: string; message: { content: string } };
        expect(message.event).toBe('user');
        expect(message.message.content).toContain(HUGE_DIFF);
    });

    it('AntigravityCliAdapter keeps normal prompts inline without --input-format', async () => {
        const executor = new StdinCapturingExecutor([agyResult]);
        const adapter = new AntigravityCliAdapter();
        await adapter.StartSession(config(executor));
        await collect(adapter.RunTurn('hello'));

        expect(executor.LastSpec?.Args.slice(0, 2)).toEqual(['-p', 'hello']);
        expect(executor.LastSpec?.Args).not.toContain('--input-format');
        expect(executor.StdinText).toBe('');
    });

    it('CodexAdapter reads a >300KB prompt from stdin via `exec -`', async () => {
        const executor = new StdinCapturingExecutor([]);
        const adapter = new CodexAdapter();
        await adapter.StartSession(config(executor));
        await collect(adapter.RunTurn(HUGE_DIFF));

        expect(executor.LastSpec?.Args.at(-1)).toBe('-');
        expect(executor.LastSpec?.Args.some((a) => a.includes(DIFF_MARKER))).toBe(false);
        expect(executor.StdinText).toBe(HUGE_DIFF);
        expect(executor.StdinEnded).toBe(true);
    });

    it('GeminiCliAdapter drops --prompt and pipes a >300KB prompt on stdin', async () => {
        const executor = new StdinCapturingExecutor([geminiResult]);
        const adapter = new GeminiCliAdapter();
        await adapter.StartSession(config(executor));
        await collect(adapter.RunTurn(HUGE_DIFF));

        expect(executor.LastSpec?.Args).not.toContain('--prompt');
        expect(argvBytes(executor.LastSpec)).toBeLessThan(HARNESS_INLINE_PROMPT_ARG_MAX_BYTES);
        expect(executor.StdinText).toBe(HUGE_DIFF);
    });

    it('fails the turn with a clear session-error when a large prompt needs stdin but the executor has none', async () => {
        const executor = new StdinCapturingExecutor([claudeResult], false);
        const adapter = new ClaudeCodeCliAdapter();
        await adapter.StartSession(config(executor));
        const events = await collect(adapter.RunTurn(HUGE_DIFF));

        const error = events.find((e) => e.Type === 'session-error');
        expect(error).toBeDefined();
        expect(error && 'Error' in error ? error.Error : '').toContain('expects its prompt on stdin');
    });
});
