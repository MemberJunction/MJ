/**
 * @fileoverview Test driver for isolated Harbor task execution strictly over SubstrateSandboxProvider.
 * @module @memberjunction/testing-engine
 */

import { createHash } from 'node:crypto';
import {
    BuildSubstrateActorName,
    SubstrateSandboxProvider,
    type HarnessProcessSpec,
    type ISandboxProvider,
    type SandboxConfig,
    type SandboxFinalizeOutcome,
    type SandboxHandle,
    type SubstrateSandboxOptions,
    type WorkspaceKey,
} from '@memberjunction/ai-agent-harness';
import { RegisterClass } from '@memberjunction/global';
import type { MJTestEntity, MJTestRunEntity_ITestRunConfiguration } from '@memberjunction/core-entities';
import {
    ComputeTaskDigestSha256,
    DEFAULT_HARBOR_MAX_TIMEOUT_SEC,
    DEFAULT_HARBOR_MIN_TIMEOUT_SEC,
    DecodeTarSafely,
    HARBOR_SCHEMA_VERSION,
    NormalizeBundlePath,
    ParseHarborReward,
    ResolveHarborSecurityLimits,
    SanitizeBundleFiles,
    type HarborBundleFile,
    type HarborRewardResult,
    type HarborSandboxSection,
    type HarborSerializedBundleFile,
    type HarborVerifierSection,
} from '@memberjunction/testing-harbor';
import { BaseTestDriver } from './BaseTestDriver';
import type {
    DriverExecutionContext,
    DriverExecutionResult,
    OracleResult,
    TestRunOutputItem,
    ValidationError,
    ValidationResult,
    ValidationWarning,
} from '../types';

/** Default execution timeout (seconds) when neither the test nor task specifies one. */
export const DEFAULT_HARBOR_DRIVER_TIMEOUT_SEC = 300; // 5-minute fallback timeout for isolated benchmark tasks

/** Default maximum stdout + stderr bytes captured per sandbox phase. */
export const DEFAULT_HARBOR_DRIVER_MAX_OUTPUT_BYTES = 1024 * 1024; // 1 MiB output ceiling per phase to bound memory

/** Default maximum decoded bytes transferred from agent sandbox to verifier sandbox. */
export const DEFAULT_HARBOR_DRIVER_MAX_ARTIFACT_BYTES = 10 * 1024 * 1024; // 10 MiB artifact transfer cap per task

/** Default maximum number of files transferred from agent sandbox to verifier sandbox. */
export const DEFAULT_HARBOR_DRIVER_MAX_ARTIFACT_FILES = 256; // 256-file transfer cap prevents inode/fan-out exhaustion

/** Default reward pass threshold when `reward.json` omits explicit `passed`. */
export const DEFAULT_HARBOR_DRIVER_PASS_THRESHOLD = 1; // Standard binary Harbor reward pass threshold

/** Conversion factor from seconds to milliseconds. */
const MS_PER_SECOND = 1000; // Standard SI conversion factor

/** Conversion factor from CPU cores to Kubernetes/Substrate millicores. */
const MILLICORES_PER_CPU = 1000; // Standard CPU millicore unit conversion

/** Conversion factor from MiB to bytes. */
const BYTES_PER_MIB = 1024 * 1024; // Binary mebibyte conversion for template naming and limits

/** Minimum base64 expansion slack added when reading base64-encoded tar archives from stdout. */
const BASE64_STDOUT_OVERHEAD_BYTES = 4096; // Padding and newline slack for base64-wrapped tar output

/** Hex prefix length used when deriving DNS-safe Substrate template names from SHA-256 hashes. */
const TEMPLATE_HASH_HEX_LENGTH = 32; // 128-bit collision-resistant suffix keeping template name <= 42 chars

/** Minimum execution timeout (seconds) enforced by the driver. */
const MIN_TIMEOUT_SEC = DEFAULT_HARBOR_MIN_TIMEOUT_SEC; // Matches @memberjunction/testing-harbor lower bound

/** Maximum execution timeout (seconds) enforced by the driver. */
const MAX_TIMEOUT_SEC = DEFAULT_HARBOR_MAX_TIMEOUT_SEC; // Matches @memberjunction/testing-harbor upper bound

/** Required Substrate provider name reported by `SubstrateSandboxProvider`. */
const REQUIRED_PROVIDER_NAME = 'substrate';

/** Required immutable image reference pattern (`repo@sha256:<64-lowercase-hex>`). */
const PINNED_IMAGE_DIGEST_REGEX = /^[A-Za-z0-9][A-Za-z0-9._/:+-]*@sha256:[0-9a-f]{64}$/;

/** Safe relative path pattern for Harbor verifier scripts, reward paths, and output paths. */
const SAFE_RELATIVE_PATH_REGEX = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9._/-]{1,240}$/;

/** Strict base64 character validation pattern without per-quantum backtracking. */
const STRICT_BASE64_REGEX = /^[A-Za-z0-9+/]*={0,2}$/;

/** Valid POSIX environment variable name pattern. */
const ENV_NAME_REGEX = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Host/secret environment variable names stripped before entering any sandbox. */
const SECRET_ENV_NAME_REGEX =
    /(?:API_?KEY|SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIAL|PRIVATE_?KEY|ACCESS_?KEY|AUTH|COOKIE|JWT|BEARER|CONNECTION_?STRING|DATABASE_?URL|^DB_|^AWS_|^AZURE_|^GCP_|^GOOGLE_|^OPENAI_|^ANTHROPIC_|^GEMINI_|^OPENROUTER_|^SUBSTRATE_|^MJ_|^GH_|^GITHUB_|^NPM_|^SLACK_|^STRIPE_)/i;

/** Allow-listed keys permitted inside a test record's `Configuration.substrate` object. */
const ALLOWED_TEST_SUBSTRATE_KEYS: ReadonlySet<string> = new Set([
    'warmIdleTtlSeconds',
    'preferredFidelity',
]);

/** Allowed values for `preferredFidelity` when supplied in `Configuration.substrate`. */
const ALLOWED_SNAPSHOT_FIDELITIES: ReadonlySet<string> = new Set([
    'DISK',
    'MEMORY',
    'ROOTFS',
    'VOLUMES',
]);

/** Safe minimal baseline environment variables populated inside every Harbor sandbox. */
const SAFE_SANDBOX_BASE_ENV: Readonly<Record<string, string>> = {
    HOME: '/tmp',
    TMPDIR: '/tmp',
    PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
    LANG: 'C.UTF-8',
    TERM: 'xterm',
};

/** Default Harbor workspace root inside Substrate workload containers. */
const SANDBOX_WORKSPACE_PATH = '/workspace';

/** Relative path where `instruction.md` is delivered inside the agent sandbox. */
const INSTRUCTION_RELATIVE_PATH = 'instruction.md';

/** Default reward artifact path inside the verifier sandbox. */
const DEFAULT_REWARD_PATH = 'logs/verifier/reward.json';

/** Default agent command executed inside the isolated agent sandbox. */
const DEFAULT_AGENT_COMMAND = 'harbor-agent';

/** Default verifier script path executed inside the separate clean verifier sandbox. */
const DEFAULT_VERIFIER_ENTRYPOINT = 'tests/test.sh';

/** Static POSIX script exporting regular files (no symlinks/devices) as a base64-encoded tar archive. */
const EXPORT_ARTIFACTS_SCRIPT = [
    'set -euf',
    'ws="$1"; shift',
    'max_bytes="$1"; shift',
    'max_files="$1"; shift',
    'cd "$ws"',
    "nl=$(printf '\\n.')",
    'nl=${nl%.}',
    'old_ifs_set=0',
    'if [ "${IFS+x}" = "x" ]; then old_ifs_set=1; old_ifs=$IFS; fi',
    'restore_ifs() {',
    '  if [ "$old_ifs_set" -eq 1 ]; then IFS=$old_ifs; else unset IFS; fi',
    '}',
    'list=""',
    'count=0',
    'total=0',
    'add_file() {',
    '  rel="$1"',
    '  discovered="$2"',
    '  [ -L "$rel" ] && exit 41',
    '  if [ ! -f "$rel" ]; then',
    '    if [ "$discovered" -eq 1 ]; then',
    '      printf \'artifact path cannot be exported: %s\\n\' "$rel" >&2',
    '      exit 44',
    '    fi',
    '    return 0',
    '  fi',
    '  case "$rel" in tests/*|logs/verifier/*|.git/*) return 0 ;; esac',
    '  sz=$(wc -c < "$rel" | tr -d " ")',
    '  total=$((total + sz))',
    '  count=$((count + 1))',
    '  [ "$count" -le "$max_files" ] || exit 42',
    '  [ "$total" -le "$max_bytes" ] || exit 43',
    '  if [ -z "$list" ]; then list="$rel"; else list="${list}${nl}${rel}"; fi',
    '}',
    'if [ "$#" -gt 0 ]; then',
    '  for p in "$@"; do',
    '    if [ -d "$p" ]; then',
    '      IFS=$nl',
    '      for f in $(find "$p" -type f ! -type l | sed "s|^\\./||" | sort); do',
    '        restore_ifs',
    '        add_file "$f" 1',
    '      done',
    '      restore_ifs',
    '    else',
    '      add_file "$p" 0',
    '    fi',
    '  done',
    'else',
    '  IFS=$nl',
    '  for f in $(find . -path "./.git" -prune -o -path "./tests" -prune -o -path "./logs/verifier" -prune -o -type f ! -type l -print | sed "s|^\\./||" | sort); do',
    '    restore_ifs',
    '    add_file "$f" 1',
    '  done',
    '  restore_ifs',
    'fi',
    'if [ "$count" -eq 0 ]; then exit 0; fi',
    'IFS=$nl',
    'set -- $list',
    'restore_ifs',
    'tar -cf - -- "$@" | base64',
].join('\n');

