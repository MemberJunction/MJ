/**
 * @fileoverview Shared L2/Server Remote Operation contract for `BulkEdit.SuggestRules` ("Just Ask for Bulk Edit").
 */

import {
  BaseRemotableOperation,
  type RemoteOpExecMode,
} from '@memberjunction/core';
import type { FieldRuleSet } from '@memberjunction/global';
import { ENTITY_BULK_UPDATE_REQUIRED_SCOPE } from './bulk-update.operation.js';

/** Stable registry key for natural-language Bulk Edit rule drafting. */
export const BULK_EDIT_SUGGEST_RULES_KEY = 'BulkEdit.SuggestRules';

/** Input payload for `BulkEdit.SuggestRules`. */
export interface BulkEditSuggestRulesInput {
  /** Target MemberJunction entity name. */
  EntityName: string;
  /** Natural-language instruction describing the desired bulk edit. */
  Prompt: string;
  /** Optional existing draft rule set being refined by the user. */
  ExistingRuleSet?: FieldRuleSet;
  /** Optional count of currently selected rows (informational context only). */
  SampleRowCount?: number;
}

/** Structured output returned by `BulkEdit.SuggestRules` (always draft-only; never auto-applied). */
export interface BulkEditSuggestRulesOutput {
  Success: boolean;
  RuleSet: FieldRuleSet;
  RuleExplanations: string[];
  Summary: string;
  Warnings: string[];
  ErrorMessage?: string;
}

/**
 * Typed client/shared Remote Operation declaration for `BulkEdit.SuggestRules`.
 * Server execution is implemented in `@memberjunction/server` (`BulkEditSuggestRulesServerOperation`).
 */
export class BulkEditSuggestRulesOperation extends BaseRemotableOperation<
  BulkEditSuggestRulesInput,
  BulkEditSuggestRulesOutput
> {
  public readonly OperationKey = BULK_EDIT_SUGGEST_RULES_KEY;
  public override readonly ExecutionMode: RemoteOpExecMode = 'Sync';
  public override readonly RequiredScope = ENTITY_BULK_UPDATE_REQUIRED_SCOPE;

  public override get DisallowMagicLinkScope(): boolean {
    return true;
  }

  public override readonly AllowScopeLimitedPrincipals = false;

  public override get GrantsServerWriteAuthority(): boolean {
    return false;
  }
}
