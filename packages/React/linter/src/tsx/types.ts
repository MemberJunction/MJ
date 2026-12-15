import type {
  ComponentJsxTransform,
  ComponentSpec,
  ComponentTsxDisallowedSyntax,
  SimpleEntityFieldInfo,
  SimpleEntityInfo,
} from '@memberjunction/interactive-component-types';
import type { Violation } from '../component-linter';

/**
 * Optional callback used by {@link GenerateComponentSpecDeclarations} when
 * `ComponentEntityDataRequirement.fieldMetadata` is missing or incomplete.
 */
export type EntityMetadataResolver = (
  entityName: string,
) => SimpleEntityInfo | readonly SimpleEntityFieldInfo[] | undefined;

/**
 * Optional callback used to resolve external/registry child component specs
 * when inline `dependencies[].properties` or `events` are absent.
 */
export type ComponentSpecResolver = (
  name: string,
  namespace?: string,
  registry?: string,
) => ComponentSpec | undefined;

/**
 * Options controlling `.d.ts` contract generation for a TSX {@link ComponentSpec}.
 */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface DeclarationGeneratorOptions {
  /** Preloaded entity metadata list used as fallback when `fieldMetadata` is missing. */
  entityMetadata?: readonly SimpleEntityInfo[];
  /** Callback resolver invoked when an entity's metadata is missing from spec and `entityMetadata`. */
  entityMetadataResolver?: EntityMetadataResolver;
  /** Resolver for registry child components missing inline `properties`/`events`. */
  componentResolver?: ComponentSpecResolver;
  /**
   * Real ambient typings for third-party libraries the spec loads through `spec.libraries`,
   * keyed by library `name` or `globalVariable`. Each value is ambient (script) declaration
   * text that declares the library's global, e.g. `declare const dayjs: (date?: string) => DayjsLike;`.
   * A library without an entry here is declared with a deliberately loose type, so checking
   * stops at that library's boundary (the generator reports a warning for it).
   */
  libraryDeclarations?: Readonly<Record<string, string>>;
}

/**
 * Output of {@link GenerateComponentSpecDeclarations}.
 */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface GeneratedDeclarationsResult {
  /** Complete self-contained ambient `.d.ts` declaration source for the component spec. */
  declarations: string;
  /** Deterministic SHA-256 hash of the normalized spec contract and generated declarations. */
  contractHash: string;
  /** Exported/ambient interface name for the root component's props (`<ComponentName>Props`). */
  componentInterfaceName: string;
  /** Entity row interface names generated from `dataRequirements.entities`. */
  entityInterfaces: string[];
  /** Query row interface names generated from `dataRequirements.queries`. */
  queryInterfaces: string[];
  /** Dependency child component prop interface names generated from `dependencies`. */
  dependencyInterfaces: string[];
  /** Exact allowlisted `utilities.ops` operation keys declared on the spec. */
  operationKeys: string[];
  /** Non-fatal normalization warnings (e.g., missing field metadata, property/event collisions). */
  warnings: string[];
  /**
   * Per entity row interface, the fields entity metadata knows about but the spec does not declare
   * in `displayFields`/`filterFields`/`sortFields`. Accessing one is reported as `medium`, not
   * `critical`: the field is real, the spec is just incomplete.
   */
  undeclaredEntityFields: Readonly<Record<string, readonly string[]>>;
  /** Global variable names declared for `spec.libraries` entries. */
  libraryGlobals: string[];
}

/**
 * Extra ambient source the caller adds to the type-check program, for code the component never
 * sees but runs alongside (shared helpers, a host-supplied brand block, extra globals).
 * Diagnostics located inside it are reported as `contract` defects, never as component errors.
 */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface TsxAmbientSource {
  /** Short identifier used to name the virtual file (and to label diagnostics). */
  name: string;
  /** TypeScript source text. */
  content: string;
  /**
   * True (default) for ambient `.d.ts` text, false for `.ts` code. A `.d.ts` source is not itself
   * type-checked (`skipLibCheck`); a `.ts` source is, and its errors surface as `contract` defects.
   */
  isDeclarationFile?: boolean;
}

/**
 * Caller extension points for {@link TypeCheckTsxComponentSpec}, also forwarded from
 * `LinterOptions.tsxTypeCheck` by `ComponentLinter.LintComponent`.
 */
export interface TsxTypeCheckExtensions extends Pick<DeclarationGeneratorOptions, 'libraryDeclarations'> {
  /** Extra ambient or checked sources added to the program. */
  ambientSources?: readonly TsxAmbientSource[];
  /** Return false to drop a diagnostic. Runs after severity is assigned. */
  diagnosticFilter?: (diagnostic: TsxDiagnostic) => boolean;
  /** Return a severity to replace the default one, or undefined to keep it. */
  severityOverride?: (diagnostic: TsxDiagnostic) => TsxDiagnosticSeverity | undefined;
}

/**
 * Options for {@link TypeCheckTsxComponentSpec} (Gate G8).
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface TsxTypeCheckOptions extends DeclarationGeneratorOptions, TsxTypeCheckExtensions {
  /** Override `erasableSyntaxOnly` enforcement (defaults to `ResolveErasableSyntaxOnly(spec)`). */
  erasableSyntaxOnly?: boolean;
  /** Override JSX emit transform (`'react'` or `'react-jsx'`). */
  jsxTransform?: ComponentJsxTransform;
  /** Override disallowed syntax kinds when `erasableSyntaxOnly` is active. */
  disallowedSyntax?: readonly ComponentTsxDisallowedSyntax[];
}

/**
 * Severity levels emitted by {@link TypeCheckTsxComponentSpec}.
 */
export type TsxDiagnosticSeverity = 'critical' | 'high' | 'medium' | 'low';

/**
 * Category of a TypeScript / contract diagnostic.
 */
export type TsxDiagnosticCategory = 'type' | 'syntax' | 'erasable-syntax' | 'contract';

/**
 * Strongly-typed diagnostic emitted by {@link TypeCheckTsxComponentSpec}.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface TsxDiagnostic {
  code: number;
  message: string;
  line: number;
  column: number;
  severity: TsxDiagnosticSeverity;
  category: TsxDiagnosticCategory;
  sourceText?: string;
}

/**
 * Result of Gate G8 server-side TypeScript verification via {@link TypeCheckTsxComponentSpec}.
 */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface TsxTypeCheckResult {
  /** True when zero critical/high diagnostics occurred. */
  valid: boolean;
  /** Alias of {@link valid} for Gate G8 contract callers. */
  passed: boolean;
  /** Structured TypeScript compiler and erasable-syntax diagnostics. */
  diagnostics: TsxDiagnostic[];
  /** Diagnostics mapped to {@link Violation} format for {@link ComponentLinter} integration. */
  violations: Violation[];
  /** Generated ambient `.d.ts` contract used during verification. */
  declarations: string;
  /** Deterministic SHA-256 stamp over the contract + declarations + source code (Gate G8). */
  contractHash: string;
  /** Whether `erasableSyntaxOnly` enforcement was active during this check. */
  erasableSyntaxOnly: boolean;
  /** Wall-clock verification duration in milliseconds. */
  durationMs: number;
  /** Non-fatal declaration-generator warnings (missing metadata, untyped libraries, collisions). */
  warnings: string[];
}
