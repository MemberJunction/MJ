import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import type axe from 'axe-core';
import type { Violation } from '@memberjunction/react-linter';

const _require = createRequire(import.meta.url);

/**
 * Supported axe-core impact severity levels ordered from lowest to highest.
 */
export type AccessibilityImpact = 'minor' | 'moderate' | 'serious' | 'critical';

/**
 * Default impact thresholds that cause {@link RunAccessibilityAudit} to fail.
 */
export const DEFAULT_FAIL_ON_IMPACTS: readonly AccessibilityImpact[] = [
  'serious',
  'critical',
];

/**
 * Default WCAG rule-tag set applied when callers do not override `tags`.
 */
export const DEFAULT_ACCESSIBILITY_TAGS: readonly string[] = [
  'wcag2a',
  'wcag2aa',
  'wcag21a',
  'wcag21aa',
];

const IMPACT_ORDER: Readonly<Record<AccessibilityImpact, number>> = {
  critical: 0,
  serious: 1,
  moderate: 2,
  minor: 3,
};

const UNKNOWN_IMPACT_RANK = 4; // Fallback sort rank after 'minor' (index 3)

/**
 * Simplified DOM node detail reported for an axe-core rule violation.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface AccessibilityAuditNode {
  html: string;
  target: string[];
  failureSummary?: string;
  impact?: AccessibilityImpact | null;
}

/**
 * Normalized accessibility violation derived from axe-core results.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface AccessibilityAuditViolation {
  id: string;
  impact: AccessibilityImpact | null;
  description: string;
  help: string;
  helpUrl: string;
  tags: string[];
  nodes: AccessibilityAuditNode[];
}

/**
 * Aggregated counts for blocking/non-blocking violations, passes, and incomplete checks.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface AccessibilityAuditCounts {
  critical: number;
  serious: number;
  moderate: number;
  minor: number;
  unknownImpact: number;
  totalViolations: number;
  blockingViolations: number;
  warningViolations: number;
  passes: number;
  incomplete: number;
}

/**
 * Subset of axe-core result arrays consumed by {@link RunAccessibilityAudit}.
 */
export type AccessibilityAuditRawResults = Pick<
  axe.AxeResults,
  'violations' | 'passes' | 'incomplete'
>;

/**
 * Minimal page evaluation driver satisfied by Playwright's `Page` and deterministic test doubles.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface AccessibilityPageDriver {
  evaluate<TArg, TResult>(
    pageFunction: (arg: TArg) => TResult | Promise<TResult>,
    arg: TArg
  ): Promise<TResult>;
  addScriptTag(options: { content?: string; path?: string }): Promise<object>;
}

/**
 * Normalized input passed into an {@link AccessibilityAuditRunner}.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface AccessibilityAuditRunnerInput {
  context?: axe.SerialContextObject;
  runOptions: axe.RunOptions;
}

/**
 * Custom runner hook allowing alternative axe-core transports or unit-test stubs.
 */
export type AccessibilityAuditRunner = (
  page: AccessibilityPageDriver,
  input: AccessibilityAuditRunnerInput
) => Promise<AccessibilityAuditRawResults>;

/**
 * Options controlling rule selection, scope, and pass/fail thresholds for {@link RunAccessibilityAudit}.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface AccessibilityAuditOptions {
  /** CSS selectors included in the audit scope. Defaults to the entire document. */
  include?: string[];
  /** CSS selectors excluded from the audit scope. */
  exclude?: string[];
  /** WCAG/axe tags evaluated (`wcag2a`, `wcag2aa`, etc.). Pass empty array to run all enabled rules. */
  tags?: string[];
  /** Specific axe rule IDs to disable. */
  disabledRules?: string[];
  /** Specific axe rule IDs to explicitly enable. */
  enabledRules?: string[];
  /** Impact severities considered blocking failures. Defaults to `['serious', 'critical']`. */
  failOnImpacts?: readonly AccessibilityImpact[];
  /** Throw {@link AccessibilityAuditError} immediately when blocking violations exist. Defaults to `false`. */
  throwOnFailure?: boolean;
  /** Optional runner override (primarily for deterministic offline unit tests). */
  axeRunner?: AccessibilityAuditRunner;
}

/**
 * Structured report returned by {@link RunAccessibilityAudit}.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface AccessibilityAuditResult {
  passed: boolean;
  failOnImpacts: AccessibilityImpact[];
  blockingViolations: AccessibilityAuditViolation[];
  warningViolations: AccessibilityAuditViolation[];
  allViolations: AccessibilityAuditViolation[];
  passesCount: number;
  incompleteCount: number;
  counts: AccessibilityAuditCounts;
  summary: string;
  axeSourceResolved: boolean;
}

/**
 * Error thrown by {@link RunAccessibilityAudit} when `throwOnFailure` is enabled and blocking violations exist.
 */
export class AccessibilityAuditError extends Error {
  public readonly result: AccessibilityAuditResult;

  constructor(result: AccessibilityAuditResult) {
    super(result.summary);
    this.name = 'AccessibilityAuditError';
    this.result = result;
  }
}

