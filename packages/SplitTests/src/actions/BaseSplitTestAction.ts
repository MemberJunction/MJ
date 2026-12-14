import { BaseAction } from '@memberjunction/actions';
import type { ActionParam, ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { LogError } from '@memberjunction/core';

import type { SplitTestExecutionOptions } from '../types';
import { type ParamValidationResult, ParseRawJsonValue } from './actionParamValidators';

/**
 * Shared abstract base class for Split Tests Core Actions, providing strongly-typed
 * parameter extraction, output binding, provider forwarding, and uniform error handling.
 */
export abstract class BaseSplitTestAction extends BaseAction {
  protected FindParam(params: RunActionParams, name: string): ActionParam | undefined {
    const target = name.trim().toLowerCase();
    return params.Params.find((p) => p.Name.trim().toLowerCase() === target);
  }

  protected GetStringParam(params: RunActionParams, name: string): string | undefined {
    const param = this.FindParam(params, name);
    if (!param || param.Value === undefined || param.Value === null) {
      return undefined;
    }
    const trimmed = String(param.Value).trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }

  protected GetNumberParam(params: RunActionParams, name: string): number | undefined {
    const param = this.FindParam(params, name);
    if (!param || param.Value === undefined || param.Value === null || param.Value === '') {
      return undefined;
    }
    const parsed = Number(param.Value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }

  protected GetBooleanParam(params: RunActionParams, name: string, defaultValue: boolean = false): boolean {
    const param = this.FindParam(params, name);
    if (!param || param.Value === undefined || param.Value === null) {
      return defaultValue;
    }
    if (typeof param.Value === 'boolean') {
      return param.Value;
    }
    const lower = String(param.Value).trim().toLowerCase();
    if (lower === 'true' || lower === '1' || lower === 'yes') {
      return true;
    }
    if (lower === 'false' || lower === '0' || lower === 'no') {
      return false;
    }
    return defaultValue;
  }

  protected GetValidatedJsonParam<T>(
    params: RunActionParams,
    name: string,
    validator: (raw: unknown) => ParamValidationResult<T>,
  ): { Provided: false } | { Provided: true; Ok: true; Value: T } | { Provided: true; Ok: false; Error: string } {
    const param = this.FindParam(params, name);
    if (!param || param.Value === undefined || param.Value === null) {
      return { Provided: false };
    }
    const parsed = ParseRawJsonValue(param.Value, name);
    if (!parsed.Ok) {
      return { Provided: true, Ok: false, Error: parsed.Error };
    }
    if (parsed.Value === undefined) {
      return { Provided: false };
    }
    const validated = validator(parsed.Value);
    if (!validated.Ok) {
      return { Provided: true, Ok: false, Error: validated.Error };
    }
    return { Provided: true, Ok: true, Value: validated.Value };
  }

  protected InvalidParameterMessage(reason: string): ActionResultSimple {
    return {
      Success: false,
      ResultCode: 'INVALID_PARAMETER',
      Message: reason,
    };
  }

  protected AddOutputParam(params: RunActionParams, name: string, value: unknown): void {
    params.Params.push({
      Name: name,
      Type: 'Output',
      Value: value,
    });
  }

  protected BuildExecutionOptions(params: RunActionParams): SplitTestExecutionOptions {
    if (!params.ContextUser) {
      throw new Error('ContextUser is required to execute Split Tests actions.');
    }
    return {
      ContextUser: params.ContextUser,
      Provider: params.Provider,
      Seed: this.GetNumberParam(params, 'Seed'),
    };
  }

  protected GetAllowedStringParam<T extends string>(
    params: RunActionParams,
    name: string,
    allowedValues: readonly T[],
  ): { Value: T | undefined; InvalidValue?: string } {
    const raw = this.GetStringParam(params, name);
    if (raw === undefined) {
      return { Value: undefined };
    }
    const matched = allowedValues.find((candidate) => candidate === raw);
    if (matched === undefined) {
      return { Value: undefined, InvalidValue: raw };
    }
    return { Value: matched };
  }

  protected MissingParameter(name: string): ActionResultSimple {
    return {
      Success: false,
      ResultCode: 'MISSING_PARAMETER',
      Message: `Required parameter '${name}' was not provided.`,
    };
  }

  protected InvalidParameter(name: string, value: string, allowedValues: readonly string[]): ActionResultSimple {
    return {
      Success: false,
      ResultCode: 'INVALID_PARAMETER',
      Message: `Invalid value '${value}' for parameter '${name}'. Allowed values: ${allowedValues.join(', ')}.`,
    };
  }

  protected HandleActionError(actionName: string, error: unknown): ActionResultSimple {
    const message = error instanceof Error ? error.message : String(error);
    LogError(`Error in ${actionName}: ${message}`);
    return {
      Success: false,
      ResultCode: 'FAILED',
      Message: message,
    };
  }
}
