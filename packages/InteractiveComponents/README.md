# @memberjunction/interactive-component-types

Type definitions and interfaces for MemberJunction's Interactive Components system, enabling dynamic, data-driven UI components with AI capabilities.

## Overview

The `@memberjunction/interactive-component-types` package provides the foundational types and interfaces for building interactive components in MemberJunction. These components are designed to be dynamically generated, data-aware, and AI-enhanced, allowing for rich user experiences with minimal configuration.

```mermaid
graph TD
    A["InteractiveComponentSpec<br/>(Component Definition)"] --> B["ComponentInitFunction"]
    B --> C["Props & Events"]
    B --> D["SimpleDataContext"]
    B --> E["SimpleMetadata"]
    B --> F["SimpleRunView / RunQuery"]
    B --> G["SimpleAITools"]

    G --> H["ExecutePrompt<br/>(LLM Calls)"]
    G --> I["EmbedText<br/>(Vector Embeddings)"]
    G --> J["VectorService<br/>(Similarity / KNN)"]

    A --> K["ComponentObject<br/>(Runtime Interface)"]
    K --> L["Standard Methods<br/>(print, refresh, isDirty)"]
    K --> M["Custom Methods<br/>(RegisterMethod)"]

    style A fill:#2d6a9f,stroke:#1a4971,color:#fff
    style B fill:#7c5295,stroke:#563a6b,color:#fff
    style G fill:#2d8659,stroke:#1a5c3a,color:#fff
    style K fill:#b8762f,stroke:#8a5722,color:#fff
    style H fill:#2d8659,stroke:#1a5c3a,color:#fff
    style I fill:#2d8659,stroke:#1a5c3a,color:#fff
    style J fill:#2d8659,stroke:#1a5c3a,color:#fff
```

## Key Features

- **Dynamic Component Generation** -- Type-safe specifications for runtime component creation
- **Data Context Management** -- Support for both static and dynamic data loading
- **AI Tool Integration** -- Built-in interfaces for AI operations within components
- **Framework Agnostic** -- Core types that work across React, Angular, and other frameworks
- **Vector Operations** -- Support for similarity calculations and vector-based data operations
- **Metadata Access** -- Direct access to MemberJunction's metadata system

## Installation

```bash
npm install @memberjunction/interactive-component-types
```

## Core Interfaces

### SimpleAITools

Provides AI capabilities to interactive components:

```typescript
interface SimpleAITools {
  // Execute LLM prompts for qualitative analysis
  ExecutePrompt: (params: SimpleExecutePromptParams) => Promise<SimpleExecutePromptResult>
  
  // Generate vector embeddings for similarity calculations
  EmbedText: (params: SimpleEmbedTextParams) => Promise<SimpleEmbedTextResult>
  
  // Answer typed questions (Likelihood / Choice / Score) with a fast decision model.
  // Optional: guard with utilities.ai?.Decide. Never throws; check Success.
  Decide?: (params: SimpleDecideParams) => Promise<SimpleDecideResult>
  
  // Vector operations service for KNN, similarity scoring, etc.
  VectorService: SimpleVectorService
}
```

### SimpleExecutePromptParams

Parameters for executing AI prompts within components:

```typescript
interface SimpleExecutePromptParams {
  // System prompt to set context
  systemPrompt: string;
  
  // Optional conversation history
  messages?: Array<{message: string, role: 'user' | 'assistant'}>;
  
  // Preferred models in order of preference
  preferredModels?: string[];
  
  // Model power selection: 'lowest' | 'medium' | 'highest'
  modelPower?: 'lowest' | 'medium' | 'highest';
  
  // Optional user context
  contextUser?: UserInfo;
}
```

### SimpleDecideParams

Parameters for answering typed questions with a decision model. The answers come back by question key
in `SimpleDecideResult.Answers` (`Probability` for a Likelihood; `Value`, `Probabilities` and
`Confidence` for a Choice or Score), along with `Success`, `ErrorMessage`, `ModelName` and `ResolvedModel`.

