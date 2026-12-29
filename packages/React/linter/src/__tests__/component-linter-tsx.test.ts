import { describe, it, expect, vi, afterEach } from 'vitest';
import { SimpleEntityFieldInfo, type ComponentSpec } from '@memberjunction/interactive-component-types';
import { ComponentLinter, TSX_SKIPPED_TYPE_RULES } from '../component-linter';
import { TypeInferenceEngine } from '../type-inference-engine';

function makeSpec(language?: 'jsx' | 'tsx', overrides: Partial<ComponentSpec> = {}): ComponentSpec {
  return {
    name: 'OrdersPanel',
    location: 'embedded',
    description: 'Orders panel',
    title: 'Orders Panel',
    type: 'dashboard',
    ...(language ? { language } : {}),
    code: '',
    functionalRequirements: 'Show orders',
    technicalDesign: 'Component',
    exampleUsage: '<OrdersPanel />',
    dataRequirements: {
      mode: 'views',
      entities: [
        {
          name: 'Orders',
          displayFields: ['ID', 'OrderNumber', 'OrderDate'],
          fieldMetadata: [
            new SimpleEntityFieldInfo({ Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false }),
            new SimpleEntityFieldInfo({ Name: 'OrderNumber', Type: 'nvarchar', AllowsNull: false }),
            new SimpleEntityFieldInfo({ Name: 'OrderDate', Type: 'datetime2', AllowsNull: false }),
          ],
          permissionLevelNeeded: ['read'],
        },
      ],
      queries: [],
      operations: [
        {
          operationKey: 'Orders.Approve',
          executionMode: 'Sync',
        },
      ],
    },
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ComponentLinter — TSX Mode & JSX Legacy Parity', () => {
  it('bypasses TypeInferenceEngine and all 20 legacy JS type-inference rules in TSX mode', async () => {
    const analyzeSpy = vi.spyOn(TypeInferenceEngine.prototype, 'analyze');

    const code = `
      interface OrderSummary {
        id: string;
        label: string;
      }
      type ViewFilter = 'all' | 'recent';

      function OrdersPanel({ utilities, styles, primitives }: OrdersPanelProps) {
        const [items, setItems] = useState<OrderSummary[]>([]);
        const [filter] = useState<ViewFilter>('all');

        useEffect(() => {
          let mounted = true;
          const load = async () => {
            const res = await utilities.rv.RunView({
              EntityName: 'Orders',
              Fields: ['ID', 'OrderNumber', 'OrderDate'],
            });
            if (mounted && res.Success) {
              setItems(
                res.Results.map((r) => ({
                  id: r.ID,
                  label: r.OrderNumber + ' (' + r.OrderDate.toISOString().slice(0, 10) + ')',
                })),
              );
            }
          };
          void load();
          return () => { mounted = false; };
        }, []);

        const { Surface } = primitives;

        return (
          <Surface Level="base" Padding="md">
            <div data-filter={filter} style={{ color: styles.colors.text, backgroundColor: styles.colors.surface }}>
              {items.map((item) => (
                <div key={item.id}>{item.label}</div>
              ))}
            </div>
          </Surface>
        );
      }
    `;

    const spec = makeSpec('tsx', { code });
    const result = await ComponentLinter.LintComponent(code, 'OrdersPanel', spec, true);

    expect(TSX_SKIPPED_TYPE_RULES.size).toBe(20);
    expect(analyzeSpy).not.toHaveBeenCalled();
    expect(result.tsxContractHash).toMatch(/^[a-f0-9]{64}$/);
    expect(result.violations.filter((v) => TSX_SKIPPED_TYPE_RULES.has(v.rule))).toEqual([]);
    expect(result.success).toBe(true);
    expect(result.hasErrors).toBe(false);
  });

  it('still catches eval, Function, string-arg timers, DOM injection, localStorage, window, and import/export violations in TSX mode', async () => {
    const unsafeCode = `
      import something from 'evil-pkg';
      function OrdersPanel({ styles }: OrdersPanelProps) {
        const a = eval('1 + 1');
        const b = new Function('return 2');
        setTimeout('alert(1)', 10);
        setInterval(\`console.log(\${a})\`, 100);
        window.setTimeout('alert(2)', 20);
        const c = window.location.href;
        localStorage.setItem('k', 'v');
        document.write('bad');
        const el = { innerHTML: '' };
        el.innerHTML = '<b>x</b>';
        return (
          <div style={{ color: styles.colors.text }} dangerouslySetInnerHTML={{ __html: String(a) + String(b) + c }} />
        );
      }
    `;

    const spec = makeSpec('tsx', { code: unsafeCode });
    const result = await ComponentLinter.LintComponent(unsafeCode, 'OrdersPanel', spec, true, undefined, false, {
      skipTsxTypeCheck: true,
    });

    expect(result.success).toBe(false);
    expect(result.hasErrors).toBe(true);

    const securityMessages = result.violations.filter((v) => v.rule === 'no-unsafe-eval-or-dom').map((v) => v.message);

    expect(securityMessages.some((m) => m.includes('eval()'))).toBe(true);
    expect(securityMessages.some((m) => m.includes('new Function()'))).toBe(true);
    expect(securityMessages.some((m) => m.includes('setTimeout()'))).toBe(true);
    expect(securityMessages.some((m) => m.includes('setInterval()'))).toBe(true);
    expect(securityMessages.some((m) => m.includes('window.setTimeout()'))).toBe(true);
    expect(securityMessages.some((m) => m.includes('dangerouslySetInnerHTML'))).toBe(true);
    expect(securityMessages.some((m) => m.includes('.innerHTML'))).toBe(true);
    expect(securityMessages.some((m) => m.includes('document.write()'))).toBe(true);
    expect(securityMessages.some((m) => m.includes('localStorage'))).toBe(true);
    expect(result.violations.some((v) => v.rule === 'no-window-access')).toBe(true);
    expect(result.violations.some((v) => v.rule === 'no-import-statements')).toBe(true);
  });

  it('catches bracket-notation, optional-chained, and globalThis bypasses in no-unsafe-eval-or-dom and no-window-access', async () => {
    const bypassCode = `
      function OrdersPanel({ styles }: OrdersPanelProps) {
        const a = eval?.('1 + 1');
        const b = window['eval']('2 + 2');
        const c = window?.eval?.('3 + 3');
        const d = globalThis['eval']('4 + 4');
        const e = globalThis['Function']('return 5')();
        const f = Function?.('return 6')();
        setTimeout?.('alert(1)', 10);
        window['setInterval'](\`console.log(\${a})\`, 50);
        globalThis?.setTimeout?.('alert(2)', 20);
        document['write']('bad');
        document?.write?.('worse');
        const ck = document['cookie'] + (document?.cookie ?? '');
        const el = { innerHTML: '', outerHTML: '' };
        el['innerHTML'] = '<b>x</b>';
        el['outerHTML'] = '<i>y</i>';
        const ls = globalThis.localStorage;
        const ss = window['sessionStorage'];
        const g = globalThis;
        return (
          <div style={{ color: styles.colors.text }}>
            {String(b) + String(c) + String(d) + String(e) + String(f) + ck + String(ls) + String(ss) + String(g)}
          </div>
        );
      }
    `;

    const spec = makeSpec('tsx', { code: bypassCode });
    const result = await ComponentLinter.LintComponent(bypassCode, 'OrdersPanel', spec, true, undefined, false, {
      skipTsxTypeCheck: true,
    });

    expect(result.success).toBe(false);
    const securityViolations = result.violations.filter((v) => v.rule === 'no-unsafe-eval-or-dom');
    const securityMessages = securityViolations.map((v) => v.message);

    expect(securityMessages.some((m) => m.includes('eval()'))).toBe(true);
    expect(securityMessages.some((m) => m.includes('window.eval()'))).toBe(true);
    expect(securityMessages.some((m) => m.includes('globalThis.eval()'))).toBe(true);
    expect(securityMessages.some((m) => m.includes('globalThis.Function()'))).toBe(true);
    expect(securityMessages.some((m) => m.includes('Function()'))).toBe(true);
    expect(securityMessages.some((m) => m.includes('setTimeout()'))).toBe(true);
    expect(securityMessages.some((m) => m.includes('window.setInterval()'))).toBe(true);
    expect(securityMessages.some((m) => m.includes('globalThis.setTimeout()'))).toBe(true);
    expect(securityMessages.some((m) => m.includes('document.write()'))).toBe(true);
    expect(securityMessages.some((m) => m.includes('document.cookie'))).toBe(true);
    expect(securityMessages.some((m) => m.includes('.innerHTML'))).toBe(true);
    expect(securityMessages.some((m) => m.includes('.outerHTML'))).toBe(true);
    expect(securityMessages.some((m) => m.includes('globalThis.localStorage'))).toBe(true);
    expect(securityMessages.some((m) => m.includes('window.sessionStorage'))).toBe(true);

    const windowViolations = result.violations.filter((v) => v.rule === 'no-window-access');
    expect(windowViolations.some((v) => v.message.includes('globalThis'))).toBe(true);
  });

  it('allows callback-argument setTimeout and setInterval in TSX and JSX mode', async () => {
    const safeTimerCode = `
      function OrdersPanel({ styles }: OrdersPanelProps) {
        useEffect(() => {
          const timeoutId = setTimeout(() => undefined, 50);
          const intervalId = setInterval(() => undefined, 100);
          return () => {
            clearTimeout(timeoutId);
            clearInterval(intervalId);
          };
        }, []);
        return <div style={{ color: styles.colors.text }}>OK</div>;
      }
    `;

    const spec = makeSpec('tsx', { code: safeTimerCode });
    const result = await ComponentLinter.LintComponent(safeTimerCode, 'OrdersPanel', spec, true);

    expect(result.violations.filter((v) => v.rule === 'no-unsafe-eval-or-dom')).toEqual([]);
    expect(result.success).toBe(true);
  });

  it('allows erasable top-level interfaces/types in TSX while rejecting extra top-level runtime statements', async () => {
    const extraRuntimeCode = `
      interface LocalShape { ok: boolean; }
      const forbiddenRuntimeConst = 42;
      function OrdersPanel({}: OrdersPanelProps) {
        const s: LocalShape = { ok: forbiddenRuntimeConst > 0 };
        return <div>{String(s.ok)}</div>;
      }
    `;

    const spec = makeSpec('tsx', { code: extraRuntimeCode });
    const result = await ComponentLinter.LintComponent(extraRuntimeCode, 'OrdersPanel', spec, true);

    expect(result.violations.some((v) => v.rule === 'single-function-only')).toBe(true);
  });

  it('preserves full legacy JS type-inference behavior when language is omitted or jsx', async () => {
    const analyzeSpy = vi.spyOn(TypeInferenceEngine.prototype, 'analyze');

    const legacyBrokenCode = `
      function OrdersPanel({ utilities }) {
        const load = async () => {
          const res = await utilities.rv.RunView({ EntityName: 'Orders' });
          return res.data;
        };
        return <div>{typeof load}</div>;
      }
    `;

    const omittedSpec = makeSpec(undefined, { code: legacyBrokenCode });
    const omittedResult = await ComponentLinter.LintComponent(legacyBrokenCode, 'OrdersPanel', omittedSpec, true);

    expect(analyzeSpy).toHaveBeenCalled();
    expect(omittedResult.tsxContractHash).toBeUndefined();
    expect(omittedResult.violations.some((v) => v.rule === 'data-result-validation')).toBe(true);

    analyzeSpy.mockClear();
    const jsxSpec = makeSpec('jsx', { code: legacyBrokenCode });
    const jsxResult = await ComponentLinter.LintComponent(legacyBrokenCode, 'OrdersPanel', jsxSpec, true);

    expect(analyzeSpy).toHaveBeenCalled();
    expect(jsxResult.violations.some((v) => v.rule === 'data-result-validation')).toBe(true);
  });

  it('lints pure-TS utility modules (language: "ts", type: "utility") permitting named exports and enforcing erasableSyntaxOnly and security', async () => {
    const validUtilityCode = `
      export interface FilterPillSummary {
        TotalCount: number;
        SummaryText: string;
      }

      export const DEFAULT_PILL_LIMIT = 10;

      export function buildPillSummary(labels: readonly string[]): FilterPillSummary {
        return {
          TotalCount: labels.length,
          SummaryText: labels.slice(0, DEFAULT_PILL_LIMIT).join(', '),
        };
      }
    `;

    const utilitySpec = makeSpec('ts', {
      name: 'ViewingFilterHelpers',
      type: 'utility',
      code: validUtilityCode,
    });
    const okResult = await ComponentLinter.LintComponent(validUtilityCode, 'ViewingFilterHelpers', utilitySpec, false);
    expect(okResult.success).toBe(true);
    expect(okResult.tsxContractHash).toBeDefined();

    // Disallows runtime enum under erasableSyntaxOnly: true and blocks import statements
    const forbiddenUtilityCode = `
      import fs from 'node:fs';
      export enum BadKind { A = 1 }
      export function readKind(): number {
        return Boolean(fs) ? BadKind.A : 0;
      }
    `;
    const forbiddenSpec = makeSpec('ts', {
      name: 'ViewingFilterHelpers',
      type: 'utility',
      code: forbiddenUtilityCode,
    });
    const failResult = await ComponentLinter.LintComponent(forbiddenUtilityCode, 'ViewingFilterHelpers', forbiddenSpec, false);
    expect(failResult.success).toBe(false);
    expect(failResult.violations.some((v) => v.rule === 'no-import-statements')).toBe(true);
  });
});
