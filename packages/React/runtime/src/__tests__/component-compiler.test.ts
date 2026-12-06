import { describe, it, expect } from 'vitest';
import { transform } from '@babel/standalone';
import * as Babel from '@babel/standalone';
import type { MJComponentLibraryEntity } from '@memberjunction/core-entities';
import {
  ComponentCompiler,
  DEFAULT_PRESETS,
  TSX_BABEL_PRESET,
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
  });
});
