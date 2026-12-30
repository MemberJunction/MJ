import { describe, it, expect } from 'vitest';
import type { ComponentSpec } from '@memberjunction/interactive-component-types';
import { SimpleEntityFieldInfo } from '@memberjunction/interactive-component-types';
import { ComponentLinter, LEGACY_SKIPPED_RULES } from '../component-linter';

function makeJsxSpec(code: string, overrides: Partial<ComponentSpec> = {}): ComponentSpec {
  return {
    name: 'LegacyPanel',
    title: 'Legacy Panel',
    description: '6.2-era JSX component',
    type: 'report',
    location: 'embedded',
    functionalRequirements: 'Shows data',
    technicalDesign: 'Simple JSX',
    exampleUsage: '<LegacyPanel />',
    code,
    dataRequirements: {
      mode: 'views',
      entities: [
        {
          name: 'Deals',
          displayFields: ['ID', 'Name', 'Amount', 'CloseDate'],
          fieldMetadata: [
            new SimpleEntityFieldInfo({ Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true }),
            new SimpleEntityFieldInfo({ Name: 'Name', Type: 'nvarchar', AllowsNull: false }),
            new SimpleEntityFieldInfo({ Name: 'Amount', Type: 'decimal(18,2)', AllowsNull: true }),
            new SimpleEntityFieldInfo({ Name: 'CloseDate', Type: 'datetime2', AllowsNull: true }),
          ],
          permissionLevelNeeded: ['read'],
        },
      ],
      queries: [],
    },
    ...overrides,
  };
}