/** Static POSIX script writing a single base64-encoded stdin payload to a safe relative path. */
const IMPORT_FILE_SCRIPT = [
    'set -eu',
    'target="$1"',
    'mode="$2"',
    'dir=$(dirname "$target")',
    'mkdir -p "$dir"',
    'base64 -d > "$target"',
    'if [ "$mode" = "exec" ]; then chmod +x "$target"; fi',
].join('\n');

/** Static POSIX script removing any pre-existing reward file before running the verifier. */
const PREPARE_REWARD_PATH_SCRIPT = [
    'set -eu',
    'target="$1"',
    'rm -f -- "$target"',
    'mkdir -p -- "$(dirname "$target")"',
].join('\n');

/** Explicit command tuple executed inside a Substrate sandbox (never a shell string). */
export interface HarborSandboxCommand {
    Command: string;
    Args?: string[];
}

/** Optional workspace configuration fragment inspected strictly to reject host attachments. */
export interface HarborWorkspacePolicyInput {
    mode?: string;
    path?: string;
    pathFromPayload?: string;
    additionalDirectories?: string[];
}

/** Shape of `MJ: Tests.InputDefinition` emitted by C-S1 `BuildMJTestMapping` (with optional security fields to reject). */
export interface HarborTaskInputDefinition {
    harborTaskId?: string;
    taskTitle?: string | null;
    taskDigestSha256?: string;
    instructionMarkdown?: string;
    sandboxPolicy?: (HarborSandboxSection & Record<string, unknown>) | null;
    verifier?: (HarborVerifierSection & Record<string, unknown>) | null;
    bundleFiles?: HarborSerializedBundleFile[];
    agent?: Record<string, unknown> | null;
    environment?: Record<string, unknown> | null;
    env?: Record<string, string>;
    workspace?: HarborWorkspacePolicyInput;
}

/** Shape of `MJ: Tests.Configuration` consumed by {@link HarborTaskDriver}. */
export interface HarborTaskDriverConfig {
    schemaVersion?: number;
    provider?: string;
    networkPolicy?: string;
    NetworkPolicy?: string;
    image?: string;
    imageDigest?: string;
    timeoutSec?: number;
    maxExecutionTime?: number;
    maxOutputBytes?: number;
    maxArtifactBytes?: number;
    maxArtifactFiles?: number;
    outputPaths?: string[];
    passThreshold?: number;
    allowLocalFallback?: boolean;
    separateVerifier?: boolean;
    sourceSnapshotTag?: string;
    verifyOnNonZeroExit?: boolean;
    agentCommand?: HarborSandboxCommand;
    verifierCommand?: HarborSandboxCommand;
    rewardPath?: string;
    env?: Record<string, string>;
    substrate?: SubstrateSandboxOptions;
    sandbox?: Record<string, unknown>;
    harbor?: {
        taskId?: string;
        taskDigestSha256?: string;
        imageDigest?: string;
        timeoutSec?: number;
    };
    workspace?: HarborWorkspacePolicyInput;
    hostMounts?: unknown[];
    bindMounts?: unknown[];
    volumes?: unknown[];
    mounts?: unknown[];
    privileged?: boolean;
    capAdd?: string[];
    securityOpt?: string[];
    hostNetwork?: boolean;
    networkMode?: string;
    hostPid?: boolean;
    pidMode?: string;
    hostIpc?: boolean;
    ipcMode?: string;
    allowRoot?: boolean;
    runAsRoot?: boolean;
    resolvedWorkspacePath?: string;
    resolvedAdditionalDirectories?: string[];
}

/** Host-trusted Substrate defaults (never sourced from test records). */
export type HarborHostSubstrateOptions = Pick<
    SubstrateSandboxOptions,
    'ateApiAddress' | 'ateRouterAddress' | 'atespace' | 'actorTemplateAtespace' | 'warmIdleTtlSeconds' | 'preferredFidelity'
>;

/** Context passed to an injected Substrate provider factory. */
export interface HarborSubstrateProviderFactoryParams {
    SubstrateOptions: SubstrateSandboxOptions;
    ImageDigest: string;
}

/** Factory seam allowing tests or hosts to supply a Substrate-backed `ISandboxProvider`. */
export type HarborSandboxProviderFactory = (
    params: HarborSubstrateProviderFactoryParams,
) => ISandboxProvider | null | undefined;

/** Optional dependency injection options for {@link HarborTaskDriver}. */
export interface HarborTaskDriverOptions {
    /** Pre-constructed Substrate `ISandboxProvider` (must have `Name === 'substrate'`). */
    SandboxProvider?: ISandboxProvider | null;
    /** Factory invoked only after all fail-closed isolation checks pass. */
    SandboxProviderFactory?: HarborSandboxProviderFactory;
    /** Host-trusted Substrate endpoints and atespace (never taken from test records). */
    SubstrateOptions?: HarborHostSubstrateOptions;
    /** Environment lookup source for Substrate endpoint discovery (defaults to `process.env`). */
    EnvSource?: Readonly<Record<string, string | undefined>>;
}

/** Validated, fail-closed execution specification produced before provisioning any sandbox. */
interface ValidatedHarborSpec {
    TaskId: string;
    TaskDigestSha256: string;
    ImageDigest: string;
    DerivedTemplateName: string;
    InstructionMarkdown: string;
    VerifierFiles: HarborBundleFile[];
    VerifierEntrypoint: string;
    TimeoutSec: number;
    VerifierTimeoutSec: number;
    MaxOutputBytes: number;
    MaxArtifactBytes: number;
    MaxArtifactFiles: number;
    OutputPaths: string[];
    PassThreshold: number;
    RewardPath: string;
    VerifyOnNonZeroExit: boolean;
    AgentCommand: HarborSandboxCommand;
    VerifierCommand: HarborSandboxCommand;
    Environment: Record<string, string>;
    AllowedTestSubstrateOptions: Pick<SubstrateSandboxOptions, 'warmIdleTtlSeconds' | 'preferredFidelity'>;
    MemoryMb?: number;
    Cpus?: number;
    HasHarborImportOrigin: boolean;
}

/** Outcome of running a single sandboxed process with timeout and output caps. */
interface ProcessCaptureOutcome {
    ExitCode: number | null;
    Stdout: string;
    Stderr: string;
    TimedOut: boolean;
    Aborted: boolean;
    OutputLimitExceeded: boolean;
    ErrorMessage?: string;
}

/** Provenance returned for a single provisioned Substrate sandbox phase. */
interface SandboxPhaseProvenance {
    ActorName: string;
    Handle: SandboxHandle;
}

/** Structured error thrown by fail-closed isolation or infrastructure checks. */
class HarborDriverError extends Error {
    public readonly FailureClass: 'isolation-policy' | 'infrastructure' | 'output-limit' | 'reward-parse' | 'verifier-isolation';

    public constructor(
        failureClass: HarborDriverError['FailureClass'],
        message: string,
    ) {
        super(message);
        this.name = 'HarborDriverError';
        this.FailureClass = failureClass;
    }
}

/**
 * Executes Harbor benchmark tasks strictly over `SubstrateSandboxProvider`.
 *
 * Enforces fail-closed isolation invariants before provisioning ANY sandbox:
 * - `NetworkPolicy: 'none'` across manifest, phase overrides, and config.
 * - Immutable digest-pinned container image (`@sha256:<64-lowercase-hex>`), template name
 *   derived from the full image digest and CPU/memory limits (caller template names rejected).
 * - Host-only Substrate endpoint/atespace resolution (test records cannot redirect tokens).
 * - Digest-verified task bundle (`ComputeTaskDigestSha256 === taskDigestSha256`); instruction
 *   delivered to agent via `/workspace/instruction.md` and stdin; `tests/` materialized only
 *   inside the clean verifier sandbox after agent completion and output artifact transfer.
 * - Separate clean verifier sandbox receiving bounded path-safe agent output artifacts.
 * - Authoritative reward file parsing strictly via `@memberjunction/testing-harbor`'s
 *   `ParseHarborReward` (zero stdout fallback, null exit codes classified as infrastructure).
 * - Guaranteed `Finalize()` cleanup in `finally` blocks and empty `targetLogId` for `TestRun`.
 */
@RegisterClass(BaseTestDriver, 'HarborTaskDriver')
export class HarborTaskDriver extends BaseTestDriver {
    private sandboxProvider: ISandboxProvider | null;
    private readonly sandboxProviderFactory?: HarborSandboxProviderFactory;
    private readonly hostSubstrateOptions?: HarborHostSubstrateOptions;
    private readonly envSource: Readonly<Record<string, string | undefined>>;

    public constructor(options?: HarborTaskDriverOptions) {
        super();
        this.sandboxProvider = options?.SandboxProvider ?? null;
        this.sandboxProviderFactory = options?.SandboxProviderFactory;
        this.hostSubstrateOptions = options?.SubstrateOptions;
        this.envSource = options?.EnvSource ?? process.env;
    }

    /** Injects or clears the `ISandboxProvider` used for isolated execution. */
    public SetSandboxProvider(provider: ISandboxProvider | null): void {
        this.sandboxProvider = provider;
    }

    /** @inheritdoc */
    public override supportsCancellation(): boolean {
        return true;
    }

    /** @inheritdoc */
    public override async Validate(test: MJTestEntity): Promise<ValidationResult> {
        const base = await super.Validate(test);
        const errors: ValidationError[] = [...base.errors];
        const warnings: ValidationWarning[] = [...base.warnings];
        if (!base.valid) {
            return { valid: false, errors, warnings };
        }
        try {
            const input = this.parseInputDefinition<HarborTaskInputDefinition>(test);
            const config = this.parseOptionalConfig(test);
            ValidateHarborExecutionSpec(test, input, config);
        } catch (error) {
            errors.push({
                category: 'configuration',
                message: error instanceof Error ? error.message : String(error),
                field: 'Configuration',
                suggestion: 'Enforce networkPolicy="none", pinned @sha256 image digest, verified bundleFiles, separate verifier, zero host mounts, and host-only Substrate endpoints.',
            });
        }
        return { valid: errors.length === 0, errors, warnings };
    }

