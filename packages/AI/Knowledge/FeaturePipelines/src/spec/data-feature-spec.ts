/**
 * @fileoverview DataFeatureSpec artifact definition and pure validation/rendering functions.
 * Pure types + pure validators — zero imports from @memberjunction/core or database providers.
 * @module @memberjunction/feature-pipelines
 */

import type { MJFeaturePipelineVersionEntity } from '@memberjunction/core-entities';
import type { PIIEntityType, PIIPolicyProfile } from '@memberjunction/pii-protection';
import type { ValueConstraint, ResolvedConstraint } from './value-constraint.js';
import { OutputTargets, type OutputTarget } from './output-target.js';
import { ConfidenceFloor, type LowConfidencePolicy } from './confidence-floor.js';

/** Full specification for a Feature Pipeline, defining context, prompt, outputs, caching, and governance. */
export interface DataFeatureSpec {
  Name: string;
  Description: string;

  /** How prompt context is built for each row. Exactly one Source is required. */
  Context: {
    /** Render an Entity Document (supports ${Relationship(...)} and __Parent chaining). */
    EntityDocumentID?: string;
    /** Run an APPROVED MJ: Query, parameterized from the row. The reach a relationship walk cannot give. */
    QueryID?: string;
    /** Parameter name -> row-field ref, for QueryID. */
    QueryParams?: Record<string, string>;
    /** Simplest form: project these fields. Default when nothing else is set. */
    Fields?: string[];
    /** Optional value remap layered on whatever the above produced. */
    InputMapping?: Record<string, string>;
    /**
     * Opt-in, LLM pipelines with `Fields` only: send the `Fields` values as one JSON user message, the template as the
     * system message, so a value holding an instruction stays data.
     */
    RecordAsUserMessage?: boolean;
  };

  /** The prompt. User-visible and user-editable (D11). */
  PromptID: string;

  /** One or more outputs produced per row. */
  Outputs: DataFeatureOutput[];

  /**
   * Reuse policy (D7). KeyFields name the row fields whose values form the dedup
   * key; omit for whole-rendered-context keying. Scope defaults to this pipeline
   * so a shared dictionary is opt-in and readable.
   */
  Caching: {
    Cacheable: boolean;
    KeyFields?: string[];
    TTLSeconds?: number;
    Scope?: 'pipeline' | 'prompt';
  };

  /** Skip rows whose watermark says nothing they depend on has changed (P1-7). */
  Watermark?: {
    Enabled: boolean;
    Strategy: 'Checksum' | 'UpdatedAt' | 'None';
  };

  /** Capture the model's rationale into the history row's Reasoning column (D20). */
  CaptureReasoning?: boolean;

  /** Optional subclass hook registration (P1-6). */
  ProcessorExtensionKey?: string;

  /** The name of an `MJ: Feature Pipeline Types` row. Absent means `LLM`. */
  PipelineType?: string;

  /** Decision pipelines only: re-run records the decision model is unsure of through an LLM pipeline. */
  Escalation?: {
    /** The `MJ: Record Processes` ID of the LLM Feature Pipeline to escalate to. */
    PipelineID: string;
    /** A record escalates when ANY of its outputs' confidence is below this (0 < floor < 1). */
    BelowConfidence: number;
  };

  /** When set, the pipeline is gated on a stored golden-set result. */
  Activation?: DataFeatureActivation;

  /** Unattended version-change handling (default: both on). */
  Unattended?: DataFeatureUnattended;

  /**
   * Optional PII cleansing overrides paired with `MJ: Record Processes.RedactionModeID`.
   * Scrubs record context before FeatureValueCache keys and LLM/Decision drivers receive inputs.
   */
  PIIProtection?: DataFeaturePIIProtection;
}

/** Optional per-pipeline PII protection settings complementing `MJ: Record Processes.RedactionModeID`. */
export interface DataFeaturePIIProtection {
  Profile?: PIIPolicyProfile;
  EntityTypes?: PIIEntityType[];
  ScoreThreshold?: number;
  EnableStage2?: boolean;
  AllowList?: string[];
  /** When true AND the selected `MJ: Redaction Modes` row is reversible, rehydrates string output values before materialization. */
  RehydrateOutputs?: boolean;
}

/** How version changes complete without a person. Outside the spec hash: changing it is not a new version. */
export interface DataFeatureUnattended {
  /** The steward runs the golden-set test of a gated pipeline's unevaluated version (default true). */
  AutoEvaluate?: boolean;
  /** The steward runs the one backfill of a changed version (default true). */
  AutoBackfill?: boolean;
}

/** A pipeline's activation gate: a version runs only after its golden-set result meets the threshold. */
export interface DataFeatureActivation {
  /** The MJ: Tests row (type "Feature Pipeline Golden Set") that evaluates this pipeline. */
  GoldenSetTestID: string;
  /** The golden-set metric; the version row's CHECK-constrained `Metric` values. */
  Metric: NonNullable<MJFeaturePipelineVersionEntity['Metric']>;
  /** 0 < Threshold <= 1. */
  Threshold: number;
}

/** Every Activation.Metric value; typed by the entity union, so a CHECK change that drops one is a compile error. */
const ACTIVATION_METRICS: ReadonlyArray<DataFeatureActivation['Metric']> = ['accuracy'];
const VALID_PII_PROFILES: ReadonlyArray<PIIPolicyProfile> = [
  'StructuredPII',
  'CredentialsOnly',
  'EnterpriseNER',
  'HIPAA_SafeHarbor',
  'PCIDSS',
];
const STAGE2_REQUIRED_PII_PROFILES: ReadonlySet<PIIPolicyProfile> = new Set([
  'HIPAA_SafeHarbor',
  'EnterpriseNER',
  'PCIDSS',
]);
const STAGE1_PII_ENTITY_TYPES: ReadonlySet<string> = new Set([
  'US_SSN', 'US_ITIN', 'US_EIN', 'CREDIT_CARD', 'IBAN_CODE', 'US_NPI', 'US_ABA_ROUTING',
  'EMAIL_ADDRESS', 'PHONE_NUMBER', 'IP_ADDRESS', 'US_PASSPORT', 'US_DRIVER_LICENSE',
  'API_KEY', 'JWT', 'BEARER_TOKEN', 'PEM_PRIVATE_KEY',
]);
const STAGE2_SEMANTIC_PII_ENTITY_TYPES: ReadonlySet<string> = new Set([
  'PERSON', 'LOCATION', 'ORGANIZATION', 'DATE_TIME', 'FINANCIAL_ACCOUNT',
  'MEDICAL_CONDITION', 'MEDICAL_MEDICATION', 'US_MBI', 'HEALTH_PLAN_ID', 'MRN',
]);
const VALID_BUILT_IN_PII_ENTITY_TYPES: ReadonlyArray<string> = [
  ...STAGE1_PII_ENTITY_TYPES,
  ...STAGE2_SEMANTIC_PII_ENTITY_TYPES,
];

