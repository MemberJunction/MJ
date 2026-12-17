/**
 * Core type definitions for the pluggable MJ CLI.
 *
 * The guiding principle (plan D2): plugins return *data* — a {@link MJCLIResult} —
 * and the {@link IMJCLIRuntimeHost} renders it per the active {@link OutputFormat}.
 * No `ora`, `chalk`, or `console` calls live inside a plugin's business logic.
 */

/**
 * Output format selected via the global `--format` flag.
 * - `text`: human-readable (the default; spinners + chalk).
 * - `json`: machine-readable result on stdout, decorative output on stderr.
 * - `md`: Markdown-fenced result block, for AI chat UIs (forward-looking, plan D10).
 */
export type OutputFormat = 'text' | 'json' | 'md';

/** Severity for {@link IMJCLIRuntimeHost.Log}. */
export type LogLevel = 'info' | 'warn' | 'error';

/**
 * How long a command typically runs, so an AI agent wrapping `mj` in a shell
 * timeout can budget correctly rather than killing a healthy long-running
 * command midway (plan §1d / D12).
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface RuntimeHint {
  /**
   * - `fast`: <5s (no start advisory emitted).
   * - `moderate`: 5–60s.
   * - `slow`: >60s.
   * - `variable`: depends on scope — see {@link RuntimeHint.note}.
   */
  class: 'fast' | 'moderate' | 'slow' | 'variable';
  /** Best-guess midpoint (seconds) an agent can use to set a timeout. */
  typicalSeconds?: number;
  /** e.g. 'scales with entity count', 'full migration ≫ incremental'. */
  note?: string;
}

/** One flag described in a plugin's usage metadata. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface PluginUsageFlag {
  name: string;
  type: string;
  description: string;
}

/**
 * Per-plugin usage + runtime metadata. Drives the progressive-disclosure
 * `mj usage` (tier 1) and `mj <domain> usage` (tier 2) surface and the timeout
 * advisory (plan §5). Co-located with the plugin so it can never drift from the
 * actual flags.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface PluginUsage {
  /** Groups commands in `mj usage` — e.g. 'sync', 'codegen', 'migrate'. */
  domain: string;
  /** The invocation key — e.g. 'sync:push', 'codegen', 'migrate'. */
  command: string;
  /** One line, shown in the `mj usage` domain map. Keep it terse. */
  summary: string;
  /** Fuller prose, shown only in `mj <domain> usage`. */
  description?: string;
  flags?: PluginUsageFlag[];
  /** Copy-pasteable invocations. */
  examples?: string[];
  runtime: RuntimeHint;
}

/**
 * Version of the {@link MJCLIResult} wire contract. Bump on any breaking change to
 * the envelope so an agent that cached a shape can detect the drift instead of
 * silently mis-parsing. Stamped onto every serialized result by `SerializeResult`.
 */
export const MJ_CLI_RESULT_VERSION = '1';

/**
 * Stable, machine-readable error codes. An agent branches on these; the human-facing
 * `message` is free to be reworded without breaking anyone.
 *
 * Add cases here rather than inventing ad-hoc strings at a call site — the whole
 * point is that the set is enumerable and greppable.
 */
export const MJCLIErrorCodes = {
  /** A needed value was missing and the run wasn't allowed to prompt for it. */
  NonInteractive: 'E_NON_INTERACTIVE',
  /** No `mj.config.cjs` (or equivalent) found. */
  NoConfig: 'E_NO_CONFIG',
  /** A flag/argument combination the command can't act on. */
  InvalidArguments: 'E_INVALID_ARGS',
  /** A referenced entity, directory, or record doesn't exist. */
  NotFound: 'E_NOT_FOUND',
  /** Input failed the command's own validation pass. */
  ValidationFailed: 'E_VALIDATION_FAILED',
  /** Database connect/query failure. */
  DatabaseError: 'E_DATABASE',
  /** Anything not yet categorized. Prefer a specific code. */
  Unknown: 'E_UNKNOWN',
} as const;

/** Union of the values in {@link MJCLIErrorCodes}. */
export type MJCLIErrorCode = (typeof MJCLIErrorCodes)[keyof typeof MJCLIErrorCodes];

/** A single failure, collected (not interleaved) so an agent can read them as a list. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface MJCLIResultError {
  /** Entity name, file path, phase — whatever is relevant. */
  context?: string;
  message: string;
  /**
   * Stable code from {@link MJCLIErrorCodes}. Optional only so existing call sites
   * keep compiling — new code should always set it, because without one an agent
   * has nothing to branch on but a regex over `message`.
   */
  code?: MJCLIErrorCode;
  /**
   * Concrete remediation the caller can act on unaided — name the flag, the file,
   * the command to run. "Invalid configuration" is not a suggestion;
   * "Run `mj sync init` in this directory first." is.
   */
  suggestion?: string;
}

/**
 * Universal result shape every plugin returns (plan D6). Command-specific detail
 * goes in the typed {@link MJCLIResult.data} field; failures always go in
 * {@link MJCLIResult.errors} with full detail (not just a count).
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface MJCLIResult {
  /**
   * {@link MJ_CLI_RESULT_VERSION}. Optional on construction — `SerializeResult`
   * stamps it — so it is always present on the wire and never a burden at a call site.
   */
  version?: string;
  success: boolean;
  /** 'sync:push', 'codegen', 'migrate', etc. */
  command: string;
  durationSeconds: number;
  data?: Record<string, unknown>;
  errors?: MJCLIResultError[];
  warnings?: string[];
}

/**
 * The runtime host abstracts all stdio. A plugin talks to the host through this
 * interface; the host decides whether a call becomes a spinner line, a JSON event
 * on stderr, or nothing — based on the active {@link OutputFormat}.
 */
export interface IMJCLIRuntimeHost {
  /** The active output format. Plugins gate human-only text rendering on this. */
  readonly Format: OutputFormat;
  /** Whether `--verbose` was set. */
  readonly Verbose: boolean;
  /**
   * Whether this run may prompt — true at a real terminal, false when piped, spawned,
   * or running in CI, unless `--interactive` / `--no-interactive` overrides it. Plugins
   * read this to choose between asking and failing fast with the flag to pass.
   */
  readonly Interactive: boolean;

  // ── Progress ──────────────────────────────────────────────────────────────
  StartStep(label: string): void;
  UpdateStep(label: string): void;
  SucceedStep(label: string, detail?: string): void;
  FailStep(label: string, detail?: string): void;

  // ── Logging ─────────────────────────────────────────────────────────────��─
  Log(message: string, level?: LogLevel): void;

  /**
   * Runtime advisory, emitted before work starts so an agent can budget its
   * timeout (plan §5/§6). Text mode: a dim one-liner on stderr. JSON mode: a
   * `{event:'start', ...}` line on stderr. Suppressed for `fast` commands.
   */
  AnnounceRuntime(usage: PluginUsage): void;

  /** Final result — host serializes per the active `--format`. */
  Emit(result: MJCLIResult): void;
}
