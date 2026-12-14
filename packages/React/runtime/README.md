# @memberjunction/react-runtime

Platform-agnostic React component runtime for MemberJunction. Provides core compilation, registry, dynamic library management, and execution capabilities for React components in any JavaScript environment.

## Architecture

```mermaid
graph TD
    subgraph "@memberjunction/react-runtime"
        A[createReactRuntime] --> B[ComponentCompiler]
        A --> C[ComponentRegistry]
        A --> D[ComponentResolver]
        A --> E[ComponentManager]

        B --> F["Babel Standalone<br/>(JSX Compilation)"]

        C --> G[Component Store]
        C --> H[Namespace Support]

        D --> I[Component Resolution]
        D --> J[Dependency Resolution]

        E --> K[Load + Compile + Register]

        subgraph "Utilities"
            L[LibraryLoader]
            M[LibraryRegistry]
            N[CacheManager]
            O[ResourceManager]
            P[ErrorBoundary]
            Q[PropBuilder]
            R[ReactRootManager]
        end
    end

    subgraph "Runtime APIs"
        S[ComponentHierarchyRegistrar]
        T[StandardLibraries]
        U[ComponentErrorAnalyzer]
    end

    style A fill:#2d6a9f,stroke:#1a4971,color:#fff
    style B fill:#2d8659,stroke:#1a5c3a,color:#fff
    style C fill:#2d8659,stroke:#1a5c3a,color:#fff
    style D fill:#7c5295,stroke:#563a6b,color:#fff
    style E fill:#7c5295,stroke:#563a6b,color:#fff
    style L fill:#b8762f,stroke:#8a5722,color:#fff
    style N fill:#b8762f,stroke:#8a5722,color:#fff
    style P fill:#b8762f,stroke:#8a5722,color:#fff
```

## Overview

This package enables dynamic compilation and execution of React components at runtime. Components can be loaded from MemberJunction's database, compiled with Babel, registered into a component registry, and rendered with full dependency resolution.

**Key capabilities:**

- **Component & Utility Compilation**: Transpiles `jsx`, `tsx`, and pure TypeScript utility parts (`language: 'ts'`, `type: 'utility'`) via Babel standalone; utility modules return their CommonJS exports verbatim without wrapping in a React `<div>` container
- **Viewing Utilities (`utilities.views`)**: Exposes host-backed view inspection/execution (`GetView`, `ListViewsForEntity`, `ExecuteView`) alongside FLS-aware pure projections (`BuildFilterPills`, `RemoveFilterPill`, `GroupForKanban`, `AggregateForPivot`, `GenerateCardTemplate`, `FormatFieldValue`) backed by `@memberjunction/viewing-core`
- **Component Registry**: LRU-cached registry with namespace support for up to 1000 components
- **Component Resolution**: Resolves component specs against the registry with dependency tracking
- **Component Manager**: Unified API for loading, compiling, and registering components in one call
- **Library Management**: Dynamic library loading, registration, and dependency resolution
- **Error Boundaries**: Configurable error boundary creation with logging
- **Prop Building**: Type-safe prop construction with callback normalization and style processing
- **React Root Management**: Managed React root lifecycle for mounting/unmounting components
- **Caching**: LRU cache with configurable TTL for compiled components
- **UMD Build**: Ships both CommonJS and UMD bundles for browser environments

## Installation

```bash
npm install @memberjunction/react-runtime
```

## Usage

### Quick Start

```typescript
import { createReactRuntime } from '@memberjunction/react-runtime';
import * as Babel from '@babel/standalone';

const runtime = createReactRuntime(Babel, {
    compiler: { minify: false, sourceMaps: true, cache: true },
    registry: { maxComponents: 500 }
});

// Compile a component from source
const compiled = runtime.compiler.compile(`
    function MyComponent({ name }) {
        return <div>Hello, {name}!</div>;
    }
`);

// Register it
runtime.registry.register('MyComponent', compiled);

// Resolve for rendering
const resolved = runtime.resolver.resolve({ name: 'MyComponent' });
```

### Component Manager (Unified API)

```typescript
const result = await runtime.manager.load({
    componentSpec: { name: 'MyWidget', source: jsxSource },
    autoRegister: true,
    resolveLibraries: true
});

if (result.success) {
    // Component is compiled, registered, and ready to render
    const Component = result.component;
}
```

### TSX Compilation & JSX Parity (Gate G9)

Components with `codeLanguage: 'tsx'` are compiled with Babel's TypeScript preset (`{ isTSX: true, allExtensions: true }`) enabled before React JSX transformation, stripping TypeScript syntax cleanly while keeping `'jsx'` and omitted `codeLanguage` compilation bit-for-bit identical:

