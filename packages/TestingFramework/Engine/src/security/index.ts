/**
 * @fileoverview Barrel exporting the MemberJunction Extensible White-Hat Security
 * Verification Harness (`BaseSecurityProbe`, built-in probe suite, runner, and scorecard).
 * @module @memberjunction/testing-engine
 */

export * from './types';
export * from './SecurityHttpHelpers';
export * from './BaseSecurityProbe';
export * from './ScorecardGenerator';
export * from './SecurityProbeRunner';

// Built-in Tier 1 deterministic security probes (importing registers each via @RegisterClass)
export * from './probes/HttpSurfaceAndAnonAuthProbe';
export * from './probes/GraphQLWsAndLimitsProbe';
export * from './probes/ResourceLimitVerificationProbe';
export * from './probes/MultiPrincipalRlsFlsProbe';
export * from './probes/RemoteOpsSurfaceProbe';
export * from './probes/PagesPasscodeGateProbe';
export * from './probes/McpA2ASecurityProbe';
export * from './probes/LocalSSRFAndSandboxProbe';
export * from './probes/BizAppsEstateDiscoveryProbe';

// Tier 2 multi-model agentic security verification harness
export * from './agentic';