    /** @inheritdoc */
    public async Execute(context: DriverExecutionContext): Promise<DriverExecutionResult> {
        const startedAt = Date.now();
        let spec: ValidatedHarborSpec;
        try {
            const input = this.parseInputDefinition<HarborTaskInputDefinition>(context.test);
            const config = this.parseOptionalConfig(context.test);
            spec = ValidateHarborExecutionSpec(context.test, input, config);
        } catch (error) {
            return this.buildErrorResult(error, startedAt, 'isolation-policy');
        }

        let provider: ISandboxProvider;
        let resolvedSubstrate: SubstrateSandboxOptions;
        try {
            resolvedSubstrate = this.buildHostSubstrateOptions(spec);
            provider = this.resolveSubstrateProvider(spec, resolvedSubstrate);
        } catch (error) {
            return this.buildErrorResult(error, startedAt, 'infrastructure');
        }

        return this.executeInIsolatedSandboxes(context, provider, spec, resolvedSubstrate, startedAt);
    }

    private parseOptionalConfig(test: MJTestEntity): HarborTaskDriverConfig {
        if (!test.Configuration || test.Configuration.trim() === '') {
            return {};
        }
        return this.parseConfig<HarborTaskDriverConfig>(test);
    }

    private buildHostSubstrateOptions(spec: ValidatedHarborSpec): SubstrateSandboxOptions {
        const host = this.hostSubstrateOptions ?? {};
        const atespace = host.atespace?.trim() || this.envSource.SUBSTRATE_ATESPACE?.trim() || undefined;
        const actorTemplateAtespace = host.actorTemplateAtespace?.trim() || undefined;
        const ateApiAddress = host.ateApiAddress?.trim() || this.envSource.SUBSTRATE_ATE_API_URL?.trim() || undefined;
        const ateRouterAddress = host.ateRouterAddress?.trim() || this.envSource.SUBSTRATE_ATE_ROUTER_URL?.trim() || undefined;
        const warmIdleTtlSeconds = spec.AllowedTestSubstrateOptions.warmIdleTtlSeconds ?? host.warmIdleTtlSeconds;
        const preferredFidelity = spec.AllowedTestSubstrateOptions.preferredFidelity ?? host.preferredFidelity;
        return {
            ...(atespace ? { atespace } : {}),
            ...(actorTemplateAtespace ? { actorTemplateAtespace } : {}),
            ...(ateApiAddress ? { ateApiAddress } : {}),
            ...(ateRouterAddress ? { ateRouterAddress } : {}),
            ...(warmIdleTtlSeconds !== undefined ? { warmIdleTtlSeconds } : {}),
            ...(preferredFidelity !== undefined ? { preferredFidelity } : {}),
            // Always derive template name and pin image digest from validated task spec.
            actorTemplateName: spec.DerivedTemplateName,
            actorTemplateImage: spec.ImageDigest,
        };
    }

    private resolveSubstrateProvider(
        spec: ValidatedHarborSpec,
        resolvedSubstrate: SubstrateSandboxOptions,
    ): ISandboxProvider {
        if (this.sandboxProviderFactory) {
            const created = this.sandboxProviderFactory({
                SubstrateOptions: resolvedSubstrate,
                ImageDigest: spec.ImageDigest,
            });
            return assertSubstrateProvider(created);
        }
        if (this.sandboxProvider !== null) {
            return assertSubstrateProvider(this.sandboxProvider);
        }
        if (!resolvedSubstrate.ateApiAddress || !resolvedSubstrate.ateRouterAddress) {
            throw new HarborDriverError(
                'infrastructure',
                'SubstrateSandboxProvider is not configured (SUBSTRATE_ATE_API_URL and SUBSTRATE_ATE_ROUTER_URL are required). Local execution fallback is strictly forbidden.',
            );
        }
        return new SubstrateSandboxProvider({
            defaults: resolvedSubstrate,
        });
    }

    private async executeInIsolatedSandboxes(
        context: DriverExecutionContext,
        provider: ISandboxProvider,
        spec: ValidatedHarborSpec,
        resolvedSubstrate: SubstrateSandboxOptions,
        startedAt: number,
    ): Promise<DriverExecutionResult> {
        const runId = context.testRun?.ID || `harbor-${startedAt}`;
        const agentKey: WorkspaceKey = {
            Scope: 'run',
            AgentId: `harbor-agent-${sanitizeKeySegment(spec.TaskId)}`,
            RunId: `${runId}-agent`,
        };
        const verifierKey: WorkspaceKey = {
            Scope: 'run',
            AgentId: `harbor-verifier-${sanitizeKeySegment(spec.TaskId)}`,
            RunId: `${runId}-verifier`,
        };

        let agentActorName = '';
        let agentResult: ProcessCaptureOutcome | null = null;
        let transferredArtifacts: HarborBundleFile[] = [];
        let agentProvenance: SandboxPhaseProvenance | null = null;
        let agentOutcome: SandboxFinalizeOutcome = 'failure';
        try {
            agentProvenance = await provisionSubstratePhase(provider, agentKey, spec, resolvedSubstrate);
            agentActorName = agentProvenance.ActorName;
            this.recordSandboxProvenance(context, agentActorName, spec);
            this.logToTestRun(context, 'info', `Provisioned Substrate agent sandbox ${agentActorName}`);

            await deliverInstructionToAgent(agentProvenance.Handle, spec);

            agentResult = await runProcessWithLimits(
                agentProvenance.Handle,
                buildProcessSpec(spec.AgentCommand, spec, {
                    HARBOR_PHASE: 'agent',
                    HARBOR_INSTRUCTION_PATH: `${SANDBOX_WORKSPACE_PATH}/${INSTRUCTION_RELATIVE_PATH}`,
                }),
                spec.TimeoutSec * MS_PER_SECOND,
                spec.MaxOutputBytes,
                spec.InstructionMarkdown,
            );
            if (agentResult.TimedOut) {
                agentOutcome = 'cancelled';
                return this.buildTimeoutResult(spec, startedAt, 'agent', agentActorName);
            }
            if (agentResult.OutputLimitExceeded) {
                return this.buildErrorResult(
                    new HarborDriverError('output-limit', agentResult.ErrorMessage ?? 'Agent output exceeded size limit.'),
                    startedAt,
                    'output-limit',
                );
            }
            if (agentResult.ExitCode === null) {
                return this.buildNullExitErrorResult('agent', agentActorName, agentResult, startedAt);
            }
            if (agentResult.ExitCode !== 0 && !spec.VerifyOnNonZeroExit) {
                return this.buildAgentFailedResult(spec, startedAt, agentActorName, agentResult);
            }

            transferredArtifacts = await exportAgentArtifacts(agentProvenance.Handle, spec);
            agentOutcome = 'success';
        } catch (error) {
            return this.buildErrorResult(error, startedAt, 'infrastructure');
        } finally {
            if (agentProvenance) {
                await safeFinalize(provider, agentProvenance.Handle, agentOutcome, msg => this.logError(msg));
            }
        }

        // Agent sandbox is already torn down before the separate clean verifier sandbox is provisioned.
        try {
            return await this.runVerifierPhase(
                context,
                provider,
                verifierKey,
                agentActorName,
                agentResult,
                transferredArtifacts,
                spec,
                resolvedSubstrate,
                startedAt,
            );
        } catch (error) {
            return this.buildErrorResult(error, startedAt, 'infrastructure');
        }
    }

    private async runVerifierPhase(
        context: DriverExecutionContext,
        provider: ISandboxProvider,
        verifierKey: WorkspaceKey,
        agentActorName: string,
        agentResult: ProcessCaptureOutcome,
        transferredArtifacts: HarborBundleFile[],
        spec: ValidatedHarborSpec,
        resolvedSubstrate: SubstrateSandboxOptions,
        startedAt: number,
    ): Promise<DriverExecutionResult> {
        let verifierProvenance: SandboxPhaseProvenance | null = null;
        let verifierOutcome: SandboxFinalizeOutcome = 'failure';
        try {
            verifierProvenance = await provisionSubstratePhase(provider, verifierKey, spec, resolvedSubstrate);
            if (verifierProvenance.ActorName === agentActorName) {
                throw new HarborDriverError(
                    'verifier-isolation',
                    `Verifier sandbox must be separate from agent sandbox; both resolved to actor "${agentActorName}".`,
                );
            }
            this.logToTestRun(context, 'info', `Provisioned separate Substrate verifier sandbox ${verifierProvenance.ActorName}`);

            // 1. Import bounded, sanitized agent output artifacts first.
            await importFilesIntoSandbox(
                verifierProvenance.Handle,
                transferredArtifacts,
                spec,
                'verifier-artifact-import',
                undefined,
            );
            // 2. Materialize digest-verified tests/ AFTER agent artifacts so tests cannot be overwritten.
            await importFilesIntoSandbox(
                verifierProvenance.Handle,
                spec.VerifierFiles,
                spec,
                'verifier-test-import',
                spec.VerifierEntrypoint,
            );
            // 3. Remove any pre-existing file at RewardPath so only this run's reward file is accepted.
            await prepareVerifierRewardPath(verifierProvenance.Handle, spec);

            const verifierResult = await runProcessWithLimits(
                verifierProvenance.Handle,
                buildProcessSpec(spec.VerifierCommand, spec, {
                    HARBOR_PHASE: 'verifier',
                    HARBOR_REWARD_PATH: spec.RewardPath,
                    HARBOR_AGENT_EXIT_CODE: String(agentResult.ExitCode ?? -1),
                }),
                spec.VerifierTimeoutSec * MS_PER_SECOND,
                spec.MaxOutputBytes,
            );
            if (verifierResult.TimedOut) {
                verifierOutcome = 'cancelled';
                return this.buildTimeoutResult(spec, startedAt, 'verifier', verifierProvenance.ActorName);
            }
            if (verifierResult.OutputLimitExceeded) {
                return this.buildErrorResult(
                    new HarborDriverError('output-limit', verifierResult.ErrorMessage ?? 'Verifier output exceeded size limit.'),
                    startedAt,
                    'output-limit',
                );
            }
            if (verifierResult.ExitCode === null) {
                return this.buildNullExitErrorResult('verifier', verifierProvenance.ActorName, verifierResult, startedAt);
            }

            const reward = await readAuthoritativeRewardFile(verifierProvenance.Handle, verifierResult, spec);
            verifierOutcome = reward.Passed ? 'success' : 'failure';
            return this.buildCompletedResult(
                spec,
                agentActorName,
                verifierProvenance.ActorName,
                agentResult,
                verifierResult,
                transferredArtifacts.length,
                reward,
                startedAt,
            );
        } finally {
            if (verifierProvenance) {
                await safeFinalize(provider, verifierProvenance.Handle, verifierOutcome, msg => this.logError(msg));
            }
        }
    }

