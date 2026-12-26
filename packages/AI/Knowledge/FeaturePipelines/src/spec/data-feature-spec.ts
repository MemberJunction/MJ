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

/** Allowed PII policy profiles (mirrors `@memberjunction/pii-protection`'s `PIIPolicyProfile` union with zero runtime import). */
const VALID_PII_PROFILES: ReadonlyArray<PIIPolicyProfile> = [
  'StructuredPII',
  'CredentialsOnly',
  'EnterpriseNER',
  'HIPAA_SafeHarbor',
  'PCIDSS',
];

/** Profiles that require Stage-2 semantic/fail-closed detection and therefore cannot set `EnableStage2: false`. */
const STAGE2_REQUIRED_PII_PROFILES: ReadonlySet<PIIPolicyProfile> = new Set([
  'HIPAA_SafeHarbor',
  'EnterpriseNER',
  'PCIDSS',
]);

/** Stage-1 deterministic structured PII and credential entity types (mirrors `@memberjunction/pii-protection`). */
const STAGE1_PII_ENTITY_TYPES: ReadonlySet<string> = new Set([
  'US_SSN',
  'US_ITIN',
  'US_EIN',
  'CREDIT_CARD',
  'IBAN_CODE',
  'US_NPI',
  'US_ABA_ROUTING',
  'EMAIL_ADDRESS',
  'PHONE_NUMBER',
  'IP_ADDRESS',
  'US_PASSPORT',
  'US_DRIVER_LICENSE',
  'API_KEY',
  'JWT',
  'BEARER_TOKEN',
  'PEM_PRIVATE_KEY',
]);

/** Stage-2 semantic/unstructured entity types that cannot be detected when `EnableStage2: false`. */
const STAGE2_SEMANTIC_PII_ENTITY_TYPES: ReadonlySet<string> = new Set([
  'PERSON',
  'LOCATION',
  'ORGANIZATION',
  'DATE_TIME',
  'FINANCIAL_ACCOUNT',
  'MEDICAL_CONDITION',
  'MEDICAL_MEDICATION',
  'US_MBI',
  'HEALTH_PLAN_ID',
  'MRN',
]);

/** All built-in Stage-1 and Stage-2 PIIEntityType values accepted by `PIIProtection.EntityTypes`. */
const VALID_BUILT_IN_PII_ENTITY_TYPES: ReadonlyArray<string> = [
  ...STAGE1_PII_ENTITY_TYPES,
  ...STAGE2_SEMANTIC_PII_ENTITY_TYPES,
];

function isValidPIIEntityTypeSpecValue(value: unknown): boolean {
  if (typeof value !== 'string') {
    return false;
  }
  const upper = value.trim().toUpperCase();
  if (upper.length === 0) {
    return false;
  }
  if (STAGE1_PII_ENTITY_TYPES.has(upper) || STAGE2_SEMANTIC_PII_ENTITY_TYPES.has(upper)) {
    return true;
  }
  return upper.startsWith('CUSTOM:') && upper.slice('CUSTOM:'.length).trim().length > 0;
}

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

export type FeatureKind = 'numeric' | 'categorical' | 'embedding' | 'llm-derived' | 'decision-derived';