let cachedAxeScriptSource: string | null = null;

/**
 * Resolves the local filesystem path to the installed `axe-core` browser bundle (`axe.min.js` or `axe.js`).
 */
export function ResolveAxeCoreScriptPath(): string {
  const pkgJsonPath = _require.resolve('axe-core/package.json');
  const pkgDir = path.dirname(pkgJsonPath);
  const minifiedPath = path.join(pkgDir, 'axe.min.js');
  if (existsSync(minifiedPath)) {
    return minifiedPath;
  }
  const unminifiedPath = path.join(pkgDir, 'axe.js');
  if (existsSync(unminifiedPath)) {
    return unminifiedPath;
  }
  throw new Error(`Unable to locate axe.min.js or axe.js inside ${pkgDir}`);
}

function loadAxeCoreScriptSource(): string {
  if (cachedAxeScriptSource === null) {
    const scriptPath = ResolveAxeCoreScriptPath();
    cachedAxeScriptSource = readFileSync(scriptPath, 'utf-8');
  }
  return cachedAxeScriptSource;
}

function buildAxeContext(options: AccessibilityAuditOptions): axe.SerialContextObject | undefined {
  const include = options.include?.filter((selector) => selector.trim().length > 0);
  const exclude = options.exclude?.filter((selector) => selector.trim().length > 0);

  if (include && include.length > 0 && exclude && exclude.length > 0) {
    return { include, exclude };
  }
  if (include && include.length > 0) {
    return { include };
  }
  if (exclude && exclude.length > 0) {
    return { exclude };
  }
  return undefined;
}

function buildAxeRunOptions(options: AccessibilityAuditOptions): axe.RunOptions {
  const runOptions: axe.RunOptions = {
    resultTypes: ['violations', 'passes', 'incomplete'],
  };

  const tags = options.tags === undefined ? [...DEFAULT_ACCESSIBILITY_TAGS] : options.tags;
  if (tags.length > 0) {
    runOptions.runOnly = {
      type: 'tag',
      values: [...tags],
    };
  }

  const rules: axe.RuleObject = {};
  for (const ruleId of options.enabledRules ?? []) {
    if (ruleId.trim().length > 0) {
      rules[ruleId] = { enabled: true };
    }
  }
  for (const ruleId of options.disabledRules ?? []) {
    if (ruleId.trim().length > 0) {
      rules[ruleId] = { enabled: false };
    }
  }
  if (Object.keys(rules).length > 0) {
    runOptions.rules = rules;
  }

  return runOptions;
}

function normalizeImpact(impact: axe.ImpactValue | undefined): AccessibilityImpact | null {
  switch (impact) {
    case 'critical':
    case 'serious':
    case 'moderate':
    case 'minor':
      return impact;
    default:
      return null;
  }
}

function impactRank(impact: AccessibilityImpact | null): number {
  return impact === null ? UNKNOWN_IMPACT_RANK : IMPACT_ORDER[impact];
}

function formatTargetSelector(target: axe.UnlabelledFrameSelector): string[] {
  return target.map((item) => (Array.isArray(item) ? item.join(' ') : item));
}

function normalizeViolation(violation: axe.Result): AccessibilityAuditViolation {
  const nodes: AccessibilityAuditNode[] = violation.nodes.map((node) => ({
    html: node.html,
    target: formatTargetSelector(node.target),
    failureSummary: node.failureSummary,
    impact: normalizeImpact(node.impact),
  }));

  return {
    id: violation.id,
    impact: normalizeImpact(violation.impact),
    description: violation.description,
    help: violation.help,
    helpUrl: violation.helpUrl,
    tags: [...violation.tags],
    nodes,
  };
}

function compareViolations(
  a: AccessibilityAuditViolation,
  b: AccessibilityAuditViolation
): number {
  const rankDiff = impactRank(a.impact) - impactRank(b.impact);
  if (rankDiff !== 0) {
    return rankDiff;
  }
  return a.id.localeCompare(b.id);
}

interface AxeBrowserWindow extends Window {
  axe?: typeof axe;
}

const defaultAxeRunner: AccessibilityAuditRunner = async (
  page: AccessibilityPageDriver,
  input: AccessibilityAuditRunnerInput
): Promise<AccessibilityAuditRawResults> => {
  const hasAxe = await page.evaluate(
    (_unused: null) => typeof (window as AxeBrowserWindow).axe?.run === 'function',
    null
  );

  if (!hasAxe) {
    const scriptSource = loadAxeCoreScriptSource();
    await page.addScriptTag({ content: scriptSource });
  }

  return page.evaluate(
    async (payload: AccessibilityAuditRunnerInput) => {
      const axeGlobal = (window as AxeBrowserWindow).axe;
      if (!axeGlobal) {
        throw new Error('axe-core failed to initialize inside the target browser page.');
      }
      const results = payload.context
        ? await axeGlobal.run(payload.context, payload.runOptions)
        : await axeGlobal.run(document, payload.runOptions);
      return {
        violations: results.violations,
        passes: results.passes,
        incomplete: results.incomplete,
      };
    },
    input
  );
};