    private recordSandboxProvenance(
        context: DriverExecutionContext,
        actorName: string,
        spec: ValidatedHarborSpec,
    ): void {
        if (!context.testRun) {
            return;
        }
        const existing = context.testRun.ConfigurationObject;
        const sourceAttribution = existing?.sourceAttribution
            ?? (spec.HasHarborImportOrigin ? { origin: 'HarborImport' as const } : undefined);
        const next: MJTestRunEntity_ITestRunConfiguration = {
            ...(existing ?? { schemaVersion: HARBOR_SCHEMA_VERSION }),
            schemaVersion: existing?.schemaVersion ?? HARBOR_SCHEMA_VERSION,
            sandbox: {
                provider: 'Substrate',
                actorName,
                imageDigest: spec.ImageDigest,
                networkPolicy: 'none',
            },
            ...(sourceAttribution ? { sourceAttribution } : {}),
        };
        context.testRun.ConfigurationObject = next;
    }

    private buildCompletedResult(
        spec: ValidatedHarborSpec,
        agentActorName: string,
        verifierActorName: string,
        agentResult: ProcessCaptureOutcome,
        verifierResult: ProcessCaptureOutcome,
        transferredArtifactCount: number,
        reward: HarborRewardResult,
        startedAt: number,
    ): DriverExecutionResult {
        const warnings = [...reward.Warnings];
        if (verifierResult.ExitCode !== 0 && reward.Passed) {
            warnings.push(`Verifier exited with non-zero code ${String(verifierResult.ExitCode)} after writing reward file.`);
        }
        const oracle: OracleResult = {
            oracleType: 'harbor-reward',
            passed: reward.Passed,
            score: clampUnitScore(reward.Aggregate),
            message: reward.Passed
                ? `Harbor task "${spec.TaskId}" passed with reward ${reward.Aggregate}.`
                : `Harbor task "${spec.TaskId}" failed with reward ${reward.Aggregate}.`,
            details: {
                format: reward.Format,
                aggregate: reward.Aggregate,
                subscores: reward.Subscores,
                verifierExitCode: verifierResult.ExitCode,
                warnings,
            },
        };
        const rewardJson = JSON.stringify(reward);
        const outputs: TestRunOutputItem[] = [
            {
                outputTypeName: 'Data',
                sequence: 1,
                name: 'HarborReward',
                description: `Parsed Harbor reward (${reward.Format}) from separate Substrate verifier sandbox`,
                mimeType: 'application/json',
                inlineData: rewardJson,
                fileSizeBytes: Buffer.byteLength(rewardJson, 'utf8'),
                metadata: {
                    artifactKind: 'HarborReward',
                    taskId: spec.TaskId,
                    taskDigestSha256: spec.TaskDigestSha256,
                    sandboxProvider: 'Substrate',
                    agentActorName,
                    verifierActorName,
                    templateName: spec.DerivedTemplateName,
                    transferredArtifactCount,
                    imageDigest: spec.ImageDigest,
                    networkPolicy: 'none',
                },
            },
        ];
        return {
            targetType: 'HarborTask',
            targetLogId: '',
            status: reward.Passed ? 'Passed' : 'Failed',
            score: clampUnitScore(reward.Aggregate),
            oracleResults: [oracle],
            passedChecks: reward.Passed ? 1 : 0,
            failedChecks: reward.Passed ? 0 : 1,
            totalChecks: 1,
            actualOutput: {
                taskId: spec.TaskId,
                taskDigestSha256: spec.TaskDigestSha256,
                sandbox: {
                    provider: 'Substrate',
                    agentActorName,
                    verifierActorName,
                    templateName: spec.DerivedTemplateName,
                    imageDigest: spec.ImageDigest,
                    networkPolicy: 'none',
                },
                transferredArtifactCount,
                agentExitCode: agentResult.ExitCode,
                verifierExitCode: verifierResult.ExitCode,
                reward,
            },
            outputs,
            totalCost: 0,
            durationMs: Date.now() - startedAt,
        };
    }

    private buildAgentFailedResult(
        spec: ValidatedHarborSpec,
        startedAt: number,
        agentActorName: string,
        agentResult: ProcessCaptureOutcome,
    ): DriverExecutionResult {
        const message = `Agent sandbox "${agentActorName}" exited with code ${String(agentResult.ExitCode)}.`;
        return {
            targetType: 'HarborTask',
            targetLogId: '',
            status: 'Failed',
            score: 0,
            oracleResults: [{
                oracleType: 'harbor-agent',
                passed: false,
                score: 0,
                message,
                details: { exitCode: agentResult.ExitCode },
            }],
            passedChecks: 0,
            failedChecks: 1,
            totalChecks: 1,
            actualOutput: {
                taskId: spec.TaskId,
                agentActorName,
                agentExitCode: agentResult.ExitCode,
            },
            errorMessage: message,
            failureClass: 'agent-exit',
            totalCost: 0,
            durationMs: Date.now() - startedAt,
        };
    }

    private buildNullExitErrorResult(
        phase: 'agent' | 'verifier',
        actorName: string,
        outcome: ProcessCaptureOutcome,
        startedAt: number,
    ): DriverExecutionResult {
        const stderrDetail = outcome.Stderr.trim();
        const message = stderrDetail
            ? `Harbor ${phase} sandbox "${actorName}" terminated with null exit code (transport/infrastructure error): ${stderrDetail}`
            : `Harbor ${phase} sandbox "${actorName}" terminated with null exit code (transport/infrastructure error).`;
        return this.buildErrorResult(new HarborDriverError('infrastructure', message), startedAt, 'infrastructure');
    }

    private buildTimeoutResult(
        spec: ValidatedHarborSpec,
        startedAt: number,
        phase: 'agent' | 'verifier',
        actorName: string,
    ): DriverExecutionResult {
        const limitSec = phase === 'verifier' ? spec.VerifierTimeoutSec : spec.TimeoutSec;
        const message = `Harbor ${phase} sandbox "${actorName}" timed out after ${limitSec}s.`;
        return {
            targetType: 'HarborTask',
            targetLogId: '',
            status: 'Timeout',
            score: 0,
            oracleResults: [],
            passedChecks: 0,
            failedChecks: 1,
            totalChecks: 1,
            errorMessage: message,
            failureClass: 'timeout',
            totalCost: 0,
            durationMs: Date.now() - startedAt,
        };
    }

    private buildErrorResult(
        error: unknown,
        startedAt: number,
        defaultClass: HarborDriverError['FailureClass'],
    ): DriverExecutionResult {
        const message = error instanceof Error ? error.message : String(error);
        const failureClass = error instanceof HarborDriverError ? error.FailureClass : defaultClass;
        return {
            targetType: 'HarborTask',
            targetLogId: '',
            status: 'Error',
            score: 0,
            oracleResults: [],
            passedChecks: 0,
            failedChecks: 1,
            totalChecks: 1,
            errorMessage: message,
            failureClass,
            totalCost: 0,
            durationMs: Date.now() - startedAt,
        };
    }
}

