/**
 * @fileoverview Bundled React 19 + ReactDOM 19 + lazy `@babel/standalone` provider
 * for `@memberjunction/ng-react`.
 *
 * Unifies dynamic interactive components (6.2 JSX and 6.3 TSX) onto the exact same
 * React 19 runtime already bundled with `@memberjunction/display-react` and
 * `@memberjunction/ui-primitives-core/react`, eliminating React 18/19 version splits
 * (React Error #31 / #321) and public CDN fetches for core runtime libraries.
 *
 * @module @memberjunction/ng-react
 */

import * as ReactNamespace from 'react';
import * as ReactDOMNamespace from 'react-dom';
import * as ReactDOMClientNamespace from 'react-dom/client';
import type { BundledCoreRuntime } from '@memberjunction/react-runtime';

/** Minimal React root surface returned by `react-dom/client.createRoot`. */
interface ManagedReactRoot {
  render(children: ReactNamespace.ReactNode): void;
  unmount(): void;
}

/** Shape of the unified ReactDOM object exposed to MJ runtime and UMD libraries. */
export interface UnifiedReactDOM extends Record<string, unknown> {
  version?: string;
  createRoot: (container: Element | DocumentFragment) => ManagedReactRoot;
  hydrateRoot?: (...args: unknown[]) => ManagedReactRoot;
  createPortal: typeof ReactDOMNamespace.createPortal;
  flushSync: typeof ReactDOMNamespace.flushSync;
  /**
   * React 18 compatibility shim backed by `createRoot` so legacy UMD libraries
   * calling `ReactDOM.render(el, container)` continue to work under React 19.
   */
  render: (element: ReactNamespace.ReactNode, container: Element | null, callback?: () => void) => void;
  /**
   * React 18 compatibility shim backed by `root.unmount()` so legacy UMD libraries
   * calling `ReactDOM.unmountComponentAtNode(container)` continue to work under React 19.
   */
  unmountComponentAtNode: (container: Element | null) => boolean;
}

/** Shape of `@babel/standalone` exposed to `ComponentCompiler`. */
export interface BundledBabelStandalone {
  transform(code: string, options?: Record<string, unknown>): { code?: string | null };
  availablePresets?: Record<string, unknown>;
  availablePlugins?: Record<string, unknown>;
  version?: string;
}

let cachedReact: Record<string, unknown> | null = null;
let cachedReactDOM: UnifiedReactDOM | null = null;
let cachedBabelPromise: Promise<BundledBabelStandalone> | null = null;

/**
 * Extracts own enumerable exports from a CJS/ESM module namespace, flattening any
 * `default` object export underneath named exports so `Object.assign({}, mod)`
 * (used by UMD libraries such as `antd`) sees every property cleanly.
 */
function flattenModuleExports(mod: unknown): Record<string, unknown> {
  if (!mod || typeof mod !== 'object') {
    return {};
  }
  const record = mod as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  const defaultExport = record.default;
  if (defaultExport && typeof defaultExport === 'object') {
    for (const [key, value] of Object.entries(defaultExport as Record<string, unknown>)) {
      if (key !== 'default' && key !== 'module.exports' && key !== '__esModule') {
        result[key] = value;
      }
    }
  }
  for (const [key, value] of Object.entries(record)) {
    if (key !== 'default' && key !== 'module.exports' && key !== '__esModule') {
      result[key] = value;
    }
  }
  return result;
}

/**
 * Returns the host's bundled React 19 module object as a plain, UMD-friendly object
 * backed by the exact same React singleton used by `@memberjunction/display-react`
 * and `@memberjunction/ui-primitives-core/react`.
 */
export function GetBundledReact(): Record<string, unknown> {
  if (!cachedReact) {
    const defaultExport = (ReactNamespace as unknown as Record<string, unknown>).default;
    if (
      defaultExport &&
      typeof defaultExport === 'object' &&
      typeof (defaultExport as Record<string, unknown>).createElement === 'function' &&
      (defaultExport as Record<string, unknown>).createElement === ReactNamespace.createElement
    ) {
      cachedReact = defaultExport as Record<string, unknown>;
    } else {
      cachedReact = flattenModuleExports(ReactNamespace);
    }
  }
  return cachedReact;
}

