import { describe, it, expect } from 'vitest';
import { transform } from '@babel/standalone';
import * as Babel from '@babel/standalone';
import type { MJComponentLibraryEntity } from '@memberjunction/core-entities';
import {
  ComponentCompiler,
  DEFAULT_PRESETS,
  TSX_BABEL_PRESET,
  TS_BABEL_PRESET,
  UTILITY_MODULE_MARKER,
  ResolveBabelPresetsForLanguage,
  ResolveBabelFilename,
  ResolveSpecCodeLanguage,
  ValidateBabelPresets,
} from '../compiler';
import type { RuntimeContext } from '../types';

const NO_LIBRARIES: MJComponentLibraryEntity[] = [];

function createMinimalReactRuntime(): RuntimeContext {
  const ReactStub = {
    createElement: (tag: unknown, props: Record<string, unknown> | null, ...children: unknown[]) => ({
      tag,
      props,
      children,
    }),
    useState: <T>(initial: T): [T, (next: T) => void] => [initial, () => undefined],
    useEffect: () => undefined,
    useCallback: <T>(fn: T): T => fn,
    useMemo: <T>(fn: () => T): T => fn(),
    useRef: <T>(initial: T): { current: T } => ({ current: initial }),
    useContext: () => undefined,
    useReducer: () => [undefined, () => undefined],
    useLayoutEffect: () => undefined,
  };
  return {
    React: ReactStub,
    ReactDOM: {},
    libraries: {},
  };
}