/** Validates every fail-closed Contract C/S-2 isolation invariant prior to provisioning. */
function ValidateHarborExecutionSpec(
    test: MJTestEntity,
    input: HarborTaskInputDefinition,
    config: HarborTaskDriverConfig,
): ValidatedHarborSpec {
    const taskId = resolveTaskId(test, input, config);
    const taskDigestSha256 = config.harbor?.taskDigestSha256 ?? test.ConfigurationObject?.harbor?.taskDigestSha256 ?? input.taskDigestSha256 ?? '';
    if (!taskDigestSha256) {
        throw new HarborDriverError('isolation-policy', 'Harbor task requires taskDigestSha256 provenance.');
    }

    assertSubstrateProviderPolicy(test, input, config);
    const allowedTestSubstrateOptions = validateAndFilterTestSubstrateOptions(config.substrate);
    assertNoSourceSnapshotTag(config);
    assertNoLocalFallbackOrSharedVerifier(input, config);
    assertAirGappedNetworkPolicy(test, input, config);
    assertNoHostMountsOrAttach(input, config);
    assertNoPrivilegedOrUnsafeNamespaces(input, config);

    const imageDigest = resolveAndValidatePinnedImage(test, input, config);
    const timeoutSec = resolveTimeoutSec(test, config);
    const verifierTimeoutSec = resolveVerifierTimeoutSec(input, timeoutSec);
    const rewardPath = validateRelativePath(
        config.rewardPath ?? input.verifier?.RewardPath ?? DEFAULT_REWARD_PATH,
        'rewardPath',
    );
    const verifierEntrypoint = validateRelativePath(
        input.verifier?.Entrypoint ?? DEFAULT_VERIFIER_ENTRYPOINT,
        'verifier.Entrypoint',
    );
    const { InstructionMarkdown, VerifierFiles } = validateAndVerifyTaskBundle(
        input,
        taskDigestSha256,
        verifierEntrypoint,
    );
    const verifierCommand = resolveVerifierCommand(verifierEntrypoint, config);
    const agentCommand = validateCommand(config.agentCommand ?? { Command: DEFAULT_AGENT_COMMAND, Args: [] }, 'agentCommand');
    const maxOutputBytes = resolvePositiveInt(config.maxOutputBytes, DEFAULT_HARBOR_DRIVER_MAX_OUTPUT_BYTES, 'maxOutputBytes');
    const maxArtifactBytes = resolvePositiveInt(config.maxArtifactBytes, DEFAULT_HARBOR_DRIVER_MAX_ARTIFACT_BYTES, 'maxArtifactBytes');
    const maxArtifactFiles = resolvePositiveInt(config.maxArtifactFiles, DEFAULT_HARBOR_DRIVER_MAX_ARTIFACT_FILES, 'maxArtifactFiles');
    const outputPaths = validateOutputPaths(config.outputPaths, rewardPath);
    const passThreshold = resolveFiniteNumber(config.passThreshold, DEFAULT_HARBOR_DRIVER_PASS_THRESHOLD, 'passThreshold');
    const environment = buildSanitizedEnvironment(taskId, taskDigestSha256, input.env, config.env);
    const memoryMb = readOptionalPositiveNumber(input.sandboxPolicy?.MemoryMb);
    const cpus = readOptionalPositiveNumber(input.sandboxPolicy?.CpuCount);

    return {
        TaskId: taskId,
        TaskDigestSha256: taskDigestSha256,
        ImageDigest: imageDigest,
        DerivedTemplateName: deriveHarborTemplateName(imageDigest, cpus, memoryMb),
        InstructionMarkdown,
        VerifierFiles,
        VerifierEntrypoint: verifierEntrypoint,
        TimeoutSec: timeoutSec,
        VerifierTimeoutSec: verifierTimeoutSec,
        MaxOutputBytes: maxOutputBytes,
        MaxArtifactBytes: maxArtifactBytes,
        MaxArtifactFiles: maxArtifactFiles,
        OutputPaths: outputPaths,
        PassThreshold: passThreshold,
        RewardPath: rewardPath,
        VerifyOnNonZeroExit: config.verifyOnNonZeroExit === true,
        AgentCommand: agentCommand,
        VerifierCommand: verifierCommand,
        Environment: environment,
        AllowedTestSubstrateOptions: allowedTestSubstrateOptions,
        MemoryMb: memoryMb,
        Cpus: cpus,
        HasHarborImportOrigin: detectHarborImportOrigin(test),
    };
}

/** Derives a DNS-safe ActorTemplate name from the full image digest and resource limits. */
function deriveHarborTemplateName(imageDigest: string, cpus?: number, memoryMb?: number): string {
    const cpuKey = cpus !== undefined ? String(Math.round(cpus * MILLICORES_PER_CPU)) : 'default';
    const memKey = memoryMb !== undefined ? String(Math.round(memoryMb * BYTES_PER_MIB)) : 'default';
    const digest = createHash('sha256').update(`${imageDigest}|cpu=${cpuKey}|mem=${memKey}`).digest('hex');
    return `mj-harbor-${digest.slice(0, TEMPLATE_HASH_HEX_LENGTH)}`;
}

function validateAndFilterTestSubstrateOptions(
    raw: SubstrateSandboxOptions | undefined,
): Pick<SubstrateSandboxOptions, 'warmIdleTtlSeconds' | 'preferredFidelity'> {
    if (!raw || typeof raw !== 'object') {
        return {};
    }
    const record = raw as Record<string, unknown>;
    for (const key of Object.keys(record)) {
        if (!ALLOWED_TEST_SUBSTRATE_KEYS.has(key)) {
            throw new HarborDriverError(
                'isolation-policy',
                `Test Configuration.substrate.${key} is forbidden; endpoints, atespace, template names, and egress keys must come strictly from host options or environment.`,
            );
        }
    }
    const result: Pick<SubstrateSandboxOptions, 'warmIdleTtlSeconds' | 'preferredFidelity'> = {};
    if (record.warmIdleTtlSeconds !== undefined) {
        if (typeof record.warmIdleTtlSeconds !== 'number' || !Number.isFinite(record.warmIdleTtlSeconds) || record.warmIdleTtlSeconds < 0) {
            throw new HarborDriverError('isolation-policy', 'Configuration.substrate.warmIdleTtlSeconds must be a finite number >= 0.');
        }
        result.warmIdleTtlSeconds = record.warmIdleTtlSeconds;
    }
    if (record.preferredFidelity !== undefined) {
        if (typeof record.preferredFidelity !== 'string' || !ALLOWED_SNAPSHOT_FIDELITIES.has(record.preferredFidelity)) {
            throw new HarborDriverError('isolation-policy', `Invalid Configuration.substrate.preferredFidelity "${String(record.preferredFidelity)}".`);
        }
        result.preferredFidelity = record.preferredFidelity as SubstrateSandboxOptions['preferredFidelity'];
    }
    return result;
}

function assertNoSourceSnapshotTag(config: HarborTaskDriverConfig): void {
    if (typeof config.sourceSnapshotTag === 'string' && config.sourceSnapshotTag.trim().length > 0) {
        throw new HarborDriverError(
            'isolation-policy',
            'config.sourceSnapshotTag is forbidden; Harbor tasks must boot strictly from their pinned immutable image digest.',
        );
    }
}

function validateAndVerifyTaskBundle(
    input: HarborTaskInputDefinition,
    expectedDigestSha256: string,
    verifierEntrypoint: string,
): { InstructionMarkdown: string; VerifierFiles: HarborBundleFile[] } {
    if (!Array.isArray(input.bundleFiles) || input.bundleFiles.length === 0) {
        throw new HarborDriverError(
            'isolation-policy',
            'Harbor task requires serialized bundleFiles so instruction.md and tests/ can be digest-verified and materialized.',
        );
    }

    const limits = ResolveHarborSecurityLimits();
    const decodedFiles: HarborBundleFile[] = input.bundleFiles.map((entry, idx) => {
        if (!entry || typeof entry.Path !== 'string' || typeof entry.ContentBase64 !== 'string') {
            throw new HarborDriverError('isolation-policy', `bundleFiles[${idx}] must contain string Path and ContentBase64.`);
        }
        const normalized = NormalizeBundlePath(entry.Path, limits);
        if (!normalized.Ok || !normalized.NormalizedPath) {
            throw new HarborDriverError(
                'isolation-policy',
                normalized.Issue?.Message ?? `Invalid bundleFiles[${idx}].Path "${entry.Path}".`,
            );
        }
        return {
            Path: normalized.NormalizedPath,
            Content: decodeStrictBase64(entry.ContentBase64, `bundleFiles[${idx}].ContentBase64`),
        };
    });

    const sanitized = SanitizeBundleFiles(decodedFiles, limits);
    const fatalIssue = sanitized.Issues.find(i => i.Severity === 'error');
    if (fatalIssue) {
        throw new HarborDriverError('isolation-policy', `Invalid Harbor bundle: ${fatalIssue.Message}`);
    }

    const actualDigest = ComputeTaskDigestSha256(sanitized.Files);
    if (actualDigest !== expectedDigestSha256) {
        throw new HarborDriverError(
            'isolation-policy',
            `Harbor bundle digest mismatch: expected "${expectedDigestSha256}", computed "${actualDigest}".`,
        );
    }

    const instructionFile = sanitized.Files.find(f => f.Path === INSTRUCTION_RELATIVE_PATH);
    const bundleInstruction = instructionFile ? Buffer.from(instructionFile.Content).toString('utf8') : '';
    const fieldInstruction = typeof input.instructionMarkdown === 'string' ? input.instructionMarkdown : '';
    if (bundleInstruction && fieldInstruction && bundleInstruction !== fieldInstruction) {
        throw new HarborDriverError(
            'isolation-policy',
            'input.instructionMarkdown does not match instruction.md inside verified bundleFiles.',
        );
    }
    const instructionMarkdown = bundleInstruction || fieldInstruction;
    if (!instructionMarkdown.trim()) {
        throw new HarborDriverError('isolation-policy', 'Harbor task requires non-empty instruction.md content.');
    }

    const hasEntrypoint = sanitized.Files.some(f => f.Path === verifierEntrypoint);
    if (!hasEntrypoint) {
        throw new HarborDriverError(
            'isolation-policy',
            `Verified Harbor bundle is missing verifier entrypoint "${verifierEntrypoint}".`,
        );
    }

    const verifierFiles = sanitized.Files.filter(f => f.Path.startsWith('tests/') || f.Path === verifierEntrypoint);
    return { InstructionMarkdown: instructionMarkdown, VerifierFiles: verifierFiles };
}

function decodeStrictBase64(raw: string, label: string): Uint8Array {
    const compact = raw.replace(/\s+/g, '');
    if (compact.length > 0 && (compact.length % 4 !== 0 || !STRICT_BASE64_REGEX.test(compact))) {
        throw new HarborDriverError('isolation-policy', `Invalid base64 encoding in ${label}.`);
    }
    return new Uint8Array(Buffer.from(compact, 'base64'));
}

function detectHarborImportOrigin(test: MJTestEntity): boolean {
    if (!test.ExpectedOutcomes || test.ExpectedOutcomes.trim() === '') {
        return false;
    }
    try {
        const parsed = JSON.parse(test.ExpectedOutcomes) as { source?: unknown };
        return parsed?.source === 'HarborImport';
    } catch {
        return false;
    }
}

function resolveTaskId(
    test: MJTestEntity,
    input: HarborTaskInputDefinition,
    config: HarborTaskDriverConfig,
): string {
    const taskId = (
        config.harbor?.taskId
        ?? test.ConfigurationObject?.harbor?.taskId
        ?? input.harborTaskId
        ?? ''
    ).trim();
    if (!taskId) {
        throw new HarborDriverError('isolation-policy', 'Harbor task requires a non-empty harborTaskId.');
    }
    return taskId;
}

