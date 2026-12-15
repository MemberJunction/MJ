import { BaseAction } from '@memberjunction/actions';
import type { ActionParam, ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { LogError } from '@memberjunction/core';

import type { SplitTestExecutionOptions } from '../types';
import {
  type ParamValidationResult,
  ParseRawJsonValue,
  type RawActionParamValue,
} from './actionParamValidators';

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

  protected GetNumberParam(
    params: RunActionParams,
    name: string,
  ):
    | { Provided: false; Ok: true; Value: undefined }
    | { Provided: true; Ok: true; Value: number }
    | { Provided: true; Ok: false; Error: string } {
    const param = this.FindParam(params, name);
    if (!param || param.Value === undefined || param.Value === null) {
      return { Provided: false, Ok: true, Value: undefined };
    }
    if (typeof param.Value === 'string') {
      const trimmed = param.Value.trim();
      if (trimmed.length === 0) {
        return { Provided: false, Ok: true, Value: undefined };
      }
      const parsed = Number(trimmed);
      if (!Number.isFinite(parsed)) {
        return { Provided: true, Ok: false, Error: `Parameter '${name}' must be a finite number.` };
      }
      return { Provided: true, Ok: true, Value: parsed };
    }
    if (typeof param.Value === 'number') {
      if (!Number.isFinite(param.Value)) {
        return { Provided: true, Ok: false, Error: `Parameter '${name}' must be a finite number.` };
      }
      return { Provided: true, Ok: true, Value: param.Value };
    }
    return { Provided: true, Ok: false, Error: `Parameter '${name}' must be a finite number.` };
  }

  protected GetBooleanParam(
    params: RunActionParams,
    name: string,
    defaultValue: boolean = false,
  ):
    | { Provided: false; Ok: true; Value: boolean }
    | { Provided: true; Ok: true; Value: boolean }
    | { Provided: true; Ok: false; Error: string } {
    const param = this.FindParam(params, name);
    if (!param || param.Value === undefined || param.Value === null) {
      return { Provided: false, Ok: true, Value: defaultValue };
    }
    if (typeof param.Value === 'boolean') {
      return { Provided: true, Ok: true, Value: param.Value };
    }
    if (typeof param.Value === 'number') {
      if (param.Value === 1) return { Provided: true, Ok: true, Value: true };
      if (param.Value === 0) return { Provided: true, Ok: true, Value: false };
      return { Provided: true, Ok: false, Error: `Parameter '${name}' must be a boolean (true/false).` };
    }
    if (typeof param.Value === 'string') {
      const lower = param.Value.trim().toLowerCase();
      if (lower.length === 0) {
        return { Provided: false, Ok: true, Value: defaultValue };
      }
      if (lower === 'true' || lower === '1' || lower === 'yes') {
        return { Provided: true, Ok: true, Value: true };
      }
      if (lower === 'false' || lower === '0' || lower === 'no') {
        return { Provided: true, Ok: true, Value: false };
      }
      return { Provided: true, Ok: false, Error: `Parameter '${name}' must be a boolean (true/false).` };
    }
    return { Provided: true, Ok: false, Error: `Parameter '${name}' must be a boolean (true/false).` };
  }

  protected GetValidatedJsonParam<T>(
    params: RunActionParams,
    name: string,
    validator: (raw: RawActionParamValue) => ParamValidationResult<T>,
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

  protected AddOutputParam(params: RunActionParams, name: string, value: RawActionParamValue): void {
    params.Params.push({
      Name: name,
      Type: 'Output',
      Value: value,
    });
  }

  protected ResolveExecutionOptions(
    params: RunActionParams,
  ): { Ok: true; Value: SplitTestExecutionOptions } | { Ok: false; Result: ActionResultSimple } {
    if (!params.ContextUser) {
      throw new Error('ContextUser is required to execute Split Tests actions.');
    }
    const seedParam = this.GetNumberParam(params, 'Seed');
    if (!seedParam.Ok) {
      return { Ok: false, Result: this.InvalidParameterMessage(seedParam.Error) };
    }
    return {
      Ok: true,
      Value: {
        ContextUser: params.ContextUser,
        Provider: params.Provider,
        Seed: seedParam.Value,
      },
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

  protected HandleActionError(
    actionName: string,
    error: Error | string | object | null | undefined,
  ): ActionResultSimple {
    const message = error instanceof Error ? error.message : String(error);
    LogError(`Error in ${actionName}: ${message}`);
    return {
      Success: false,
      ResultCode: 'FAILED',
      Message: message,
    };
  }
}
