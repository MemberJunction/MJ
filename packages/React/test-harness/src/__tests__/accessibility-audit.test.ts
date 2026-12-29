import { readFileSync } from 'node:fs';
import { describe, it, expect, vi } from 'vitest';
import type axe from 'axe-core';
import {
  AccessibilityAuditError,
  DEFAULT_ACCESSIBILITY_TAGS,
  DEFAULT_FAIL_ON_IMPACTS,
  ResolveAxeCoreScriptPath,
  RunAccessibilityAudit,
  ToHarnessAccessibilityViolations,
  runAccessibilityAudit,
  type AccessibilityAuditRawResults,
  type AccessibilityAuditRunnerInput,
  type AccessibilityPageDriver,
} from '../lib/accessibility-audit';

function createStubPage(initialHasAxe = false): {
  page: AccessibilityPageDriver;
  injectedScripts: Array<{ content?: string; path?: string }>;
  evaluateMock: ReturnType<typeof vi.fn>;
} {
  const injectedScripts: Array<{ content?: string; path?: string }> = [];
  const evaluateMock = vi.fn(
    async <TArg, TResult>(
      _fn: (arg: TArg) => TResult | Promise<TResult>,
      arg: TArg
    ): Promise<TResult> => {
      if (arg === null) {
        return initialHasAxe as TResult;
      }
      const emptyResults: AccessibilityAuditRawResults = {
        violations: [],
        passes: [],
        incomplete: [],
      };
      return emptyResults as TResult;
    }
  );

  const page: AccessibilityPageDriver = {
    evaluate: evaluateMock as AccessibilityPageDriver['evaluate'],
    addScriptTag: async (options) => {
      injectedScripts.push(options);
      return {};
    },
  };

  return { page, injectedScripts, evaluateMock };
}

function makeViolation(
  id: string,
  impact: axe.ImpactValue,
  selector: string,
  html = '<div>example</div>'
): axe.Result {
  return {
    id,
    impact,
    description: `${id} description`,
    help: `${id} help`,
    helpUrl: `https://dequeuniversity.com/rules/axe/4.12/${id}`,
    tags: ['wcag2a'],
    nodes: [
      {
        html,
        target: [selector],
        failureSummary: `Fix ${id} on ${selector}`,
        impact,
        any: [],
        all: [],
        none: [],
      },
    ],
  };
}

