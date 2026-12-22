export * from './types.js';
export * from './HarnessAgentType.js';
export * from './HarnessAgentBase.js';
export * from './HarnessCredentialResolver.js';
export * from './HarnessQuotaClassifier.js';
export * from './HarnessAccountPoolService.js';

export * from './adapters/BaseHarnessAdapter.js';
export * from './adapters/BaseCliHarnessAdapter.js';
export * from './adapters/BaseCloudHarnessAdapter.js';
export * from './adapters/StdioJsonAdapter.js';
export * from './adapters/ClaudeCodeCliAdapter.js';
export * from './adapters/ClaudeCodeCloudAdapter.js';
export * from './adapters/CodexAdapter.js';
export * from './adapters/CodexCloudAdapter.js';
export * from './adapters/OpenCodeAdapter.js';
export * from './adapters/GeminiCliAdapter.js';
export * from './adapters/AntigravityCliAdapter.js';
export * from './adapters/AntigravityCloudAdapter.js';
export * from './adapters/PiAdapter.js';
export * from './sandbox/SandboxExecutor.js';
export * from './sandbox/ISandboxProvider.js';
export * from './sandbox/ChildProcessExecutor.js';
export * from './sandbox/HostEnvironment.js';
export * from './sandbox/DockerSandboxProvider.js';
export * from './sandbox/LocalDirectorySandboxProvider.js';
export * from './sandbox/CloudSandboxProvider.js';
export * from './sandbox/SubstrateSandboxProvider.js';
export * from './sandbox/SubstrateExecExecutor.js';
export * from './substrate/SubstrateControlClient.js';
export * from './substrate/MJSubstrateCredentialProvider.js';
export * from './egress/CompileHierarchicalEgressRules.js';
export * from './egress/EgressQuotaTracker.js';
export * from './egress/CrossActorCollusionDetector.js';
export * from './egress/EgressDecisionAuditor.js';
export * from './egress/EgressGovernanceRuntime.js';

/**
 * Tree-shaking guard.
 *
 * The adapters register themselves with ClassFactory via `@RegisterClass` as a side effect of being
 * loaded. A bundler that sees no direct import of a module is free to drop it, which would leave
 * `AIAgentHarness.DriverClass` resolving to nothing at runtime — a failure that only appears in a
 * built artifact, never in dev. Calling this from a consumer's startup path keeps them reachable.
 */
export function LoadAgentHarnessAdapters(): void {
    // Intentionally empty — the imports above are the point.
}
