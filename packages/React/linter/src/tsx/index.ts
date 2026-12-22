export { GenerateComponentSpecDeclarations } from './declaration-generator';
export { EmitCatalogDeclarations, LoadCatalogDeclarationsSnapshot, type CatalogDeclarationsSnapshot } from './catalog-declarations';
export { TypeCheckTsxComponentSpec, ResolveTsxLanguageInfo } from './tsx-type-checker';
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
} from './types';