describe('MJ#8313 — ComponentLinter Target Modes ("legacy" vs "displays")', () => {
  it('Target "legacy" rejects language: "tsx", language: "ts", codeLanguage: "tsx", and dependency TSX with clear cause', async () => {
    const tsxCode = `
      function LegacyPanel({ utilities }: LegacyPanelProps) {
        return <div>{String(Boolean(utilities))}</div>;
      }
    `;
    const tsxSpec = makeJsxSpec(tsxCode, { language: 'tsx' });
    const resTsx = await ComponentLinter.LintComponent(tsxCode, 'LegacyPanel', tsxSpec, true, undefined, false, {
      Target: 'legacy',
    });
    expect(resTsx.success).toBe(false);
    expect(resTsx.hasErrors).toBe(true);
    expect(resTsx.violations.some((v) => v.rule === 'legacy-target-contract' && v.message.includes('language "tsx"') && v.message.includes('Target "legacy"'))).toBe(true);
    // Gate G8 must not run under legacy
    expect(resTsx.tsxContractHash).toBeUndefined();

    // Also rejects codeLanguage: 'tsx' alias
    const aliasSpec = makeJsxSpec(tsxCode, { codeLanguage: 'tsx' });
    const resAlias = await ComponentLinter.LintComponent(tsxCode, 'LegacyPanel', aliasSpec, true, undefined, false, {
      Target: 'legacy',
    });
    expect(resAlias.success).toBe(false);
    expect(resAlias.violations.some((v) => v.rule === 'legacy-target-contract' && v.message.includes('language "tsx"'))).toBe(true);

    // Also rejects pure TS utility language: 'ts'
    const tsUtilCode = 'export function add(a: number, b: number): number { return a + b; }';
    const tsUtilSpec = makeJsxSpec(tsUtilCode, { language: 'ts', type: 'utility' });
    const resTs = await ComponentLinter.LintComponent(tsUtilCode, 'LegacyPanel', tsUtilSpec, true, undefined, false, {
      Target: 'legacy',
    });
    expect(resTs.success).toBe(false);
    expect(resTs.violations.some((v) => v.rule === 'legacy-target-contract' && v.message.includes('language "ts"'))).toBe(true);

    // Also rejects inline TS syntax even when language is omitted
    const inlineTsCode = `
      function LegacyPanel({ utilities }) {
        const count: number = 5;
        return <div>{count + Number(Boolean(utilities))}</div>;
      }
    `;
    const inlineTsSpec = makeJsxSpec(inlineTsCode);
    const resInline = await ComponentLinter.LintComponent(inlineTsCode, 'LegacyPanel', inlineTsSpec, true, undefined, false, {
      Target: 'legacy',
    });
    expect(resInline.success).toBe(false);
    expect(resInline.violations.some((v) => v.rule === 'legacy-target-contract' && v.message.includes('TypeScript syntax'))).toBe(true);

    // Also rejects TSX child dependency on a JSX root spec
    const jsxWithTsxDep = makeJsxSpec(
      `function LegacyPanel({ utilities }) { return <div>{String(Boolean(utilities))}</div>; }`,
      {
        dependencies: [
          makeJsxSpec('function ChildPart() { return <span />; }', { name: 'ChildPart', language: 'tsx' }),
        ],
      },
    );
    const resDep = await ComponentLinter.LintComponent(jsxWithTsxDep.code, 'LegacyPanel', jsxWithTsxDep, true, undefined, false, {
      Target: 'legacy',
    });
    expect(resDep.success).toBe(false);
    expect(resDep.violations.some((v) => v.rule === 'legacy-target-contract' && v.message.includes('ChildPart') && v.message.includes('language "tsx"'))).toBe(true);
  });

  it('Target "legacy" rejects every read form of displays, primitives, utilities.queries, and utilities.views without false positives', async () => {
    const code = `
      function LegacyPanel({ utilities, displays, primitives }) {
        const load = async () => {
          await utilities.views.ExecuteView({ entityName: 'Deals' });
          await utilities.queries?.ExecuteQuery({ queryName: 'Summary' });
        };
        const { DataGrid } = displays;
        const { Surface } = primitives;
        return (
          <Surface>
            <DataGrid Data={[]} onClick={load} />
          </Surface>
        );
      }
    `;
    const spec = makeJsxSpec(code);
    const res = await ComponentLinter.LintComponent(code, 'LegacyPanel', spec, true, undefined, false, {
      Target: 'legacy',
    });
    expect(res.success).toBe(false);
    const legacyErrors = res.violations.filter((v) => v.rule === 'legacy-target-contract');
    expect(legacyErrors.some((v) => v.message.includes('"displays"'))).toBe(true);
    expect(legacyErrors.some((v) => v.message.includes('"primitives"'))).toBe(true);
    expect(legacyErrors.some((v) => v.message.includes('"utilities.views"'))).toBe(true);
    expect(legacyErrors.some((v) => v.message.includes('"utilities.queries"'))).toBe(true);
    // Avoids duplicate generic component-props-validation / utilities-api-validation noise for these 4 surfaces
    expect(res.violations.filter((v) => v.rule === 'component-props-validation')).toEqual([]);
    expect(res.violations.filter((v) => v.rule === 'utilities-api-validation')).toEqual([]);

    // Also catches props.displays, props.primitives, props.utilities.views, alias u.queries
    const propsCode = `
      function LegacyPanel(props) {
        const u = props.utilities;
        const run = async () => {
          await u.queries.ListQueries();
          await props.utilities.views.SearchViews('Deals');
        };
        const Grid = props.displays.DataGrid;
        const Box = props['primitives'].Surface;
        return <Box onClick={run}><Grid Data={[]} /></Box>;
      }
    `;
    const resProps = await ComponentLinter.LintComponent(propsCode, 'LegacyPanel', makeJsxSpec(propsCode), true, undefined, false, {
      Target: 'legacy',
    });
    const propsLegacy = resProps.violations.filter((v) => v.rule === 'legacy-target-contract');
    expect(propsLegacy.some((v) => v.message.includes('"displays"'))).toBe(true);
    expect(propsLegacy.some((v) => v.message.includes('"primitives"'))).toBe(true);
    expect(propsLegacy.some((v) => v.message.includes('"utilities.views"'))).toBe(true);
    expect(propsLegacy.some((v) => v.message.includes('"utilities.queries"'))).toBe(true);

    // Must NOT false-positive on unrelated local variables or row properties named displays/primitives
    const cleanCode = `
      function LegacyPanel({ utilities, styles }) {
        const displays = ['grid', 'chart'];
        const row = { primitives: 3 };
        return <div style={{ color: styles?.colors?.text }}>{displays.length + row.primitives + Number(Boolean(utilities))}</div>;
      }
    `;
    const resClean = await ComponentLinter.LintComponent(cleanCode, 'LegacyPanel', makeJsxSpec(cleanCode), true, undefined, false, {
      Target: 'legacy',
    });
    expect(resClean.violations.filter((v) => v.rule === 'legacy-target-contract')).toEqual([]);
  });

  it('Target "legacy" preserves 6.2 pass/fail for 6.2-era DOM patterns (skips post-6.2 no-unsafe-eval-or-dom) and restricts utilities.ai.Decide', async () => {
    expect(LEGACY_SKIPPED_RULES.has('no-unsafe-eval-or-dom')).toBe(true);

    const legacyDomCode = `
      function LegacyPanel({ utilities }) {
        const html = '<strong>Safe 6.2 markup</strong>';
        return <div data-ready={Boolean(utilities)} dangerouslySetInnerHTML={{ __html: html }} />;
      }
    `;
    const spec = makeJsxSpec(legacyDomCode);

    const legacyRes = await ComponentLinter.LintComponent(legacyDomCode, 'LegacyPanel', spec, true, undefined, false, {
      Target: 'legacy',
    });
    expect(legacyRes.violations.filter((v) => v.rule === 'no-unsafe-eval-or-dom')).toEqual([]);

    const displaysRes = await ComponentLinter.LintComponent(legacyDomCode, 'LegacyPanel', spec, true, undefined, false, {
      Target: 'displays',
    });
    expect(displaysRes.violations.some((v) => v.rule === 'no-unsafe-eval-or-dom')).toBe(true);

    // utilities.ai.Decide is rejected under legacy (not in 6.2) but allowed under displays
    const decideCode = `
      function LegacyPanel({ utilities }) {
        const run = async () => utilities.ai.Decide({ prompt: 'yes or no' });
        return <button type="button" onClick={run}>Decide</button>;
      }
    `;
    const decideLegacy = await ComponentLinter.LintComponent(decideCode, 'LegacyPanel', makeJsxSpec(decideCode), true, undefined, false, {
      Target: 'legacy',
    });
    expect(decideLegacy.violations.some((v) => v.rule === 'utilities-api-validation' && v.message.includes('Decide'))).toBe(true);

    const decideDisplays = await ComponentLinter.LintComponent(decideCode, 'LegacyPanel', makeJsxSpec(decideCode), true, undefined, false, {
      Target: 'displays',
    });
    expect(decideDisplays.violations.filter((v) => v.rule === 'utilities-api-validation')).toEqual([]);
  });

  it('Target "displays" allows TSX, primitives, displays, utilities.views, utilities.queries and surfaces actionable Gate G8 TSX diagnostics', async () => {
    const validTsx = `
      function LegacyPanel({ utilities, primitives, displays }: LegacyPanelProps) {
        const { Surface, Badge } = primitives;
        const { DataGrid } = displays;
        const rows: readonly MJDisplayRecord[] = [{ ID: '1', Name: 'Alpha' }];
        const load = async () => {
          const res = await utilities.rv.RunView({ EntityName: 'Deals' });
          return res.Success ? res.Results : [];
        };
        return (
          <Surface Level="base" Padding="md" onClick={() => { void load(); }}>
            <Badge Tone="info">Active</Badge>
            <DataGrid Data={rows} />
          </Surface>
        );
      }
    `;
    const validSpec = makeJsxSpec(validTsx, { language: 'tsx', erasableSyntaxOnly: true });
    const validRes = await ComponentLinter.LintComponent(validTsx, 'LegacyPanel', validSpec, true, undefined, false, {
      Target: 'displays',
    });
    expect(validRes.success).toBe(true);
    expect(validRes.tsxContractHash).toMatch(/^[a-f0-9]{64}$/);
    expect(validRes.violations.filter((v) => v.severity === 'critical' || v.severity === 'high')).toEqual([]);

    // Deliberate TSX type error fails Gate G8 with actionable TSxxxx code, line, column, and offending property name
    const brokenTsx = `
      function LegacyPanel({ utilities, primitives }: LegacyPanelProps) {
        const { Badge } = primitives;
        const check = async () => {
          const res = await utilities.rv.RunView({ EntityName: 'Deals' });
          if (res.Success && res.Results[0]) {
            // CloseDate is Date | null on RunView, not string -> calling .startsWith fails G8
            return res.Results[0].CloseDate?.startsWith('2026');
          }
          return false;
        };
        return <Badge Tone="not-a-valid-tone" onClick={() => { void check(); }}>Bad</Badge>;
      }
    `;
    const brokenSpec = makeJsxSpec(brokenTsx, { language: 'tsx', erasableSyntaxOnly: true });
    const brokenRes = await ComponentLinter.LintComponent(brokenTsx, 'LegacyPanel', brokenSpec, true, undefined, false, {
      Target: 'displays',
    });
    expect(brokenRes.success).toBe(false);
    expect(brokenRes.hasErrors).toBe(true);
    const tsErrors = brokenRes.violations.filter((v) => v.rule === 'tsx-type-check');
    expect(tsErrors.length).toBeGreaterThanOrEqual(2);
    expect(tsErrors.every((v) => v.line > 0 && /TS\d+/.test(v.message))).toBe(true);
    expect(tsErrors.some((v) => v.message.includes('startsWith'))).toBe(true);
    expect(tsErrors.some((v) => v.message.includes('not-a-valid-tone') || v.message.includes('Tone'))).toBe(true);
  });
});
