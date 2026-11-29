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
});
