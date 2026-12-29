/**
 * Optional configuration accepted by {@link BaseHarnessLLM} via a JSON-encoded constructor key
 * or {@link BaseModel.SetAdditionalSettings}.
 */
export interface CliHarnessConfig {
    /** Explicit path to the CLI binary (overrides the subclass default binary name). */
    BinaryPath?: string;
    /** Logical account slot identifier used to isolate warm worker pools across accounts. */
    AccountSlotKey?: string;
    /** Isolated `HOME` directory override for multi-account CLI login state. */
    HomeDir?: string;
    /** Isolated `XDG_CONFIG_HOME` directory override. */
    XdgConfigHome?: string;
    /** Isolated `CLAUDE_CONFIG_DIR` directory override for Claude Code CLI. */
    ClaudeConfigDir?: string;
    /** Isolated `CODEX_HOME` directory override for Codex CLI. */
    CodexHome?: string;
    /** Working directory for child CLI processes. */
    WorkingDirectory?: string;
    /** Subprocess timeout in milliseconds. */
    TimeoutMs?: number;
    /** Enables or disables warm worker pooling for subclasses where `SupportsWarmPooling === true`. */
    WarmPoolEnabled?: boolean;
    /** Idle time-to-live in milliseconds before an idle warm worker is disposed. */
    IdleTtlMs?: number;
    /** Maximum completed turns before a warm worker is recycled. */
    MaxTurnsPerWorker?: number;
    /** When true (default), removes conflicting cloud API key env vars so the CLI uses its local login. */
    StripConflictingApiKeys?: boolean;
    /** Additional CLI flags appended to the generated command arguments. */
    ExtraArgs?: string[];
    /** Explicit environment variable overrides merged into the child process environment. */
    EnvOverrides?: Record<string, string>;
}

/**
 * Complete process launch specification for a one-shot or streaming CLI invocation.
 */
export interface CliInvocationSpec {
    /** Executable name or absolute path. */
    Command: string;
    /** Argument vector passed to the executable. */
    Args: string[];
    /** Optional payload written to stdin before closing the input stream. */
    Stdin?: string;
    /** Complete environment dictionary for the spawned process. */
    Env: Record<string, string>;
    /** Optional working directory for the spawned process. */
    Cwd?: string;
    /** Maximum execution duration in milliseconds before the process is terminated. */
    TimeoutMs: number;
}

/**
 * Outcome of executing a CLI child process.
 */
export interface CliProcessResult {
    /** Process exit code, or null when terminated by signal. */
    ExitCode: number | null;
    /** Signal that terminated the process, if any. */
    Signal: NodeJS.Signals | null;
    /** Complete captured stdout text. */
    Stdout: string;
    /** Complete captured stderr text. */
    Stderr: string;
    /** True when the process was terminated because it exceeded `TimeoutMs`. */
    TimedOut: boolean;
}

/**
 * Injectable process execution abstraction allowing deterministic unit testing without spawning
 * real CLI binaries.
 */
export interface CliProcessRunner {
    /** Executes a CLI invocation and resolves once the process exits. */
    RunOneShot(spec: CliInvocationSpec, signal?: AbortSignal): Promise<CliProcessResult>;
    /** Executes a CLI invocation, invoking `onLine` for each newline-delimited stdout line. */
    RunStream(
        spec: CliInvocationSpec,
        onLine: (line: string) => void,
        signal?: AbortSignal
    ): Promise<CliProcessResult>;
}

/**
 * Composite key uniquely scoping warm worker pool isolation across vendor, account slot, model,
 * and effort level.
 */
export interface WarmWorkerKey {
    /** Vendor identifier (e.g., `'Antigravity CLI'`). */
    VendorKey: string;
    /** Account slot identifier isolating authentication state across accounts. */
    AccountSlotKey: string;
    /** Requested model identifier. */
    Model: string;
    /** Normalized effort level key. */
    Effort: string;
}

/**
 * Handle to a single persistent warm worker process managed by {@link CliProcessPool}.
 */
export interface WarmWorkerHandle {
    /** Unique identifier for diagnostics and test assertions. */
    Id: string;
    /** Returns true while the backing worker process is still alive and usable. */
    IsAlive(): boolean;
    /** Executes one isolated, stateless completion turn on the warm worker. */
    ExecuteTurn(
        promptText: string,
        systemPrompt: string | undefined,
        signal?: AbortSignal
    ): Promise<CliParsedResponse>;
    /** Gracefully terminates the warm worker and releases its resources. */
    Dispose(): Promise<void>;
}

/**
 * Lifecycle tuning parameters for warm worker pool entries.
 */
export interface WarmPoolConfig {
    /** Idle duration in milliseconds before an unused warm worker is evicted and disposed. */
    IdleTtlMs: number;
    /** Maximum number of completed turns before a warm worker is recycled. */
    MaxTurnsPerWorker: number;
}

/**
 * Active exclusive checkout lease returned by {@link CliProcessPool.Acquire}.
 */
export interface WarmWorkerLease {
    /** Structured isolation key for the leased worker. */
    Key: WarmWorkerKey;
    /** Canonical serialized bucket key. */
    SerializedKey: string;
    /** Exclusively leased worker handle. */
    Worker: WarmWorkerHandle;
}

/**
 * Point-in-time diagnostic snapshot of {@link CliProcessPool}.
 */
export interface WarmPoolStats {
    /** Total live worker entries currently tracked across all buckets. */
    TotalWorkers: number;
    /** Number of idle workers available for immediate reuse. */
    IdleWorkers: number;
    /** Number of workers currently checked out to in-flight turns. */
    CheckedOutWorkers: number;
    /** Number of distinct isolation key buckets with active entries. */
    BucketCount: number;
}

/**
 * Normalized prompt text extracted from MJ {@link ChatMessage} inputs.
 */
export interface FormattedCliPrompt {
    /** Concatenated system instructions, if any system messages were provided. */
    SystemPrompt?: string;
    /** Formatted user/assistant/tool conversation content. */
    UserPrompt: string;
    /** Combined prompt embedding `<system_instructions>` when `SystemPrompt` is present. */
    CombinedPrompt: string;
}

/**
 * Normalized response parsed from a one-shot CLI JSON output or warm worker turn.
 */
export interface CliParsedResponse {
    /** Final assistant response text. */
    Content: string;
    /** Model identifier reported by the CLI, if available. */
    Model?: string;
    /** Input/prompt token count. */
    PromptTokens: number;
    /** Output/completion token count. */
    CompletionTokens: number;
    /** Total token count. */
    TotalTokens: number;
    /** Optional reasoning/thinking text extracted separately from `Content`. */
    ThinkingContent?: string;
    /** Optional provider-specific diagnostic payload. */
    RawDetails?: Record<string, unknown>;
}

/**
 * Normalized incremental event parsed from a single NDJSON line during CLI streaming.
 */
export interface CliStreamChunkResult {
    /** Incremental assistant text chunk to forward via `OnContent`. */
    TextDelta?: string;
    /** Incremental reasoning/thinking text chunk. */
    ThinkingDelta?: string;
    /** Reported prompt/input token count. */
    PromptTokens?: number;
    /** Reported completion/output token count. */
    CompletionTokens?: number;
    /** Reported total token count. */
    TotalTokens?: number;
    /** Model identifier reported in the stream event. */
    Model?: string;
    /** True when this event marks completion of the turn. */
    IsFinal?: boolean;
    /** Complete final text supplied on a terminal summary event. */
    FinalContent?: string;
    /** Error text when the CLI emitted an in-band failure event. */
    ErrorMessage?: string;
}