function buildSummary(
  passed: boolean,
  blockingViolations: AccessibilityAuditViolation[],
  warningViolations: AccessibilityAuditViolation[],
  passesCount: number
): string {
  if (passed && warningViolations.length === 0) {
    return `Accessibility audit passed (${passesCount} rule passes, 0 violations).`;
  }
  if (passed) {
    const warnIds = warningViolations.map((v) => `${v.id}(${v.impact ?? 'unknown'})`).join(', ');
    return `Accessibility audit passed with ${warningViolations.length} non-blocking violation(s): ${warnIds}.`;
  }
  const blockDetails = blockingViolations
    .map((v) => {
      const firstTarget = v.nodes[0]?.target.join(', ') || 'document';
      return `${v.id}[${v.impact ?? 'unknown'}] @ ${firstTarget}`;
    })
    .join('; ');
  return `Accessibility audit failed with ${blockingViolations.length} blocking violation(s): ${blockDetails}`;
}

/**
 * Runs a deterministic `axe-core` accessibility audit against a rendered browser page.
 * Injects the bundled `axe-core` script offline when needed and classifies `'serious'`
 * and `'critical'` violations as blocking failures by default.
 */
export async function RunAccessibilityAudit(
  page: AccessibilityPageDriver,
  options: AccessibilityAuditOptions = {}
): Promise<AccessibilityAuditResult> {
  const failOnImpacts: AccessibilityImpact[] =
    options.failOnImpacts && options.failOnImpacts.length > 0
      ? [...options.failOnImpacts]
      : [...DEFAULT_FAIL_ON_IMPACTS];
  const failOnSet = new Set<AccessibilityImpact>(failOnImpacts);

  let axeSourceResolved = false;
  try {
    axeSourceResolved = ResolveAxeCoreScriptPath().length > 0;
  } catch {
    axeSourceResolved = false;
  }

  const runnerInput: AccessibilityAuditRunnerInput = {
    context: buildAxeContext(options),
    runOptions: buildAxeRunOptions(options),
  };
  const runner = options.axeRunner ?? defaultAxeRunner;
  const rawResults = await runner(page, runnerInput);

  const normalized = rawResults.violations.map(normalizeViolation).sort(compareViolations);
  const blockingViolations: AccessibilityAuditViolation[] = [];
  const warningViolations: AccessibilityAuditViolation[] = [];

  let critical = 0;
  let serious = 0;
  let moderate = 0;
  let minor = 0;
  let unknownImpact = 0;

  for (const violation of normalized) {
    switch (violation.impact) {
      case 'critical':
        critical++;
        break;
      case 'serious':
        serious++;
        break;
      case 'moderate':
        moderate++;
        break;
      case 'minor':
        minor++;
        break;
      default:
        unknownImpact++;
        break;
    }

    if (violation.impact !== null && failOnSet.has(violation.impact)) {
      blockingViolations.push(violation);
    } else {
      warningViolations.push(violation);
    }
  }

  const passesCount = rawResults.passes.length;
  const incompleteCount = rawResults.incomplete.length;
  const passed = blockingViolations.length === 0;
  const counts: AccessibilityAuditCounts = {
    critical,
    serious,
    moderate,
    minor,
    unknownImpact,
    totalViolations: normalized.length,
    blockingViolations: blockingViolations.length,
    warningViolations: warningViolations.length,
    passes: passesCount,
    incomplete: incompleteCount,
  };

  const result: AccessibilityAuditResult = {
    passed,
    failOnImpacts,
    blockingViolations,
    warningViolations,
    allViolations: normalized,
    passesCount,
    incompleteCount,
    counts,
    summary: buildSummary(passed, blockingViolations, warningViolations, passesCount),
    axeSourceResolved,
  };

  if (!passed && options.throwOnFailure) {
    throw new AccessibilityAuditError(result);
  }

  return result;
}

/**
 * Converts blocking and non-blocking axe audit findings into standard test-harness {@link Violation} entries.
 */
export function ToHarnessAccessibilityViolations(
  audit: AccessibilityAuditResult
): Violation[] {
  return audit.allViolations.map((violation) => {
    const severity: Violation['severity'] =
      violation.impact === 'critical'
        ? 'critical'
        : violation.impact === 'serious'
          ? 'high'
          : violation.impact === 'moderate'
            ? 'medium'
            : 'low';
    const firstNode = violation.nodes[0];
    const targetSuffix = firstNode?.target.length
      ? ` (selector: ${firstNode.target.join(', ')})`
      : '';
    return {
      rule: `a11y/${violation.id}`,
      severity,
      message: `${violation.help}${targetSuffix} — ${violation.helpUrl}`,
      line: 0,
      column: 0,
      source: 'test-harness',
    };
  });
}

/**
 * @deprecated Use {@link RunAccessibilityAudit}.
 */
export function runAccessibilityAudit(
  page: AccessibilityPageDriver,
  options: AccessibilityAuditOptions = {}
): Promise<AccessibilityAuditResult> {
  return RunAccessibilityAudit(page, options);
}