```typescript
import {
  ComponentCompiler,
  BuildStylesFromTheme,
  ResolveSpecCodeLanguage,
} from '@memberjunction/react-runtime';

const compiled = compiler.compileComponent({
  componentName: 'InvoiceCard',
  componentCode: tsxSource,
  codeLanguage: ResolveSpecCodeLanguage(spec),
});

const styles = BuildStylesFromTheme(themeSource);
```

### Library Management & Host Asset Resolution (P7 + Gate G10)

```typescript
import {
  GetCoreRuntimeLibrariesForHost,
  ResolveLibraryManifest,
  BuildLibraryAssetManifest,
  GetMultiAssetLibrarySpec,
  VerifyLibraryAssetIntegrity,
  LibraryRegistry,
  LibraryLoader
} from '@memberjunction/react-runtime';

// Resolve React 19 (default) against a host-controlled asset base with zero public CDN calls
const coreLibs = GetCoreRuntimeLibrariesForHost({
  reactVersion: '19',
  assetBaseUrl: 'app://mj-libs',
});

// Resolve multi-asset manifests (JS + paired CSS + workers + static assets) with Gate G10 SRI hashes
const mapboxSpec = GetMultiAssetLibrarySpec('mapbox-gl')!;
const manifest = BuildLibraryAssetManifest(mapboxSpec, {
  'mapbox-gl/3.0.1/dist/mapbox-gl.js': 'sha384-...',
  'mapbox-gl/3.0.1/dist/mapbox-gl.css': 'sha384-...',
  'mapbox-gl/3.0.1/dist/mapbox-gl-csp-worker.js': 'sha384-...',
});
const resolvedAssets = ResolveLibraryManifest(manifest, { assetBaseUrl: '/assets/mj-libs' });

// Verify downloaded asset payloads against SHA-384 SRI digests
const check = await VerifyLibraryAssetIntegrity(payloadBytes, resolvedAssets.scripts[0].integrity);
```

### Error Boundaries

```typescript
import { createErrorBoundary, withErrorBoundary } from '@memberjunction/react-runtime';

// Create an error boundary component
const ErrorBoundary = createErrorBoundary({
    fallback: (error) => <div>Something went wrong: {error.message}</div>,
    onError: (error) => logError(error)
});

// Or wrap an existing component
const SafeComponent = withErrorBoundary(MyComponent, { fallback: ErrorFallback });
```

### Prop Building

```typescript
import { buildComponentProps, normalizeCallbacks } from '@memberjunction/react-runtime';

const props = buildComponentProps(rawData, {
    normalizeStyles: true,
    normalizeCallbacks: true,
    validateProps: true
});
```

## Exported Modules

| Module | Key Exports |
|--------|-------------|
| **Compiler** | `ComponentCompiler`, `getBabelConfig`, `getJSXConfig` |
| **Registry** | `ComponentRegistry`, `ComponentResolver`, `ComponentRegistryService` |
| **Manager** | `ComponentManager`, `LoadOptions`, `LoadResult` |
| **Runtime** | `createErrorBoundary`, `buildComponentProps`, `ComponentHierarchyRegistrar`, `ReactRootManager` |
| **Utilities** | `LibraryLoader`, `LibraryRegistry`, `GetCoreRuntimeLibrariesForHost`, `ResolveLibraryManifest`, `VerifyLibraryAssetIntegrity`, `CacheManager`, `ResourceManager`, `StandardLibraries`, `CreateViewingUtilities`, `BuildPureViewingUtilities`, `CreateInRealmViewingTransport` |

## Configuration

```typescript
const DEFAULT_CONFIGS = {
    compiler: {
        babel: { presets: ['react'], plugins: [] },
        minify: false,
        sourceMaps: false,
        cache: true,
        maxCacheSize: 100
    },
    registry: {
        maxComponents: 1000,
        cleanupInterval: 60000,
        useLRU: true,
        enableNamespaces: true
    }
};
```

## Build Outputs

- **CommonJS**: `dist/index.js` -- for Node.js and bundler environments
- **UMD**: `dist/umd/` -- for direct browser usage via script tags

## Dependencies

| Package | Purpose |
|---------|---------|
| `@memberjunction/core` | Core MJ functionality |
| `@memberjunction/global` | MJGlobal utilities |
| `@memberjunction/interactive-component-types` | Component type definitions |
| `@memberjunction/viewing-core` | Pure view/filter/Kanban/pivot/card projections and view execution engine |
| `@memberjunction/core-entities` | Entity types |
| `@memberjunction/graphql-dataprovider` | GraphQL data access |
| `@babel/standalone` | Runtime JSX compilation |
| `rxjs` | Observable patterns |

## License

Business Source License 1.1 — see [LICENSE](../../../LICENSE) for details.