describe('RunAccessibilityAudit', () => {
  it('resolves the installed axe-core script bundle offline', () => {
    const scriptPath = ResolveAxeCoreScriptPath();
    expect(scriptPath).toMatch(/axe(\.min)?\.js$/);
    const content = readFileSync(scriptPath, 'utf-8');
    expect(content).toContain('axe');
    expect(content.length).toBeGreaterThan(10000);
  });

  it('flags serious and critical violations as blocking failures sorted deterministically', async () => {
    const { page } = createStubPage(true);

    const result = await RunAccessibilityAudit(page, {
      axeRunner: async () => ({
        violations: [
          makeViolation('color-contrast', 'serious', '#subtitle'),
          makeViolation('link-name', 'minor', 'a.icon-only'),
          makeViolation('button-name', 'critical', 'button.close'),
          makeViolation('aria-valid-attr-value', 'critical', '#panel'),
          makeViolation('heading-order', 'moderate', 'h4'),
        ],
        passes: [makeViolation('document-title', null, 'title')],
        incomplete: [],
      }),
    });

    expect(result.passed).toBe(false);
    expect(result.failOnImpacts).toEqual([...DEFAULT_FAIL_ON_IMPACTS]);
    expect(result.axeSourceResolved).toBe(true);
    expect(result.counts).toEqual({
      critical: 2,
      serious: 1,
      moderate: 1,
      minor: 1,
      unknownImpact: 0,
      totalViolations: 5,
      blockingViolations: 3,
      warningViolations: 2,
      passes: 1,
      incomplete: 0,
    });
    expect(result.blockingViolations.map((v) => v.id)).toEqual([
      'aria-valid-attr-value',
      'button-name',
      'color-contrast',
    ]);
    expect(result.warningViolations.map((v) => v.id)).toEqual([
      'heading-order',
      'link-name',
    ]);
    expect(result.summary).toContain('failed with 3 blocking violation(s)');
  });

  it('passes when only minor or moderate violations exist under default thresholds', async () => {
    const { page } = createStubPage(true);

    const result = await runAccessibilityAudit(page, {
      axeRunner: async () => ({
        violations: [
          makeViolation('heading-order', 'moderate', 'h3'),
          makeViolation('region', 'minor', 'main'),
        ],
        passes: [
          makeViolation('button-name', null, 'button'),
          makeViolation('label', null, 'input'),
        ],
        incomplete: [],
      }),
    });

    expect(result.passed).toBe(true);
    expect(result.blockingViolations).toHaveLength(0);
    expect(result.warningViolations).toHaveLength(2);
    expect(result.passesCount).toBe(2);
    expect(result.summary).toContain('passed with 2 non-blocking violation(s)');
  });

  it('respects custom failOnImpacts and throwOnFailure options', async () => {
    const { page } = createStubPage(true);

    const moderateAudit = await RunAccessibilityAudit(page, {
      failOnImpacts: ['moderate', 'serious', 'critical'],
      axeRunner: async () => ({
        violations: [makeViolation('landmark-one-main', 'moderate', 'html')],
        passes: [],
        incomplete: [],
      }),
    });
    expect(moderateAudit.passed).toBe(false);
    expect(moderateAudit.blockingViolations).toHaveLength(1);

    await expect(
      RunAccessibilityAudit(page, {
        throwOnFailure: true,
        axeRunner: async () => ({
          violations: [makeViolation('label', 'critical', '#email')],
          passes: [],
          incomplete: [],
        }),
      })
    ).rejects.toBeInstanceOf(AccessibilityAuditError);
  });

  it('forwards context selectors, WCAG tags, and rule overrides deterministically', async () => {
    const { page } = createStubPage(true);
    let capturedInput: AccessibilityAuditRunnerInput | undefined;

    await RunAccessibilityAudit(page, {
      include: ['#component-root'],
      exclude: ['.third-party-widget'],
      tags: ['wcag2aa'],
      enabledRules: ['region'],
      disabledRules: ['color-contrast'],
      axeRunner: async (_p, input) => {
        capturedInput = input;
        return { violations: [], passes: [], incomplete: [] };
      },
    });

    expect(capturedInput).toEqual({
      context: {
        include: ['#component-root'],
        exclude: ['.third-party-widget'],
      },
      runOptions: {
        resultTypes: ['violations', 'passes', 'incomplete'],
        runOnly: {
          type: 'tag',
          values: ['wcag2aa'],
        },
        rules: {
          region: { enabled: true },
          'color-contrast': { enabled: false },
        },
      },
    });
  });

  it('applies DEFAULT_ACCESSIBILITY_TAGS when tags is omitted', async () => {
    const { page } = createStubPage(true);
    let capturedInput: AccessibilityAuditRunnerInput | undefined;

    await RunAccessibilityAudit(page, {
      axeRunner: async (_p, input) => {
        capturedInput = input;
        return { violations: [], passes: [], incomplete: [] };
      },
    });

    expect(capturedInput?.runOptions.runOnly).toEqual({
      type: 'tag',
      values: [...DEFAULT_ACCESSIBILITY_TAGS],
    });
  });

  it('injects axe-core via addScriptTag only when window.axe is missing', async () => {
    const fresh = createStubPage(false);
    await RunAccessibilityAudit(fresh.page);
    expect(fresh.injectedScripts).toHaveLength(1);
    expect(fresh.injectedScripts[0]?.content).toContain('axe');

    const preloaded = createStubPage(true);
    await RunAccessibilityAudit(preloaded.page);
    expect(preloaded.injectedScripts).toHaveLength(0);
  });

  it('maps audit findings into ComponentRunner Violation records', async () => {
    const { page } = createStubPage(true);
    const audit = await RunAccessibilityAudit(page, {
      axeRunner: async () => ({
        violations: [
          makeViolation('button-name', 'critical', 'button.save'),
          makeViolation('color-contrast', 'serious', '.badge'),
          makeViolation('heading-order', 'moderate', 'h4'),
          makeViolation('region', 'minor', 'div.content'),
        ],
        passes: [],
        incomplete: [],
      }),
    });

    const mapped = ToHarnessAccessibilityViolations(audit);
    expect(mapped.map((v) => ({ rule: v.rule, severity: v.severity, source: v.source }))).toEqual([
      { rule: 'a11y/button-name', severity: 'critical', source: 'test-harness' },
      { rule: 'a11y/color-contrast', severity: 'high', source: 'test-harness' },
      { rule: 'a11y/heading-order', severity: 'medium', source: 'test-harness' },
      { rule: 'a11y/region', severity: 'low', source: 'test-harness' },
    ]);
    expect(mapped[0]?.message).toContain('selector: button.save');
  });
});
