import type {
  MJSplitTestAssignmentEntity,
  MJSplitTestEntity_ISplitTestAudienceSource,
  MJSplitTestEntity_ISplitTestGoalConfiguration,
  MJSplitTestEntity_ISplitTestVariantConfiguration,
  MJSplitTestGoalEntity,
} from '@memberjunction/core-entities';
import type {
  SplitTestJsonObject,
  SplitTestJsonValue,
  SplitTestSubjectRef,
} from '@memberjunction/split-tests-client';

import { ParseSplitTestBanditConfig, SPLIT_TEST_BANDIT_CONFIG_KEYS } from '../BanditConfig';
import type {
  CreateSplitTestGoalInput,
  CreateSplitTestVariantInput,
  SplitTestBanditConfig,
  SplitTestConfigurationInput,
} from '../types';

/** Unvalidated value passed into Split Tests action parameter parsers and output slots. */
export type RawActionParamValue = SplitTestJsonValue | Date | object | undefined;

/** Outcome returned by runtime action parameter validators. */
export type ParamValidationResult<T> =
  | { Ok: true; Value: T }
  | { Ok: false; Error: string };

const ALLOWED_SUBJECT_KINDS: readonly MJSplitTestAssignmentEntity['SubjectKind'][] = [
  'Principal',
  'User',
  'Visitor',
];

const ALLOWED_GOAL_KINDS: readonly MJSplitTestGoalEntity['GoalKind'][] = [
  'Comms Activity',
  'Engagement Event',
  'Entity Condition',
  'Manual',
];

const ALLOWED_GOAL_ROLES: readonly MJSplitTestGoalEntity['GoalRole'][] = ['Guardrail', 'Primary', 'Secondary'];
const ALLOWED_GOAL_DIRECTIONS: readonly MJSplitTestGoalEntity['Direction'][] = ['Maximize', 'Minimize'];
const ALLOWED_AUDIENCE_KINDS: readonly MJSplitTestEntity_ISplitTestAudienceSource['Kind'][] = [
  'adhoc',
  'list',
  'view',
];

function isPlainObject(value: RawActionParamValue): value is SplitTestJsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Date);
}

function asOptionalNonEmptyString(
  value: RawActionParamValue,
  label: string,
): ParamValidationResult<string | undefined> {
  if (value === undefined || value === null) {
    return { Ok: true, Value: undefined };
  }
  if (typeof value !== 'string') {
    return { Ok: false, Error: `${label} must be a string.` };
  }
  const trimmed = value.trim();
  return { Ok: true, Value: trimmed.length > 0 ? trimmed : undefined };
}

function asOptionalFiniteNumber(
  value: RawActionParamValue,
  label: string,
): ParamValidationResult<number | undefined> {
  if (value === undefined || value === null) {
    return { Ok: true, Value: undefined };
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return { Ok: false, Error: `${label} must be a finite number.` };
  }
  return { Ok: true, Value: value };
}

function asOptionalBoolean(
  value: RawActionParamValue,
  label: string,
): ParamValidationResult<boolean | undefined> {
  if (value === undefined || value === null) {
    return { Ok: true, Value: undefined };
  }
  if (typeof value !== 'boolean') {
    return { Ok: false, Error: `${label} must be a boolean.` };
  }
  return { Ok: true, Value: value };
}

/**
 * Parses a raw action parameter value that may already be an object/array or a JSON string.
 */
export function ParseRawJsonValue(
  raw: RawActionParamValue,
  paramName: string,
): ParamValidationResult<RawActionParamValue> {
  if (raw === undefined || raw === null) {
    return { Ok: true, Value: undefined };
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      return { Ok: true, Value: undefined };
    }
    try {
      const parsed: RawActionParamValue = JSON.parse(trimmed);
      return { Ok: true, Value: parsed };
    } catch {
      return { Ok: false, Error: `Parameter '${paramName}' is not valid JSON.` };
    }
  }
  return { Ok: true, Value: raw };
}

