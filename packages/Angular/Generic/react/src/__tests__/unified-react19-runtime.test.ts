/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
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

  it('exposes UMD-compatible ReactDOM 19 with createRoot (antd v5 check) and createRoot-backed render/unmount shims', () => {
    const reactDOM = GetBundledReactDOM();

    // Simulate antd@5.20.2 rc-util check:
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

    // Exercise legacy ReactDOM.render / unmountComponentAtNode shim on React 19
    const legacyMount = document.createElement('div');
    document.body.appendChild(legacyMount);
    flushSync(() => {
      reactDOM.render(
        React.createElement('span', { 'data-testid': 'legacy-shim' }, 'Legacy UMD Mounted'),
        legacyMount
      );
    });
    expect(legacyMount.querySelector('[data-testid="legacy-shim"]')?.textContent).toBe('Legacy UMD Mounted');

    const unmounted = reactDOM.unmountComponentAtNode(legacyMount);
    expect(unmounted).toBe(true);
    expect(legacyMount.innerHTML).toBe('');
    expect(reactDOM.unmountComponentAtNode(legacyMount)).toBe(false);
    legacyMount.remove();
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
  });
});