export interface DataFeatureOutput {
  /** Result path, e.g. "$.seniority". */
  Ref: string;
  /** Stable name — the history row's FeatureName and the model-feature column name. */
  Name: string;
  /** Narrowing/policy ON TOP of what field metadata already implies (D23). */
  Constraint?: ValueConstraint;
  /** Where this output lands (D19). */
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

/** Structured validation issue surfaced by validateSpec. */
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

export type FieldResolver = (fieldName: string) => FieldMetadataStub | undefined;

/**
 * Pure validator for a DataFeatureSpec against optional entity metadata.
 * Returns structured problems naming the field and the fix recommendation.
 */
export function ValidateSpec(
  spec: DataFeatureSpec,
  entityInfo?: EntityMetadataStub,
  fieldResolver?: FieldResolver
): SpecValidationIssue[] {
  const issues: SpecValidationIssue[] = [];

  if (!spec.Name || spec.Name.trim().length === 0) {
    issues.push({
      Path: 'Name',
      Message: 'DataFeatureSpec Name is required.',
      FixRecommendation: 'Provide a descriptive name for the feature pipeline.',
      Severity: 'error',
    });
  }

  if (!spec.PromptID || spec.PromptID.trim().length === 0) {
    issues.push({
      Path: 'PromptID',
      Message: 'DataFeatureSpec PromptID is required.',
      FixRecommendation: 'Select or configure an AI Prompt to execute for this pipeline.',
      Severity: 'error',
    });
  }

  const pipelineTypeIssue = validatePipelineType(spec);
  if (pipelineTypeIssue) {
    issues.push(pipelineTypeIssue);
  }

  issues.push(...validateRecordAsUserMessage(spec));
  issues.push(...validateEscalation(spec));
  issues.push(...validateActivation(spec));
  issues.push(...validateUnattended(spec));
  issues.push(...validatePIIProtection(spec));

  if (!spec.Outputs || spec.Outputs.length === 0) {
    issues.push({
      Path: 'Outputs',
      Message: 'DataFeatureSpec Outputs must contain at least one output definition.',
      FixRecommendation: 'Add at least one output target to specify where computed values land.',
      Severity: 'error',
    });
  }

  const resolveField = (fieldName: string): FieldMetadataStub | undefined => {
    if (fieldResolver) {
      return fieldResolver(fieldName);
    }
    if (entityInfo) {
      const lower = fieldName.toLowerCase();
      return entityInfo.Fields.find(f => f.Name.toLowerCase() === lower);
    }
    return undefined;
  };

  // Validate Caching KeyFields
  if (spec.Caching?.KeyFields && spec.Caching.KeyFields.length > 0 && (entityInfo || fieldResolver)) {
    for (const keyField of spec.Caching.KeyFields) {
      const field = resolveField(keyField);
      if (!field) {
        issues.push({
          Field: keyField,
          Path: `Caching.KeyFields[${keyField}]`,
          Message: `Caching KeyField '${keyField}' does not exist on entity '${entityInfo?.Name ?? 'unknown'}'.`,
          FixRecommendation: `Ensure KeyFields only names existing columns on the entity.`,
          Severity: 'error',
        });
      }
    }
  }

  // Validate Outputs
  if (spec.Outputs && spec.Outputs.length > 0) {
    const seenNames = new Set<string>();
    // A PipelineType that is not a string is reported by validatePipelineType; here it is simply not the LLM type
    const pipelineType: unknown = spec.PipelineType;
    const isLLMPipeline = (pipelineType === undefined || pipelineType === null || typeof pipelineType === 'string') && IsLLMPipelineType(spec.PipelineType);

    for (let i = 0; i < spec.Outputs.length; i++) {
      const out = spec.Outputs[i];
      const basePath = `Outputs[${i}]`;

      if (!out.Name || out.Name.trim().length === 0) {
        issues.push({
          Path: `${basePath}.Name`,
          Message: `Output at index ${i} has an empty Name.`,
          FixRecommendation: 'Assign a stable, non-empty Name to the output.',
          Severity: 'error',
        });
      } else if (seenNames.has(out.Name.toLowerCase())) {
        issues.push({
          Field: out.Name,
          Path: `${basePath}.Name`,
          Message: `Duplicate output Name '${out.Name}'. Output names must be unique within a pipeline.`,
          FixRecommendation: 'Provide a distinct Name for each output definition.',
          Severity: 'error',
        });
      } else {
        seenNames.add(out.Name.toLowerCase());
      }

      if (!out.Ref || out.Ref.trim().length === 0) {
        issues.push({
          Path: `${basePath}.Ref`,
          Message: `Output '${out.Name || i}' has an empty result path Ref.`,
          FixRecommendation: 'Specify a result path like "$.value" or "$.summary".',
          Severity: 'error',
        });
      } else {
        const segments = out.Ref.split(/[.\[\]]+/).filter(Boolean);
        if (segments.some(seg => seg === '__proto__' || seg === 'constructor' || seg === 'prototype')) {
          issues.push({
            Path: `${basePath}.Ref`,
            Message: `Output '${out.Name || i}' has an invalid result path Ref '${out.Ref}': prototype pollution property names ('__proto__', 'constructor', 'prototype') are forbidden.`,
            FixRecommendation: 'Remove forbidden property names from the result path Ref.',
            Severity: 'error',
          });
        }
      }

      // Target mode validation
      if (!OutputTargets.HasWriteTarget(out)) {
        const name = out.Name || String(i);
        const c = out.Constraint;
        if (c?.Type === 'enum' && c.FromFieldMetadata) {
          issues.push({
            Path: `${basePath}.Constraint`,
            Message: `Output '${name}' has no write target, so its enum constraint cannot read a field's value list: list Constraint.Values, or give the output a field target.`,
            FixRecommendation: 'List Constraint.Values, or give the output a field target.',
            Severity: 'error',
          });
        }
        if (c?.Type === 'lookup' && !c.Entity) {
          issues.push({
            Path: `${basePath}.Constraint`,
            Message: `Output '${name}' has no write target, so its lookup constraint has no entity: set Constraint.Entity, or give the output a field target.`,
            FixRecommendation: 'Set Constraint.Entity, or give the output a field target.',
            Severity: 'error',
          });
        }
      }

      if (OutputTargets.HasWriteTarget(out)) {
        interface TargetWithMode {
          Mode?: string;
        }
        const targetWithMode: TargetWithMode = out.Target;
        const validModes: ReadonlyArray<string> = ['field', 'child', 'tags'];
        if (!targetWithMode.Mode || !validModes.includes(targetWithMode.Mode)) {
          issues.push({
            Path: `${basePath}.Target.Mode`,
            Message: `Output '${out.Name || i}' has an invalid or missing target Mode '${targetWithMode.Mode ?? ''}'. Expected one of: ${validModes.join(', ')}.`,
            FixRecommendation: 'Configure Target.Mode as "field", "child", or "tags".',
            Severity: 'error',
          });
        }

        if (out.Target.Mode === 'field') {
          const targetField = out.Target.EntityFieldName;
          if (!targetField || targetField.trim().length === 0) {
            issues.push({
              Path: `${basePath}.Target.EntityFieldName`,
              Message: `Field target for output '${out.Name}' must specify EntityFieldName.`,
              FixRecommendation: 'Specify the name of the column on the entity to write to.',
              Severity: 'error',
            });
          } else if (entityInfo || fieldResolver) {
            const field = resolveField(targetField);
            if (!field) {
              issues.push({
                Field: targetField,
                Path: `${basePath}.Target.EntityFieldName`,
                Message: `Target field '${targetField}' does not exist on entity '${entityInfo?.Name ?? 'unknown'}'.`,
                FixRecommendation: `Target an existing column on the entity or create a migration to add it.`,
                Severity: 'error',
              });
            } else {
              // Check virtual column
              if (field.IsVirtual) {
                issues.push({
                  Field: targetField,
                  Path: `${basePath}.Target.EntityFieldName`,
                  Message: `Target field '${targetField}' is a virtual/view column and cannot be written to.`,
                  FixRecommendation: `Target a base-table column on this entity or write to a child entity instead.`,
                  Severity: 'error',
                });
              }

              // Lookup settings on a field that is not a foreign key (#5831)
              const lookupIssue = ValidateLookupSettingsOnNonFK(out.Target, field, targetField, basePath);
              if (lookupIssue) {
                issues.push(lookupIssue);
              }

              // Check FK resolution
              const isFK = Boolean(field.RelatedEntity || field.RelatedEntityID);
              if (isFK && out.Target.LookupMatchField === '') {
                issues.push({
                  Field: targetField,
                  Path: `${basePath}.Target.LookupMatchField`,
                  Message: `Foreign key field '${targetField}' has an empty LookupMatchField.`,
                  FixRecommendation: `Specify the column on the related entity to match against (default is 'Name').`,
                  Severity: 'error',
                });
              }

              // Check type compatibility
              if (out.Constraint && field.TSType) {
                const typeIssue = checkTypeCompatibility(out.Constraint, field.TSType, targetField);
                if (typeIssue) {
                  issues.push({
                    Field: targetField,
                    Path: `${basePath}.Constraint`,
                    Message: typeIssue.message,
                    FixRecommendation: typeIssue.fix,
                    Severity: 'error',
                  });
                }
              }
            }
          }
        } else if (out.Target.Mode === 'child') {
          if (!out.Target.EntityName || out.Target.EntityName.trim().length === 0) {
            issues.push({
              Path: `${basePath}.Target.EntityName`,
              Message: `Child target for output '${out.Name}' must specify EntityName.`,
              FixRecommendation: 'Specify the child entity to insert rows into.',
              Severity: 'error',
            });
          }
          if (!out.Target.ParentField || out.Target.ParentField.trim().length === 0) {
            issues.push({
              Path: `${basePath}.Target.ParentField`,
              Message: `Child target for output '${out.Name}' must specify ParentField.`,
              FixRecommendation: 'Specify the foreign key field on the child entity linking back to the parent record.',
              Severity: 'error',
            });
          }
          if (!out.Target.Map || Object.keys(out.Target.Map).length === 0) {
            issues.push({
              Path: `${basePath}.Target.Map`,
              Message: `Child target for output '${out.Name}' must specify at least one field mapping in Map.`,
              FixRecommendation: 'Map at least one field from the result to the child record.',
              Severity: 'error',
            });
          }
        } else if (out.Target.Mode === 'tags') {
          if (!out.Target.RootTagID || out.Target.RootTagID.trim().length === 0) {
            issues.push({
              Path: `${basePath}.Target.RootTagID`,
              Message: `Tag target for output '${out.Name}' requires a RootTagID.`,
              FixRecommendation: 'Specify the root tag UUID to constrain tag creation/matching to a valid taxonomy subtree.',
              Severity: 'error',
            });
          }
        }
      }

      if (out.FeatureKind !== undefined) {
        const validFeatureKinds: ReadonlyArray<string> = ['numeric', 'categorical', 'embedding', 'llm-derived', 'decision-derived'];
        if (!validFeatureKinds.includes(out.FeatureKind)) {
          issues.push({
            Path: `${basePath}.FeatureKind`,
            Message: `Output '${out.Name}' has invalid FeatureKind '${out.FeatureKind}'.`,
            FixRecommendation: `Specify one of: ${validFeatureKinds.join(', ')}.`,
            Severity: 'error',
          });
        }
      }

      // A result path names a property of the result: "$." or "$[" after the root, never "$" alone or "$name"
      if (out.ConfidenceRef !== undefined && (typeof out.ConfidenceRef !== 'string' || !/^\$(\.|\[)./.test(out.ConfidenceRef))) {
        issues.push({
          Path: `${basePath}.ConfidenceRef`,
          Message: `Output '${out.Name}' has an invalid ConfidenceRef '${String(out.ConfidenceRef)}'.`,
          FixRecommendation: 'Use a result path such as "$.confidence" or "$.items[0].confidence".',
          Severity: 'error',
        });
      }

      issues.push(...ConfidenceFloor.Validate(out, basePath, isLLMPipeline, spec.Outputs.length));

      // The validator writes each item's canonical value back at ItemRef, so it must be one property of the item
      const itemRef = out.Constraint && (out.Constraint.Type === 'enum' || out.Constraint.Type === 'lookup') ? out.Constraint.ItemRef : undefined;
      if (itemRef !== undefined && !/^\$\.[A-Za-z0-9_]+$/.test(itemRef)) {
        issues.push({
          Path: `${basePath}.Constraint.ItemRef`,
          Message: `Output '${out.Name}' has an ItemRef '${itemRef}' that is not one property of the item.`,
          FixRecommendation: 'Use one property of each item, such as "$.JobFunctionID".',
          Severity: 'error',
        });
      }



      // Constraint bounds validation
      if (out.Constraint) {
        if (out.Constraint.Type === 'enum') {
          if (!out.Constraint.FromFieldMetadata && (!out.Constraint.Values || out.Constraint.Values.length === 0)) {
            issues.push({
              Path: `${basePath}.Constraint.Values`,
              Message: `Enum constraint on output '${out.Name}' has no values and FromFieldMetadata is false.`,
              FixRecommendation: 'Provide a list of allowed enum values or set FromFieldMetadata: true.',
              Severity: 'error',
            });
          }
          if (out.Constraint.ValueDescriptions !== undefined) {
            if (
              typeof out.Constraint.ValueDescriptions !== 'object' ||
              out.Constraint.ValueDescriptions === null ||
              Array.isArray(out.Constraint.ValueDescriptions)
            ) {
              issues.push({
                Path: `${basePath}.Constraint.ValueDescriptions`,
                Message: `Enum constraint ValueDescriptions on output '${out.Name}' must be an object mapping enum values to string descriptions.`,
                FixRecommendation: 'Provide an object mapping each allowed value to its description.',
                Severity: 'error',
              });
            }
          }
        } else if (out.Constraint.Type === 'numeric' || out.Constraint.Type === 'money') {
          if (out.Constraint.Min !== undefined && out.Constraint.Max !== undefined && out.Constraint.Min > out.Constraint.Max) {
            issues.push({
              Path: `${basePath}.Constraint.Min`,
              Message: `Numeric/money constraint Min (${out.Constraint.Min}) is greater than Max (${out.Constraint.Max}) on output '${out.Name}'.`,
              FixRecommendation: 'Ensure Min is less than or equal to Max.',
              Severity: 'error',
            });
          }
          if (out.Constraint.Type === 'numeric' && out.Constraint.Levels !== undefined) {
            if (
              !Array.isArray(out.Constraint.Levels) ||
              out.Constraint.Levels.length < 2 ||
              out.Constraint.Levels.length > 10 ||
              out.Constraint.Levels.some(l => typeof l !== 'string' || l.trim().length === 0)
            ) {
              issues.push({
                Path: `${basePath}.Constraint.Levels`,
                Message: `Numeric constraint Levels on output '${out.Name}' must be an array of 2 to 10 non-empty strings.`,
                FixRecommendation: 'Provide between 2 and 10 level descriptions, e.g. ["Low", "Medium", "High"].',
                Severity: 'error',
              });
            }
          }
        } else if (out.Constraint.Type === 'boolean') {
          if (out.Constraint.Threshold !== undefined) {
            if (typeof out.Constraint.Threshold !== 'number' || isNaN(out.Constraint.Threshold) || out.Constraint.Threshold < 0 || out.Constraint.Threshold > 1) {
              issues.push({
                Path: `${basePath}.Constraint.Threshold`,
                Message: `Boolean constraint Threshold on output '${out.Name}' must be a number between 0 and 1.`,
                FixRecommendation: 'Provide a number between 0 and 1, or omit to default to 0.5.',
                Severity: 'error',
              });
            }
          }
        }

        if (out.Constraint.OnViolation === 'coerce-to-other' && out.Constraint.Type !== 'enum') {
          issues.push({
            Path: `${basePath}.Constraint.OnViolation`,
            Message: `Violation policy 'coerce-to-other' is only valid for 'enum' constraints, but output '${out.Name}' has constraint type '${out.Constraint.Type}'.`,
            FixRecommendation: "Use 'fail' or 'null' for non-enum constraints, or change constraint type to 'enum'.",
            Severity: 'error',
          });
        }
      }
    }
  }

  return issues;
}

/**
 * PipelineType is optional, but when a spec names one it must be a non-empty string. The spec is
 * parsed from JSON, so the value is read as `unknown` and narrowed. A JSON `null` counts as absent,
 * as it does where the processor resolves the type.
 */
function validatePipelineType(spec: DataFeatureSpec): SpecValidationIssue | null {
  const pipelineType: unknown = spec.PipelineType;
  if (pipelineType === undefined || pipelineType === null) {
    return null;
  }
  if (typeof pipelineType === 'string' && pipelineType.trim().length > 0) {
    return null;
  }
  return {
    Path: 'PipelineType',
    Message: 'DataFeatureSpec PipelineType, when present, must be a non-empty string.',
    FixRecommendation: 'Name an MJ: Feature Pipeline Types row (for example "LLM"), or remove PipelineType to use LLM.',
    Severity: 'error',
  };
}

/**
 * Escalation is optional. When a spec names one, the pipeline must be a Decision pipeline, the target
 * pipeline must be named, and the floor must lie strictly between 0 and 1. The spec is parsed from
 * JSON, so each value is read as `unknown` and narrowed; a JSON `null` counts as absent. This stays
 * pure: it does not load the target pipeline, which the processor checks when a record first escalates.
 */
function validateEscalation(spec: DataFeatureSpec): SpecValidationIssue[] {
  const escalation = spec.Escalation;
  if (escalation === undefined || escalation === null) {
    return [];
  }
  if (typeof escalation !== 'object' || Array.isArray(escalation)) {
    return [{
      Path: 'Escalation',
      Message: 'DataFeatureSpec Escalation, when present, must be an object with PipelineID and BelowConfidence.',
      FixRecommendation: 'Set Escalation to { "PipelineID": "<LLM pipeline ID>", "BelowConfidence": 0.7 }, or remove it.',
      Severity: 'error',
    }];
  }
  const issues: SpecValidationIssue[] = [];
  if (!IsDecisionPipelineType(spec.PipelineType)) {
    issues.push(escalationOnNonDecisionIssue(spec.PipelineType));
  }
  const pipelineID: unknown = escalation.PipelineID;
  if (typeof pipelineID !== 'string' || pipelineID.trim().length === 0) {
    issues.push({
      Path: 'Escalation.PipelineID',
      Message: 'DataFeatureSpec Escalation.PipelineID is required: it names the LLM Feature Pipeline that borderline records escalate to.',
      FixRecommendation: 'Set Escalation.PipelineID to the MJ: Record Processes ID of an LLM Feature Pipeline on the same entity, or remove Escalation.',
      Severity: 'error',
    });
  }
  // The spec is parsed JSON: a floor of the wrong type is reported here, not trusted to be a number
  const floor: unknown = escalation.BelowConfidence;
  if (typeof floor !== 'number' || !Number.isFinite(floor) || floor <= 0 || floor >= 1) {
    issues.push({
      Path: 'Escalation.BelowConfidence',
      Message: `DataFeatureSpec Escalation.BelowConfidence must be a number greater than 0 and less than 1, but is ${describeFloor(floor)}.`,
      FixRecommendation: 'Set the confidence floor between 0 and 1 (for example 0.7). A record escalates when any output\'s confidence is below it.',
      Severity: 'error',
    });
  }
  return issues;
}

/** `Context.RecordAsUserMessage`, when present, is a boolean; `true` needs an LLM pipeline and `Context.Fields`. */
function validateRecordAsUserMessage(spec: DataFeatureSpec): SpecValidationIssue[] {
  // The spec is parsed JSON: a flag of the wrong type is reported here, not trusted to be a boolean
  const flag: unknown = spec.Context?.RecordAsUserMessage;
  if (flag === undefined) {
    return [];
  }
  const path = 'Context.RecordAsUserMessage';
  if (typeof flag !== 'boolean') {
    return [{ Path: path, Message: 'Context.RecordAsUserMessage must be true or false.', FixRecommendation: 'Use true to send the record\'s context fields as the user message, or remove it.', Severity: 'error' }];
  }
  if (!flag) {
    return [];
  }
  const issues: SpecValidationIssue[] = [];
  // A PipelineType that is not a string is reported by validatePipelineType; here it is simply not the LLM type
  const pipelineType: unknown = spec.PipelineType;
  if (!((pipelineType === undefined || pipelineType === null || typeof pipelineType === 'string') && IsLLMPipelineType(spec.PipelineType))) {
    issues.push({ Path: path, Message: 'Context.RecordAsUserMessage is only honoured by an LLM pipeline, which builds the prompt\'s messages.', FixRecommendation: 'Remove Context.RecordAsUserMessage, or make the pipeline an LLM pipeline.', Severity: 'error' });
  }
  if (!spec.Context?.Fields || spec.Context.Fields.length === 0) {
    issues.push({ Path: path, Message: 'Context.RecordAsUserMessage needs Context.Fields: they are the values the user message carries.', FixRecommendation: 'List the record fields to send in Context.Fields.', Severity: 'error' });
  }
  return issues;
}

/** An Activation names its golden-set test, a known metric and a threshold in (0, 1] (a JSON `null` is reported). */
function validateActivation(spec: DataFeatureSpec): SpecValidationIssue[] {
  const a = spec.Activation;
  if (a === undefined) {
    return [];
  }
  const issues: SpecValidationIssue[] = [];
  if (!a || typeof a.GoldenSetTestID !== 'string' || a.GoldenSetTestID.trim() === '') {
    issues.push({ Path: 'Activation.GoldenSetTestID', Message: 'Activation needs the ID of its golden-set MJ: Tests row.', FixRecommendation: 'Set Activation.GoldenSetTestID, or remove Activation.', Severity: 'error' });
  }
  if (!a || !ACTIVATION_METRICS.includes(a.Metric)) {
    issues.push({ Path: 'Activation.Metric', Message: `Activation.Metric must be one of ${ACTIVATION_METRICS.join(', ')}.`, FixRecommendation: "Use 'accuracy'.", Severity: 'error' });
  }
  if (!a || typeof a.Threshold !== 'number' || !(a.Threshold > 0 && a.Threshold <= 1)) {
    issues.push({ Path: 'Activation.Threshold', Message: 'Activation.Threshold must be greater than 0 and at most 1.', FixRecommendation: 'For example 0.9.', Severity: 'error' });
  }
  return issues;
}

/** Unattended, when present, is an object whose fields are booleans. */
function validateUnattended(spec: DataFeatureSpec): SpecValidationIssue[] {
  const u = spec.Unattended;
  if (u === undefined) {
    return [];
  }
  if (!u || typeof u !== 'object') {
    return [{ Path: 'Unattended', Message: 'Unattended must be an object.', FixRecommendation: 'Set { "AutoEvaluate": false } or { "AutoBackfill": false } to opt out, or remove Unattended.', Severity: 'error' }];
  }
  const issues: SpecValidationIssue[] = [];
  if (u.AutoEvaluate !== undefined && typeof u.AutoEvaluate !== 'boolean') {
    issues.push({ Path: 'Unattended.AutoEvaluate', Message: 'Unattended.AutoEvaluate must be true or false.', FixRecommendation: 'Use false to opt out of the steward\'s golden-set evaluation, or remove the field.', Severity: 'error' });
  }
  if (u.AutoBackfill !== undefined && typeof u.AutoBackfill !== 'boolean') {
    issues.push({ Path: 'Unattended.AutoBackfill', Message: 'Unattended.AutoBackfill must be true or false.', FixRecommendation: 'Use false to opt out of the steward\'s backfill, or remove the field.', Severity: 'error' });
  }
  return issues;
}

/** PIIProtection, when present, must be a plain object with valid profile, threshold, and flag types. */
function validatePIIProtection(spec: DataFeatureSpec): SpecValidationIssue[] {
  const pii = spec.PIIProtection;
  if (pii === undefined || pii === null) {
    return [];
  }
  if (typeof pii !== 'object' || Array.isArray(pii)) {
    return [{
      Path: 'PIIProtection',
      Message: 'DataFeatureSpec PIIProtection, when present, must be an object.',
      FixRecommendation: 'Configure PIIProtection as an object (e.g., { "Profile": "StructuredPII" }) or remove it.',
      Severity: 'error',
    }];
  }
  const issues: SpecValidationIssue[] = [];
  if (pii.Profile !== undefined && !VALID_PII_PROFILES.includes(pii.Profile)) {
    issues.push({
      Path: 'PIIProtection.Profile',
      Message: `PIIProtection.Profile must be one of ${VALID_PII_PROFILES.join(', ')}.`,
      FixRecommendation: "Use 'StructuredPII', 'CredentialsOnly', 'EnterpriseNER', 'HIPAA_SafeHarbor', or 'PCIDSS'.",
      Severity: 'error',
    });
  }
  if (pii.EntityTypes !== undefined) {
    if (!Array.isArray(pii.EntityTypes)) {
      issues.push({
        Path: 'PIIProtection.EntityTypes',
        Message: 'PIIProtection.EntityTypes must be an array of valid PIIEntityType names.',
        FixRecommendation: `Provide an array of valid PIIEntityType strings (${VALID_BUILT_IN_PII_ENTITY_TYPES.join(', ')}) or 'CUSTOM:<NAME>'.`,
        Severity: 'error',
      });
    } else {
      const invalidTypes = pii.EntityTypes.filter((e) => !isValidPIIEntityTypeSpecValue(e));
      if (invalidTypes.length > 0) {
        issues.push({
          Path: 'PIIProtection.EntityTypes',
          Message: `PIIProtection.EntityTypes contains unrecognized entity type(s): ${invalidTypes.map((e) => `'${String(e)}'`).join(', ')}.`,
          FixRecommendation: `Use valid PIIEntityType values (${VALID_BUILT_IN_PII_ENTITY_TYPES.join(', ')}) or 'CUSTOM:<NAME>'.`,
          Severity: 'error',
        });
      }
    }
  }
  if (pii.ScoreThreshold !== undefined) {
    const threshold: unknown = pii.ScoreThreshold;
    if (typeof threshold !== 'number' || !Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
      issues.push({
        Path: 'PIIProtection.ScoreThreshold',
        Message: 'PIIProtection.ScoreThreshold must be a finite number between 0 and 1.',
        FixRecommendation: 'Set ScoreThreshold to a value in [0, 1] (for example 0.70) or omit it.',
        Severity: 'error',
      });
    }
  }
  if (pii.EnableStage2 !== undefined && typeof pii.EnableStage2 !== 'boolean') {
    issues.push({
      Path: 'PIIProtection.EnableStage2',
      Message: 'PIIProtection.EnableStage2 must be true or false.',
      FixRecommendation: 'Set EnableStage2 to true or false, or omit it.',
      Severity: 'error',
    });
  } else if (pii.EnableStage2 === false) {
    if (pii.Profile !== undefined && STAGE2_REQUIRED_PII_PROFILES.has(pii.Profile)) {
      issues.push({
        Path: 'PIIProtection.EnableStage2',
        Message: `PIIProtection.EnableStage2 cannot be false when Profile is '${pii.Profile}', which requires Stage-2 semantic/fail-closed detection.`,
        FixRecommendation: "Remove EnableStage2: false so the profile default applies, or select 'StructuredPII' or 'CredentialsOnly'.",
        Severity: 'error',
      });
    }
    if (
      Array.isArray(pii.EntityTypes) &&
      pii.EntityTypes.some((e) => {
        if (typeof e !== 'string') return false;
        const upper = e.trim().toUpperCase();
        return STAGE2_SEMANTIC_PII_ENTITY_TYPES.has(upper) || upper.startsWith('CUSTOM:');
      })
    ) {
      issues.push({
        Path: 'PIIProtection.EnableStage2',
        Message: 'PIIProtection.EnableStage2 cannot be false when EntityTypes includes semantic Stage-2 categories.',
        FixRecommendation: 'Remove EnableStage2: false or remove semantic entity types from PIIProtection.EntityTypes.',
        Severity: 'error',
      });
    }
  }
  if (pii.AllowList !== undefined) {
    if (!Array.isArray(pii.AllowList) || pii.AllowList.some((item) => typeof item !== 'string')) {
      issues.push({
        Path: 'PIIProtection.AllowList',
        Message: 'PIIProtection.AllowList must be an array of strings.',
        FixRecommendation: 'Provide literal safe terms as an array of strings, or omit AllowList.',
        Severity: 'error',
      });
    }
  }
  if (pii.RehydrateOutputs !== undefined && typeof pii.RehydrateOutputs !== 'boolean') {
    issues.push({
      Path: 'PIIProtection.RehydrateOutputs',
      Message: 'PIIProtection.RehydrateOutputs must be true or false.',
      FixRecommendation: 'Set RehydrateOutputs to true or false, or omit it.',
      Severity: 'error',
    });
  }
  return issues;
}

/** Renders an invalid floor for a message: numbers as written (NaN too), anything else as JSON, and absence as "missing". */
function describeFloor(floor: unknown): string {
  if (floor === undefined) {
    return 'missing';
  }
  return typeof floor === 'number' ? String(floor) : JSON.stringify(floor);
}

/** The issue for an Escalation on a pipeline whose type is not Decision. */
function escalationOnNonDecisionIssue(pipelineType: unknown): SpecValidationIssue {
  const typeName = typeof pipelineType === 'string' && pipelineType.trim().length > 0 ? pipelineType.trim() : LLM_PIPELINE_TYPE;
  return {
    Path: 'Escalation',
    Message: `DataFeatureSpec Escalation is only valid on a Decision pipeline, but this pipeline's type is '${typeName}'.`,
    FixRecommendation: `Remove Escalation, or set PipelineType to '${DECISION_PIPELINE_TYPE}'.`,
    Severity: 'error',
  };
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
          fix: `Change the target column to a numeric type (decimal/int/float) or adjust the output constraint.`,
        };
      }
      break;
    case 'boolean':
      if (normType !== 'boolean') {
        return {
          message: `Boolean constraint applied to non-boolean column '${fieldName}' (TSType is '${fieldTSType}').`,
          fix: `Change the target column to a bit/boolean type or adjust the output constraint.`,
        };
      }
      break;
    case 'date':
      if (normType !== 'date' && !normType.includes('date')) {
        return {
          message: `Date constraint applied to non-date column '${fieldName}' (TSType is '${fieldTSType}').`,
          fix: `Change the target column to a datetimeoffset/date type or adjust the output constraint.`,
        };
      }
      break;
  }
  return null;
}