/** Validates a parsed `Variants` action parameter before passing it to `SplitTestEngine`. */
export function ValidateVariantsParam(
  raw: RawActionParamValue,
): ParamValidationResult<CreateSplitTestVariantInput[]> {
  if (!Array.isArray(raw) || raw.length === 0) {
    return { Ok: false, Error: "Parameter 'Variants' must be a non-empty JSON array of variant definitions." };
  }
  const variants: CreateSplitTestVariantInput[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!isPlainObject(item)) {
      return { Ok: false, Error: `Variants[${i}] must be a JSON object.` };
    }
    const key = typeof item['VariantKey'] === 'string' ? item['VariantKey'].trim() : '';
    const name = typeof item['Name'] === 'string' ? item['Name'].trim() : '';
    if (!key) {
      return { Ok: false, Error: `Variants[${i}].VariantKey must be a non-empty string.` };
    }
    if (!name) {
      return { Ok: false, Error: `Variants[${i}].Name must be a non-empty string.` };
    }
    const isControl = asOptionalBoolean(item['IsControl'], `Variants[${i}].IsControl`);
    if (!isControl.Ok) return isControl;
    const isHoldout = asOptionalBoolean(item['IsHoldout'], `Variants[${i}].IsHoldout`);
    if (!isHoldout.Ok) return isHoldout;
    const trafficWeight = asOptionalFiniteNumber(item['TrafficWeight'], `Variants[${i}].TrafficWeight`);
    if (!trafficWeight.Ok) return trafficWeight;
    const fixedCount = asOptionalFiniteNumber(item['FixedCount'], `Variants[${i}].FixedCount`);
    if (!fixedCount.Ok) return fixedCount;
    const predictedScore = asOptionalFiniteNumber(item['PredictedScore'], `Variants[${i}].PredictedScore`);
    if (!predictedScore.Ok) return predictedScore;
    const alphaPrior = asOptionalFiniteNumber(item['AlphaPrior'], `Variants[${i}].AlphaPrior`);
    if (!alphaPrior.Ok) return alphaPrior;
    const betaPrior = asOptionalFiniteNumber(item['BetaPrior'], `Variants[${i}].BetaPrior`);
    if (!betaPrior.Ok) return betaPrior;

    const rawConfig = item['Configuration'];
    if (rawConfig !== undefined && rawConfig !== null && !isPlainObject(rawConfig)) {
      return { Ok: false, Error: `Variants[${i}].Configuration must be a JSON object.` };
    }
    if (isPlainObject(rawConfig) && rawConfig['aiOverride'] !== undefined && rawConfig['aiOverride'] !== null) {
      return {
        Ok: false,
        Error: `Variants[${i}].Configuration.aiOverride is reserved for authorized AI-canary server operations.`,
      };
    }
    const config: MJSplitTestEntity_ISplitTestVariantConfiguration | null | undefined =
      rawConfig === undefined || rawConfig === null
        ? null
        : buildVariantConfig(rawConfig);

    variants.push({
      VariantKey: key,
      Name: name,
      IsControl: isControl.Value,
      IsHoldout: isHoldout.Value,
      TrafficWeight: trafficWeight.Value,
      FixedCount: fixedCount.Value ?? null,
      PredictedScore: predictedScore.Value ?? null,
      AlphaPrior: alphaPrior.Value ?? null,
      BetaPrior: betaPrior.Value ?? null,
      Configuration: config,
    });
  }
  return { Ok: true, Value: variants };
}

function buildVariantConfig(raw: SplitTestJsonObject): MJSplitTestEntity_ISplitTestVariantConfiguration {
  return {
    Payload: isPlainObject(raw['Payload']) ? raw['Payload'] : undefined,
    TemplateID: typeof raw['TemplateID'] === 'string' ? raw['TemplateID'] : undefined,
    SubjectOverride: typeof raw['SubjectOverride'] === 'string' ? raw['SubjectOverride'] : undefined,
    PromptID: typeof raw['PromptID'] === 'string' ? raw['PromptID'] : undefined,
    PageVersionID: typeof raw['PageVersionID'] === 'string' ? raw['PageVersionID'] : undefined,
    Custom: isPlainObject(raw['Custom']) ? raw['Custom'] : undefined,
  };
}