```typescript
interface SimpleDecideParams {
  // What the questions are about: text, or an object sent as JSON
  State: string | Record<string, unknown>;

  // The questions by key, all answered in one call:
  //   { Kind: 'Likelihood', Instructions }
  //   { Kind: 'Choice', Instructions, Options: [{ Value, Description }] }   // 2-255 options
  //   { Kind: 'Score', Instructions, Levels: string[] }                      // lowest level first
  Questions: Record<string, SimpleDecisionQuestion>;

  // The Decision prompt to run (default: 'Default Decision')
  PromptName?: string;

  // Server-side bound on the call, in milliseconds
  TimeoutMS?: number;
}
```

### SimpleEmbedTextParams

Parameters for generating text embeddings:

```typescript
interface SimpleEmbedTextParams {
  // Single string or array of strings to embed
  textToEmbed: string | string[];
  
  // Model size selection
  modelSize: 'small' | 'medium';
  
  // Optional user context
  contextUser?: UserInfo;
}
```

### SimpleMetadata

Access to MemberJunction's metadata system:

```typescript
interface SimpleMetadata {
  // Array of all entity metadata
  Entities: EntityInfo[];
  
  // Get entity object for CRUD operations
  GetEntityObject(entityName: string, contextUser?: UserInfo): Promise<BaseEntity>;
}
```

### SimpleRunView

Execute database views dynamically:

```typescript
interface SimpleRunView {
  // Run a single view
  RunView: (params: RunViewParams, contextUser?: UserInfo) => Promise<RunViewResult>
  
  // Run multiple views in parallel
  RunViews: (params: RunViewParams[], contextUser?: UserInfo) => Promise<RunViewResult[]>
}
```

### SimpleRunQuery

Execute predefined queries:

```typescript
interface SimpleRunQuery {
  // Run a predefined query with parameters
  RunQuery: (params: RunQueryParams, contextUser?: UserInfo) => Promise<RunQueryResult>
}
```

## Component Initialization

Interactive components receive initialization functions with access to all tools:

```typescript
type ComponentInitFunction = (
  props: ComponentInitProps,
  events: ComponentEvents,
  data: SimpleDataContext,
  metadata: SimpleMetadata,
  runView: SimpleRunView,
  runQuery: SimpleRunQuery,
  ai: SimpleAITools
) => Promise<void>;
```

## Usage Examples

### Using AI Tools in a Component

```typescript
// In your interactive component initialization
async function initComponent(props, events, data, metadata, runView, runQuery, ai) {
  // Execute a prompt for data analysis
  const analysisResult = await ai.ExecutePrompt({
    systemPrompt: 'You are a data analyst. Analyze the provided dataset.',
    messages: [
      { message: 'What are the key trends?', role: 'user' }
    ],
    modelPower: 'medium'
  });
  
  if (analysisResult.success) {
    console.log('Analysis:', analysisResult.result);
    
    // Parse JSON if available
    if (analysisResult.resultObject) {
      const insights = analysisResult.resultObject;
      // Use insights in your component
    }
  }
  
  // Generate embeddings for similarity matching
  const embedResult = await ai.EmbedText({
    textToEmbed: ['Product A description', 'Product B description'],
    modelSize: 'small'
  });
  
  // Use vector service for similarity calculations
  const similarity = ai.VectorService.cosineSimilarity(
    embedResult.result[0],
    embedResult.result[1]
  );
  
  console.log('Product similarity:', similarity);
}
```

### Accessing Metadata and Running Views

```typescript
async function loadComponentData(props, events, data, metadata, runView) {
  // Get entity metadata
  const userEntity = metadata.Entities.find(e => e.Name === 'Users');
  
  // Run a view to get data
  const viewResult = await runView.RunView({
    EntityName: 'Users',
    ExtraFilter: "Status = 'Active'",
    OrderBy: 'LastName, FirstName',
    MaxRows: 100
  });
  
  if (viewResult.Success) {
    const users = viewResult.Results;
    // Process users data
  }
  
  // Create/update an entity
  const newUser = await metadata.GetEntityObject('Users');
  newUser.NewRecord();
  newUser.Set('FirstName', 'John');
  newUser.Set('LastName', 'Doe');
  await newUser.Save();
}
```