/**
 * Returns the host's unified ReactDOM 19 object combining `react-dom` (`createPortal`,
 * `flushSync`, `version`) with `react-dom/client` (`createRoot`, `hydrateRoot`) plus
 * `createRoot`-backed `render` and `unmountComponentAtNode` compatibility shims for
 * legacy UMD libraries.
 */
export function GetBundledReactDOM(): UnifiedReactDOM {
  if (!cachedReactDOM) {
    const domBase = flattenModuleExports(ReactDOMNamespace);
    const domClient = flattenModuleExports(ReactDOMClientNamespace);
    const createRootFn =
      (typeof domClient.createRoot === 'function'
        ? domClient.createRoot
        : ReactDOMClientNamespace.createRoot) as (container: Element | DocumentFragment) => ManagedReactRoot;

    const legacyRoots = new WeakMap<Element, ManagedReactRoot>();

    const legacyRender = (
      element: ReactNamespace.ReactNode,
      container: Element | null,
      callback?: () => void
    ): void => {
      if (!container) {
        return;
      }
      let root = legacyRoots.get(container);
      if (!root) {
        root = createRootFn(container);
        legacyRoots.set(container, root);
      }
      root.render(element);
      if (typeof callback === 'function') {
        queueMicrotask(callback);
      }
    };

    const legacyUnmountComponentAtNode = (container: Element | null): boolean => {
      if (!container) {
        return false;
      }
      const root = legacyRoots.get(container);
      if (!root) {
        return false;
      }
      legacyRoots.delete(container);
      root.unmount();
      return true;
    };

    cachedReactDOM = {
      ...domBase,
      ...domClient,
      createRoot: createRootFn,
      createPortal:
        (typeof domBase.createPortal === 'function'
          ? domBase.createPortal
          : ReactDOMNamespace.createPortal) as typeof ReactDOMNamespace.createPortal,
      flushSync:
        (typeof domBase.flushSync === 'function'
          ? domBase.flushSync
          : ReactDOMNamespace.flushSync) as typeof ReactDOMNamespace.flushSync,
      render:
        typeof domBase.render === 'function'
          ? (domBase.render as UnifiedReactDOM['render'])
          : legacyRender,
      unmountComponentAtNode:
        typeof domBase.unmountComponentAtNode === 'function'
          ? (domBase.unmountComponentAtNode as UnifiedReactDOM['unmountComponentAtNode'])
          : legacyUnmountComponentAtNode,
    };
  }
  return cachedReactDOM;
}

/**
 * Lazily loads `@babel/standalone` from the application bundle via dynamic `import()`
 * so initial page loads do not pay Babel parse cost until interactive components are
 * preloaded or rendered, with zero third-party CDN requests.
 */
export async function LoadBundledBabel(): Promise<BundledBabelStandalone> {
  if (!cachedBabelPromise) {
    cachedBabelPromise = (async () => {
      // @ts-expect-error -- @babel/standalone ships no bundled TypeScript declarations
      const mod: unknown = await import('@babel/standalone');
      const record = mod as Record<string, unknown>;
      if (typeof record.transform === 'function') {
        return record as unknown as BundledBabelStandalone;
      }
      const defaultExport = record.default as Record<string, unknown> | undefined;
      if (defaultExport && typeof defaultExport.transform === 'function') {
        return defaultExport as unknown as BundledBabelStandalone;
      }
      throw new Error('Bundled @babel/standalone module loaded without a transform() function');
    })().catch((error) => {
      cachedBabelPromise = null;
      throw error;
    });
  }
  return cachedBabelPromise;
}

/**
 * Resolves the complete bundled core React 19 runtime (`React`, `ReactDOM`, `Babel`)
 * for `@memberjunction/ng-react` hosts.
 */
export async function CreateBundledReactRuntime(): Promise<BundledCoreRuntime> {
  const Babel = await LoadBundledBabel();
  return {
    React: GetBundledReact(),
    ReactDOM: GetBundledReactDOM(),
    Babel,
  };
}