/** Validates a parsed `Goals` action parameter before passing it to `SplitTestEngine`. */
export function ValidateGoalsParam(raw: RawActionParamValue): ParamValidationResult<CreateSplitTestGoalInput[]> {
  if (!Array.isArray(raw)) {
    return { Ok: false, Error: "Parameter 'Goals' must be a JSON array of goal definitions." };
  }
  const goals: CreateSplitTestGoalInput[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!isPlainObject(item)) {
      return { Ok: false, Error: `Goals[${i}] must be a JSON object.` };
    }
    const name = typeof item['Name'] === 'string' ? item['Name'].trim() : '';
    if (!name) {
      return { Ok: false, Error: `Goals[${i}].Name must be a non-empty string.` };
    }
    const goalKind = ALLOWED_GOAL_KINDS.find((k) => k === item['GoalKind']);
    if (!goalKind) {
      return {
        Ok: false,
        Error: `Goals[${i}].GoalKind must be one of: ${ALLOWED_GOAL_KINDS.join(', ')}.`,
      };
    }
    let goalRole: MJSplitTestGoalEntity['GoalRole'] | undefined;
    if (item['GoalRole'] !== undefined && item['GoalRole'] !== null) {
      goalRole = ALLOWED_GOAL_ROLES.find((r) => r === item['GoalRole']);
      if (!goalRole) {
        return {
          Ok: false,
          Error: `Goals[${i}].GoalRole must be one of: ${ALLOWED_GOAL_ROLES.join(', ')}.`,
        };
      }
    }
    let direction: MJSplitTestGoalEntity['Direction'] | undefined;
    if (item['Direction'] !== undefined && item['Direction'] !== null) {
      direction = ALLOWED_GOAL_DIRECTIONS.find((d) => d === item['Direction']);
      if (!direction) {
        return {
          Ok: false,
          Error: `Goals[${i}].Direction must be one of: ${ALLOWED_GOAL_DIRECTIONS.join(', ')}.`,
        };
      }
    }
    const threshold = asOptionalFiniteNumber(item['GuardrailKillThreshold'], `Goals[${i}].GuardrailKillThreshold`);
    if (!threshold.Ok) return threshold;

    const rawConfig = item['Configuration'];
    if (rawConfig !== undefined && rawConfig !== null && !isPlainObject(rawConfig)) {
      return { Ok: false, Error: `Goals[${i}].Configuration must be a JSON object.` };
    }
    if (
      isPlainObject(rawConfig) &&
      (rawConfig['managedBy'] === 'AIExperimentScoring' ||
        (rawConfig['oracleScoring'] !== undefined && rawConfig['oracleScoring'] !== null) ||
        (isPlainObject(rawConfig['Custom']) && rawConfig['Custom']['ManagedBy'] === 'AIExperimentScoring'))
    ) {
      return {
        Ok: false,
        Error: `Goals[${i}].Configuration.managedBy/oracleScoring is reserved for authorized AI-canary server operations.`,
      };
    }
    const config: MJSplitTestEntity_ISplitTestGoalConfiguration | null =
      rawConfig === undefined || rawConfig === null
        ? null
        : buildGoalConfig(rawConfig);

    goals.push({
      Name: name,
      GoalKind: goalKind,
      GoalRole: goalRole,
      Direction: direction,
      GuardrailKillThreshold: threshold.Value ?? null,
      Configuration: config,
    });
  }
  return { Ok: true, Value: goals };
}

function buildGoalConfig(raw: SplitTestJsonObject): MJSplitTestEntity_ISplitTestGoalConfiguration {
  return {
    EventType: typeof raw['EventType'] === 'string' ? raw['EventType'] : undefined,
    Channel: typeof raw['Channel'] === 'string' ? raw['Channel'] : undefined,
    SourceEntityID: typeof raw['SourceEntityID'] === 'string' ? raw['SourceEntityID'] : undefined,
    SourceRecordID: typeof raw['SourceRecordID'] === 'string' ? raw['SourceRecordID'] : undefined,
    CommsEventType: typeof raw['CommsEventType'] === 'string' ? raw['CommsEventType'] : undefined,
    EntityName: typeof raw['EntityName'] === 'string' ? raw['EntityName'] : undefined,
    EntityFilter: typeof raw['EntityFilter'] === 'string' ? raw['EntityFilter'] : undefined,
    ValuePropertyPath: typeof raw['ValuePropertyPath'] === 'string' ? raw['ValuePropertyPath'] : undefined,
    Custom: isPlainObject(raw['Custom']) ? raw['Custom'] : undefined,
  };
}