### Running Multiple Operations in Parallel

```typescript
async function loadDashboardData(props, events, data, metadata, runView) {
  // Run multiple views in parallel for better performance
  const [salesData, customerData, productData] = await runView.RunViews([
    { EntityName: 'Sales', ExtraFilter: "Date >= '2024-01-01'" },
    { EntityName: 'Customers', ExtraFilter: "Active = 1" },
    { EntityName: 'Products', OrderBy: 'Name' }
  ]);
  
  // All data loaded in parallel
  console.log('Sales:', salesData.Results);
  console.log('Customers:', customerData.Results);
  console.log('Products:', productData.Results);
}
```

## Component Methods System

### ComponentObject Interface

The `ComponentObject` interface defines the structure returned by compiled components, providing both the React component and method accessors:

```typescript
interface ComponentObject {
  // The React component function
  component: Function;
  
  // Standard methods (all optional)
  print?: () => void;
  refresh?: () => void;
  getCurrentDataState?: () => any;
  getDataStateHistory?: () => Array<{ timestamp: Date; state: any }>;
  validate?: () => boolean | { valid: boolean; errors?: string[] };
  isDirty?: () => boolean;
  reset?: () => void;
  scrollTo?: (target: string | HTMLElement | { top?: number; left?: number }) => void;
  focus?: (target?: string | HTMLElement) => void;
  
  // Dynamic method access
  invokeMethod?: (methodName: string, ...args: any[]) => any;
  hasMethod?: (methodName: string) => boolean;
}
```

### ComponentCallbacks Interface

Components receive callbacks that enable interaction with their container:

```typescript
interface ComponentCallbacks {
  // Open an entity record in the container
  OpenEntityRecord: (entityName: string, key: CompositeKey) => void;
  
  // Register a method that can be called by the container
  RegisterMethod: (methodName: string, handler: Function) => void;
}
```

### How Method Registration Works

1. **Component registers methods** during initialization using the `RegisterMethod` callback
2. **Runtime stores methods** in an internal registry Map
3. **ComponentObject exposes methods** with type-safe accessors for standard methods
4. **Containers call methods** directly or via `invokeMethod()` for custom methods

### Example: Component Registering Methods

```typescript
function DataTableComponent({ callbacks, data, userState }) {
  const [tableData, setTableData] = React.useState(data);
  const [hasChanges, setHasChanges] = React.useState(false);
  const [selectedRows, setSelectedRows] = React.useState([]);
  
  React.useEffect(() => {
    if (callbacks?.RegisterMethod) {
      // Register standard methods
      callbacks.RegisterMethod('getCurrentDataState', () => ({
        data: tableData,
        selectedRows: selectedRows,
        totalCount: tableData.length
      }));
      
      callbacks.RegisterMethod('isDirty', () => hasChanges);
      
      callbacks.RegisterMethod('validate', () => {
        if (tableData.length === 0) {
          return { valid: false, errors: ['Table cannot be empty'] };
        }
        return true;
      });
      
      callbacks.RegisterMethod('reset', () => {
        setTableData(data);
        setSelectedRows([]);
        setHasChanges(false);
      });
      
      // Register custom business logic methods
      callbacks.RegisterMethod('exportSelectedRows', () => {
        return selectedRows.map(idx => tableData[idx]);
      });
      
      callbacks.RegisterMethod('deleteSelected', () => {
        const newData = tableData.filter((_, idx) => !selectedRows.includes(idx));
        setTableData(newData);
        setHasChanges(true);
        setSelectedRows([]);
      });
    }
  }, [callbacks, tableData, selectedRows, hasChanges]);
  
  return <div>{/* Table UI */}</div>;
}
```

### Example: Container Using Methods

