/**
 * @fileoverview Pluggable interactive-component runtime loader (ADR-3).
 *
 * Under ADR-3, `@babel/standalone` (~5 MB source / ~3.1 MB minified) is intentionally
 * NOT bundled into the main Hermes `.hbc` entry chunk. Interactive components that
 * require runtime JSX/TSX transpilation or third-party visualization/spreadsheet/date
 * libraries execute inside the sandboxed {@link DomComponentHost} WebView, which loads
 * React 19, Babel Standalone, `@memberjunction/react-runtime`, and declared libraries
 * lazily from packaged P7 local static assets on demand.
 *
 * This module preserves a clean pluggable hook (`RegisterNativeInteractiveRuntimeLoader`)
 * for test harnesses or pre-compiled native runtime extensions without pulling
 * `@babel/standalone` into the Hermes module graph.
 */

import type { ComponentSpec } from '@memberjunction/react-runtime';

/** Static type view of the react-runtime module (erased at runtime). */
type RuntimeModule = typeof import('@memberjunction/react-runtime');

/** The component manager instance produced by `createReactRuntime`. */
type ComponentManager = ReturnType<RuntimeModule['createReactRuntime']>['manager'];

/** The initialized runtime surface an optional native compiler provider exposes. */
export interface InteractiveRuntime {
    /** Compiles + registers component specs and returns executable components. */
    Manager: ComponentManager;
    /** Builds the standard `{ data, callbacks, utilities, styles, ... }` prop bag. */
    BuildComponentProps: RuntimeModule['buildComponentProps'];
    /** Wraps a compiled component in a React error boundary. */
    CreateErrorBoundary: RuntimeModule['createErrorBoundary'];
    /** Builds the `utilities` prop — `md`, `rv`, `rq`, `ai`, `geoDataEngine`, `ml`. */
    CreateRuntimeUtilities: RuntimeModule['createRuntimeUtilities'];
    /** Derives the registry version key for a spec that carries no explicit `version`. */
    GenerateComponentHierarchyHash: RuntimeModule['generateComponentHierarchyHash'];
    /** Loads libraries declared anywhere in a spec's hierarchy into the shared runtime context. */
    EnsureLibraries: (spec: ComponentSpec, extraLibraries?: NonNullable<ComponentSpec['libraries']>) => Promise<string[]>;
    /** The live libraries map handed to components as the `libraries` prop. */
    Libraries: Record<string, unknown>;
}

/** Optional custom loader function registered by tests or native compiler plugins. */
export type NativeInteractiveRuntimeLoader = () => Promise<InteractiveRuntime | null>;

let customLoader: NativeInteractiveRuntimeLoader | null = null;
let runtimePromise: Promise<InteractiveRuntime | null> | null = null;

/**
 * Registers (or clears when `null`) an optional native Hermes compiler loader.
 * By default none is registered so `@babel/standalone` stays completely out of the
 * Hermes `.hbc` bundle and interactive specs run in the sandboxed WebView host.
 */
export function RegisterNativeInteractiveRuntimeLoader(loader: NativeInteractiveRuntimeLoader | null): void {
    customLoader = loader;
    runtimePromise = null;
}

/**
 * Returns whether a native Hermes runtime compiler loader has been registered.
 */
export function HasNativeInteractiveRuntime(): boolean {
    return customLoader !== null;
}

/**
 * Gets the optional native interactive-component runtime, or `null` when running in
 * the default ADR-3 lean Hermes configuration (where interactive specs run inside
 * `DomComponentHost` WebView).
 */
export function GetInteractiveRuntime(): Promise<InteractiveRuntime | null> {
    if (!customLoader) {
        return Promise.resolve(null);
    }
    if (!runtimePromise) {
        runtimePromise = customLoader();
    }
    return runtimePromise;
}