/** Validates a parsed `AudienceSource` action parameter. */
export function ValidateAudienceSourceParam(
  raw: RawActionParamValue,
): ParamValidationResult<MJSplitTestEntity_ISplitTestAudienceSource> {
  if (!isPlainObject(raw)) {
    return { Ok: false, Error: "Parameter 'AudienceSource' must be a JSON object." };
  }
  const kind = ALLOWED_AUDIENCE_KINDS.find((k) => k === raw['Kind']);
  if (!kind) {
    return {
      Ok: false,
      Error: `AudienceSource.Kind must be one of: ${ALLOWED_AUDIENCE_KINDS.join(', ')}.`,
    };
  }
  const entityName = typeof raw['EntityName'] === 'string' ? raw['EntityName'].trim() : '';
  if (!entityName) {
    return { Ok: false, Error: 'AudienceSource.EntityName must be a non-empty string.' };
  }
  const listId = asOptionalNonEmptyString(raw['ListID'], 'AudienceSource.ListID');
  if (!listId.Ok) return listId;
  const viewId = asOptionalNonEmptyString(raw['ViewID'], 'AudienceSource.ViewID');
  if (!viewId.Ok) return viewId;
  const extraFilter = asOptionalNonEmptyString(raw['ExtraFilter'], 'AudienceSource.ExtraFilter');
  if (!extraFilter.Ok) return extraFilter;

  let recordIds: string[] | undefined;
  if (raw['RecordIDs'] !== undefined && raw['RecordIDs'] !== null) {
    if (!Array.isArray(raw['RecordIDs']) || !raw['RecordIDs'].every((v) => typeof v === 'string')) {
      return { Ok: false, Error: 'AudienceSource.RecordIDs must be an array of strings.' };
    }
    recordIds = raw['RecordIDs'];
  }

  return {
    Ok: true,
    Value: {
      Kind: kind,
      EntityName: entityName,
      ListID: listId.Value,
      ViewID: viewId.Value,
      ExtraFilter: extraFilter.Value,
      RecordIDs: recordIds,
    },
  };
}

/**
 * Validates the top-level {@link SplitTestBanditConfig} keys of a `Configuration` object with the
 * same rules `ParseSplitTestBanditConfig` applies at runtime. A key that is present (non-null) but
 * would be dropped by the parser is rejected instead of silently stripped.
 */
function validateBanditConfigKeys(raw: SplitTestJsonObject): ParamValidationResult<SplitTestBanditConfig> {
  const topLevelOnly: SplitTestJsonObject = {};
  for (const key of SPLIT_TEST_BANDIT_CONFIG_KEYS) {
    const value = raw[key];
    if (value !== undefined && value !== null) {
      topLevelOnly[key] = value;
    }
  }
  const parsed = ParseSplitTestBanditConfig(topLevelOnly);
  const out: SplitTestBanditConfig = {};
  for (const key of SPLIT_TEST_BANDIT_CONFIG_KEYS) {
    if (topLevelOnly[key] === undefined) {
      continue;
    }
    if (parsed[key] === undefined) {
      return { Ok: false, Error: `Configuration.${key} has an invalid type or is out of range.` };
    }
    copyBanditKey(out, parsed, key);
  }
  return { Ok: true, Value: out };
}

function copyBanditKey<K extends keyof SplitTestBanditConfig>(
  target: SplitTestBanditConfig,
  source: SplitTestBanditConfig,
  key: K,
): void {
  target[key] = source[key];
}

/** Validates a parsed `Configuration` action parameter for a Split Test. */
export function ValidateSplitTestConfigParam(
  raw: RawActionParamValue,
): ParamValidationResult<SplitTestConfigurationInput> {
  if (!isPlainObject(raw)) {
    return { Ok: false, Error: "Parameter 'Configuration' must be a JSON object." };
  }
  if (raw['aiExperiment'] !== undefined && raw['aiExperiment'] !== null) {
    return {
      Ok: false,
      Error: 'Configuration.aiExperiment is reserved for authorized server operations (Testing.CreateCanaryDraft / Testing.ControlCanary).',
    };
  }
  const floor = asOptionalFiniteNumber(raw['BanditMinWeightFloor'], 'Configuration.BanditMinWeightFloor');
  if (!floor.Ok) return floor;
  const interval = asOptionalFiniteNumber(raw['SnapshotIntervalMinutes'], 'Configuration.SnapshotIntervalMinutes');
  if (!interval.Ok) return interval;
  const predictiveModelId = asOptionalNonEmptyString(raw['PredictiveModelID'], 'Configuration.PredictiveModelID');
  if (!predictiveModelId.Ok) return predictiveModelId;
  const hashSalt = asOptionalNonEmptyString(raw['HashSalt'], 'Configuration.HashSalt');
  if (!hashSalt.Ok) return hashSalt;
  const autoPromote = asOptionalBoolean(raw['AutoPromoteWinner'], 'Configuration.AutoPromoteWinner');
  if (!autoPromote.Ok) return autoPromote;
  const autoKill = asOptionalBoolean(raw['AutoKillOnGuardrailBreach'], 'Configuration.AutoKillOnGuardrailBreach');
  if (!autoKill.Ok) return autoKill;
  if (raw['Custom'] !== undefined && raw['Custom'] !== null && !isPlainObject(raw['Custom'])) {
    return { Ok: false, Error: 'Configuration.Custom must be a JSON object.' };
  }
  const bandit = validateBanditConfigKeys(raw);
  if (!bandit.Ok) return bandit;

  return {
    Ok: true,
    Value: {
      ...bandit.Value,
      BanditMinWeightFloor: floor.Value,
      SnapshotIntervalMinutes: interval.Value,
      PredictiveModelID: predictiveModelId.Value,
      HashSalt: hashSalt.Value,
      AutoPromoteWinner: autoPromote.Value,
      AutoKillOnGuardrailBreach: autoKill.Value,
      Custom: isPlainObject(raw['Custom']) ? raw['Custom'] : undefined,
    },
  };
}

