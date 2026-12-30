/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import ts from 'typescript';
import * as React from 'react';
import { flushSync } from 'react-dom';
import { LibraryLoader } from '@memberjunction/react-runtime';
import {
  CreateBundledReactRuntime,
  GetBundledReact,
  GetBundledReactDOM,
  LoadBundledBabel,
} from '../lib/services/bundled-react-runtime';
import { ScriptLoaderService } from '../lib/services/script-loader.service';
import { AngularAdapterService } from '../lib/services/angular-adapter.service';
import {
  BuildHostDisplayRegistry,
  BuildHostPrimitiveRegistry,
} from '../lib/displays/host-registries';

describe('Unified bundled React 19 runtime in @memberjunction/ng-react', () => {
  let adapter: AngularAdapterService;
  let scriptLoader: ScriptLoaderService;
  let container: HTMLDivElement;

  beforeEach(() => {
    LibraryLoader.ClearCache();
    document.head.innerHTML = '';
    delete (window as unknown as Record<string, unknown>).React;
    delete (window as unknown as Record<string, unknown>).ReactDOM;
    delete (window as unknown as Record<string, unknown>).Babel;

    scriptLoader = new ScriptLoaderService();
    adapter = new AngularAdapterService(scriptLoader);
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    adapter.Destroy();
    scriptLoader.ngOnDestroy();
    if (container.parentNode) {
      container.parentNode.removeChild(container);
    }
    LibraryLoader.ClearCache();
  });

  it('exposes the exact same React 19 singleton used by display-react and ui-primitives-core with zero CDN tags', async () => {
    adapter.Preload();
    await adapter.Initialize();

    // Zero CDN <script> or <link rel="preload"> tags injected for React/ReactDOM/Babel
    const cdnTags = document.head.querySelectorAll(
      'script[src*="unpkg"], script[src*="jsdelivr"], link[href*="unpkg"], link[href*="jsdelivr"]'
    );
    expect(cdnTags.length).toBe(0);

    const ctx = adapter.GetRuntimeContext();
    expect(ctx.React.createElement).toBe(React.createElement);
    expect(ctx.React.useState).toBe(React.useState);
    expect(String(ctx.React.version).startsWith('19.')).toBe(true);

    // Globals bound for UMD plugin libraries (e.g., antd, Chart.js)
    const win = window as unknown as Record<string, unknown>;
    expect(win.React).toBe(ctx.React);
    expect(win.ReactDOM).toBe(ctx.ReactDOM);
    expect(win.Babel).toBe(adapter.GetBabel());
  });

  it('exposes UMD-compatible ReactDOM 19 with createRoot (antd v5 check), findDOMNode, and root-reusing render/unmount shims', () => {
    const reactDOM = GetBundledReactDOM();

    // Simulate antd v5 rc-util check:
    //   const clone = Object.assign({}, window.ReactDOM);
    //   18 <= Number((clone.version || '').split('.')[0]) && (createRoot = clone.createRoot)
    const cloned = Object.assign({}, reactDOM) as Record<string, unknown>;
    const major = Number(String(cloned.version ?? '').split('.')[0]);
    expect(major).toBeGreaterThanOrEqual(19);
    expect(typeof cloned.createRoot).toBe('function');
    expect(typeof cloned.createPortal).toBe('function');
    expect(typeof cloned.flushSync).toBe('function');
    expect(typeof cloned.render).toBe('function');
    expect(typeof cloned.unmountComponentAtNode).toBe('function');
    expect(typeof cloned.findDOMNode).toBe('function');

    // Exercise legacy ReactDOM.render:
    // 1. Callback fires AFTER DOM commit (container already populated)
    // 2. Second render on the same container reuses the existing root (preserves state)
    // 3. Internal state updates do NOT re-invoke the one-shot render callback
    const legacyMount = document.createElement('div');
    document.body.appendChild(legacyMount);

    let setExternalCount: ((n: number) => void) | undefined;
    function StatefulWidget({ label }: { label: string }) {
      const [count, setCount] = React.useState(0);
      setExternalCount = setCount;
      return React.createElement(
        'span',
        { 'data-testid': 'legacy-shim' },
        `${label}:${count}`
      );
    }

    let textInsideCallback: string | null = null;
    let callbackCalls = 0;
    flushSync(() => {
      reactDOM.render(
        React.createElement(StatefulWidget, { label: 'First' }),
        legacyMount,
        () => {
          callbackCalls++;
          textInsideCallback = legacyMount.querySelector('[data-testid="legacy-shim"]')?.textContent ?? null;
        }
      );
    });
    expect(callbackCalls).toBe(1);
    expect(textInsideCallback).toBe('First:0');

    // Trigger an internal state change -> count becomes 7, callback must NOT fire again
    flushSync(() => {
      setExternalCount?.(7);
    });
    expect(legacyMount.querySelector('[data-testid="legacy-shim"]')?.textContent).toBe('First:7');
    expect(callbackCalls).toBe(1);

    // Re-render into the same container -> root MUST be reused (count stays 7, not reset to 0)
    let secondCallbackText: string | null = null;
    flushSync(() => {
      reactDOM.render(
        React.createElement(StatefulWidget, { label: 'Second' }),
        legacyMount,
        () => {
          callbackCalls++;
          secondCallbackText = legacyMount.querySelector('[data-testid="legacy-shim"]')?.textContent ?? null;
        }
      );
    });
    expect(callbackCalls).toBe(2);
    expect(secondCallbackText).toBe('Second:7');
    expect(legacyMount.querySelector('[data-testid="legacy-shim"]')?.textContent).toBe('Second:7');

    const unmounted = reactDOM.unmountComponentAtNode(legacyMount);
    expect(unmounted).toBe(true);
    expect(legacyMount.innerHTML).toBe('');
    expect(reactDOM.unmountComponentAtNode(legacyMount)).toBe(false);
    legacyMount.remove();
  });

  it('resolves host DOM nodes via findDOMNode shim for elements, class components, and antd-style DomWrapper around function components', () => {
    const reactDOM = GetBundledReactDOM();

    expect(reactDOM.findDOMNode(null)).toBeNull();
    expect(reactDOM.findDOMNode(undefined)).toBeNull();
    expect(reactDOM.findDOMNode('not-a-node')).toBeNull();

    const rawEl = document.createElement('button');
    const rawText = document.createTextNode('hello');
    expect(reactDOM.findDOMNode(rawEl)).toBe(rawEl);
    expect(reactDOM.findDOMNode(rawText)).toBe(rawText);

    // Mirrors antd/rc-util DomWrapper (class component wrapping a custom function component)
    function CustomChip({ label }: { label: string }) {
      return React.createElement('span', { 'data-testid': 'wrapped-chip' }, label);
    }
    class DomWrapper extends React.Component<{ children?: React.ReactNode }> {
      override render() {
        return this.props.children ?? null;
      }
    }
    class DirectClass extends React.Component {
      override render() {
        return React.createElement('div', { 'data-testid': 'direct-class' }, 'ClassHost');
      }
    }
    class FragmentWithLeadingNull extends React.Component {
      override render() {
        return React.createElement(
          React.Fragment,
          null,
          null,
          false,
          React.createElement('em', { 'data-testid': 'frag-second' }, 'Second')
        );
      }
    }
    class EmptyClass extends React.Component {
      override render() {
        return null;
      }
    }

    const wrapperRef = React.createRef<DomWrapper>();
    const directRef = React.createRef<DirectClass>();
    const fragRef = React.createRef<FragmentWithLeadingNull>();
    const emptyRef = React.createRef<EmptyClass>();

    const root = reactDOM.createRoot(container);
    flushSync(() => {
      root.render(
        React.createElement(
          'div',
          null,
          React.createElement(DomWrapper, { ref: wrapperRef }, React.createElement(CustomChip, { label: 'ChipX' })),
          React.createElement(DirectClass, { ref: directRef }),
          React.createElement(FragmentWithLeadingNull, { ref: fragRef }),
          React.createElement(EmptyClass, { ref: emptyRef }),
          React.createElement('b', { 'data-testid': 'after-empty' }, 'SiblingAfterEmpty')
        )
      );
    });

    expect(reactDOM.findDOMNode(wrapperRef.current)).toBe(container.querySelector('[data-testid="wrapped-chip"]'));
    expect(reactDOM.findDOMNode(directRef.current)).toBe(container.querySelector('[data-testid="direct-class"]'));
    expect(reactDOM.findDOMNode(fragRef.current)).toBe(container.querySelector('[data-testid="frag-second"]'));
    // Must NOT escape into sibling host element after EmptyClass
    expect(reactDOM.findDOMNode(emptyRef.current)).toBeNull();

    root.unmount();
  });

  it('compiles and renders a 6.2 JSX component using hooks through AngularAdapterService without CDN scripts', async () => {
    await adapter.Initialize();
    const ctx = adapter.GetRuntimeContext();

    const compiled = await adapter.CompileComponent({
      componentName: 'LegacyCounterWidget',
      componentCode: `
        function LegacyCounterWidget({ data }) {
          const [count, setCount] = useState(data?.initial ?? 1);
          return (
            <div data-testid="jsx-counter">
              <span data-testid="jsx-count">{count}</span>
              <button data-testid="jsx-inc" onClick={() => setCount(c => c + 1)}>Inc</button>
            </div>
          );
        }
      `,
      codeLanguage: 'jsx',
      allLibraries: [],
    });

    expect(compiled.success).toBe(true);
    const runtimeObj = compiled.component!.factory(ctx);
    expect(runtimeObj.component).toBeTypeOf('function');

    const root = ctx.ReactDOM.createRoot(container);
    flushSync(() => {
      root.render(
        ctx.React.createElement(runtimeObj.component, {
          data: { initial: 4 },
        })
      );
    });

    expect(container.querySelector('[data-testid="jsx-count"]')?.textContent).toBe('4');

    const btn = container.querySelector('[data-testid="jsx-inc"]') as HTMLButtonElement;
    flushSync(() => {
      btn.click();
    });
    expect(container.querySelector('[data-testid="jsx-count"]')?.textContent).toBe('5');

    root.unmount();
  });

  it('compiles and renders a 6.3 TSX component using real host props.primitives and props.displays without React #31/#321 errors', async () => {
    await adapter.Initialize();
    const ctx = adapter.GetRuntimeContext();

    const primitives = BuildHostPrimitiveRegistry();
    const displays = BuildHostDisplayRegistry(ctx.React);

    const compiled = await adapter.CompileComponent({
      componentName: 'UnifiedTsxDashboard',
      componentCode: `
        interface SalesRow {
          ID: string;
          Name: string;
          Amount: number;
        }
        function UnifiedTsxDashboard({ primitives, displays }: {
          primitives: Record<string, any>;
          displays: Record<string, any>;
        }) {
          const { Card, Badge, StatTile } = primitives;
          const { DataGrid } = displays;
          const [selected, setSelected] = useState<string>('none');
          const rows: SalesRow[] = [
            { ID: '1', Name: 'Acme Corp', Amount: 1200 },
            { ID: '2', Name: 'Globex', Amount: 3400 },
          ];
          return (
            <div data-testid="tsx-dashboard">
              <Card>
                <Badge Tone="success">React 19 Unified</Badge>
                <StatTile Label="Total Rows" Value={rows.length} />
                <span data-testid="tsx-selected">{selected}</span>
                <button
                  type="button"
                  data-testid="tsx-select-btn"
                  onClick={() => setSelected(rows[1].Name)}
                >
                  Select Globex
                </button>
              </Card>
              <DataGrid
                Data={rows}
                Fields={[
                  { Name: 'Name', DisplayName: 'Account' },
                  { Name: 'Amount', DisplayName: 'Amount', Type: 'number' },
                ]}
              />
            </div>
          );
        }
      `,
      codeLanguage: 'tsx',
      allLibraries: [],
    });

    expect(compiled.success).toBe(true);
    const runtimeObj = compiled.component!.factory(ctx);
    expect(runtimeObj.component).toBeTypeOf('function');

    const root = ctx.ReactDOM.createRoot(container);
    flushSync(() => {
      root.render(
        ctx.React.createElement(runtimeObj.component, {
          primitives,
          displays,
        })
      );
    });

    expect(container.querySelector('[data-testid="tsx-dashboard"]')).not.toBeNull();
    expect(container.textContent).toContain('React 19 Unified');
    expect(container.textContent).toContain('Total Rows');
    expect(container.textContent).toContain('Acme Corp');
    expect(container.textContent).toContain('Globex');

    const btn = container.querySelector('[data-testid="tsx-select-btn"]') as HTMLButtonElement;
    flushSync(() => {
      btn.click();
    });
    expect(container.querySelector('[data-testid="tsx-selected"]')?.textContent).toBe('Globex');

    root.unmount();
  });

  it('supports direct TranspileJSX via bundled Babel and caches CreateBundledReactRuntime', async () => {
    const runtimeA = await CreateBundledReactRuntime();
    const runtimeB = await CreateBundledReactRuntime();
    expect(runtimeA.React).toBe(GetBundledReact());
    expect(runtimeA.ReactDOM).toBe(GetBundledReactDOM());
    expect(runtimeA.Babel).toBe(await LoadBundledBabel());
    expect(runtimeB.Babel).toBe(runtimeA.Babel);

    await adapter.Initialize();
    const js = adapter.TranspileJSX('const el = <span>Hello</span>;', 'hello.jsx');
    expect(js).toContain('React.createElement');

    // GetBabel() must still return the cached babelInstance even if window.Babel is cleared
    const cachedBabel = adapter.GetBabel();
    expect(cachedBabel).toBe(runtimeA.Babel);
    delete (window as unknown as Record<string, unknown>).Babel;
    expect(adapter.GetBabel()).toBe(cachedBabel);
  });

  it('clears cached Babel load promise on failure so a subsequent LoadBundledBabel() retry succeeds', async () => {
    vi.resetModules();
    const fakeBabel = { transform: (code: string) => ({ code }) };
    vi.doMock('@babel/standalone', () => ({ transform: null, default: {} }));

    try {
      const freshMod = await import('../lib/services/bundled-react-runtime');
      await expect(freshMod.LoadBundledBabel()).rejects.toThrow(/transform\(\)/);

      // Replace the failing mock and retry on the SAME module instance (proving cachedBabelPromise was cleared)
      vi.resetModules();
      vi.doMock('@babel/standalone', () => ({ transform: fakeBabel.transform, default: fakeBabel }));
      const recovered = await freshMod.LoadBundledBabel();
      expect(recovered.transform).toBe(fakeBabel.transform);
    } finally {
      vi.doUnmock('@babel/standalone');
      vi.resetModules();
    }
  });

  it('ships an antd ComponentLibrary catalog version >= 5.22.5 supporting React 19 Fragment elements', () => {
    const cwd = ts.sys.getCurrentDirectory().replace(/\\/g, '/');
    const catalogPath = `${cwd}/../../../../metadata/component-libraries/.component-libraries.json`;
    const raw = ts.sys.readFile(catalogPath, 'utf8');
    expect(raw).toBeTruthy();
    const catalog = JSON.parse(raw!) as Array<{
      fields: { Name: string; Version: string; CDNUrl: string };
    }>;
    const antdEntry = catalog.find((entry) => entry.fields.Name === 'antd');
    expect(antdEntry).toBeDefined();

    const [major, minor, patch] = antdEntry!.fields.Version.split('.').map(Number);
    const meetsReact19FragmentSupport =
      major > 5 || (major === 5 && (minor > 22 || (minor === 22 && patch >= 5)));
    expect(meetsReact19FragmentSupport).toBe(true);
    expect(antdEntry!.fields.CDNUrl).toContain(`antd@${antdEntry!.fields.Version}`);

    // Confirm bundled React 19 emits react.transitional.element on Fragment elements
    const frag = React.createElement(React.Fragment, null, React.createElement('span', null, 'a'));
    expect((frag as unknown as { $$typeof: symbol }).$$typeof).toBe(Symbol.for('react.transitional.element'));
  });
});
