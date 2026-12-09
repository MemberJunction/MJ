export { ReactTestHarness, TestHarnessOptions } from './lib/test-harness';
export { BrowserManager, BrowserContextOptions, ClassifyConnectEndpoint } from './lib/browser-context';
export { NetworkAllowlist, NetworkAccessMode, HostOfUrl, RedactUrl, BROWSER_LAUNCH_ARGS, DISABLE_WEBRTC_SCRIPT } from './lib/network-policy';
export { AllowlistProxy } from './lib/network-proxy';
// Export the component runner that uses the real React runtime UMD bundle
export {
  ComponentRunner,
  ComponentExecutionOptions,
  ComponentExecutionResult,
  DataCapOptions,
  DataAccessRecord,
  // Exported so callers can reason about the ceiling they are overriding.
  DEFAULT_RUN_VIEW_MAX_ROWS,
  DEFAULT_RUN_QUERY_MAX_ROWS,
  // Identity resolution for the data bridges, mirroring how RunView/RunQuery resolve a target.
  DescribeQueryTarget,
  DescribeViewTarget,
  ResolveQueryTarget,
  ResolveViewTarget,
  DataAccessIdentity,
  // The page's network allowlist: which library URLs it allows, and the rule of a blocked request.
  LibraryNetworkUrls,
  CoreRuntimeNetworkUrls,
  NETWORK_REQUEST_BLOCKED_RULE,
} from './lib/component-runner';
export { AssertionHelpers } from './lib/assertion-helpers';
export {
  RunAccessibilityAudit,
  runAccessibilityAudit,
  ResolveAxeCoreScriptPath,
  ToHarnessAccessibilityViolations,
  AccessibilityAuditError,
  DEFAULT_FAIL_ON_IMPACTS,
  DEFAULT_ACCESSIBILITY_TAGS,
  type AccessibilityImpact,
  type AccessibilityAuditNode,
  type AccessibilityAuditViolation,
  type AccessibilityAuditCounts,
  type AccessibilityAuditRawResults,
  type AccessibilityPageDriver,
  type AccessibilityAuditRunnerInput,
  type AccessibilityAuditRunner,
  type AccessibilityAuditOptions,
  type AccessibilityAuditResult,
} from './lib/accessibility-audit';

// NOTE: The lint engine API (ComponentLinter, LintResult, Violation, BaseLintRule,
// LibraryLintCache, CompiledLibraryRules, CompiledValidator, LinterOptions) was
// previously re-exported here for back-compat after the 5.37 extraction. Those
// re-exports were removed in 5.38 per the project's no-re-exports-between-packages
// rule.
//
// Import directly from the source packages:
//   import { ComponentLinter, LintResult, Violation } from '@memberjunction/react-linter';
//   import { ComponentSpec } from '@memberjunction/interactive-component-types';