/** Validates a parsed `StratifyByFields` string-array parameter. */
export function ValidateStratifyByFieldsParam(raw: RawActionParamValue): ParamValidationResult<string[]> {
  if (!Array.isArray(raw) || !raw.every((v) => typeof v === 'string' && v.trim().length > 0)) {
    return { Ok: false, Error: "Parameter 'StratifyByFields' must be an array of non-empty field name strings." };
  }
  return { Ok: true, Value: raw.map((v) => v.trim()) };
}

/** Validates a parsed `Subject` action parameter for `Split Tests: Assign Subject`. */
export function ValidateSubjectParam(raw: RawActionParamValue): ParamValidationResult<SplitTestSubjectRef> {
  if (!isPlainObject(raw)) {
    return { Ok: false, Error: "Parameter 'Subject' must be a JSON object." };
  }
  const subjectKind = ALLOWED_SUBJECT_KINDS.find((k) => k === raw['SubjectKind']);
  if (!subjectKind) {
    return {
      Ok: false,
      Error: `Subject.SubjectKind must be one of: ${ALLOWED_SUBJECT_KINDS.join(', ')}.`,
    };
  }
  const entityId = asOptionalNonEmptyString(raw['EntityID'], 'Subject.EntityID');
  if (!entityId.Ok) return entityId;
  const recordId = asOptionalNonEmptyString(raw['RecordID'], 'Subject.RecordID');
  if (!recordId.Ok) return recordId;
  const visitorId = asOptionalNonEmptyString(raw['VisitorID'], 'Subject.VisitorID');
  if (!visitorId.Ok) return visitorId;

  if (subjectKind === 'Visitor' && !visitorId.Value) {
    return { Ok: false, Error: "Subject with SubjectKind 'Visitor' requires a non-empty VisitorID." };
  }
  if (subjectKind === 'Principal' && (!entityId.Value || !recordId.Value)) {
    return { Ok: false, Error: "Subject with SubjectKind 'Principal' requires non-empty EntityID and RecordID." };
  }
  if (subjectKind === 'User' && !recordId.Value) {
    return { Ok: false, Error: "Subject with SubjectKind 'User' requires a non-empty RecordID." };
  }

  return {
    Ok: true,
    Value: {
      SubjectKind: subjectKind,
      EntityID: entityId.Value ?? null,
      RecordID: recordId.Value ?? null,
      VisitorID: visitorId.Value ?? null,
    },
  };
}

/** Validates a parsed `ManualGoalMetrics` action parameter for `Split Tests: Compute Snapshots`. */
export function ValidateManualGoalMetricsParam(
  raw: RawActionParamValue,
): ParamValidationResult<Record<string, { ConversionsCount: number; ValueSum?: number }>> {
  if (!isPlainObject(raw)) {
    return { Ok: false, Error: "Parameter 'ManualGoalMetrics' must be a JSON object." };
  }
  const validated: Record<string, { ConversionsCount: number; ValueSum?: number }> = {};
  for (const [key, entry] of Object.entries(raw)) {
    if (!isPlainObject(entry)) {
      return { Ok: false, Error: `ManualGoalMetrics['${key}'] must be a JSON object.` };
    }
    const conv = entry['ConversionsCount'];
    if (typeof conv !== 'number' || !Number.isInteger(conv) || conv < 0) {
      return { Ok: false, Error: `ManualGoalMetrics['${key}'].ConversionsCount must be a non-negative integer.` };
    }
    const valSum = asOptionalFiniteNumber(entry['ValueSum'], `ManualGoalMetrics['${key}'].ValueSum`);
    if (!valSum.Ok) return valSum;
    validated[key] = {
      ConversionsCount: conv,
      ...(valSum.Value !== undefined ? { ValueSum: valSum.Value } : {}),
    };
  }
  return { Ok: true, Value: validated };
}