describe('ComponentCompiler — TSX Compilation & Gate G9 Parity', () => {
  it('strips TypeScript interfaces, type aliases, parameter types, and return annotations when codeLanguage is tsx', async () => {
    const compiler = new ComponentCompiler({ cache: false, sourceMaps: false });
    compiler.SetBabelInstance(Babel);

    const tsxCode = `
      interface AccountItem {
        ID: string;
        Name: string;
        Active: boolean;
      }
      type DisplayMode = 'summary' | 'detail';
      const DEFAULT_MODE = 'summary' as const;

      function AccountCard({ data }: { data: { items: AccountItem[] } }): JSX.Element {
        const [mode] = useState<DisplayMode>(DEFAULT_MODE);
        const count: number = data.items.length;
        const meta = { label: 'Accounts' } satisfies { label: string };
        return (
          <div data-mode={mode}>
            <span>{meta.label}: {count}</span>
          </div>
        );
      }
    `;

    const result = await compiler.Compile({
      componentName: 'AccountCard',
      componentCode: tsxCode,
      codeLanguage: 'tsx',
      allLibraries: NO_LIBRARIES,
    });

    expect(result.success).toBe(true);
    expect(result.component).toBeDefined();

    const instance = result.component!.factory(createMinimalReactRuntime());
    const rendered = instance.component({
      data: { items: [{ ID: '1', Name: 'Acme', Active: true }] },
      callbacks: {},
    }) as { props: { children: unknown } };
    expect(rendered).toBeDefined();
  });

  it('compiles TSX components with generic JSX elements cleanly', async () => {
    const compiler = new ComponentCompiler({ cache: false, sourceMaps: false });
    compiler.SetBabelInstance(Babel);

    const tsxCode = `
      interface ItemBoxProps<T> {
        value: T;
        renderValue: (val: T) => string;
      }
      function GenericPanel() {
        function ItemBox<T>({ value, renderValue }: ItemBoxProps<T>) {
          return <span>{renderValue(value)}</span>;
        }
        return <ItemBox<string> value="hello" renderValue={(v: string) => v.toUpperCase()} />;
      }
    `;

    const result = await compiler.Compile({
      componentName: 'GenericPanel',
      componentCode: tsxCode,
      codeLanguage: 'tsx',
      allLibraries: NO_LIBRARIES,
    });

    expect(result.success).toBe(true);
    expect(result.component).toBeDefined();
  });

  it('produces bit-for-bit identical compiled output when codeLanguage is jsx or omitted (Gate G9)', async () => {
    const compilerOmitted = new ComponentCompiler({ cache: false, sourceMaps: false });
    compilerOmitted.SetBabelInstance(Babel);

    const compilerExplicitJsx = new ComponentCompiler({ cache: false, sourceMaps: false });
    compilerExplicitJsx.SetBabelInstance(Babel);

    const jsxCode = `
      function LegacySummary({ data, styles }) {
        const [selected, setSelected] = useState(null);
        return (
          <div style={{ color: styles?.colors?.text }}>
            <span>{(data?.rows || []).length}</span>
          </div>
        );
      }
    `;

    let capturedWrappedOmitted = '';
    let capturedWrappedJsx = '';
    const captureCompilerOmitted = new ComponentCompiler({ cache: false, sourceMaps: false });
    captureCompilerOmitted.SetBabelInstance({
      transform: (source: string, opts: Parameters<typeof transform>[1]) => {
        capturedWrappedOmitted = transform(source, opts).code ?? '';
        return { code: capturedWrappedOmitted };
      },
    });
    const captureCompilerJsx = new ComponentCompiler({ cache: false, sourceMaps: false });
    captureCompilerJsx.SetBabelInstance({
      transform: (source: string, opts: Parameters<typeof transform>[1]) => {
        capturedWrappedJsx = transform(source, opts).code ?? '';
        return { code: capturedWrappedJsx };
      },
    });

    const resOmitted = await captureCompilerOmitted.Compile({
      componentName: 'LegacySummary',
      componentCode: jsxCode,
      allLibraries: NO_LIBRARIES,
    });
    const resExplicitJsx = await captureCompilerJsx.Compile({
      componentName: 'LegacySummary',
      componentCode: jsxCode,
      codeLanguage: 'jsx',
      allLibraries: NO_LIBRARIES,
    });

    expect(resOmitted.success).toBe(true);
    expect(resExplicitJsx.success).toBe(true);
    expect(capturedWrappedOmitted.length).toBeGreaterThan(0);
    expect(capturedWrappedOmitted).toBe(capturedWrappedJsx);

    // Also verify real Babel compile succeeds for both
    const realOmitted = await compilerOmitted.Compile({
      componentName: 'LegacySummary',
      componentCode: jsxCode,
      allLibraries: NO_LIBRARIES,
    });
    const realJsx = await compilerExplicitJsx.Compile({
      componentName: 'LegacySummary',
      componentCode: jsxCode,
      codeLanguage: 'jsx',
      allLibraries: NO_LIBRARIES,
    });
    expect(realOmitted.success).toBe(true);
    expect(realJsx.success).toBe(true);
    expect(realOmitted.size).toBe(realJsx.size);
  });

  it('rejects TypeScript syntax when codeLanguage is omitted or jsx', async () => {
    const compiler = new ComponentCompiler({ cache: false, sourceMaps: false });
    compiler.SetBabelInstance(Babel);

    const tsxOnlyCode = `
      interface Props { count: number; }
      function TypedOnly({ count }: Props) { return <div>{count}</div>; }
    `;

    const jsxResult = await compiler.Compile({
      componentName: 'TypedOnly',
      componentCode: tsxOnlyCode,
      allLibraries: NO_LIBRARIES,
    });
    expect(jsxResult.success).toBe(false);

    const tsxResult = await compiler.Compile({
      componentName: 'TypedOnly',
      componentCode: tsxOnlyCode,
      codeLanguage: 'tsx',
      allLibraries: NO_LIBRARIES,
    });
    expect(tsxResult.success).toBe(true);
  });

  it('separates cache entries between jsx and tsx for identical code strings', async () => {
    const compiler = new ComponentCompiler({ cache: true, sourceMaps: false });
    compiler.SetBabelInstance(Babel);

    const validJsxAndTsx = `
      function DualComponent() {
        return <div>Dual</div>;
      }
    `;

    await compiler.Compile({
      componentName: 'DualComponent',
      componentCode: validJsxAndTsx,
      codeLanguage: 'jsx',
      allLibraries: NO_LIBRARIES,
    });
    expect(compiler.GetCacheSize()).toBe(1);

    await compiler.Compile({
      componentName: 'DualComponent',
      componentCode: validJsxAndTsx,
      codeLanguage: 'tsx',
      allLibraries: NO_LIBRARIES,
    });
    expect(compiler.GetCacheSize()).toBe(2);
  });

  it('resolves babel presets, filenames, and spec codeLanguage cleanly', () => {
    expect(ResolveBabelPresetsForLanguage(undefined, DEFAULT_PRESETS)).toEqual(['react']);
    expect(ResolveBabelPresetsForLanguage('jsx', DEFAULT_PRESETS)).toEqual(['react']);
    expect(ResolveBabelPresetsForLanguage('tsx', DEFAULT_PRESETS)).toEqual(['react', TSX_BABEL_PRESET]);
    expect(ResolveBabelPresetsForLanguage('tsx', ['react', TSX_BABEL_PRESET])).toEqual([
      'react',
      TSX_BABEL_PRESET,
    ]);

    expect(ResolveBabelFilename('MyCard', undefined)).toBe('MyCard.jsx');
    expect(ResolveBabelFilename('MyCard', 'jsx')).toBe('MyCard.jsx');
    expect(ResolveBabelFilename('MyCard', 'tsx')).toBe('MyCard.tsx');

    expect(ResolveSpecCodeLanguage(undefined)).toBe('jsx');
    expect(ResolveSpecCodeLanguage({ language: 'tsx' })).toBe('tsx');
    expect(ResolveSpecCodeLanguage({ codeLanguage: 'tsx' })).toBe('tsx');
    expect(ResolveSpecCodeLanguage({ language: 'jsx' })).toBe('jsx');

    expect(ValidateBabelPresets(Babel, 'jsx')).toBe(true);
    expect(ValidateBabelPresets(Babel, 'tsx')).toBe(true);
    expect(ValidateBabelPresets({ availablePresets: { react: {} } }, 'tsx')).toBe(false);
    expect(ValidateBabelPresets({ availablePresets: { typescript: {} } }, 'ts')).toBe(true);
    expect(ValidateBabelPresets({ availablePresets: { react: {} } }, 'ts')).toBe(false);
    expect(ResolveBabelPresetsForLanguage('ts', DEFAULT_PRESETS)).toEqual([TS_BABEL_PRESET]);
    expect(ResolveBabelFilename('ViewingQueryHelpers', 'ts')).toBe('ViewingQueryHelpers.ts');
    expect(ResolveSpecCodeLanguage({ language: 'ts' })).toBe('ts');
  });

  it('compiles pure-TS utility modules (codeLanguage: "ts") without JSX wrapper and wires dependencies without <div>', async () => {
    const compiler = new ComponentCompiler({ cache: true, sourceMaps: false });
    compiler.SetBabelInstance(Babel);

    const tsUtilityCode = `
      export interface SummaryMetric {
        Count: number;
        Total: number;
      }

      export const DEFAULT_PAGE_SIZE = 25;

      export function computeSummary(values: readonly number[]): SummaryMetric {
        return {
          Count: values.length,
          Total: values.reduce((acc, n) => acc + n, 0),
        };
      }
    `;

    const utilityCompile = await compiler.Compile({
      componentName: 'ViewingQueryHelpers',
      componentCode: tsUtilityCode,
      codeLanguage: 'ts',
      allLibraries: NO_LIBRARIES,
    });

    expect(utilityCompile.success).toBe(true);
    expect(utilityCompile.component).toBeDefined();

    const runtimeCtx = createMinimalReactRuntime();
    interface ViewingQueryHelpersExports {
      DEFAULT_PAGE_SIZE: number;
      computeSummary: (values: readonly number[]) => { Count: number; Total: number };
      component?: Function;
    }
    const compiledUtilityObj = utilityCompile.component!.factory(runtimeCtx);

    expect(compiledUtilityObj.component).toBeUndefined();
    expect(Reflect.get(compiledUtilityObj, UTILITY_MODULE_MARKER)).toBe(true);
    const utilityExports = compiledUtilityObj as object as ViewingQueryHelpersExports;
    expect(utilityExports.DEFAULT_PAGE_SIZE).toBe(25);
    expect(utilityExports.computeSummary([10, 20, 15])).toEqual({ Count: 3, Total: 45 });

    // Compile a TSX parent component consuming ViewingQueryHelpers both with and without dep.language: 'ts'
    const parentTsx = `
      function ParentSummary({ data }: { data: { values: number[] } }) {
        const { computeSummary, DEFAULT_PAGE_SIZE } = ViewingQueryHelpers;
        const summary = computeSummary(data.values);
        return <span data-page-size={DEFAULT_PAGE_SIZE}>{summary.Count}:{summary.Total}</span>;
      }
    `;

    const parentCompiledExplicit = await compiler.Compile({
      componentName: 'ParentSummary',
      componentCode: parentTsx,
      codeLanguage: 'tsx',
      dependencies: [{ name: 'ViewingQueryHelpers', language: 'ts', type: 'utility' }],
      allLibraries: NO_LIBRARIES,
    });
    expect(parentCompiledExplicit.success).toBe(true);

    type StubChild = RenderedStubElement | string | number | boolean | null | undefined;
    type StubProps = Record<string, StubChild | StubChild[]>;
    interface RenderedStubElement {
      tag: string | ((props: StubProps) => RenderedStubElement);
      props: StubProps | null;
      children: StubChild[];
    }
    const renderStubTree = (node: StubChild): RenderedStubElement => {
      if (node && typeof node === 'object' && typeof node.tag === 'function') {
        return renderStubTree(node.tag({ ...(node.props ?? {}), children: node.children }));
      }
      return node as RenderedStubElement;
    };

    const parentObjExplicit = parentCompiledExplicit.component!.factory(runtimeCtx, undefined, {
      ViewingQueryHelpers: utilityExports,
    });
    const rootExplicit = parentObjExplicit.component({
      data: { values: [4, 6] },
      callbacks: {},
      components: { ViewingQueryHelpers: utilityExports },
    }) as RenderedStubElement;
    const spanExplicit = renderStubTree(rootExplicit.children[0]);

    // Root renders cleanly without wrapping ViewingQueryHelpers in a <div>
    expect(rootExplicit.tag).toBe('div');
    expect(spanExplicit.tag).toBe('span');
    expect(spanExplicit.props?.['data-page-size']).toBe(25);
    expect(spanExplicit.children).toEqual([2, ':', 10]);

    // Also works when parent dep stub omits language: 'ts' (registry reference fallback via UTILITY_MODULE_MARKER)
    const parentTsxViaComponentsProp = `
      function ParentSummaryViaProps({ data, components }: { data: { values: number[] }; components: { ViewingQueryHelpers: { computeSummary: (values: readonly number[]) => { Count: number; Total: number } } } }) {
        const { computeSummary } = components.ViewingQueryHelpers;
        const summary = computeSummary(data.values);
        return <span>{summary.Count}:{summary.Total}</span>;
      }
    `;
    const parentCompiledStub = await compiler.Compile({
      componentName: 'ParentSummaryViaProps',
      componentCode: parentTsxViaComponentsProp,
      codeLanguage: 'tsx',
      dependencies: [{ name: 'ViewingQueryHelpers' }],
      allLibraries: NO_LIBRARIES,
    });
    expect(parentCompiledStub.success).toBe(true);

    const parentObjStub = parentCompiledStub.component!.factory(runtimeCtx, undefined, {
      ViewingQueryHelpers: utilityExports,
    });
    const rootStub = parentObjStub.component({
      data: { values: [5, 7, 8] },
      callbacks: {},
      components: { ViewingQueryHelpers: utilityExports },
    }) as RenderedStubElement;
    const spanStub = renderStubTree(rootStub.children[0]);
    expect(spanStub.tag).toBe('span');
    expect(spanStub.children).toEqual([3, ':', 20]);
  });
});