function assertSubstrateProviderPolicy(
    test: MJTestEntity,
    input: HarborTaskInputDefinition,
    config: HarborTaskDriverConfig,
): void {
    const testSandbox = asRecord(test.ConfigurationObject?.sandbox);
    const candidates = [
        input.sandboxPolicy?.Provider,
        typeof input.sandboxPolicy?.provider === 'string' ? input.sandboxPolicy.provider : undefined,
        config.provider,
        typeof config.sandbox?.provider === 'string' ? config.sandbox.provider : undefined,
        typeof testSandbox?.provider === 'string' ? testSandbox.provider : undefined,
    ];
    for (const candidate of candidates) {
        if (candidate !== undefined && candidate.toLowerCase() !== REQUIRED_PROVIDER_NAME) {
            throw new HarborDriverError(
                'isolation-policy',
                `HarborTaskDriver strictly requires Substrate sandbox provider; rejected provider "${candidate}".`,
            );
        }
    }
}

function assertNoLocalFallbackOrSharedVerifier(
    input: HarborTaskInputDefinition,
    config: HarborTaskDriverConfig,
): void {
    const sb = input.sandboxPolicy ?? {};
    if (
        sb.AllowLocalFallback === true
        || sb.allow_local_fallback === true
        || config.allowLocalFallback === true
    ) {
        throw new HarborDriverError(
            'isolation-policy',
            'allow_local_fallback=true is strictly forbidden under Contract C/S-2.',
        );
    }
    if (
        sb.SeparateVerifier === false
        || sb.separate_verifier === false
        || config.separateVerifier === false
        || input.verifier?.environment_mode === 'shared'
    ) {
        throw new HarborDriverError(
            'isolation-policy',
            'HarborTaskDriver requires a separate clean verifier sandbox; shared verifier execution is forbidden.',
        );
    }
}

function assertAirGappedNetworkPolicy(
    test: MJTestEntity,
    input: HarborTaskInputDefinition,
    config: HarborTaskDriverConfig,
): void {
    const sb = input.sandboxPolicy ?? {};
    const testSandbox = asRecord(test.ConfigurationObject?.sandbox);
    const policies: Array<[string, unknown]> = [
        ['sandboxPolicy.NetworkPolicy', sb.NetworkPolicy],
        ['sandboxPolicy.network_policy', sb.network_policy],
        ['sandboxPolicy.networkPolicy', sb.networkPolicy],
        ['sandboxPolicy.network_mode', sb.network_mode],
        ['sandboxPolicy.networkMode', sb.networkMode],
        ['agent.network_mode', input.agent?.network_mode],
        ['agent.networkMode', input.agent?.networkMode],
        ['verifier.network_mode', input.verifier?.network_mode],
        ['verifier.networkMode', input.verifier?.networkMode],
        ['environment.network_mode', input.environment?.network_mode],
        ['environment.networkMode', input.environment?.networkMode],
        ['config.networkPolicy', config.networkPolicy],
        ['config.NetworkPolicy', config.NetworkPolicy],
        ['config.networkMode', config.networkMode],
        ['config.sandbox.networkPolicy', config.sandbox?.networkPolicy],
        ['test.Configuration.sandbox.networkPolicy', testSandbox?.networkPolicy],
    ];
    for (const [label, value] of policies) {
        if (value === undefined || value === null) {
            continue;
        }
        if (value !== 'none' && value !== 'no-network') {
            throw new HarborDriverError(
                'isolation-policy',
                `Network egress is strictly forbidden; "${label}" requested "${String(value)}" instead of "none".`,
            );
        }
    }
    if (
        sb.allow_internet === true
        || sb.allowInternet === true
        || input.environment?.allow_internet === true
        || input.environment?.allowInternet === true
    ) {
        throw new HarborDriverError(
            'isolation-policy',
            'Network egress is strictly forbidden; allow_internet=true is rejected.',
        );
    }
}

function assertNoHostMountsOrAttach(
    input: HarborTaskInputDefinition,
    config: HarborTaskDriverConfig,
): void {
    const sb = input.sandboxPolicy ?? {};
    const mountBags: Array<[string, unknown]> = [
        ['config.hostMounts', config.hostMounts],
        ['config.bindMounts', config.bindMounts],
        ['config.volumes', config.volumes],
        ['config.mounts', config.mounts],
        ['sandboxPolicy.hostMounts', sb.hostMounts],
        ['sandboxPolicy.host_mounts', sb.host_mounts],
        ['sandboxPolicy.bindMounts', sb.bindMounts],
        ['sandboxPolicy.bind_mounts', sb.bind_mounts],
        ['sandboxPolicy.volumes', sb.volumes],
        ['sandboxPolicy.mounts', sb.mounts],
        ['sandboxPolicy.resolvedWorkspacePath', sb.resolvedWorkspacePath],
        ['sandboxPolicy.resolvedAdditionalDirectories', sb.resolvedAdditionalDirectories],
        ['config.resolvedWorkspacePath', config.resolvedWorkspacePath],
        ['config.resolvedAdditionalDirectories', config.resolvedAdditionalDirectories],
    ];
    for (const [label, value] of mountBags) {
        if (hasNonEmptyValue(value)) {
            throw new HarborDriverError(
                'isolation-policy',
                `Host bind mounts are strictly forbidden; "${label}" must be absent or empty.`,
            );
        }
    }
    checkWorkspacePolicy(input.workspace, 'input.workspace');
    checkWorkspacePolicy(config.workspace, 'config.workspace');
    checkWorkspacePolicy(sb.workspace as HarborWorkspacePolicyInput | undefined, 'sandboxPolicy.workspace');
}

function checkWorkspacePolicy(workspace: HarborWorkspacePolicyInput | undefined, label: string): void {
    if (!workspace) {
        return;
    }
    if (workspace.mode === 'attach') {
        throw new HarborDriverError('isolation-policy', `Host workspace attach mode is forbidden ("${label}.mode=attach").`);
    }
    if (workspace.path || workspace.pathFromPayload || hasNonEmptyValue(workspace.additionalDirectories)) {
        throw new HarborDriverError('isolation-policy', `Host workspace paths are forbidden on "${label}".`);
    }
}

function assertNoPrivilegedOrUnsafeNamespaces(
    input: HarborTaskInputDefinition,
    config: HarborTaskDriverConfig,
): void {
    const sb = input.sandboxPolicy ?? {};
    const boolFlags: Array<[string, unknown]> = [
        ['config.privileged', config.privileged],
        ['sandboxPolicy.privileged', sb.privileged],
        ['config.hostNetwork', config.hostNetwork],
        ['sandboxPolicy.hostNetwork', sb.hostNetwork],
        ['sandboxPolicy.host_network', sb.host_network],
        ['config.hostPid', config.hostPid],
        ['sandboxPolicy.hostPid', sb.hostPid],
        ['sandboxPolicy.host_pid', sb.host_pid],
        ['config.hostIpc', config.hostIpc],
        ['sandboxPolicy.hostIpc', sb.hostIpc],
        ['sandboxPolicy.host_ipc', sb.host_ipc],
        ['config.allowRoot', config.allowRoot],
        ['config.runAsRoot', config.runAsRoot],
        ['sandboxPolicy.allowRoot', sb.allowRoot],
        ['sandboxPolicy.runAsRoot', sb.runAsRoot],
    ];
    for (const [label, value] of boolFlags) {
        if (value === true) {
            throw new HarborDriverError('isolation-policy', `Privileged or unsafe namespace flag "${label}=true" is forbidden.`);
        }
    }
    if (hasNonEmptyValue(config.capAdd) || hasNonEmptyValue(sb.capAdd) || hasNonEmptyValue(sb.cap_add)) {
        throw new HarborDriverError('isolation-policy', 'Adding Linux capabilities (capAdd) is strictly forbidden.');
    }
    assertSafeSecurityOpt(config.securityOpt, 'config.securityOpt');
    assertSafeSecurityOpt(sb.securityOpt, 'sandboxPolicy.securityOpt');
    assertSafeSecurityOpt(sb.security_opt, 'sandboxPolicy.security_opt');
    assertNotHostNamespace(config.pidMode, 'config.pidMode');
    assertNotHostNamespace(sb.pidMode, 'sandboxPolicy.pidMode');
    assertNotHostNamespace(sb.pid_mode, 'sandboxPolicy.pid_mode');
    assertNotHostNamespace(config.ipcMode, 'config.ipcMode');
    assertNotHostNamespace(sb.ipcMode, 'sandboxPolicy.ipcMode');
    assertNotHostNamespace(sb.ipc_mode, 'sandboxPolicy.ipc_mode');
}

function assertSafeSecurityOpt(raw: unknown, label: string): void {
    if (!Array.isArray(raw)) {
        return;
    }
    for (const entry of raw) {
        if (typeof entry === 'string' && /(?:unconfined|privileged)/i.test(entry)) {
            throw new HarborDriverError('isolation-policy', `Unsafe security option "${entry}" rejected on "${label}".`);
        }
    }
}

function assertNotHostNamespace(raw: unknown, label: string): void {
    if (typeof raw === 'string' && raw.toLowerCase() === 'host') {
        throw new HarborDriverError('isolation-policy', `Host namespace "${label}=host" is strictly forbidden.`);
    }
}