```typescript
// After component compilation
const componentObject = compiledComponent as ComponentObject;

// Use standard methods with type safety
if (componentObject.isDirty && componentObject.isDirty()) {
  console.log('Component has unsaved changes');
  
  const validation = componentObject.validate?.();
  if (validation === true || validation?.valid) {
    // Safe to proceed
    const currentState = componentObject.getCurrentDataState?.();
    await saveData(currentState);
  } else {
    console.error('Validation failed:', validation?.errors);
  }
}

// Use custom methods via invokeMethod
if (componentObject.hasMethod?.('exportSelectedRows')) {
  const selectedData = componentObject.invokeMethod('exportSelectedRows');
  await exportToFile(selectedData);
}

// Reset the component
componentObject.reset?.();
```

### Method Declaration in ComponentSpec

Components can declare their supported methods in the spec for static discovery:

```typescript
interface ComponentSpec {
  name: string;
  code: string;
  
  // Optional method declarations for discovery/documentation
  methods?: Array<{
    name: string;
    category?: 'standard' | 'custom';
    description?: string;
    parameters?: Array<{
      name: string;
      type: string;  // Free-form type description
      required?: boolean;
      description?: string;
    }>;
    returnType?: string;  // Free-form type description
  }>;
}
```

Example declaration:

```typescript
const spec: ComponentSpec = {
  name: 'DataTable',
  code: '...',
  methods: [
    {
      name: 'getCurrentDataState',
      category: 'standard',
      description: 'Returns current table data and selection state',
      returnType: '{data: any[], selectedRows: number[], totalCount: number}'
    },
    {
      name: 'exportSelectedRows',
      category: 'custom',
      description: 'Exports currently selected rows',
      returnType: 'any[]'
    },
    {
      name: 'deleteSelected',
      category: 'custom',
      description: 'Deletes selected rows from the table'
    }
  ]
};
```

### Benefits of the Method System

1. **AI Agent Integration**: AI agents can introspect component state for analysis
2. **Validation & State Management**: Containers can check dirty state and validate before saving
3. **Custom Business Logic**: Components can expose domain-specific operations
4. **Framework Agnostic**: Works across Angular, React, and other frameworks
5. **Type Safety**: Standard methods have full TypeScript support
6. **Discoverability**: Method declarations enable static analysis without runtime

## Component Specifications

The package includes comprehensive types for component specifications:

- `InteractiveComponentSpec`: Full component specification including metadata, props, and initialization
- `ComponentDataRequirement`: Defines data loading requirements
- `ComponentOption`: Configuration options for components
- `ComponentLibraryDependency`: External library dependencies
- `ComponentSpecCategory`: Component categorization and metadata

## Vector Service Capabilities

The included `SimpleVectorService` provides:

- **Cosine Similarity**: Calculate similarity between vectors
- **Euclidean Distance**: Measure distance between points
- **K-Nearest Neighbors (KNN)**: Find similar items
- **Clustering**: Group similar items together
- **Dimensionality Reduction**: PCA and t-SNE support

## Best Practices

1. **Model Selection**: Use `modelPower` parameter wisely - 'lowest' for simple tasks, 'highest' for complex analysis
2. **Batch Operations**: Use `RunViews` for parallel data loading instead of sequential `RunView` calls
3. **Embedding Caching**: Cache embeddings when possible as they're deterministic for the same input
4. **Error Handling**: Always check `success` flags in AI operation results
5. **JSON Parsing**: Use `resultObject` when expecting structured data from AI prompts

## Type Safety

All interfaces are fully typed with TypeScript, providing:
- IntelliSense support in IDEs
- Compile-time type checking
- Better code documentation
- Reduced runtime errors

## Forms subpath (`@memberjunction/interactive-component-types/forms`)

The `/forms` subpath provides the **form-role contract** for components that
declare `componentRole: 'form'` — the substrate that lets MJ render
runtime-author forms inside Explorer with the same toolbar / save / delete
behavior as a CodeGen-generated Angular form.