/**
 * Resolves an output's constraint against field metadata.
 * Materializes FromFieldMetadata into concrete allowed values.
 */
export function ResolveConstraint(
  output: DataFeatureOutput,
  field?: FieldMetadataStub
): ResolvedConstraint | null {
  const c = output.Constraint;

  // 1. Explicit constraint
  if (c) {
    if (c.Type === 'enum') {
      let allowedValues = c.Values ?? [];
      const valueDescriptions: Record<string, string> = { ...(c.ValueDescriptions ?? {}) };
      if (c.FromFieldMetadata && field?.EntityFieldValues && field.EntityFieldValues.length > 0) {
        allowedValues = field.EntityFieldValues.map(v => v.Value);
        for (const efv of field.EntityFieldValues) {
          if (efv.Description && !valueDescriptions[efv.Value]) {
            valueDescriptions[efv.Value] = efv.Description;
          }
        }
      }
      return {
        Type: 'enum',
        OnViolation: c.OnViolation,
        AllowedValues: allowedValues,
        ValueDescriptions: Object.keys(valueDescriptions).length > 0 ? valueDescriptions : undefined,
        ItemRef: c.ItemRef,
      };
    }
    if (c.Type === 'numeric') {
      return {
        Type: 'numeric',
        OnViolation: c.OnViolation,
        Min: c.Min,
        Max: c.Max,
        Integer: c.Integer,
        Levels: c.Levels,
      };
    }
    if (c.Type === 'money') {
      return {
        Type: 'money',
        OnViolation: c.OnViolation,
        Min: c.Min,
        Max: c.Max,
        CurrencyCode: c.CurrencyCode,
      };
    }
    if (c.Type === 'date') {
      return {
        Type: 'date',
        OnViolation: c.OnViolation,
        MinDate: c.Min,
        MaxDate: c.Max,
      };
    }
    if (c.Type === 'boolean') {
      return {
        Type: 'boolean',
        OnViolation: c.OnViolation,
        Threshold: c.Threshold,
      };
    }
    if (c.Type === 'lookup') {
      return {
        Type: 'lookup',
        OnViolation: c.OnViolation,
        RelatedEntityName: c.Entity ?? field?.RelatedEntity,
        LookupMatchField: c.MatchField ?? (output.Target?.Mode === 'field' ? output.Target.LookupMatchField : undefined) ?? 'Name',
        DisplayFields: c.DisplayFields,
        Filter: c.Filter,
        ItemRef: c.ItemRef,
      };
    }
    if (c.Type === 'freetext') {
      return {
        Type: 'freetext',
        OnViolation: c.OnViolation ?? 'null',
        MaxLength: c.MaxLength,
      };
    }
  }

  // 2. Implicit constraint derived from field metadata if target is Mode: 'field'
  if (output.Target?.Mode === 'field' && field) {
    if (field.EntityFieldValues && field.EntityFieldValues.length > 0) {
      const valueDescriptions: Record<string, string> = {};
      for (const efv of field.EntityFieldValues) {
        if (efv.Description) {
          valueDescriptions[efv.Value] = efv.Description;
        }
      }
      return {
        Type: 'enum',
        OnViolation: 'fail',
        AllowedValues: field.EntityFieldValues.map(v => v.Value),
        ValueDescriptions: Object.keys(valueDescriptions).length > 0 ? valueDescriptions : undefined,
      };
    }
    if (field.TSType === 'boolean') {
      return {
        Type: 'boolean',
        OnViolation: 'fail',
      };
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

  const lines: string[] = [];
  lines.push('### OUTPUT CONSTRAINTS & FORMATTING INSTRUCTIONS');
  lines.push('You MUST adhere to the following output value constraints:');

  for (const out of outputs) {
    const resolved = resolvedConstraints?.get(out.Name) ?? ResolveConstraint(out);
    lines.push(`- **${out.Name}** (${out.Ref}):`);

    if (!resolved) {
      lines.push(`  Provide the computed value for '${out.Name}'.`);
      continue;
    }

    switch (resolved.Type) {
      case 'enum':
        if (resolved.AllowedValues && resolved.AllowedValues.length > 0) {
          // Without ItemRef the line is unchanged, so an existing enum pipeline keeps its prompt version hash
          lines.push(resolved.ItemRef
            ? `  For each item, ${resolved.ItemRef} MUST be exactly one of the following values:`
            : `  Allowed values (MUST be exactly one of the following):`);
          for (const val of resolved.AllowedValues) {
            lines.push(`  * "${val}"`);
          }
        } else {
          lines.push(`  Must be a valid categorical value.`);
        }
        break;
      case 'numeric':
        {
          const parts: string[] = [];
          if (resolved.Integer) parts.push('integer');
          if (resolved.Min !== undefined && resolved.Max !== undefined) {
            parts.push(`between ${resolved.Min} and ${resolved.Max}`);
          } else if (resolved.Min !== undefined) {
            parts.push(`greater than or equal to ${resolved.Min}`);
          } else if (resolved.Max !== undefined) {
            parts.push(`less than or equal to ${resolved.Max}`);
          }
          lines.push(`  Numeric value${parts.length > 0 ? ` (${parts.join(', ')})` : ''}.`);
        }
        break;
      case 'money':
        {
          const parts: string[] = [];
          if (resolved.CurrencyCode) parts.push(`currency: ${resolved.CurrencyCode}`);
          if (resolved.Min !== undefined && resolved.Max !== undefined) {
            parts.push(`between ${resolved.Min} and ${resolved.Max}`);
          } else if (resolved.Min !== undefined) {
            parts.push(`>= ${resolved.Min}`);
          } else if (resolved.Max !== undefined) {
            parts.push(`<= ${resolved.Max}`);
          }
          lines.push(`  Monetary amount${parts.length > 0 ? ` (${parts.join(', ')})` : ''}.`);
        }
        break;
      case 'boolean':
        lines.push(`  Boolean value: true or false.`);
        break;
      case 'date':
        lines.push(`  Date value in ISO-8601 format (YYYY-MM-DD or YYYY-MM-DDTHH:mm:ssZ).`);
        break;
      case 'lookup':
        // The loaded rows are the taxonomy: the model sees every allowed value, with its display text when it has one
        if (resolved.AllowedValues && resolved.AllowedValues.length > 0) {
          lines.push(`  ${resolved.ItemRef ? `For each item, ${resolved.ItemRef} MUST` : 'MUST'} be exactly one of the following values:`);
          for (const val of resolved.AllowedValues) {
            const display = resolved.ValueDisplays?.[val];
            lines.push(display ? `  * "${val}" — ${display}` : `  * "${val}"`);
          }
        } else {
          lines.push(`  Must match an existing ${resolved.RelatedEntityName || 'record'} by ${resolved.LookupMatchField || 'Name'}.`);
        }
        break;
      case 'freetext':
        if (resolved.MaxLength) {
          lines.push(`  Free-form text with maximum length of ${resolved.MaxLength} characters.`);
        } else {
          lines.push(`  Free-form text.`);
        }
        break;
    }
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
