/**
 * Step 9 v2: General Organizational Quotient-Graph Canon Compiler exports.
 */

export * from './types.js';
export {
    DEFAULT_PRIVACY_CONFIG,
    EmptyStateBundle,
    EpistemicSanitizer,
    FilterKAnonymousEnumValues,
    IsBlobOrBinaryType,
    IsSensitiveColumnName,
    ScrubPIIFromText,
} from './Sanitizer.js';
export {
    SlugifyId,
    UnpackInputUniverse,
    type UnpackedDocClaim,
    type UnpackedInputUniverse,
    type UnpackedTableProfile,
} from './Unpacker.js';
export {
    BuildQuotientGraph,
    BuildSanitizedTableCards,
    RefineQuotientGraphWithAI,
} from './QuotientGraphBuilder.js';
export {
    ApplyIncrementalDeltaToGraph,
    BUILTIN_PROCEDURAL_MOTIFS,
    RunRecursiveResolution,
    type ResolverContext,
} from './RecursiveResolver.js';
export {
    CanonCompilerV2,
    RenderCanonCompilerV2Report,
} from './CanonCompilerV2.js';
export {
    ProfileLiveSqlServerForCanonV2,
    type LiveSqlProfileOptions,
    type LiveSqlProfileOutput,
} from './LiveSqlServerProfiler.js';
export {
    SanitizeAggregateResultRows,
    SqlServerAggregateSandbox,
    ValidateReadOnlyAggregateSql,
    type StaticSqlValidationResult,
} from './SafeAggregateSqlSandbox.js';
export {
    CreateGeminiCanonInvestigator,
    type GeminiInvestigatorConfig,
} from './GeminiInvestigatorAdapter.js';
export {
    ApplyQuotientReshapeDelta,
    BuildInfoMapQuotientGraph,
    ComputeMapEquationBits,
    OptimizeMapEquationPartition,
    type EmpiricalKeyRescueEdge,
    type InfoMapBuilderOptions,
    type QuotientBridgeSummary,
    type QuotientGraphEdge,
    type QuotientGraphV2,
    type QuotientMacroPart,
    type QuotientReshapeDelta,
    type QuotientSubPart,
    type QuotientUnitInput,
    type QuotientUnitModality,
    type QuotientUnitNode,
} from './InfoMapQuotientBuilder.js';
export {
    AnalyzeContingencyInformation,
    ComputeUnivariateEntropyResidual,
    DetectOrderedTemporalKinks,
    IsExcludedFromCategoricalProfiling,
    SanitizeBucketLabel,
    type BucketCount,
    type ContingencyCell,
    type FunctionalBreakdownRow,
    type FunctionalInfoSignal,
    type FunctionalRegimeKind,
    type OrgInformationField,
    type PartInformationField,
    type TemporalKinkKind,
    type TemporalRegimeKink,
    type UnivariateAnomalyKind,
    type UnivariateEntropySignal,
    type VerifiedEdgeSurvival,
} from './ShannonInformationField.js';
export {
    DistillLosslessCanonBundle,
    GeneratorSetUnionRollup,
    MakeCanonicalGeneratorId,
    NormalizeAndSanitizeFindings,
    VerifyZeroPiiArtifact,
    type ConvergedCanonBundle,
    type EmergentCancellationRecord,
    type EnrichedProposedConcept,
    type InducedOrgInvariant,
    type PreShapedUnknownSocket,
    type Stage2CompilationResult,
    type Stage2CompiledEdge,
    type Stage2CompiledFinding,
    type Stage3LlmGroupingPayload,
    type SystemicErrorRollupRecord,
    type VerifiedConceptSubRule,
} from './GeneratorSetDistiller.js';
export {
    ConvergedCanonCompilerV2,
    ResolveInformationFieldForPart,
    type ConvergedCompileInput,
    type ConvergedCompileOutput,
    type ConvergedCompilerTransport,
    type PartInvestigationInput,
    type PartInvestigationOutput,
    type RootMendeleevInput,
    type RootMendeleevOutput,
} from './ConvergedCanonCompilerV2.js';
export {
    ProfileSqlServerInformationField,
    ShouldTestNumericKeyPair,
    type SqlServerInfoFieldOptions,
} from './SqlServerInformationFieldProfiler.js';
export {
    CreateGeminiConvergedTransport,
    FormatInformationFieldPacket,
    type GeminiConvergedTransportConfig,
    type GeminiTokenUsageEvent,
} from './GeminiConvergedTransport.js';
