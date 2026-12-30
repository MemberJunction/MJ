export {
  ComponentLinter,
  TSX_SKIPPED_TYPE_RULES,
  LEGACY_SKIPPED_RULES,
  LintResult,
  Violation,
  ViolationDetails,
  FieldAccessViolationDetails,
} from './component-linter';
export { BaseLintRule } from './lint-rule';
export {
  LibraryLintCache,
  CompiledLibraryRules,
  CompiledValidator,
} from './library-lint-cache';
export type { ComponentTarget, LinterOptions } from './linter-options';
export {
  SemanticValidator,
  SemanticValidatorRegistry,
  RequiredWhenValidator,
  SqlWhereClauseValidator,
  SubsetOfEntityFieldsValidator,
} from './schema-validation/semantic-validators';
export type {
  ValidationContext,
  EntityMetadata,
  EntityFieldInfo,
  QueryMetadata,
  QueryParameter,
} from './schema-validation/semantic-validators';
export type { DynamicValue, ExtractedValue } from './prop-value-extractor';
export {
  GenerateComponentSpecDeclarations,
  TypeCheckTsxComponentSpec,
  ResolveTsxLanguageInfo,
} from './tsx';
export type {
  EntityMetadataResolver,
  ComponentSpecResolver,
  DeclarationGeneratorOptions,
  GeneratedDeclarationsResult,
  TsxTypeCheckOptions,
  TsxDiagnosticSeverity,
  TsxDiagnosticCategory,
  TsxDiagnostic,
  TsxTypeCheckResult,
  TsxTypeCheckExtensions,
  TsxAmbientSource,
} from './tsx';
// Side-effect import — ensures all built-in @RegisterClass rules are registered
// when the package is imported. The barrel pulls in component-linter, which
// already has this side-effect import internally, so this line is defensive.
import './runtime-rules';