function isValidPIIEntityTypeSpecValue(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const upper = value.trim().toUpperCase();
  if (upper.length === 0) return false;
  if (STAGE1_PII_ENTITY_TYPES.has(upper) || STAGE2_SEMANTIC_PII_ENTITY_TYPES.has(upper)) return true;
  return upper.startsWith('CUSTOM:') && upper.slice('CUSTOM:'.length).trim().length > 0;
}
const VALID_TARGET_MODES: ReadonlyArray<string> = ['field', 'child', 'tags'];
const VALID_FEATURE_KINDS: ReadonlyArray<string> = ['numeric', 'categorical', 'embedding', 'llm-derived', 'decision-derived'];
const FORBIDDEN_REF_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);

/** The pipeline type a spec without `PipelineType` runs as. */
export const LLM_PIPELINE_TYPE = 'LLM';

/** The pipeline type that answers typed questions on a decision model, and the only one that may escalate. */
export const DECISION_PIPELINE_TYPE = 'Decision';

/** Whether a spec's `PipelineType` means `LLM`: absent (or a JSON `null`) does; a name is matched case-insensitively, trimmed. */
export function IsLLMPipelineType(pipelineType: string | null | undefined): boolean {
  return pipelineType == null || pipelineType.trim().toLowerCase() === LLM_PIPELINE_TYPE.toLowerCase();
}

/** Whether a spec's `PipelineType` names the `Decision` type (case-insensitive, trimmed). */
export function IsDecisionPipelineType(pipelineType: string | null | undefined): boolean {
  return typeof pipelineType === 'string' && pipelineType.trim().toLowerCase() === DECISION_PIPELINE_TYPE.toLowerCase();
}

/** Predictive Studio semantic classification for a derived feature output. */
export type FeatureKind = 'numeric' | 'categorical' | 'embedding' | 'llm-derived' | 'decision-derived';

/** Specification for a single output produced per record by a Feature Pipeline. */
export interface DataFeatureOutput {
  /** Result path, e.g. "$.seniority". */
  Ref: string;
  /** Stable name — the history row's FeatureName and the model-feature column name. */
  Name: string;
  /** Narrowing/policy ON TOP of what field metadata already implies (D23). */
  Constraint?: ValueConstraint;
  /** Where the value is written. Absent = feature value only: the value lives only in MJ: Feature Values. */
  Target?: OutputTarget;
  /** How Predictive Studio should treat it when consumed as a model feature. */
  FeatureKind?: FeatureKind;
  /** Optional human-readable description / instructions for this output. */
  Description?: string;
  /** Result path of this output's confidence (0..1), e.g. "$.SeniorityConfidence"; for drivers that return none. */
  ConfidenceRef?: string;
  /** The confidence floor (0 < floor <= 1), set with {@link OnLowConfidence}; an LLM pipeline also needs ConfidenceRef. */
  MinConfidence?: number;
  /** What a below-floor answer does: `null` leaves this output unwritten ({@link LowConfidencePolicy}). */
  OnLowConfidence?: LowConfidencePolicy;
}

/** Structured validation issue surfaced by {@link ValidateSpec}. */
export interface SpecValidationIssue {
  Field?: string;
  Path: string;
  Message: string;
  FixRecommendation: string;
  Severity: 'error' | 'warning';
}

/** Minimal field metadata stub decoupled from @memberjunction/core. */
export interface FieldMetadataStub {
  Name: string;
  TSType?: 'string' | 'number' | 'boolean' | 'Date' | string;
  IsVirtual?: boolean;
  AllowsNull?: boolean;
  RelatedEntity?: string;
  RelatedEntityID?: string;
  EntityFieldValues?: Array<{ Value: string; Code?: string; Description?: string }>;
}

/** Minimal entity metadata stub decoupled from @memberjunction/core. */
export interface EntityMetadataStub {
  Name: string;
  Fields: FieldMetadataStub[];
}

/** Lookup callback resolving a field name to its metadata stub. */
export type FieldResolver = (fieldName: string) => FieldMetadataStub | undefined;

interface SpecValidationContext {
  entityName: string;
  hasFieldMetadata: boolean;
  resolveField: FieldResolver;
  isLLMPipeline: boolean;
  outputCount: number;
  seenNames: Set<string>;
  issues: SpecValidationIssue[];
}

