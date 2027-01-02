import { describe, it, expect } from 'vitest';
import * as RealReact from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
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

describe('ComponentCompiler — B6 Auto-Forwarding of Standard Runtime Props', () => {
  interface CapturedChildProps {
    title?: string;
    utilities?: object;
    styles?: object;
    callbacks?: { RegisterMethod?: (name: string, fn: Function) => void; OpenEntityRecord?: Function };
    primitives?: object;
    displays?: object;
    components?: Record<string, unknown>;
  }

  interface RenderedNode {
    tag: string | ((props: Record<string, unknown>) => RenderedNode);
    props: Record<string, unknown> | null;
    children: unknown[];
  }

  /**
   * Minimal stateful React hook harness that persists `useRef` and `useMemo` slots
   * across re-renders of a single component instance so tests can assert referential
   * stability (`===`) of auto-forwarded child wrappers.
   */
  function createStatefulReactRuntime(): {
    ctx: RuntimeContext;
    beginRender: () => void;
  } {
    const refSlots: Array<{ current: unknown }> = [];
    const memoSlots: Array<{ value: unknown; deps: readonly unknown[] | undefined }> = [];
    let refCursor = 0;
    let memoCursor = 0;

    const ReactStub = {
      createElement: (tag: unknown, props: Record<string, unknown> | null, ...children: unknown[]) => ({
        tag,
        props,
        children,
      }),
      useState: <T>(initial: T): [T, (next: T) => void] => [initial, () => undefined],
      useEffect: () => undefined,
      useCallback: <T>(fn: T): T => fn,
      useMemo: <T>(fn: () => T, deps?: readonly unknown[]): T => {
        const idx = memoCursor++;
        const existing = memoSlots[idx];
        const same =
          existing &&
          deps &&
          existing.deps &&
          deps.length === existing.deps.length &&
          deps.every((d, i) => Object.is(d, existing.deps![i]));
        if (same) {
          return existing.value as T;
        }
        const value = fn();
        memoSlots[idx] = { value, deps };
        return value;
      },
      useRef: <T>(initial: T): { current: T } => {
        const idx = refCursor++;
        if (!refSlots[idx]) {
          refSlots[idx] = { current: initial };
        }
        return refSlots[idx] as { current: T };
      },
      useContext: () => undefined,
      useReducer: () => [undefined, () => undefined],
      useLayoutEffect: () => undefined,
    };

    return {
      ctx: { React: ReactStub, ReactDOM: {}, libraries: {} },
      beginRender: () => {
        refCursor = 0;
        memoCursor = 0;
      },
    };
  }

  it('auto-forwards utilities, styles, callbacks, primitives, displays, and components to child dependencies and preserves wrapper identity across re-renders', async () => {
    const compiler = new ComponentCompiler({ cache: false, sourceMaps: false });
    compiler.SetBabelInstance(Babel);

    const parentTsx = `
      function ParentBoard({ components }: { components: { ChildCard: (props: { title: string }) => JSX.Element } }) {
        const { ChildCard } = components;
        return <ChildCard title="Revenue" />;
      }
    `;
    const compiled = await compiler.Compile({
      componentName: 'ParentBoard',
      componentCode: parentTsx,
      codeLanguage: 'tsx',
      dependencies: [{ name: 'ChildCard' }],
      allLibraries: NO_LIBRARIES,
    });
    expect(compiled.success).toBe(true);

    const receivedCalls: CapturedChildProps[] = [];
    const RawChildCard = (props: CapturedChildProps) => {
      receivedCalls.push(props);
      return { tag: 'section', props: { 'data-title': props.title }, children: [] };
    };

    const { ctx, beginRender } = createStatefulReactRuntime();
    const compiledObj = compiled.component!.factory(ctx);

    const utilities1 = { rv: { tag: 'u1' } };
    const styles1 = { colors: { primary: '#111' } };
    const callbacks1 = { OpenEntityRecord: () => undefined };
    const primitives1 = { Surface: () => null };
    const displays1 = { DataGrid: () => null };

    // Render 1: outer div -> ParentBoard element -> WrappedChildCard element -> RawChildCard element
    beginRender();
    const tree1 = compiledObj.component({
      utilities: utilities1,
      styles: styles1,
      callbacks: callbacks1,
      primitives: primitives1,
      displays: displays1,
      components: { ChildCard: RawChildCard },
    }) as RenderedNode;
    const parentEl1 = tree1.children[0] as RenderedNode;
    const childElement1 = (parentEl1.tag as (p: Record<string, unknown>) => RenderedNode)(parentEl1.props ?? {});
    expect(typeof childElement1.tag).toBe('function');
    const wrappedFn1 = childElement1.tag as (p: Record<string, unknown>) => RenderedNode;
    const rawChildEl1 = wrappedFn1(childElement1.props ?? {});
    expect(rawChildEl1.tag).toBe(RawChildCard);
    (rawChildEl1.tag as (p: Record<string, unknown>) => RenderedNode)(rawChildEl1.props ?? {});

    expect(receivedCalls).toHaveLength(1);
    expect(receivedCalls[0]!.title).toBe('Revenue');
    expect(receivedCalls[0]!.utilities).toBe(utilities1);
    expect(receivedCalls[0]!.styles).toBe(styles1);
    expect(receivedCalls[0]!.primitives).toBe(primitives1);
    expect(receivedCalls[0]!.displays).toBe(displays1);
    // Child callbacks must be the pre-RegisterMethod host callbacks so child RegisterMethod cannot pollute parent
    expect(receivedCalls[0]!.callbacks).toBe(callbacks1);
    expect(receivedCalls[0]!.callbacks?.RegisterMethod).toBeUndefined();

    // Render 2 with updated runtime props — wrapper function identity MUST stay === so React never remounts child
    const utilities2 = { rv: { tag: 'u2' } };
    const styles2 = { colors: { primary: '#222' } };
    beginRender();
    const tree2 = compiledObj.component({
      utilities: utilities2,
      styles: styles2,
      callbacks: callbacks1,
      primitives: primitives1,
      displays: displays1,
      components: { ChildCard: RawChildCard },
    }) as RenderedNode;
    const parentEl2 = tree2.children[0] as RenderedNode;
    const childElement2 = (parentEl2.tag as (p: Record<string, unknown>) => RenderedNode)(parentEl2.props ?? {});
    const wrappedFn2 = childElement2.tag as (p: Record<string, unknown>) => RenderedNode;

    expect(wrappedFn2).toBe(wrappedFn1);
    const rawChildEl2 = wrappedFn2(childElement2.props ?? {});
    (rawChildEl2.tag as (p: Record<string, unknown>) => RenderedNode)(rawChildEl2.props ?? {});

    expect(receivedCalls).toHaveLength(2);
    expect(receivedCalls[1]!.utilities).toBe(utilities2);
    expect(receivedCalls[1]!.styles).toBe(styles2);
  });

  it('lets explicit child props win over auto-forwarded props and recursively forwards to grandchildren', async () => {
    const compiler = new ComponentCompiler({ cache: false, sourceMaps: false });
    compiler.SetBabelInstance(Babel);

    const parentTsx = `
      function ParentShell({ components }: { components: { MiddlePane: (props: Record<string, unknown>) => JSX.Element } }) {
        const { MiddlePane } = components;
        return <MiddlePane styles={{ custom: true }} />;
      }
    `;
    const compiled = await compiler.Compile({
      componentName: 'ParentShell',
      componentCode: parentTsx,
      codeLanguage: 'tsx',
      dependencies: [{ name: 'MiddlePane' }],
      allLibraries: NO_LIBRARIES,
    });
    expect(compiled.success).toBe(true);

    let grandchildReceived: CapturedChildProps | undefined;
    const GrandChild = (props: CapturedChildProps) => {
      grandchildReceived = props;
      return { tag: 'span', props: null, children: [] };
    };

    let middleReceived: CapturedChildProps | undefined;
    const MiddlePane = (props: CapturedChildProps) => {
      middleReceived = props;
      const gc = props.components?.['GrandChild'] as ((p: Record<string, unknown>) => RenderedNode) | undefined;
      if (!gc) return { tag: 'div', props: null, children: [] };
      const wrappedGcEl = gc({ title: 'Leaf' });
      return (wrappedGcEl.tag as (p: Record<string, unknown>) => RenderedNode)(wrappedGcEl.props ?? {});
    };

    const rawUtil = { helper: () => 42, [UTILITY_MODULE_MARKER]: true };
    const { ctx, beginRender } = createStatefulReactRuntime();
    const compiledObj = compiled.component!.factory(ctx);

    const utilities = { rv: { tag: 'root' } };
    const styles = { colors: { primary: '#000' } };
    const displays = { DataGrid: () => null };

    beginRender();
    const tree = compiledObj.component({
      utilities,
      styles,
      callbacks: {},
      primitives: {},
      displays,
      components: { MiddlePane, GrandChild, HelperUtil: rawUtil },
    }) as RenderedNode;
    const parentEl = tree.children[0] as RenderedNode;
    const wrappedMiddleEl = (parentEl.tag as (p: Record<string, unknown>) => RenderedNode)(parentEl.props ?? {});
    const rawMiddleEl = (wrappedMiddleEl.tag as (p: Record<string, unknown>) => RenderedNode)(wrappedMiddleEl.props ?? {});
    (rawMiddleEl.tag as (p: Record<string, unknown>) => RenderedNode)(rawMiddleEl.props ?? {});

    // Explicit styles prop passed to MiddlePane wins over parent styles
    expect(middleReceived?.styles).toEqual({ custom: true });
    // Non-overridden runtime props still auto-forward
    expect(middleReceived?.utilities).toBe(utilities);
    expect(middleReceived?.displays).toBe(displays);
    // Pure-TS utility object is passed through untouched (same reference)
    expect(middleReceived?.components?.['HelperUtil']).toBe(rawUtil);
    // GrandChild rendered through forwarded components inherits root utilities & displays automatically
    expect(grandchildReceived?.title).toBe('Leaf');
    expect(grandchildReceived?.utilities).toBe(utilities);
    expect(grandchildReceived?.displays).toBe(displays);
  });

  it('preserves identical wrapped component identity across compiled components so child.type === components.Tab matches', async () => {
    const compiler = new ComponentCompiler({ cache: false, sourceMaps: false });
    compiler.SetBabelInstance(Babel);

    const parentCompiled = await compiler.Compile({
      componentName: 'ParentApp',
      componentCode: `
        function ParentApp({ components }: { components: { Tabs: (p: { children?: unknown }) => JSX.Element; Tab: (p: { label: string }) => JSX.Element } }) {
          const { Tabs, Tab } = components;
          return <Tabs><Tab label="One" /><Tab label="Two" /></Tabs>;
        }
      `,
      codeLanguage: 'tsx',
      dependencies: [{ name: 'Tabs' }, { name: 'Tab' }],
      allLibraries: NO_LIBRARIES,
    });
    const tabsCompiled = await compiler.Compile({
      componentName: 'Tabs',
      componentCode: `
        function Tabs({ children, components }: { children?: Array<{ tag?: unknown }>; components: { Tab: unknown } }) {
          const matched = (Array.isArray(children) ? children : []).filter((c) => c && c.tag === components.Tab);
          return <div data-tab-count={matched.length} />;
        }
      `,
      codeLanguage: 'tsx',
      dependencies: [{ name: 'Tab' }],
      allLibraries: NO_LIBRARIES,
    });
    expect(parentCompiled.success).toBe(true);
    expect(tabsCompiled.success).toBe(true);

    const { ctx, beginRender } = createStatefulReactRuntime();
    const TabRaw = (props: { label: string }) => ({ tag: 'span', props: { label: props.label }, children: [] });
    const tabsObj = tabsCompiled.component!.factory(ctx);
    const parentObj = parentCompiled.component!.factory(ctx);

    beginRender();
    const parentTree = parentObj.component({
      utilities: {},
      styles: {},
      callbacks: {},
      primitives: {},
      displays: {},
      components: { Tabs: tabsObj.component, Tab: TabRaw },
    }) as RenderedNode;
    // Unwrap outer div -> ParentApp -> WrappedTabs -> tabsObj.component -> outer div -> Tabs
    const parentDestructEl = parentTree.children[0] as RenderedNode;
    const wrappedTabsEl = (parentDestructEl.tag as (p: Record<string, unknown>) => RenderedNode)(parentDestructEl.props ?? {});
    const rawTabsEl = (wrappedTabsEl.tag as (p: Record<string, unknown>) => RenderedNode)({
      ...(wrappedTabsEl.props ?? {}),
      children: wrappedTabsEl.children,
    });
    const tabsRootDiv = (rawTabsEl.tag as (p: Record<string, unknown>) => RenderedNode)(rawTabsEl.props ?? {});
    const tabsDestructEl = tabsRootDiv.children[0] as RenderedNode;
    const tabsOutput = (tabsDestructEl.tag as (p: Record<string, unknown>) => RenderedNode)(tabsDestructEl.props ?? {});

    // Tabs compared each child element's type against its OWN components.Tab — must match both Tab children!
    expect(tabsOutput.props?.['data-tab-count']).toBe(2);
  });

  it('forwards runtime props through real React Context.Provider across separate trees, nested overrides, and preserves Tab child.type identity', async () => {
    const compiler = new ComponentCompiler({ cache: false, sourceMaps: false });
    compiler.SetBabelInstance(Babel);

    const leafCompiled = await compiler.Compile({
      componentName: 'LeafWidget',
      componentCode: `
        function LeafWidget({ label, utilities, displays }: { label: string; utilities?: { tag?: string }; displays?: { tag?: string } }) {
          return <span data-leaf={label} data-util={utilities?.tag ?? 'missing'} data-disp={displays?.tag ?? 'missing'} />;
        }
      `,
      codeLanguage: 'tsx',
      allLibraries: NO_LIBRARIES,
    });

    const nestedParentCompiled = await compiler.Compile({
      componentName: 'NestedParent',
      componentCode: `
        function NestedParent({ components }: { components: { LeafWidget: (p: { label: string }) => JSX.Element } }) {
          return <components.LeafWidget label="nested" />;
        }
      `,
      codeLanguage: 'tsx',
      dependencies: [{ name: 'LeafWidget' }],
      allLibraries: NO_LIBRARIES,
    });

    const tabsCompiled = await compiler.Compile({
      componentName: 'RealTabs',
      componentCode: `
        function RealTabs({ children, components }: { children?: unknown; components: { RealTab: unknown } }) {
          const list = RealReactRef.Children.toArray(children);
          const matched = list.filter((c: { type?: unknown }) => c && c.type === components.RealTab);
          return <section data-matched-tabs={matched.length}>{children}</section>;
        }
      `.replace('RealReactRef', 'React'),
      codeLanguage: 'tsx',
      dependencies: [{ name: 'RealTab' }],
      allLibraries: NO_LIBRARIES,
    });

    const rootCompiled = await compiler.Compile({
      componentName: 'RealRoot',
      componentCode: `
        function RealRoot({ components, utilities, displays }: {
          components: {
            LeafWidget: (p: { label: string }) => JSX.Element;
            NestedParent: (p: { utilities?: { tag: string }; displays?: { tag: string } }) => JSX.Element;
            RealTabs: (p: { children?: unknown }) => JSX.Element;
            RealTab: (p: { title: string }) => JSX.Element;
          };
          utilities: { tag: string };
          displays: { tag: string };
        }) {
          const { LeafWidget, NestedParent, RealTabs, RealTab } = components;
          return (
            <main>
              <LeafWidget label="direct" />
              <NestedParent utilities={{ tag: utilities.tag + ':inner' }} displays={{ tag: displays.tag + ':inner' }} />
              <RealTabs>
                <RealTab title="A" />
                <RealTab title="B" />
              </RealTabs>
            </main>
          );
        }
      `,
      codeLanguage: 'tsx',
      dependencies: [{ name: 'LeafWidget' }, { name: 'NestedParent' }, { name: 'RealTabs' }, { name: 'RealTab' }],
      allLibraries: NO_LIBRARIES,
    });

    expect(leafCompiled.success).toBe(true);
    expect(nestedParentCompiled.success).toBe(true);
    expect(tabsCompiled.success).toBe(true);
    expect(rootCompiled.success).toBe(true);

    const realCtx: RuntimeContext = { React: RealReact, libraries: {} };
    const leafObj = leafCompiled.component!.factory(realCtx);
    const nestedObj = nestedParentCompiled.component!.factory(realCtx);
    const tabsObj = tabsCompiled.component!.factory(realCtx);
    const rootObj = rootCompiled.component!.factory(realCtx);
    const RealTab = ({ title, utilities }: { title: string; utilities?: { tag?: string } }) =>
      RealReact.createElement('i', { 'data-tab': title, 'data-tab-util': utilities?.tag ?? 'missing' });

    const sharedComponents = {
      LeafWidget: leafObj.component,
      NestedParent: nestedObj.component,
      RealTabs: tabsObj.component,
      RealTab,
    };

    // Mount TWO separate trees side-by-side inside one render so fallbackInherited alone cannot isolate them:
    // Tree A gets util-A/disp-A, Tree B gets util-B/disp-B. Without React Context.Provider, Tree A's children
    // would receive Tree B's values or miss nested overrides.
    const html = renderToStaticMarkup(
      RealReact.createElement(
        'div',
        null,
        RealReact.createElement(
          'article',
          { 'data-tree': 'A' },
          RealReact.createElement(rootObj.component as RealReact.ComponentType<Record<string, unknown>>, {
            utilities: { tag: 'util-A' },
            displays: { tag: 'disp-A' },
            styles: {},
            callbacks: {},
            primitives: {},
            components: sharedComponents,
          }),
        ),
        RealReact.createElement(
          'article',
          { 'data-tree': 'B' },
          RealReact.createElement(rootObj.component as RealReact.ComponentType<Record<string, unknown>>, {
            utilities: { tag: 'util-B' },
            displays: { tag: 'disp-B' },
            styles: {},
            callbacks: {},
            primitives: {},
            components: sharedComponents,
          }),
        ),
      ),
    );

    // Tree A direct leaf, nested override, and Tab identity
    expect(html).toContain('data-leaf="direct" data-util="util-A" data-disp="disp-A"');
    expect(html).toContain('data-leaf="nested" data-util="util-A:inner" data-disp="disp-A:inner"');
    expect(html).toContain('data-tab="A" data-tab-util="util-A"');
    // Tree B isolated with its own Context.Provider values
    expect(html).toContain('data-leaf="direct" data-util="util-B" data-disp="disp-B"');
    expect(html).toContain('data-leaf="nested" data-util="util-B:inner" data-disp="disp-B:inner"');
    expect(html).toContain('data-tab="B" data-tab-util="util-B"');
    // Both RealTabs matched both RealTab children via child.type === components.RealTab
    expect(html.match(/data-matched-tabs="2"/g)).toHaveLength(2);
  });
});