function resolveAndValidatePinnedImage(
    test: MJTestEntity,
    input: HarborTaskInputDefinition,
    config: HarborTaskDriverConfig,
): string {
    const candidates = [
        config.imageDigest,
        config.image,
        config.harbor?.imageDigest,
        test.ConfigurationObject?.harbor?.imageDigest,
        input.sandboxPolicy?.Image,
    ]
        .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
        .map(v => v.trim());

    if (candidates.length === 0) {
        throw new HarborDriverError(
            'isolation-policy',
            'Harbor task requires an immutable digest-pinned image reference (@sha256:<64-hex>).',
        );
    }
    const unique = new Set(candidates);
    if (unique.size > 1) {
        throw new HarborDriverError(
            'isolation-policy',
            `Conflicting image references specified for Harbor task: ${Array.from(unique).join(', ')}.`,
        );
    }
    const image = candidates[0];
    if (!PINNED_IMAGE_DIGEST_REGEX.test(image)) {
        throw new HarborDriverError(
            'isolation-policy',
            `Container image "${image}" must be pinned by immutable digest (@sha256:<64-lowercase-hex>); mutable tags are forbidden.`,
        );
    }
    return image;
}

function resolveTimeoutSec(test: MJTestEntity, config: HarborTaskDriverConfig): number {
    const candidate = config.timeoutSec
        ?? config.harbor?.timeoutSec
        ?? test.ConfigurationObject?.harbor?.timeoutSec
        ?? (config.maxExecutionTime ? Math.floor(config.maxExecutionTime / MS_PER_SECOND) : undefined)
        ?? (test.MaxExecutionTimeMS ? Math.floor(test.MaxExecutionTimeMS / MS_PER_SECOND) : undefined)
        ?? DEFAULT_HARBOR_DRIVER_TIMEOUT_SEC;

    if (!Number.isInteger(candidate) || candidate < MIN_TIMEOUT_SEC || candidate > MAX_TIMEOUT_SEC) {
        throw new HarborDriverError(
            'isolation-policy',
            `timeoutSec must be an integer between ${MIN_TIMEOUT_SEC} and ${MAX_TIMEOUT_SEC}; received ${String(candidate)}.`,
        );
    }
    return candidate;
}

function resolveVerifierTimeoutSec(input: HarborTaskInputDefinition, fallbackSec: number): number {
    const candidate = input.verifier?.TimeoutSec ?? fallbackSec;
    if (!Number.isInteger(candidate) || candidate < MIN_TIMEOUT_SEC || candidate > MAX_TIMEOUT_SEC) {
        throw new HarborDriverError(
            'isolation-policy',
            `verifier.TimeoutSec must be an integer between ${MIN_TIMEOUT_SEC} and ${MAX_TIMEOUT_SEC}; received ${String(candidate)}.`,
        );
    }
    return candidate;
}

function resolveVerifierCommand(verifierEntrypoint: string, config: HarborTaskDriverConfig): HarborSandboxCommand {
    if (config.verifierCommand) {
        return validateCommand(config.verifierCommand, 'verifierCommand');
    }
    return { Command: `${SANDBOX_WORKSPACE_PATH}/${verifierEntrypoint}`, Args: [] };
}

function validateOutputPaths(rawPaths: string[] | undefined, rewardPath: string): string[] {
    if (rawPaths === undefined) {
        return [];
    }
    if (!Array.isArray(rawPaths)) {
        throw new HarborDriverError('isolation-policy', 'config.outputPaths must be an array of relative paths.');
    }
    return rawPaths.map((raw, idx) => {
        if (typeof raw !== 'string') {
            throw new HarborDriverError('isolation-policy', `config.outputPaths[${idx}] must be a string.`);
        }
        const safe = validateRelativePath(raw, `config.outputPaths[${idx}]`);
        if (isProtectedVerifierPath(safe, rewardPath)) {
            throw new HarborDriverError(
                'isolation-policy',
                `config.outputPaths[${idx}] ("${safe}") cannot target protected verifier or reward paths.`,
            );
        }
        return safe;
    });
}

function isProtectedVerifierPath(relPath: string, rewardPath: string): boolean {
    return (
        relPath === 'tests'
        || relPath.startsWith('tests/')
        || relPath === 'logs/verifier'
        || relPath.startsWith('logs/verifier/')
        || relPath === rewardPath
    );
}

function validateCommand(cmd: HarborSandboxCommand, label: string): HarborSandboxCommand {
    if (!cmd.Command || cmd.Command.trim().length === 0) {
        throw new HarborDriverError('isolation-policy', `${label}.Command must be a non-empty string.`);
    }
    const args = cmd.Args ?? [];
    if (!Array.isArray(args) || args.some(arg => typeof arg !== 'string')) {
        throw new HarborDriverError('isolation-policy', `${label}.Args must be an array of strings.`);
    }
    return { Command: cmd.Command.trim(), Args: [...args] };
}