| Export | Purpose |
|---|---|
| `FormHostProps` | What the host wrapper passes a form-role React component (entity name, primary key, record snapshot, mode, permissions). |
| `FormEventNames` / `FormBeforeSaveArgs` / etc. | Standard event names + payload types the component emits via `callbacks.NotifyEvent`. |
| `FormMethodNames` | Standard methods the component registers (`RequestSave`, `RequestCancel`) so the host toolbar can drive its save flow. |
| `isFormRole(spec)` | Type-guard: does this `ComponentSpec` declare `componentRole: 'form'`? |
| `CuratedFormSchema`, `buildCuratedFormSchema(entityName, provider)` | Curated, LLM-friendly view of an entity's schema for form authoring — FK references resolved to `{entity, displayField}`, value lists annotated with `allowedValues`, audit/virtual/computed fields stripped. |
| `buildDefaultFormScaffold(entityName, provider)` | Produces a working form-role `ComponentSpec` that mirrors the CodeGen Angular default layout. Used as the baseline by the Form Builder agent and the dashboard's "New form" flow. |
| `buildFixtureFormHostProps(schema, mode?)` | Synthesizes type-appropriate fixture values for live-preview rendering when no real `BaseEntity` is available (used by Component Studio preview + the chat artifact viewer's fallback mode). |
| `getDeclaredFormEntityName(spec)` | Resolves the entity a form binds to from `spec.entityName` or `spec.dataRequirements.entities[0].name`. Pure helper shared by every form-role consumer. |

See [/plans/interactive-forms/phase-2-runtime-loop.md](../../plans/interactive-forms/phase-2-runtime-loop.md) for the full architecture, lifecycle, and security model (Create / Modify / Activate / Revert + ownership checks).

## Wave S0 Contracts (Widgets, TSX Language, Remote Ops Allowlist & Unified Updates)

Wave S0 extends `@memberjunction/interactive-component-types` with four framework-free host and spec contracts, backed by strict recursive JSON types (`JsonPrimitive`, `JsonObject`, `JsonArray`, `JsonValue`) and `RuntimeValue` validator inputs with zero `any` or lazy `unknown` payloads.

### 1. Widget Host Contract (`P8` — `widget-host.ts`)

Components declaring `componentRole: 'widget'` target `WidgetHostProps<TSettings extends JsonObject = JsonObject>` across `'home' | 'dashboard' | 'tray' | 'desktop-widget' | 'companion'` surfaces:

- **Placement & Layout**: `surface` (`WidgetSurface`), `placementId`, open-extensible `sizeClass` (`'sm' | 'md' | 'lg' | 'wide' | 'tall' | (string & Record<never, never>)`), and strongly typed `hostContext` (`WidgetHostContext`).
- **Settings & Persistence**: `userSettings` (hydrated by the host via `UserInfoEngine` / `MJ: User Settings`, never browser `localStorage`), optional JSON Schema `settingsSchema` (`WidgetSettingsSchema`), and `onSaveUserSettings(settings)`. Host implementations should debounce writes (`DEFAULT_WIDGET_SETTINGS_SAVE_DEBOUNCE_MS = 300`) and enforce payload ceilings (`MAX_WIDGET_SETTINGS_PAYLOAD_BYTES = 65536`).
- **Upward Intents (Callbacks & Events)**: `onOpenRecord` / `WidgetEventNames.RecordOpenRequested`, `onInvokeAction` / `WidgetEventNames.ActionRequested`, `onNotify` / `WidgetEventNames.NotificationRequested`, and `onSaveUserSettings` / `WidgetEventNames.UserSettingsSaveRequested`.
- **Runtime Validators**: `IsWidgetRole`, `IsWidgetSurface`, `IsWidgetSizeClass`, `IsWidgetHostContext`, `IsWidgetSettingsSchema`, `IsWidgetHostProps`, `ValidateWidgetHostProps`, `ValidateWidgetSettingsAgainstSchema`.

### 2. TSX Language & `erasableSyntaxOnly` Metadata (`P6` — `component-language.ts`, `component-spec.ts`)

`ComponentSpec` supports optional `language?: 'jsx' | 'tsx'`, `erasableSyntaxOnly?: boolean`, and `tsxMetadata?: ComponentTsxMetadata`:

- **G9 Backward Compatibility**: Omitting `language` resolves to `'jsx'` via `ResolveComponentLanguage(spec)` so all legacy JSX `ComponentSpec` records remain valid without edits.
- **TSX Defaults**: Declaring `language: 'tsx'` defaults `erasableSyntaxOnly` to `true` via `ResolveErasableSyntaxOnly(spec)` and `ResolveComponentLanguageInfo(spec)`, disallowing runtime-emitting TypeScript constructs (`enum`, value `namespace`, parameter properties, decorators) so lightweight type-stripping runtimes can compile TSX safely.
- **Validation**: `IsComponentLanguage`, `IsComponentTsxMetadata`, and `ValidateComponentLanguageSpec` reject unsupported language strings and conflicting flags.

### 3. Remote Operations Allowlist (`P11` — `data-requirements.ts`)

`ComponentDataRequirements` supports an optional `operations?: ComponentOperationDataRequirement[]` allowlist specifying which `BaseRemotableOperation` keys (`utilities.ops`) a sandboxed component may invoke:

- **Default-Deny Security**: Omitting `operations` resolves via `ResolveAllowedOperations(requirements)` strictly to `[]` (zero permitted operations).
- **Exact Keys Only**: `IsValidOperationKey` and `ValidateOperationAllowlist` reject empty keys, whitespace, duplicates, and wildcard patterns (`*`, `?`). Use `IsOperationAllowed(requirements, operationKey)` at the sandbox bridge boundary.

### 4. Unified Update Host Adapter (`P18` — `update-host-adapter.ts`)

Provides one framework-free contract for Web (`SwUpdate`), Mobile (`expo-updates` / App Store / Play Store), and Desktop (`electron-updater`) shells:

- **State Machine**: `UpdateStatus` (`'idle' | 'checking' | 'downloading' | 'ready-to-apply' | 'store-upgrade-required'`), `UpdateStateSnapshot` (`currentVersion`, `targetVersion`, `minSupportedClientVersion`, `releaseNotesUrl`, `downloadProgress`, optional `platform`, `lastCheckedAt`, and structured `error?: UpdateErrorDescriptor`), `UpdateUnsubscribe`, and `UpdateHostAdapter` (`checkForUpdates()`, `applyUpdate()`, `subscribe()`).
- **Transition Validation**: `UPDATE_STATE_TRANSITIONS`, `IsValidUpdateTransition`, and `ValidateUpdateTransition` enforce monotonic `downloadProgress` (`0..100`), require `100%` on `'ready-to-apply'`, forbid OTA transitions out of `'store-upgrade-required'`, and revert transient check/download/signature failures cleanly to `'idle'` with `snapshot.error`.

### Migration Guidance

- **Legacy JSX ComponentSpecs**: No changes required. Keep omitting `language`, `erasableSyntaxOnly`, and `operations`; hosts resolve `language` to `'jsx'` and `operations` to `[]` automatically.
- **New TSX Widgets & Pure-TS Utilities**: Set `language: 'tsx'` (or `language: 'ts'` and `type: 'utility'` for non-UI shared helper modules) with `erasableSyntaxOnly: true`, declare permitted operations under `dataRequirements.operations` and permitted views/entities under `dataRequirements.views` (`ComponentViewDataRequirement`, default-deny), use `utilities.views` (`SimpleViewingUtilities`) and `callbacks.OpenUserView` (`OpenUserViewOptions`) for saved-view execution and navigation, and persist settings exclusively through `onSaveUserSettings` (`UserInfoEngine`).
- **Platform Update Shells**: Implement `UpdateHostAdapter` with singleflight `checkForUpdates()` coalescing and throttled `downloadProgress` subscriber notifications (`DEFAULT_PROGRESS_EMIT_THROTTLE_MS = 250`).

For the full Wave S0 specification, see [.mj/specs/one-contract-s0-types/README.md](../../.mj/specs/one-contract-s0-types/README.md).

## Dependencies

- `@memberjunction/core`: Core MemberJunction types and interfaces
- `@memberjunction/ai-vectors-memory`: Vector operations and similarity calculations

## License

Business Source License 1.1 — see [LICENSE](../../LICENSE) for details.