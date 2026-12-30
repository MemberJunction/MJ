import { BaseAction } from '@memberjunction/actions';
import type { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import type { MJSplitTestEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';

import { AssertCanCreateSplitTestConfiguration } from '../aiCanaryGuards';
import { SplitTestEngine } from '../SplitTestEngine';
import type { CreateAndPartitionInput } from '../types';
import {
  ValidateAudienceSourceParam,
  ValidateGoalsParam,
  ValidateSplitTestConfigParam,
  ValidateStratifyByFieldsParam,
  ValidateVariantsParam,
} from './actionParamValidators';
import { BaseSplitTestAction } from './BaseSplitTestAction';

const ALLOWED_TARGET_KINDS: readonly MJSplitTestEntity['TargetKind'][] = [
  'Agent',
  'Checkout',
  'Custom',
  'Email',
  'Form',
  'Page',
  'Prompt',
  'Tour',
];

const ALLOWED_PARTITION_STRATEGIES: readonly MJSplitTestEntity['PartitionStrategy'][] = [
  'Random',
  'Stratified',
  'Thompson Sampling',
  'Upper Confidence Bound',
];

const ALLOWED_ALLOCATION_MODES: readonly MJSplitTestEntity['AllocationMode'][] = [
  'Fixed Count',
  'Percentage',
];

const ALLOWED_STATUSES: readonly MJSplitTestEntity['Status'][] = [
  'Completed',
  'Draft',
  'Killed',
  'Paused',
  'Promoted',
  'Running',
  'Scheduled',
];

type ParamGroupResult<T> = { Ok: true; Value: T } | { Ok: false; Result: ActionResultSimple };

interface ParsedIdentityAndEnumParams {
  Name: string;
  Slug: string;
  TargetKind: MJSplitTestEntity['TargetKind'];
  PartitionStrategy?: MJSplitTestEntity['PartitionStrategy'];
  AllocationMode?: MJSplitTestEntity['AllocationMode'];
  Status?: MJSplitTestEntity['Status'];
}

interface ParsedJsonParams {
  Variants: CreateAndPartitionInput['Variants'];
  Goals?: CreateAndPartitionInput['Goals'];
  AudienceSource?: CreateAndPartitionInput['AudienceSource'];
  Configuration?: CreateAndPartitionInput['Configuration'];
  StratifyByFields?: string[];
}

interface ParsedNumericParams {
  HoldoutPct?: number;
  HoldoutCount?: number;
  AttributionWindowHours?: number;
  MinSampleSizePerVariant?: number;
  ConfidenceThreshold?: number;
}

/**
 * Core Action: `"Split Tests: Create And Partition"`
 *
 * Creates a Split Test, its Variants and Goals, optionally resolves and deterministically
 * stratifies an `AudienceSource`, and writes back materialized variant and holdout `MJ: Lists`.
 */
@RegisterClass(BaseAction, 'Split Tests: Create And Partition')
export class CreateAndPartitionSplitTestAction extends BaseSplitTestAction {
  protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    try {
      const identityRes = this.parseIdentityAndEnumParams(params);
      if (!identityRes.Ok) return identityRes.Result;

      const jsonRes = this.parseJsonParams(params);
      if (!jsonRes.Ok) return jsonRes.Result;

      const numericRes = this.parseNumericParams(params);
      if (!numericRes.Ok) return numericRes.Result;

      const optionsRes = this.ResolveExecutionOptions(params);
      if (!optionsRes.Ok) return optionsRes.Result;

      AssertCanCreateSplitTestConfiguration(jsonRes.Value, optionsRes.Value.ContextUser);

      const result = await SplitTestEngine.Instance.CreateAndPartition(
        {
          ...identityRes.Value,
          ...jsonRes.Value,
          ...numericRes.Value,
          Description: this.GetStringParam(params, 'Description'),
          SplitTestGroupID: this.GetStringParam(params, 'SplitTestGroupID'),
          OwnerEntityID: this.GetStringParam(params, 'OwnerEntityID'),
          OwnerRecordID: this.GetStringParam(params, 'OwnerRecordID'),
          ListCategoryID: this.GetStringParam(params, 'ListCategoryID'),
        },
        optionsRes.Value,
      );

      this.AddOutputParam(params, 'SplitTestID', result.SplitTestID);
      this.AddOutputParam(params, 'VariantListIDs', result.VariantListIDs);
      this.AddOutputParam(params, 'HoldoutListID', result.HoldoutListID);
      this.AddOutputParam(params, 'Result', result);

      return { Success: true, ResultCode: 'SUCCESS', Message: JSON.stringify(result) };
    } catch (error) {
      return this.HandleActionError(
        'Split Tests: Create And Partition',
        error instanceof Error ? error : String(error),
      );
    }
  }

  private parseIdentityAndEnumParams(params: RunActionParams): ParamGroupResult<ParsedIdentityAndEnumParams> {
    const name = this.GetStringParam(params, 'Name');
    const slug = this.GetStringParam(params, 'Slug');
    if (!name) return { Ok: false, Result: this.MissingParameter('Name') };
    if (!slug) return { Ok: false, Result: this.MissingParameter('Slug') };

    const targetKindParam = this.GetAllowedStringParam(params, 'TargetKind', ALLOWED_TARGET_KINDS);
    if (targetKindParam.InvalidValue !== undefined) {
      return { Ok: false, Result: this.InvalidParameter('TargetKind', targetKindParam.InvalidValue, ALLOWED_TARGET_KINDS) };
    }
    if (!targetKindParam.Value) return { Ok: false, Result: this.MissingParameter('TargetKind') };

    const partitionStrategyParam = this.GetAllowedStringParam(params, 'PartitionStrategy', ALLOWED_PARTITION_STRATEGIES);
    if (partitionStrategyParam.InvalidValue !== undefined) {
      return {
        Ok: false,
        Result: this.InvalidParameter('PartitionStrategy', partitionStrategyParam.InvalidValue, ALLOWED_PARTITION_STRATEGIES),
      };
    }

    const allocationModeParam = this.GetAllowedStringParam(params, 'AllocationMode', ALLOWED_ALLOCATION_MODES);
    if (allocationModeParam.InvalidValue !== undefined) {
      return { Ok: false, Result: this.InvalidParameter('AllocationMode', allocationModeParam.InvalidValue, ALLOWED_ALLOCATION_MODES) };
    }

    const statusParam = this.GetAllowedStringParam(params, 'Status', ALLOWED_STATUSES);
    if (statusParam.InvalidValue !== undefined) {
      return { Ok: false, Result: this.InvalidParameter('Status', statusParam.InvalidValue, ALLOWED_STATUSES) };
    }

    return {
      Ok: true,
      Value: {
        Name: name,
        Slug: slug,
        TargetKind: targetKindParam.Value,
        PartitionStrategy: partitionStrategyParam.Value,
        AllocationMode: allocationModeParam.Value,
        Status: statusParam.Value,
      },
    };
  }

  private parseJsonParams(params: RunActionParams): ParamGroupResult<ParsedJsonParams> {
    const variantsParam = this.GetValidatedJsonParam(params, 'Variants', ValidateVariantsParam);
    if (!variantsParam.Provided) return { Ok: false, Result: this.MissingParameter('Variants') };
    if (!variantsParam.Ok) return { Ok: false, Result: this.InvalidParameterMessage(variantsParam.Error) };

    const goalsParam = this.GetValidatedJsonParam(params, 'Goals', ValidateGoalsParam);
    if (goalsParam.Provided && !goalsParam.Ok) return { Ok: false, Result: this.InvalidParameterMessage(goalsParam.Error) };

    const audienceParam = this.GetValidatedJsonParam(params, 'AudienceSource', ValidateAudienceSourceParam);
    if (audienceParam.Provided && !audienceParam.Ok) {
      return { Ok: false, Result: this.InvalidParameterMessage(audienceParam.Error) };
    }

    const configParam = this.GetValidatedJsonParam(params, 'Configuration', ValidateSplitTestConfigParam);
    if (configParam.Provided && !configParam.Ok) return { Ok: false, Result: this.InvalidParameterMessage(configParam.Error) };

    const stratifyParam = this.GetValidatedJsonParam(params, 'StratifyByFields', ValidateStratifyByFieldsParam);
    if (stratifyParam.Provided && !stratifyParam.Ok) {
      return { Ok: false, Result: this.InvalidParameterMessage(stratifyParam.Error) };
    }

    return {
      Ok: true,
      Value: {
        Variants: variantsParam.Value,
        Goals: goalsParam.Provided ? goalsParam.Value : undefined,
        AudienceSource: audienceParam.Provided ? audienceParam.Value : undefined,
        Configuration: configParam.Provided ? configParam.Value : undefined,
        StratifyByFields: stratifyParam.Provided ? stratifyParam.Value : undefined,
      },
    };
  }

  private parseNumericParams(params: RunActionParams): ParamGroupResult<ParsedNumericParams> {
    const holdoutPctParam = this.GetNumberParam(params, 'HoldoutPct');
    if (!holdoutPctParam.Ok) return { Ok: false, Result: this.InvalidParameterMessage(holdoutPctParam.Error) };

    const holdoutCountParam = this.GetNumberParam(params, 'HoldoutCount');
    if (!holdoutCountParam.Ok) return { Ok: false, Result: this.InvalidParameterMessage(holdoutCountParam.Error) };

    const attributionWindowParam = this.GetNumberParam(params, 'AttributionWindowHours');
    if (!attributionWindowParam.Ok) return { Ok: false, Result: this.InvalidParameterMessage(attributionWindowParam.Error) };

    const minSampleSizeParam = this.GetNumberParam(params, 'MinSampleSizePerVariant');
    if (!minSampleSizeParam.Ok) return { Ok: false, Result: this.InvalidParameterMessage(minSampleSizeParam.Error) };

    const confidenceThresholdParam = this.GetNumberParam(params, 'ConfidenceThreshold');
    if (!confidenceThresholdParam.Ok) return { Ok: false, Result: this.InvalidParameterMessage(confidenceThresholdParam.Error) };

    return {
      Ok: true,
      Value: {
        HoldoutPct: holdoutPctParam.Value,
        HoldoutCount: holdoutCountParam.Value,
        AttributionWindowHours: attributionWindowParam.Value,
        MinSampleSizePerVariant: minSampleSizeParam.Value,
        ConfidenceThreshold: confidenceThresholdParam.Value,
      },
    };
  }
}