function specErr(Path: string, Message: string, FixRecommendation: string, Field?: string): SpecValidationIssue {
  return Field !== undefined
    ? { Field, Path, Message, FixRecommendation, Severity: 'error' }
    : { Path, Message, FixRecommendation, Severity: 'error' };
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isLLMSpec(spec: DataFeatureSpec): boolean {
  // A PipelineType that is not a string is reported by validatePipelineType; here it is simply not the LLM type
  const pipelineType: unknown = spec.PipelineType;
  return (pipelineType === undefined || pipelineType === null || typeof pipelineType === 'string') && IsLLMPipelineType(spec.PipelineType);
}

function createFieldResolver(entityInfo?: EntityMetadataStub, fieldResolver?: FieldResolver): FieldResolver {
  if (fieldResolver) return fieldResolver;
  if (!entityInfo) return () => undefined;
  return (fieldName: string) => {
    const lower = fieldName.toLowerCase();
    return entityInfo.Fields.find(f => f.Name.toLowerCase() === lower);
  };
}

/**
 * Pure validator for a DataFeatureSpec against optional entity metadata.
 * Returns structured problems naming the field and the fix recommendation.
 */
export function ValidateSpec(
  spec: DataFeatureSpec,
  entityInfo?: EntityMetadataStub,
  fieldResolver?: FieldResolver
): SpecValidationIssue[] {
  const ctx: SpecValidationContext = {
    entityName: entityInfo?.Name ?? 'unknown',
    hasFieldMetadata: Boolean(entityInfo || fieldResolver),
    resolveField: createFieldResolver(entityInfo, fieldResolver),
    isLLMPipeline: isLLMSpec(spec),
    outputCount: spec.Outputs?.length ?? 0,
    seenNames: new Set<string>(),
    issues: [],
  };

  validateTopLevelSpec(spec, ctx.issues);
  validateCachingKeyFields(spec.Caching?.KeyFields, ctx);

  if (spec.Outputs && spec.Outputs.length > 0) {
    for (let i = 0; i < spec.Outputs.length; i++) {
      validateSingleOutput(spec.Outputs[i], i, ctx);
    }
  }

  return ctx.issues;
}

function validateTopLevelSpec(spec: DataFeatureSpec, issues: SpecValidationIssue[]): void {
  if (!spec.Name || spec.Name.trim().length === 0) {
    issues.push(specErr('Name', 'DataFeatureSpec Name is required.', 'Provide a descriptive name for the feature pipeline.'));
  }
  if (!spec.PromptID || spec.PromptID.trim().length === 0) {
    issues.push(specErr('PromptID', 'DataFeatureSpec PromptID is required.', 'Select or configure an AI Prompt to execute for this pipeline.'));
  }
  validatePipelineType(spec, issues);
  validateRecordAsUserMessage(spec, issues);
  validateEscalation(spec, issues);
  validateActivation(spec, issues);
  validateUnattended(spec, issues);
  validatePIIProtection(spec, issues);

  if (!spec.Outputs || spec.Outputs.length === 0) {
    issues.push(specErr('Outputs', 'DataFeatureSpec Outputs must contain at least one output definition.', 'Add at least one output target to specify where computed values land.'));
  }
}

function validateCachingKeyFields(keyFields: string[] | undefined, ctx: SpecValidationContext): void {
  if (!ctx.hasFieldMetadata || !keyFields || keyFields.length === 0) return;
  for (const keyField of keyFields) {
    if (!ctx.resolveField(keyField)) {
      ctx.issues.push(specErr(
        `Caching.KeyFields[${keyField}]`,
        `Caching KeyField '${keyField}' does not exist on entity '${ctx.entityName}'.`,
        'Ensure KeyFields only names existing columns on the entity.',
        keyField
      ));
    }
  }
}

function validateSingleOutput(out: DataFeatureOutput, index: number, ctx: SpecValidationContext): void {
  const basePath = `Outputs[${index}]`;
  validateOutputName(out, index, basePath, ctx);
  validateOutputRef(out, index, basePath, ctx.issues);
  validateOutputTarget(out, index, basePath, ctx);
  validateOutputDetails(out, basePath, ctx);
  validateOutputConstraint(out, basePath, ctx.issues);
}

function validateOutputName(out: DataFeatureOutput, index: number, basePath: string, ctx: SpecValidationContext): void {
  if (!out.Name || out.Name.trim().length === 0) {
    ctx.issues.push(specErr(`${basePath}.Name`, `Output at index ${index} has an empty Name.`, 'Assign a stable, non-empty Name to the output.'));
    return;
  }
  const lowerName = out.Name.toLowerCase();
  if (ctx.seenNames.has(lowerName)) {
    ctx.issues.push(specErr(
      `${basePath}.Name`,
      `Duplicate output Name '${out.Name}'. Output names must be unique within a pipeline.`,
      'Provide a distinct Name for each output definition.',
      out.Name
    ));
    return;
  }
  ctx.seenNames.add(lowerName);
}

function validateOutputRef(out: DataFeatureOutput, index: number, basePath: string, issues: SpecValidationIssue[]): void {
  const outputLabel = out.Name || index;
  if (!out.Ref || out.Ref.trim().length === 0) {
    issues.push(specErr(
      `${basePath}.Ref`,
      `Output '${outputLabel}' has an empty result path Ref.`,
      'Specify a result path like "$.value" or "$.summary".'
    ));
    return;
  }
  const segments = out.Ref.split(/[.\[\]]+/).filter(Boolean);
  if (segments.some(seg => FORBIDDEN_REF_SEGMENTS.has(seg))) {
    issues.push(specErr(
      `${basePath}.Ref`,
      `Output '${outputLabel}' has an invalid result path Ref '${out.Ref}': prototype pollution property names ('__proto__', 'constructor', 'prototype') are forbidden.`,
      'Remove forbidden property names from the result path Ref.'
    ));
  }
}

function validateTargetlessOutput(out: DataFeatureOutput, index: number, basePath: string, issues: SpecValidationIssue[]): void {
  const name = out.Name || String(index);
  const c = out.Constraint;
  if (c?.Type === 'enum' && c.FromFieldMetadata) {
    issues.push(specErr(
      `${basePath}.Constraint`,
      `Output '${name}' has no write target, so its enum constraint cannot read a field's value list: list Constraint.Values, or give the output a field target.`,
      'List Constraint.Values, or give the output a field target.'
    ));
  }
  if (c?.Type === 'lookup' && !c.Entity) {
    issues.push(specErr(
      `${basePath}.Constraint`,
      `Output '${name}' has no write target, so its lookup constraint has no entity: set Constraint.Entity, or give the output a field target.`,
      'Set Constraint.Entity, or give the output a field target.'
    ));
  }
}

function validateOutputTarget(out: DataFeatureOutput, index: number, basePath: string, ctx: SpecValidationContext): void {
  if (!OutputTargets.HasWriteTarget(out)) {
    validateTargetlessOutput(out, index, basePath, ctx.issues);
    return;
  }

  const targetMode: string | undefined = out.Target.Mode;
  if (!targetMode || !VALID_TARGET_MODES.includes(targetMode)) {
    ctx.issues.push(specErr(
      `${basePath}.Target.Mode`,
      `Output '${out.Name || index}' has an invalid or missing target Mode '${targetMode ?? ''}'. Expected one of: ${VALID_TARGET_MODES.join(', ')}.`,
      'Configure Target.Mode as "field", "child", or "tags".'
    ));
  }

  if (out.Target.Mode === 'field') {
    validateFieldTarget(out, out.Target, basePath, ctx);
  } else if (out.Target.Mode === 'child') {
    validateChildTarget(out.Name, out.Target, basePath, ctx.issues);
  } else if (out.Target.Mode === 'tags' && !isNonEmptyString(out.Target.RootTagID)) {
    ctx.issues.push(specErr(
      `${basePath}.Target.RootTagID`,
      `Tag target for output '${out.Name}' requires a RootTagID.`,
      'Specify the root tag UUID to constrain tag creation/matching to a valid taxonomy subtree.'
    ));
  }
}

function validateFieldTarget(
  out: DataFeatureOutput,
  target: Extract<OutputTarget, { Mode: 'field' }>,
  basePath: string,
  ctx: SpecValidationContext
): void {
  const targetField = target.EntityFieldName;
  if (!targetField || targetField.trim().length === 0) {
    ctx.issues.push(specErr(`${basePath}.Target.EntityFieldName`, `Field target for output '${out.Name}' must specify EntityFieldName.`, 'Specify the name of the column on the entity to write to.'));
    return;
  }
  if (!ctx.hasFieldMetadata) return;
  const field = ctx.resolveField(targetField);
  if (!field) {
    ctx.issues.push(specErr(
      `${basePath}.Target.EntityFieldName`,
      `Target field '${targetField}' does not exist on entity '${ctx.entityName}'.`,
      'Target an existing column on the entity or create a migration to add it.',
      targetField
    ));
    return;
  }

  if (field.IsVirtual) {
    ctx.issues.push(specErr(`${basePath}.Target.EntityFieldName`, `Target field '${targetField}' is a virtual/view column and cannot be written to.`, 'Target a base-table column on this entity or write to a child entity instead.', targetField));
  }
  const lookupIssue = ValidateLookupSettingsOnNonFK(target, field, targetField, basePath);
  if (lookupIssue) ctx.issues.push(lookupIssue);

  const isFK = Boolean(field.RelatedEntity || field.RelatedEntityID);
  if (isFK && target.LookupMatchField === '') {
    ctx.issues.push(specErr(`${basePath}.Target.LookupMatchField`, `Foreign key field '${targetField}' has an empty LookupMatchField.`, "Specify the column on the related entity to match against (default is 'Name').", targetField));
  }
  if (out.Constraint && field.TSType) {
    const typeIssue = checkTypeCompatibility(out.Constraint, field.TSType, targetField);
    if (typeIssue) ctx.issues.push(specErr(`${basePath}.Constraint`, typeIssue.message, typeIssue.fix, targetField));
  }
}

function validateChildTarget(
  outputName: string,
  target: Extract<OutputTarget, { Mode: 'child' }>,
  basePath: string,
  issues: SpecValidationIssue[]
): void {
  if (!target.EntityName || target.EntityName.trim().length === 0) {
    issues.push(specErr(`${basePath}.Target.EntityName`, `Child target for output '${outputName}' must specify EntityName.`, 'Specify the child entity to insert rows into.'));
  }
  if (!target.ParentField || target.ParentField.trim().length === 0) {
    issues.push(specErr(`${basePath}.Target.ParentField`, `Child target for output '${outputName}' must specify ParentField.`, 'Specify the foreign key field on the child entity linking back to the parent record.'));
  }
  if (!target.Map || Object.keys(target.Map).length === 0) {
    issues.push(specErr(`${basePath}.Target.Map`, `Child target for output '${outputName}' must specify at least one field mapping in Map.`, 'Map at least one field from the result to the child record.'));
  }
}

function validateOutputDetails(out: DataFeatureOutput, basePath: string, ctx: SpecValidationContext): void {
  if (out.FeatureKind !== undefined && !VALID_FEATURE_KINDS.includes(out.FeatureKind)) {
    ctx.issues.push(specErr(`${basePath}.FeatureKind`, `Output '${out.Name}' has invalid FeatureKind '${out.FeatureKind}'.`, `Specify one of: ${VALID_FEATURE_KINDS.join(', ')}.`));
  }

  // A result path names a property of the result: "$." or "$[" after the root, never "$" alone or "$name"
  if (out.ConfidenceRef !== undefined && (typeof out.ConfidenceRef !== 'string' || !/^\$(\.|\[)./.test(out.ConfidenceRef))) {
    ctx.issues.push(specErr(`${basePath}.ConfidenceRef`, `Output '${out.Name}' has an invalid ConfidenceRef '${String(out.ConfidenceRef)}'.`, 'Use a result path such as "$.confidence" or "$.items[0].confidence".'));
  }

  ctx.issues.push(...ConfidenceFloor.Validate(out, basePath, ctx.isLLMPipeline, ctx.outputCount));

  // The validator writes each item's canonical value back at ItemRef, so it must be one property of the item
  const itemRef = out.Constraint && (out.Constraint.Type === 'enum' || out.Constraint.Type === 'lookup') ? out.Constraint.ItemRef : undefined;
  if (itemRef !== undefined && !/^\$\.[A-Za-z0-9_]+$/.test(itemRef)) {
    ctx.issues.push(specErr(`${basePath}.Constraint.ItemRef`, `Output '${out.Name}' has an ItemRef '${itemRef}' that is not one property of the item.`, 'Use one property of each item, such as "$.JobFunctionID".'));
  }
}

function validateOutputConstraint(out: DataFeatureOutput, basePath: string, issues: SpecValidationIssue[]): void {
  const c = out.Constraint;
  if (!c) return;

  if (c.Type === 'enum') {
    validateEnumConstraint(out.Name, c, basePath, issues);
  } else if (c.Type === 'numeric' || c.Type === 'money') {
    validateNumericOrMoneyConstraint(out.Name, c, basePath, issues);
  } else if (c.Type === 'boolean' && c.Threshold !== undefined) {
    if (typeof c.Threshold !== 'number' || isNaN(c.Threshold) || c.Threshold < 0 || c.Threshold > 1) {
      issues.push(specErr(`${basePath}.Constraint.Threshold`, `Boolean constraint Threshold on output '${out.Name}' must be a number between 0 and 1.`, 'Provide a number between 0 and 1, or omit to default to 0.5.'));
    }
  }

  if (c.OnViolation === 'coerce-to-other' && c.Type !== 'enum') {
    issues.push(specErr(
      `${basePath}.Constraint.OnViolation`,
      `Violation policy 'coerce-to-other' is only valid for 'enum' constraints, but output '${out.Name}' has constraint type '${c.Type}'.`,
      "Use 'fail' or 'null' for non-enum constraints, or change constraint type to 'enum'."
    ));
  }
}

function validateEnumConstraint(
  outputName: string,
  c: Extract<ValueConstraint, { Type: 'enum' }>,
  basePath: string,
  issues: SpecValidationIssue[]
): void {
  if (!c.FromFieldMetadata && (!c.Values || c.Values.length === 0)) {
    issues.push(specErr(`${basePath}.Constraint.Values`, `Enum constraint on output '${outputName}' has no values and FromFieldMetadata is false.`, 'Provide a list of allowed enum values or set FromFieldMetadata: true.'));
  }
  if (c.ValueDescriptions !== undefined && !isPlainObject(c.ValueDescriptions)) {
    issues.push(specErr(`${basePath}.Constraint.ValueDescriptions`, `Enum constraint ValueDescriptions on output '${outputName}' must be an object mapping enum values to string descriptions.`, 'Provide an object mapping each allowed value to its description.'));
  }
}

function validateNumericOrMoneyConstraint(
  outputName: string,
  c: Extract<ValueConstraint, { Type: 'numeric' | 'money' }>,
  basePath: string,
  issues: SpecValidationIssue[]
): void {
  if (c.Min !== undefined && c.Max !== undefined && c.Min > c.Max) {
    issues.push(specErr(`${basePath}.Constraint.Min`, `Numeric/money constraint Min (${c.Min}) is greater than Max (${c.Max}) on output '${outputName}'.`, 'Ensure Min is less than or equal to Max.'));
  }
  if (c.Type === 'numeric' && c.Levels !== undefined && (!Array.isArray(c.Levels) || c.Levels.length < 2 || c.Levels.length > 10 || c.Levels.some(l => !isNonEmptyString(l)))) {
    issues.push(specErr(`${basePath}.Constraint.Levels`, `Numeric constraint Levels on output '${outputName}' must be an array of 2 to 10 non-empty strings.`, 'Provide between 2 and 10 level descriptions, e.g. ["Low", "Medium", "High"].'));
  }
}

/**
 * PipelineType is optional, but when a spec names one it must be a non-empty string. The spec is
 * parsed from JSON, so the value is read as `unknown` and narrowed. A JSON `null` counts as absent,
 * as it does where the processor resolves the type.
 */
function validatePipelineType(spec: DataFeatureSpec, issues: SpecValidationIssue[]): void {
  const pipelineType: unknown = spec.PipelineType;
  if (pipelineType === undefined || pipelineType === null || isNonEmptyString(pipelineType)) return;
  issues.push(specErr('PipelineType', 'DataFeatureSpec PipelineType, when present, must be a non-empty string.', 'Name an MJ: Feature Pipeline Types row (for example "LLM"), or remove PipelineType to use LLM.'));
}

/**
 * Escalation is optional. When a spec names one, the pipeline must be a Decision pipeline, the target
 * pipeline must be named, and the floor must lie strictly between 0 and 1. The spec is parsed from
 * JSON, so each value is read as `unknown` and narrowed; a JSON `null` counts as absent. This stays
 * pure: it does not load the target pipeline, which the processor checks when a record first escalates.
 */
function validateEscalation(spec: DataFeatureSpec, issues: SpecValidationIssue[]): void {
  const escalation = spec.Escalation;
  if (escalation === undefined || escalation === null) return;
  if (!isPlainObject(escalation)) {
    issues.push(specErr('Escalation', 'DataFeatureSpec Escalation, when present, must be an object with PipelineID and BelowConfidence.', 'Set Escalation to { "PipelineID": "<LLM pipeline ID>", "BelowConfidence": 0.7 }, or remove it.'));
    return;
  }
  if (!IsDecisionPipelineType(spec.PipelineType)) {
    issues.push(escalationOnNonDecisionIssue(spec.PipelineType));
  }
  if (!isNonEmptyString(escalation.PipelineID)) {
    issues.push(specErr('Escalation.PipelineID', 'DataFeatureSpec Escalation.PipelineID is required: it names the LLM Feature Pipeline that borderline records escalate to.', 'Set Escalation.PipelineID to the MJ: Record Processes ID of an LLM Feature Pipeline on the same entity, or remove Escalation.'));
  }
  // The spec is parsed JSON: a floor of the wrong type is reported here, not trusted to be a number
  const floor: unknown = escalation.BelowConfidence;
  if (typeof floor !== 'number' || !Number.isFinite(floor) || floor <= 0 || floor >= 1) {
    issues.push(specErr('Escalation.BelowConfidence', `DataFeatureSpec Escalation.BelowConfidence must be a number greater than 0 and less than 1, but is ${describeFloor(floor)}.`, "Set the confidence floor between 0 and 1 (for example 0.7). A record escalates when any output's confidence is below it."));
  }
}

/** `Context.RecordAsUserMessage`, when present, is a boolean; `true` needs an LLM pipeline and `Context.Fields`. */
function validateRecordAsUserMessage(spec: DataFeatureSpec, issues: SpecValidationIssue[]): void {
  // The spec is parsed JSON: a flag of the wrong type is reported here, not trusted to be a boolean
  const flag: unknown = spec.Context?.RecordAsUserMessage;
  if (flag === undefined) return;
  const path = 'Context.RecordAsUserMessage';
  if (typeof flag !== 'boolean') {
    issues.push(specErr(path, 'Context.RecordAsUserMessage must be true or false.', "Use true to send the record's context fields as the user message, or remove it."));
    return;
  }
  if (!flag) return;
  if (!isLLMSpec(spec)) {
    issues.push(specErr(path, "Context.RecordAsUserMessage is only honoured by an LLM pipeline, which builds the prompt's messages.", 'Remove Context.RecordAsUserMessage, or make the pipeline an LLM pipeline.'));
  }
  if (!spec.Context?.Fields || spec.Context.Fields.length === 0) {
    issues.push(specErr(path, 'Context.RecordAsUserMessage needs Context.Fields: they are the values the user message carries.', 'List the record fields to send in Context.Fields.'));
  }
}

/** An Activation names its golden-set test, a known metric and a threshold in (0, 1] (a JSON `null` is reported). */
function validateActivation(spec: DataFeatureSpec, issues: SpecValidationIssue[]): void {
  const a = spec.Activation;
  if (a === undefined) return;
  if (!a || !isNonEmptyString(a.GoldenSetTestID)) {
    issues.push(specErr('Activation.GoldenSetTestID', 'Activation needs the ID of its golden-set MJ: Tests row.', 'Set Activation.GoldenSetTestID, or remove Activation.'));
  }
  if (!a || !ACTIVATION_METRICS.includes(a.Metric)) {
    issues.push(specErr('Activation.Metric', `Activation.Metric must be one of ${ACTIVATION_METRICS.join(', ')}.`, "Use 'accuracy'."));
  }
  if (!a || typeof a.Threshold !== 'number' || !(a.Threshold > 0 && a.Threshold <= 1)) {
    issues.push(specErr('Activation.Threshold', 'Activation.Threshold must be greater than 0 and at most 1.', 'For example 0.9.'));
  }
}

/** Unattended, when present, is an object whose fields are booleans. */
function validateUnattended(spec: DataFeatureSpec, issues: SpecValidationIssue[]): void {
  const u = spec.Unattended;
  if (u === undefined) return;
  if (!u || typeof u !== 'object') {
    issues.push(specErr('Unattended', 'Unattended must be an object.', 'Set { "AutoEvaluate": false } or { "AutoBackfill": false } to opt out, or remove Unattended.'));
    return;
  }
  if (u.AutoEvaluate !== undefined && typeof u.AutoEvaluate !== 'boolean') {
    issues.push(specErr('Unattended.AutoEvaluate', 'Unattended.AutoEvaluate must be true or false.', "Use false to opt out of the steward's golden-set evaluation, or remove the field."));
  }
  if (u.AutoBackfill !== undefined && typeof u.AutoBackfill !== 'boolean') {
    issues.push(specErr('Unattended.AutoBackfill', 'Unattended.AutoBackfill must be true or false.', "Use false to opt out of the steward's backfill, or remove the field."));
  }
}

function validatePIIEntityTypes(pii: DataFeaturePIIProtection, issues: SpecValidationIssue[]): void {
  if (pii.EntityTypes === undefined) return;
  if (!Array.isArray(pii.EntityTypes)) {
    issues.push(specErr(
      'PIIProtection.EntityTypes',
      'PIIProtection.EntityTypes must be an array of valid PIIEntityType names.',
      `Provide an array of valid PIIEntityType strings (${VALID_BUILT_IN_PII_ENTITY_TYPES.join(', ')}) or 'CUSTOM:<NAME>'.`
    ));
    return;
  }
  const invalidTypes = pii.EntityTypes.filter((e) => !isValidPIIEntityTypeSpecValue(e));
  if (invalidTypes.length > 0) {
    issues.push(specErr(
      'PIIProtection.EntityTypes',
      `PIIProtection.EntityTypes contains unrecognized entity type(s): ${invalidTypes.map((e) => `'${String(e)}'`).join(', ')}.`,
      `Use valid PIIEntityType values (${VALID_BUILT_IN_PII_ENTITY_TYPES.join(', ')}) or 'CUSTOM:<NAME>'.`
    ));
  }
}

function hasSemanticStage2EntityType(entityTypes: unknown): boolean {
  if (!Array.isArray(entityTypes)) return false;
  return entityTypes.some((e) => {
    if (typeof e !== 'string') return false;
    const upper = e.trim().toUpperCase();
    return STAGE2_SEMANTIC_PII_ENTITY_TYPES.has(upper) || upper.startsWith('CUSTOM:');
  });
}

function validatePIIStage2(pii: DataFeaturePIIProtection, issues: SpecValidationIssue[]): void {
  if (pii.EnableStage2 !== undefined && typeof pii.EnableStage2 !== 'boolean') {
    issues.push(specErr('PIIProtection.EnableStage2', 'PIIProtection.EnableStage2 must be true or false.', 'Set EnableStage2 to true or false, or omit it.'));
    return;
  }
  if (pii.EnableStage2 !== false) return;
  if (pii.Profile !== undefined && STAGE2_REQUIRED_PII_PROFILES.has(pii.Profile)) {
    issues.push(specErr(
      'PIIProtection.EnableStage2',
      `PIIProtection.EnableStage2 cannot be false when Profile is '${pii.Profile}', which requires Stage-2 semantic/fail-closed detection.`,
      "Remove EnableStage2: false so the profile default applies, or select 'StructuredPII' or 'CredentialsOnly'."
    ));
  }
  if (hasSemanticStage2EntityType(pii.EntityTypes)) {
    issues.push(specErr(
      'PIIProtection.EnableStage2',
      'PIIProtection.EnableStage2 cannot be false when EntityTypes includes semantic Stage-2 categories.',
      'Remove EnableStage2: false or remove semantic entity types from PIIProtection.EntityTypes.'
    ));
  }
}

/** PIIProtection, when present, must be a plain object with valid profile, threshold, and flag types. */
function validatePIIProtection(spec: DataFeatureSpec, issues: SpecValidationIssue[]): void {
  const pii = spec.PIIProtection;
  if (pii === undefined || pii === null) return;
  if (typeof pii !== 'object' || Array.isArray(pii)) {
    issues.push(specErr('PIIProtection', 'DataFeatureSpec PIIProtection, when present, must be an object.', 'Configure PIIProtection as an object (e.g., { "Profile": "StructuredPII" }) or remove it.'));
    return;
  }
  if (pii.Profile !== undefined && !VALID_PII_PROFILES.includes(pii.Profile)) {
    issues.push(specErr('PIIProtection.Profile', `PIIProtection.Profile must be one of ${VALID_PII_PROFILES.join(', ')}.`, "Use 'StructuredPII', 'CredentialsOnly', 'EnterpriseNER', 'HIPAA_SafeHarbor', or 'PCIDSS'."));
  }
  validatePIIEntityTypes(pii, issues);
  const threshold: unknown = pii.ScoreThreshold;
  if (threshold !== undefined && (typeof threshold !== 'number' || !Number.isFinite(threshold) || threshold < 0 || threshold > 1)) {
    issues.push(specErr('PIIProtection.ScoreThreshold', 'PIIProtection.ScoreThreshold must be a finite number between 0 and 1.', 'Set ScoreThreshold to a value in [0, 1] (for example 0.70) or omit it.'));
  }
  validatePIIStage2(pii, issues);
  if (pii.AllowList !== undefined && (!Array.isArray(pii.AllowList) || pii.AllowList.some((item) => typeof item !== 'string'))) {
    issues.push(specErr('PIIProtection.AllowList', 'PIIProtection.AllowList must be an array of strings.', 'Provide literal safe terms as an array of strings, or omit AllowList.'));
  }
  if (pii.RehydrateOutputs !== undefined && typeof pii.RehydrateOutputs !== 'boolean') {
    issues.push(specErr('PIIProtection.RehydrateOutputs', 'PIIProtection.RehydrateOutputs must be true or false.', 'Set RehydrateOutputs to true or false, or omit it.'));
  }
}

/** Renders an invalid floor for a message: numbers as written (NaN too), anything else as JSON, and absence as "missing". */
function describeFloor(floor: unknown): string {
  if (floor === undefined) return 'missing';
  return typeof floor === 'number' ? String(floor) : JSON.stringify(floor);
}

/** The issue for an Escalation on a pipeline whose type is not Decision. */
function escalationOnNonDecisionIssue(pipelineType: unknown): SpecValidationIssue {
  const typeName = isNonEmptyString(pipelineType) ? pipelineType.trim() : LLM_PIPELINE_TYPE;
  return specErr(
    'Escalation',
    `DataFeatureSpec Escalation is only valid on a Decision pipeline, but this pipeline's type is '${typeName}'.`,
    `Remove Escalation, or set PipelineType to '${DECISION_PIPELINE_TYPE}'.`
  );
}

/** @deprecated Use {@link ValidateSpec}. */
export function validateSpec(
  spec: DataFeatureSpec,
  entityInfo?: EntityMetadataStub,
  fieldResolver?: FieldResolver
): SpecValidationIssue[] {
  return ValidateSpec(spec, entityInfo, fieldResolver);
}

function checkTypeCompatibility(
  constraint: ValueConstraint,
  fieldTSType: string,
  fieldName: string
): { message: string; fix: string } | null {
  const normType = fieldTSType.toLowerCase();

  switch (constraint.Type) {
    case 'numeric':
    case 'money':
      if (normType !== 'number') {
        return {
          message: `Numeric constraint applied to non-numeric column '${fieldName}' (TSType is '${fieldTSType}').`,
          fix: 'Change the target column to a numeric type (decimal/int/float) or adjust the output constraint.',
        };
      }
      break;
    case 'boolean':
      if (normType !== 'boolean') {
        return {
          message: `Boolean constraint applied to non-boolean column '${fieldName}' (TSType is '${fieldTSType}').`,
          fix: 'Change the target column to a bit/boolean type or adjust the output constraint.',
        };
      }
      break;
    case 'date':
      if (normType !== 'date' && !normType.includes('date')) {
        return {
          message: `Date constraint applied to non-date column '${fieldName}' (TSType is '${fieldTSType}').`,
          fix: 'Change the target column to a datetimeoffset/date type or adjust the output constraint.',
        };
      }
      break;
  }
  return null;
}

function collectFieldValueDescriptions(
  entityFieldValues: FieldMetadataStub['EntityFieldValues'],
  initial?: Record<string, string>,
  overwrite = false
): Record<string, string> | undefined {
  const valueDescriptions: Record<string, string> = { ...(initial ?? {}) };
  if (entityFieldValues) {
    for (const efv of entityFieldValues) {
      if (efv.Description && (overwrite || !valueDescriptions[efv.Value])) {
        valueDescriptions[efv.Value] = efv.Description;
      }
    }
  }
  return Object.keys(valueDescriptions).length > 0 ? valueDescriptions : undefined;
}

function resolveEnumConstraint(
  c: Extract<ValueConstraint, { Type: 'enum' }>,
  field?: FieldMetadataStub
): ResolvedConstraint {
  const fieldValues = field?.EntityFieldValues;
  const useFieldValues = Boolean(c.FromFieldMetadata && fieldValues && fieldValues.length > 0);
  const allowedValues = useFieldValues ? fieldValues!.map(v => v.Value) : (c.Values ?? []);
  return {
    Type: 'enum',
    OnViolation: c.OnViolation,
    AllowedValues: allowedValues,
    ValueDescriptions: collectFieldValueDescriptions(useFieldValues ? fieldValues : undefined, c.ValueDescriptions),
    ItemRef: c.ItemRef,
  };
}

function resolveExplicitConstraint(
  output: DataFeatureOutput,
  c: ValueConstraint,
  field?: FieldMetadataStub
): ResolvedConstraint | null {
  switch (c.Type) {
    case 'enum':
      return resolveEnumConstraint(c, field);
    case 'numeric':
      return { Type: 'numeric', OnViolation: c.OnViolation, Min: c.Min, Max: c.Max, Integer: c.Integer, Levels: c.Levels };
    case 'money':
      return { Type: 'money', OnViolation: c.OnViolation, Min: c.Min, Max: c.Max, CurrencyCode: c.CurrencyCode };
    case 'date':
      return { Type: 'date', OnViolation: c.OnViolation, MinDate: c.Min, MaxDate: c.Max };
    case 'boolean':
      return { Type: 'boolean', OnViolation: c.OnViolation, Threshold: c.Threshold };
    case 'lookup':
      return {
        Type: 'lookup',
        OnViolation: c.OnViolation,
        RelatedEntityName: c.Entity ?? field?.RelatedEntity,
        LookupMatchField: c.MatchField ?? (output.Target?.Mode === 'field' ? output.Target.LookupMatchField : undefined) ?? 'Name',
        DisplayFields: c.DisplayFields,
        Filter: c.Filter,
        ItemRef: c.ItemRef,
      };
    case 'freetext':
      return { Type: 'freetext', OnViolation: c.OnViolation ?? 'null', MaxLength: c.MaxLength };
    default:
      return null;
  }
}

/**
 * Resolves an output's constraint against field metadata.
 * Materializes FromFieldMetadata into concrete allowed values.
 */
export function ResolveConstraint(
  output: DataFeatureOutput,
  field?: FieldMetadataStub
): ResolvedConstraint | null {
  if (output.Constraint) {
    const explicit = resolveExplicitConstraint(output, output.Constraint, field);
    if (explicit) return explicit;
  }
  if (output.Target?.Mode === 'field' && field) {
    if (field.EntityFieldValues && field.EntityFieldValues.length > 0) {
      return {
        Type: 'enum',
        OnViolation: 'fail',
        AllowedValues: field.EntityFieldValues.map(v => v.Value),
        ValueDescriptions: collectFieldValueDescriptions(field.EntityFieldValues, undefined, true),
      };
    }
    if (field.TSType === 'boolean') {
      return { Type: 'boolean', OnViolation: 'fail' };
    }
  }
  return null;
}

/** @deprecated Use {@link ResolveConstraint}. */
export function resolveConstraint(
  output: DataFeatureOutput,
  field?: FieldMetadataStub
): ResolvedConstraint | null {
  return ResolveConstraint(output, field);
}

function renderEnumLines(resolved: ResolvedConstraint): string[] {
  if (!resolved.AllowedValues || resolved.AllowedValues.length === 0) {
    return ['  Must be a valid categorical value.'];
  }
  // Without ItemRef the line is unchanged, so an existing enum pipeline keeps its prompt version hash
  const header = resolved.ItemRef
    ? `  For each item, ${resolved.ItemRef} MUST be exactly one of the following values:`
    : '  Allowed values (MUST be exactly one of the following):';
  return [header, ...resolved.AllowedValues.map(val => `  * "${val}"`)];
}

function formatRangeBounds(min: number | undefined, max: number | undefined, isMoney: boolean): string | null {
  if (min !== undefined && max !== undefined) return `between ${min} and ${max}`;
  if (min !== undefined) return `${isMoney ? '>=' : 'greater than or equal to'} ${min}`;
  if (max !== undefined) return `${isMoney ? '<=' : 'less than or equal to'} ${max}`;
  return null;
}

function renderNumericOrMoneyLine(resolved: ResolvedConstraint): string {
  const isMoney = resolved.Type === 'money';
  const parts: string[] = [];
  if (!isMoney && resolved.Integer) parts.push('integer');
  if (isMoney && resolved.CurrencyCode) parts.push(`currency: ${resolved.CurrencyCode}`);
  const range = formatRangeBounds(resolved.Min, resolved.Max, isMoney);
  if (range) parts.push(range);
  const label = isMoney ? 'Monetary amount' : 'Numeric value';
  return `  ${label}${parts.length > 0 ? ` (${parts.join(', ')})` : ''}.`;
}

function renderLookupLines(resolved: ResolvedConstraint): string[] {
  // The loaded rows are the taxonomy: the model sees every allowed value, with its display text when it has one
  if (!resolved.AllowedValues || resolved.AllowedValues.length === 0) {
    return [`  Must match an existing ${resolved.RelatedEntityName || 'record'} by ${resolved.LookupMatchField || 'Name'}.`];
  }
  const lines = [`  ${resolved.ItemRef ? `For each item, ${resolved.ItemRef} MUST` : 'MUST'} be exactly one of the following values:`];
  for (const val of resolved.AllowedValues) {
    const display = resolved.ValueDisplays?.[val];
    lines.push(display ? `  * "${val}" — ${display}` : `  * "${val}"`);
  }
  return lines;
}

function renderConstraintLines(resolved: ResolvedConstraint): string[] {
  switch (resolved.Type) {
    case 'enum':
      return renderEnumLines(resolved);
    case 'numeric':
    case 'money':
      return [renderNumericOrMoneyLine(resolved)];
    case 'boolean':
      return ['  Boolean value: true or false.'];
    case 'date':
      return ['  Date value in ISO-8601 format (YYYY-MM-DD or YYYY-MM-DDTHH:mm:ssZ).'];
    case 'lookup':
      return renderLookupLines(resolved);
    case 'freetext':
      return [resolved.MaxLength
        ? `  Free-form text with maximum length of ${resolved.MaxLength} characters.`
        : '  Free-form text.'];
  }
}

/**
 * Pure function to render the exact constraint block text injected into prompts and shown in UI previews.
 * `resolvedConstraints` (by output name) supplies a field's value list and a lookup's loaded rows.
 */
export function RenderConstraintBlock(
  outputs: DataFeatureOutput[],
  resolvedConstraints?: Map<string, ResolvedConstraint | null>
): string {
  if (!outputs || outputs.length === 0) {
    return '';
  }

  const lines: string[] = [
    '### OUTPUT CONSTRAINTS & FORMATTING INSTRUCTIONS',
    'You MUST adhere to the following output value constraints:',
  ];

  for (const out of outputs) {
    const resolved = resolvedConstraints?.get(out.Name) ?? ResolveConstraint(out);
    lines.push(`- **${out.Name}** (${out.Ref}):`);
    if (!resolved) {
      lines.push(`  Provide the computed value for '${out.Name}'.`);
      continue;
    }
    lines.push(...renderConstraintLines(resolved));
  }

  return lines.join('\n');
}

/**
 * A Feature Pipeline run refused because its prompt template does not render the output constraints
 * ({@link ConstraintPromptTemplate.DescribeMissingBlock}).
 */
export class ConstraintBlockMissingError extends Error {
  /**
   * @param PromptName - The pipeline's AI Prompt, whose template must render the block.
   * @param message - What is wrong and how to fix it.
   */
  constructor(public readonly PromptName: string, message: string) {
    super(message);
    this.name = 'ConstraintBlockMissingError';
  }
}

/**
 * Prompt-template checks of a Feature Pipeline spec: the constraint block is the only place an LLM pipeline's model
 * sees the allowed values. Used by `InferProcessor.Preflight` and the server save check.
 */
export class ConstraintPromptTemplate {
  /** Whether a prompt template renders the constraint block InferProcessor passes as `ConstraintBlock` / `constraints`. */
  public static RendersConstraintBlock(templateText: string | null | undefined): boolean {
    return /\{\{-?\s*(ConstraintBlock|constraints)\b/.test(templateText || '');
  }

  /**
   * Whether the spec's prompt template must render the constraint block: an LLM pipeline (only it renders a prompt)
   * with at least one constrained output.
   */
  public static RequiresConstraintBlock(spec: Pick<DataFeatureSpec, 'Outputs' | 'PipelineType'> | null | undefined): boolean {
    const constrained = (spec?.Outputs || []).some((o) => !!o.Constraint);
    return constrained && IsLLMPipelineType(spec?.PipelineType);
  }

  /**
   * Why the pipeline's prompt cannot run with this spec, naming the prompt and the placeholder to add; null when the
   * template renders the block or the spec does not need it ({@link RequiresConstraintBlock}).
   */
  public static DescribeMissingBlock(
    spec: Pick<DataFeatureSpec, 'Outputs' | 'PipelineType'> | null | undefined,
    promptName: string,
    templateText: string | null | undefined
  ): string | null {
    if (!ConstraintPromptTemplate.RequiresConstraintBlock(spec) || ConstraintPromptTemplate.RendersConstraintBlock(templateText)) {
      return null;
    }
    return (
      `Feature Pipeline prompt '${promptName}' does not render its output constraints. ` +
      `Add {{ ConstraintBlock }} to the prompt template, or remove the constraints from the pipeline's outputs.`
    );
  }
}

/** @deprecated Use {@link RenderConstraintBlock}. */
export function renderConstraintBlock(
  outputs: DataFeatureOutput[],
  resolvedConstraints?: Map<string, ResolvedConstraint | null>
): string {
  return RenderConstraintBlock(outputs, resolvedConstraints);
}

/**
 * #5831 — `LookupMatchField` and `OnLookupMiss` only mean something on a foreign-key target: they say how the model's
 * answer finds a row of the related entity. On any other field they are ignored at run time, and every record is
 * written NULL. Returns the error for such a target, or null. Shared by {@link ValidateSpec} and, through it, the
 * materialization target validator.
 */
export function ValidateLookupSettingsOnNonFK(
  target: { LookupMatchField?: string; OnLookupMiss?: string },
  field: { RelatedEntity?: string | null; RelatedEntityID?: string | null },
  fieldName: string,
  basePath: string,
): SpecValidationIssue | null {
  const isFK = Boolean(field.RelatedEntity || field.RelatedEntityID);
  if (isFK) return null;
  const set = [
    target.LookupMatchField !== undefined ? 'LookupMatchField' : null,
    target.OnLookupMiss !== undefined ? 'OnLookupMiss' : null,
  ].filter((n): n is string => n !== null);
  if (set.length === 0) return null;
  return {
    Field: fieldName,
    Path: `${basePath}.Target.${set[0]}`,
    Message: `Target field '${fieldName}' is not a foreign key, so ${set.join(' and ')} cannot apply; every record would be written NULL.`,
    FixRecommendation: `Remove ${set.join(' and ')}, or target the foreign-key column that points at the entity to look up.`,
    Severity: 'error',
  };
}