function validateRelativePath(raw: string, label: string): string {
    const normalized = raw.trim().replace(/^\.\//, '');
    if (!SAFE_RELATIVE_PATH_REGEX.test(normalized)) {
        throw new HarborDriverError('isolation-policy', `Invalid relative path "${raw}" for ${label}.`);
    }
    return normalized;
}

function buildSanitizedEnvironment(
    taskId: string,
    taskDigestSha256: string,
    inputEnv?: Record<string, string>,
    configEnv?: Record<string, string>,
): Record<string, string> {
    const sanitized: Record<string, string> = { ...SAFE_SANDBOX_BASE_ENV };
    const copySafe = (source?: Record<string, string>): void => {
        if (!source) {
            return;
        }
        for (const [key, value] of Object.entries(source)) {
            if (typeof value !== 'string' || !ENV_NAME_REGEX.test(key)) {
                continue;
            }
            if (SECRET_ENV_NAME_REGEX.test(key)) {
                continue;
            }
            sanitized[key] = value;
        }
    };
    copySafe(inputEnv);
    copySafe(configEnv);
    sanitized.HARBOR_TASK_ID = taskId;
    sanitized.HARBOR_TASK_DIGEST_SHA256 = taskDigestSha256;
    sanitized.HARBOR_NETWORK_POLICY = 'none';
    return sanitized;
}

function assertSubstrateProvider(provider: ISandboxProvider | null | undefined): ISandboxProvider {
    if (!provider) {
        throw new HarborDriverError(
            'infrastructure',
            'SubstrateSandboxProvider is unavailable. Zero local fallback is permitted.',
        );
    }
    if (provider.Name !== REQUIRED_PROVIDER_NAME) {
        throw new HarborDriverError(
            'infrastructure',
            `Expected Substrate sandbox provider ("${REQUIRED_PROVIDER_NAME}"), received "${String(provider.Name ?? 'unknown')}".`,
        );
    }
    return provider;
}

async function provisionSubstratePhase(
    provider: ISandboxProvider,
    key: WorkspaceKey,
    spec: ValidatedHarborSpec,
    resolvedSubstrate: SubstrateSandboxOptions,
): Promise<SandboxPhaseProvenance> {
    // Only pass isolation/resource fields that Substrate ateapi.v1.ActorTemplate enforces on the wire
    // (image digest, CPU millicores, memory bytes, and default-deny empty egress policy).
    const sandboxConfig: SandboxConfig = {
        provider: 'substrate',
        NetworkPolicy: 'none',
        Image: spec.ImageDigest,
        Concurrency: 'fail',
        ...(spec.MemoryMb !== undefined ? { MemoryMb: spec.MemoryMb } : {}),
        ...(spec.Cpus !== undefined ? { Cpus: spec.Cpus } : {}),
        substrate: resolvedSubstrate,
    };
    const handle = await provider.Provision(key, sandboxConfig);
    if (handle.Provider !== REQUIRED_PROVIDER_NAME) {
        await safeFinalize(provider, handle, 'failure', () => {
            // Preserve the fail-closed provider mismatch error as the primary error.
        });
        throw new HarborDriverError(
            'infrastructure',
            `Provisioned sandbox handle reported non-Substrate provider "${String(handle.Provider ?? 'unknown')}".`,
        );
    }
    return {
        ActorName: extractActorName(handle, key),
        Handle: handle,
    };
}

function extractActorName(handle: SandboxHandle, key: WorkspaceKey): string {
    if (handle.CleanupToken) {
        try {
            const parsed = JSON.parse(handle.CleanupToken) as { actorName?: unknown };
            if (typeof parsed.actorName === 'string' && parsed.actorName.trim().length > 0) {
                return parsed.actorName.trim();
            }
        } catch {
            // Ignore opaque cleanup tokens and derive deterministically below.
        }
    }
    return BuildSubstrateActorName(key);
}

function buildProcessSpec(
    command: HarborSandboxCommand,
    spec: ValidatedHarborSpec,
    extraEnv: Record<string, string>,
): HarnessProcessSpec {
    return {
        Command: command.Command,
        Args: command.Args ?? [],
        Environment: { ...spec.Environment, ...extraEnv },
        WorkingDirectory: SANDBOX_WORKSPACE_PATH,
    };
}

async function deliverInstructionToAgent(agentHandle: SandboxHandle, spec: ValidatedHarborSpec): Promise<void> {
    await importFilesIntoSandbox(
        agentHandle,
        [{ Path: INSTRUCTION_RELATIVE_PATH, Content: Buffer.from(spec.InstructionMarkdown, 'utf8') }],
        spec,
        'agent-instruction-import',
        undefined,
    );
}

async function exportAgentArtifacts(
    agentHandle: SandboxHandle,
    spec: ValidatedHarborSpec,
): Promise<HarborBundleFile[]> {
    const base64MaxBytes = Math.max(
        spec.MaxOutputBytes,
        Math.ceil((spec.MaxArtifactBytes * 4) / 3) + BASE64_STDOUT_OVERHEAD_BYTES,
    );
    const result = await runProcessWithLimits(
        agentHandle,
        buildProcessSpec(
            {
                Command: 'sh',
                Args: [
                    '-c',
                    EXPORT_ARTIFACTS_SCRIPT,
                    'mj-harbor-export',
                    SANDBOX_WORKSPACE_PATH,
                    String(spec.MaxArtifactBytes),
                    String(spec.MaxArtifactFiles),
                    ...spec.OutputPaths,
                ],
            },
            spec,
            { HARBOR_PHASE: 'agent-artifact-export' },
        ),
        spec.TimeoutSec * MS_PER_SECOND,
        base64MaxBytes,
    );
    if (result.TimedOut || result.OutputLimitExceeded) {
        throw new HarborDriverError('output-limit', result.ErrorMessage ?? 'Agent artifact export exceeded limits.');
    }
    if (result.ExitCode !== 0) {
        const stderr = result.Stderr.trim();
        throw new HarborDriverError(
            'infrastructure',
            `Agent artifact export failed (exit=${String(result.ExitCode)})${stderr ? `: ${stderr}` : '.'}`,
        );
    }

    const compactBase64 = result.Stdout.replace(/\s+/g, '');
    if (compactBase64.length === 0) {
        return [];
    }
    const tarBytes = decodeStrictBase64(compactBase64, 'agent artifact export');
    if (tarBytes.byteLength > spec.MaxArtifactBytes) {
        throw new HarborDriverError(
            'output-limit',
            `Exported agent artifacts (${tarBytes.byteLength} bytes) exceed limit of ${spec.MaxArtifactBytes} bytes.`,
        );
    }

    const limits = ResolveHarborSecurityLimits({
        MaxFiles: spec.MaxArtifactFiles,
        MaxTotalBytes: spec.MaxArtifactBytes,
        MaxFileBytes: spec.MaxArtifactBytes,
    });
    const decoded = DecodeTarSafely(tarBytes, limits);
    const fatalIssue = decoded.Issues.find(i => i.Severity === 'error');
    if (fatalIssue) {
        throw new HarborDriverError(
            'isolation-policy',
            `Agent artifact export rejected by tar safety check: ${fatalIssue.Message}`,
        );
    }

    for (const file of decoded.Files) {
        if (isProtectedVerifierPath(file.Path, spec.RewardPath)) {
            throw new HarborDriverError(
                'isolation-policy',
                `Agent attempted to export protected verifier/reward path "${file.Path}".`,
            );
        }
    }
    return decoded.Files;
}

async function importFilesIntoSandbox(
    handle: SandboxHandle,
    files: HarborBundleFile[],
    spec: ValidatedHarborSpec,
    phase: 'agent-instruction-import' | 'verifier-artifact-import' | 'verifier-test-import',
    executablePath: string | undefined,
): Promise<void> {
    for (const file of files) {
        const mode = executablePath && file.Path === executablePath ? 'exec' : 'file';
        const payloadBase64 = Buffer.from(file.Content).toString('base64');
        const result = await runProcessWithLimits(
            handle,
            buildProcessSpec(
                { Command: 'sh', Args: ['-c', IMPORT_FILE_SCRIPT, 'mj-harbor-import', file.Path, mode] },
                spec,
                {
                    HARBOR_PHASE: phase,
                    HARBOR_FILE_PATH: file.Path,
                    HARBOR_FILE_MODE: mode,
                },
            ),
            spec.TimeoutSec * MS_PER_SECOND,
            spec.MaxOutputBytes,
            payloadBase64,
        );
        if (result.TimedOut || result.OutputLimitExceeded || result.ExitCode !== 0) {
            const stderr = result.Stderr.trim();
            throw new HarborDriverError(
                'infrastructure',
                `Failed to import "${file.Path}" during ${phase} (exit=${String(result.ExitCode)})${stderr ? `: ${stderr}` : '.'}`,
            );
        }
    }
}

async function prepareVerifierRewardPath(
    verifierHandle: SandboxHandle,
    spec: ValidatedHarborSpec,
): Promise<void> {
    const result = await runProcessWithLimits(
        verifierHandle,
        buildProcessSpec(
            { Command: 'sh', Args: ['-c', PREPARE_REWARD_PATH_SCRIPT, 'mj-harbor-reward-prep', spec.RewardPath] },
            spec,
            { HARBOR_PHASE: 'verifier-reward-prepare', HARBOR_REWARD_PATH: spec.RewardPath },
        ),
        spec.VerifierTimeoutSec * MS_PER_SECOND,
        spec.MaxOutputBytes,
    );
    if (result.TimedOut || result.OutputLimitExceeded || result.ExitCode !== 0) {
        const stderr = result.Stderr.trim();
        throw new HarborDriverError(
            'infrastructure',
            `Failed to clear reward path "${spec.RewardPath}" before verifier run (exit=${String(result.ExitCode)})${stderr ? `: ${stderr}` : '.'}`,
        );
    }
}

async function runProcessWithLimits(
    handle: SandboxHandle,
    processSpec: HarnessProcessSpec,
    timeoutMs: number,
    maxOutputBytes: number,
    stdinPayload?: string,
): Promise<ProcessCaptureOutcome> {
    const abortController = new AbortController();
    let timedOut = false;
    let outputLimitExceeded = false;
    let killIssued = false;
    let capturedBytes = 0;
    const stdoutLines: string[] = [];
    const stderrLines: string[] = [];

    const proc = handle.Executor.Run({
        ...processSpec,
        CancellationToken: abortController.signal,
    });
    if (stdinPayload !== undefined && proc.Stdin) {
        proc.Stdin.end(stdinPayload, 'utf8');
    }

    const killOnce = (): void => {
        if (!killIssued) {
            killIssued = true;
            proc.Kill();
        }
    };
    const timer = setTimeout(() => {
        timedOut = true;
        abortController.abort();
        killOnce();
    }, timeoutMs);

    const drain = async (stream: AsyncIterable<string>, target: string[]): Promise<void> => {
        for await (const line of stream) {
            capturedBytes += Buffer.byteLength(line, 'utf8') + 1;
            if (capturedBytes > maxOutputBytes) {
                outputLimitExceeded = true;
                abortController.abort();
                killOnce();
                return;
            }
            target.push(line);
        }
    };

    try {
        const [, , exitCode] = await Promise.all([
            drain(proc.Stdout, stdoutLines),
            drain(proc.Stderr, stderrLines),
            proc.ExitCode,
        ]);
        return {
            ExitCode: exitCode,
            Stdout: stdoutLines.join('\n'),
            Stderr: stderrLines.join('\n'),
            TimedOut: timedOut,
            Aborted: abortController.signal.aborted,
            OutputLimitExceeded: outputLimitExceeded,
            ...(outputLimitExceeded ? { ErrorMessage: `Sandbox output exceeded cap of ${maxOutputBytes} bytes.` } : {}),
        };
    } finally {
        clearTimeout(timer);
        if (timedOut || outputLimitExceeded) {
            killOnce();
        }
    }
}

async function readAuthoritativeRewardFile(
    verifierHandle: SandboxHandle,
    verifierResult: ProcessCaptureOutcome,
    spec: ValidatedHarborSpec,
): Promise<HarborRewardResult> {
    const readResult = await runProcessWithLimits(
        verifierHandle,
        buildProcessSpec(
            { Command: 'cat', Args: [`${SANDBOX_WORKSPACE_PATH}/${spec.RewardPath}`] },
            spec,
            { HARBOR_PHASE: 'verifier-reward-read', HARBOR_REWARD_PATH: spec.RewardPath },
        ),
        spec.VerifierTimeoutSec * MS_PER_SECOND,
        spec.MaxOutputBytes,
    );
    if (readResult.TimedOut || readResult.OutputLimitExceeded) {
        throw new HarborDriverError(
            'output-limit',
            readResult.ErrorMessage ?? `Reading reward file "${spec.RewardPath}" exceeded limits.`,
        );
    }
    if (readResult.ExitCode === null) {
        const stderr = readResult.Stderr.trim();
        throw new HarborDriverError(
            'infrastructure',
            `Transport failure reading reward file "${spec.RewardPath}"${stderr ? `: ${stderr}` : '.'}`,
        );
    }
    if (readResult.ExitCode !== 0) {
        const verifierStderr = verifierResult.Stderr.trim();
        throw new HarborDriverError(
            'reward-parse',
            `Failed to read Harbor reward file "${spec.RewardPath}" from verifier sandbox (readExit=${String(readResult.ExitCode)}, verifierExit=${String(verifierResult.ExitCode)})${verifierStderr ? `: ${verifierStderr}` : '.'}`,
        );
    }
    const parsed = ParseHarborReward(readResult.Stdout, spec.RewardPath, { PassThreshold: spec.PassThreshold });
    if (!parsed.Ok || !parsed.Reward) {
        throw new HarborDriverError('reward-parse', parsed.Error ?? `Invalid Harbor reward at "${spec.RewardPath}".`);
    }
    return parsed.Reward;
}

async function safeFinalize(
    provider: ISandboxProvider,
    handle: SandboxHandle,
    outcome: SandboxFinalizeOutcome,
    onError: (msg: string) => void,
): Promise<void> {
    try {
        await provider.Finalize(handle, outcome);
    } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        onError(`HarborTaskDriver finalize error: ${detail}`);
    }
}

function sanitizeKeySegment(raw: string): string {
    const cleaned = raw.toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-').replace(/^-+|-+$/g, '');
    return cleaned.length > 0 ? cleaned.slice(0, 32) : 'task';
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : undefined;
}

function hasNonEmptyValue(value: unknown): boolean {
    if (value === undefined || value === null || value === false || value === '') {
        return false;
    }
    if (Array.isArray(value)) {
        return value.length > 0;
    }
    if (typeof value === 'object') {
        return Object.keys(value).length > 0;
    }
    return true;
}

function readOptionalPositiveNumber(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

function resolvePositiveInt(value: unknown, fallback: number, label: string): number {
    if (value === undefined) {
        return fallback;
    }
    if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
        throw new HarborDriverError('isolation-policy', `${label} must be a positive integer.`);
    }
    return value;
}

function resolveFiniteNumber(value: unknown, fallback: number, label: string): number {
    if (value === undefined) {
        return fallback;
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new HarborDriverError('isolation-policy', `${label} must be a finite number.`);
    }
    return value;
}

function clampUnitScore(value: number): number {
    if (!Number.isFinite(value)) {
        return 0;
    }
    return Math.max(0, Math.min(1, value));
}
