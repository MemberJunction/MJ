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
export interface DeclarationGeneratorOptions {
  /** Preloaded entity metadata list used as fallback when `fieldMetadata` is missing. */
  entityMetadata?: readonly SimpleEntityInfo[];
  /** Callback resolver invoked when an entity's metadata is missing from spec and `entityMetadata`. */
  entityMetadataResolver?: EntityMetadataResolver;
  /** Resolver for registry child components missing inline `properties`/`events`. */
  componentResolver?: ComponentSpecResolver;
}

/**
 * Output of {@link GenerateComponentSpecDeclarations}.
 */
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
}

/**
 * Options for {@link TypeCheckTsxComponentSpec} (Gate G8).
 */
export interface TsxTypeCheckOptions extends DeclarationGeneratorOptions {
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
}
