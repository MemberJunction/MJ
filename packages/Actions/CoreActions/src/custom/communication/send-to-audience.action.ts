import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { RegisterClass } from '@memberjunction/global';
import {
  ResolveAudienceChannelID,
  SENDER_NOT_FOUND_ERROR,
  SendToAudience,
  SendToAudienceInputError,
  type SendAudienceParams,
  type SendToAudiencePreviewRecipient,
  type SendToAudienceResult,
} from '@memberjunction/communication-engine';
import type { AudienceSource } from '@memberjunction/lists-base';
import type {
  CommunicationSendResult,
  DeliveryGuarantee,
  Message,
  MessageClass,
  MessagePayload,
  ProviderCredentialsBase,
  SendingEnvelope,
} from '@memberjunction/communication-types';

const PREVIEW_RECIPIENTS_CAP = 50; // cap action output payload size for UI preview table
const VALID_MESSAGE_CLASSES: ReadonlySet<MessageClass> = new Set(['Marketing', 'Operational', 'Transactional']);
const VALID_DELIVERY_GUARANTEES: ReadonlySet<DeliveryGuarantee> = new Set(['At Least Once', 'At Most Once']);

/** Who the message goes to. */
interface AudienceInputs {
  Source: AudienceSource;
  ExcludeSources?: AudienceSource[];
  RecipientField: string;
  FullNameField?: string;
  AdditionalFields?: string[];
}

/** Inputs that only the compliance pipeline understands. Any one of them selects that path. */
interface PipelineInputs {
  SenderID?: string;
  PreferenceID?: string;
  MessageClass?: MessageClass;
  ChannelID?: string;
  TemplateID?: string;
  ScheduledAt?: Date;
  IsDryRun: boolean;
  DeliveryGuarantee?: DeliveryGuarantee;
  TrackOpens?: boolean;
  TrackClicks?: boolean;
}

/** Provider selection and message content, shared by both paths. */
interface ContentInputs {
  ProviderName?: string;
  ProviderMessageTypeName?: string;
  ProviderID?: string;
  From?: string;
  Subject?: string;
  Body?: string;
  HTMLBody?: string;
  Credentials?: ProviderCredentialsBase;
}

interface ParsedSendInputs extends AudienceInputs, PipelineInputs, ContentInputs {
  PreviewOnly: boolean;
  UseComplianceEnvelope: boolean;
}

/** A rejected input. Thrown by the parsing helpers and returned as the action result. */
class ActionInputError extends Error {
  constructor(public readonly Result: ActionResultSimple) {
    super(Result.Message ?? 'Invalid input');
  }
}

/**
 * Send a single message or template to every record resolved from an
 * `AudienceSource` (List / View / ad-hoc filter), optionally excluding
 * holdout sources (`ExcludeSources`).
 *
 * Supports both:
 *   - **Compliance Pipeline** (`SenderID`, `PreferenceID`, `MessageClass`,
 *     `ChannelID`, `TemplateID`, `ScheduledAt`, `IsDryRun`, `DeliveryGuarantee`),
 *     constructing `SendingEnvelope` + `MessagePayload`. Supplying any one of these
 *     selects it. A `TemplateID` is rendered per recipient by the engine at dispatch.
 *   - **Direct Provider Path** (`ProviderName`, `ProviderMessageTypeName`, `From`,
 *     `Subject`, `Body`, `HTMLBody`) for backward compatibility. It applies no
 *     suppression, consent or footer rules, so it is only reachable when no
 *     `MessageClass` is given: a classified message always takes the pipeline.
 *
 * The action only parses inputs, delegates to `SendToAudience` in
 * `@memberjunction/communication-engine`, and maps the result.
 */
@RegisterClass(BaseAction, 'Send To Audience')
export class SendToAudienceAction extends BaseAction {
  protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    try {
      const inputs = this.parseInputs(params);
      const result = inputs.UseComplianceEnvelope
        ? await this.executeEnvelopeSend(inputs, params)
        : await this.executeDirectProviderSend(inputs, params);
      return this.formatResult(result, params);
    } catch (e) {
      if (e instanceof ActionInputError) {
        return e.Result;
      }
      if (e instanceof SendToAudienceInputError) {
        return this.invalid(e.ParameterName, e.message);
      }
      const message = e instanceof Error ? e.message : String(e);
      return { Success: false, ResultCode: 'UNEXPECTED_ERROR', Message: message };
    }
  }

  // ---------------------------------------------------------------------------
  // Input parsing
  // ---------------------------------------------------------------------------

  private parseInputs(params: RunActionParams): ParsedSendInputs {
    const audience = this.parseAudienceInputs(params);
    const pipeline = this.parsePipelineInputs(params);
    const content = this.parseContentInputs(params);
    const useComplianceEnvelope = this.requiresCompliancePipeline(pipeline);
    if (!useComplianceEnvelope) {
      this.requireDirectProviderInputs(content);
    }
    return {
      ...audience,
      ...pipeline,
      ...content,
      PreviewOnly: this.getBool(params, 'PreviewOnly', false),
      UseComplianceEnvelope: useComplianceEnvelope,
    };
  }

  /**
   * Any pipeline input selects the compliance pipeline. `MessageClass` is one of them, so a
   * message declared Marketing, Operational or Transactional can never take the direct provider
   * path, which checks no suppressions, consent or footer obligations.
   */
  private requiresCompliancePipeline(pipeline: PipelineInputs): boolean {
    return Boolean(
      pipeline.SenderID ||
        pipeline.PreferenceID ||
        pipeline.MessageClass ||
        pipeline.ChannelID ||
        pipeline.TemplateID ||
        pipeline.ScheduledAt ||
        pipeline.IsDryRun ||
        pipeline.DeliveryGuarantee ||
        // Open and click tracking exist only on the pipeline; the direct path would ignore them.
        pipeline.TrackOpens !== undefined ||
        pipeline.TrackClicks !== undefined,
    );
  }

  private requireDirectProviderInputs(content: ContentInputs): void {
    if (!content.ProviderName) throw new ActionInputError(this.missing('ProviderName'));
    if (!content.ProviderMessageTypeName) throw new ActionInputError(this.missing('ProviderMessageTypeName'));
    if (!content.From) throw new ActionInputError(this.missing('From'));
  }

  private parseAudienceInputs(params: RunActionParams): AudienceInputs {
    const sourceRaw = this.getStr(params, 'Source');
    if (!sourceRaw) {
      throw new ActionInputError(this.missing('Source'));
    }
    const source = this.parseJson<AudienceSource>(sourceRaw);
    if (!isAudienceSource(source)) {
      throw new ActionInputError(this.invalid('Source', "'Source' must be JSON-stringified AudienceSource"));
    }
    const excludeSources = this.parseJsonArray(
      params,
      'ExcludeSources',
      isAudienceSource,
      "'ExcludeSources' must be a JSON array of AudienceSource objects",
    );
    const additionalFields = this.parseJsonArray(
      params,
      'AdditionalFields',
      isNonEmptyString,
      "'AdditionalFields' must be a JSON array of non-empty field names",
    );
    const recipientField = this.getStr(params, 'RecipientField');
    if (!recipientField) {
      throw new ActionInputError(this.missing('RecipientField'));
    }
    return {
      Source: source,
      ExcludeSources: excludeSources,
      RecipientField: recipientField,
      FullNameField: this.getStr(params, 'FullNameField'),
      AdditionalFields: additionalFields,
    };
  }

  private parsePipelineInputs(params: RunActionParams): PipelineInputs {
    return {
      SenderID: this.getStr(params, 'SenderID'),
      PreferenceID: this.getStr(params, 'PreferenceID'),
      MessageClass: this.parseOneOf(
        params,
        'MessageClass',
        VALID_MESSAGE_CLASSES,
        "'MessageClass' must be 'Marketing', 'Operational', or 'Transactional'",
      ),
      ChannelID: this.getStr(params, 'ChannelID'),
      TemplateID: this.getStr(params, 'TemplateID'),
      ScheduledAt: this.parseDate(params, 'ScheduledAt'),
      IsDryRun: this.getBool(params, 'IsDryRun', false),
      DeliveryGuarantee: this.parseOneOf(
        params,
        'DeliveryGuarantee',
        VALID_DELIVERY_GUARANTEES,
        "'DeliveryGuarantee' must be 'At Least Once' or 'At Most Once'",
      ),
      TrackOpens: this.getOptionalBool(params, 'TrackOpens'),
      TrackClicks: this.getOptionalBool(params, 'TrackClicks'),
    };
  }

  private parseContentInputs(params: RunActionParams): ContentInputs {
    return {
      ProviderName: this.getStr(params, 'ProviderName'),
      ProviderMessageTypeName: this.getStr(params, 'ProviderMessageTypeName'),
      ProviderID: this.getStr(params, 'ProviderID'),
      From: this.getStr(params, 'From'),
      Subject: this.getStr(params, 'Subject'),
      Body: this.getStr(params, 'Body'),
      HTMLBody: this.getStr(params, 'HTMLBody'),
      Credentials: this.parseCredentials(params),
    };
  }

  private parseCredentials(params: RunActionParams): ProviderCredentialsBase | undefined {
    const raw = this.getStr(params, 'Credentials');
    if (!raw) {
      return undefined;
    }
    const parsed = this.parseJson<ProviderCredentialsBase>(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new ActionInputError(this.invalid('Credentials', "'Credentials' must be a valid JSON object"));
    }
    return parsed;
  }

  private parseJsonArray<T>(
    params: RunActionParams,
    name: string,
    isElement: (value: unknown) => value is T,
    message: string,
  ): T[] | undefined {
    const raw = this.getStr(params, name);
    if (!raw) {
      return undefined;
    }
    const parsed = this.parseJson<unknown>(raw);
    if (!Array.isArray(parsed) || !parsed.every(isElement)) {
      throw new ActionInputError(this.invalid(name, message));
    }
    return parsed;
  }

  private parseOneOf<T extends string>(
    params: RunActionParams,
    name: string,
    allowed: ReadonlySet<T>,
    message: string,
  ): T | undefined {
    const raw = this.getStr(params, name);
    if (!raw) {
      return undefined;
    }
    const match = Array.from(allowed).find((value) => value === raw);
    if (!match) {
      throw new ActionInputError(this.invalid(name, message));
    }
    return match;
  }

  private parseDate(params: RunActionParams, name: string): Date | undefined {
    const raw = this.getStr(params, name);
    if (!raw) {
      return undefined;
    }
    const parsed = new Date(raw);
    if (Number.isNaN(parsed.getTime())) {
      throw new ActionInputError(this.invalid(name, `'${name}' must be a valid ISO-8601 date string`));
    }
    return parsed;
  }

  // ---------------------------------------------------------------------------
  // Delegation
  // ---------------------------------------------------------------------------

  private audienceArgs(
    inputs: ParsedSendInputs,
    params: RunActionParams,
  ): Pick<
    SendAudienceParams,
    | 'Source'
    | 'ExcludeSources'
    | 'RecipientField'
    | 'FullNameField'
    | 'AdditionalFields'
    | 'Credentials'
    | 'PreviewOnly'
    | 'ContextUser'
    | 'Provider'
  > {
    return {
      Source: inputs.Source,
      ExcludeSources: inputs.ExcludeSources,
      RecipientField: inputs.RecipientField,
      FullNameField: inputs.FullNameField,
      AdditionalFields: inputs.AdditionalFields,
      Credentials: inputs.Credentials,
      PreviewOnly: inputs.PreviewOnly,
      ContextUser: params.ContextUser,
      Provider: params.Provider,
    };
  }

  private async executeDirectProviderSend(
    inputs: ParsedSendInputs,
    params: RunActionParams,
  ): Promise<SendToAudienceResult> {
    // Defense in depth behind requiresCompliancePipeline(): the direct path runs no compliance
    // gate, so a classified message must never reach it, however the routing above changes.
    if (inputs.MessageClass) {
      throw new ActionInputError(
        this.invalid(
          'SenderID',
          `A Sender is required: a '${inputs.MessageClass}' message must be sent through the compliance pipeline`,
        ),
      );
    }
    // Partial<Message> stub completed by the engine per recipient.
    const messageStub: Partial<Message> = {
      From: inputs.From,
      To: '',
      Subject: inputs.Subject,
      Body: inputs.Body,
      HTMLBody: inputs.HTMLBody,
    };
    return SendToAudience({
      ...this.audienceArgs(inputs, params),
      ProviderName: inputs.ProviderName,
      ProviderMessageTypeName: inputs.ProviderMessageTypeName,
      Message: messageStub as Message,
    });
  }

  private async executeEnvelopeSend(
    inputs: ParsedSendInputs,
    params: RunActionParams,
  ): Promise<SendToAudienceResult> {
    const channelId = await ResolveAudienceChannelID({
      ChannelID: inputs.ChannelID,
      ProviderMessageTypeName: inputs.ProviderMessageTypeName,
      ProviderID: inputs.ProviderID,
      ContextUser: params.ContextUser,
      Provider: params.Provider,
    });
    if (!channelId && !inputs.PreviewOnly) {
      throw new ActionInputError(this.missing('ChannelID'));
    }
    return SendToAudience({
      ...this.audienceArgs(inputs, params),
      Envelope: this.buildEnvelope(inputs, channelId ?? ''),
      Payload: this.buildPayload(inputs),
      // The engine validates the template and renders it for each recipient at dispatch.
      TemplateID: inputs.TemplateID,
    });
  }

  private buildEnvelope(inputs: ParsedSendInputs, channelId: string): SendingEnvelope {
    return {
      ...(inputs.SenderID ? { SenderID: inputs.SenderID } : {}),
      ...(inputs.PreferenceID ? { PreferenceID: inputs.PreferenceID } : {}),
      // An unclassified pipeline send is treated as the most restricted class.
      MessageClass: inputs.MessageClass ?? 'Marketing',
      ChannelID: channelId,
      ...(inputs.ProviderID ? { ProviderID: inputs.ProviderID } : {}),
      ...(inputs.DeliveryGuarantee ? { DeliveryGuarantee: inputs.DeliveryGuarantee } : {}),
      ...(inputs.ScheduledAt ? { ScheduledAt: inputs.ScheduledAt } : {}),
      ...(inputs.TrackOpens !== undefined ? { TrackOpens: inputs.TrackOpens } : {}),
      ...(inputs.TrackClicks !== undefined ? { TrackClicks: inputs.TrackClicks } : {}),
      ...(inputs.IsDryRun ? { DryRun: true } : {}),
    };
  }

  private buildPayload(inputs: ParsedSendInputs): MessagePayload {
    return {
      ...(inputs.Subject !== undefined ? { Subject: inputs.Subject } : {}),
      ...(inputs.Body !== undefined ? { Body: inputs.Body } : {}),
      ...(inputs.HTMLBody !== undefined ? { HTMLBody: inputs.HTMLBody } : {}),
    };
  }

  // ---------------------------------------------------------------------------
  // Result mapping
  // ---------------------------------------------------------------------------

  private formatResult(result: SendToAudienceResult, params: RunActionParams): ActionResultSimple {
    const failed = this.countFailed(result);
    this.pushAudienceOutputs(result, failed, params);
    return result.SendResult
      ? this.formatPipelineResult(result, result.SendResult, failed, params)
      : this.formatDirectResult(result, failed);
  }

  private countFailed(result: SendToAudienceResult): number {
    const pipelineSend = result.SendResult;
    if (!pipelineSend) {
      return result.Results.filter((r) => !r.Success).length;
    }
    return (
      pipelineSend.Outcomes?.filter((o) => o.Status === 'Failed').length ??
      (pipelineSend.Success ? 0 : result.WillReceiveCount)
    );
  }

  private pushAudienceOutputs(result: SendToAudienceResult, failed: number, params: RunActionParams): void {
    params.Params.push({ Name: 'TotalAudienceSize', Type: 'Output', Value: result.TotalAudienceSize });
    params.Params.push({ Name: 'WillReceiveCount', Type: 'Output', Value: result.WillReceiveCount });
    params.Params.push({ Name: 'SkippedCount', Type: 'Output', Value: result.SkippedCount });
    params.Params.push({ Name: 'ExcludedCount', Type: 'Output', Value: result.ExcludedCount ?? 0 });
    params.Params.push({ Name: 'FailedCount', Type: 'Output', Value: failed });
    params.Params.push({ Name: 'SkippedRecords', Type: 'Output', Value: JSON.stringify(result.Skipped) });
    params.Params.push({ Name: 'PreviewOnly', Type: 'Output', Value: result.PreviewOnly });

    if (result.PreviewRecipients) {
      const redacted = result.PreviewRecipients
        .slice(0, PREVIEW_RECIPIENTS_CAP)
        .map((r) => this.redactPreviewRecipient(r));
      params.Params.push({ Name: 'PreviewRecipients', Type: 'Output', Value: JSON.stringify(redacted) });
    }
  }

  private formatPipelineResult(
    result: SendToAudienceResult,
    pipelineSend: CommunicationSendResult,
    failed: number,
    params: RunActionParams,
  ): ActionResultSimple {
    params.Params.push({ Name: 'BlockedCount', Type: 'Output', Value: pipelineSend.BlockedCount });
    params.Params.push({ Name: 'DeferredCount', Type: 'Output', Value: pipelineSend.DeferredCount });
    params.Params.push({ Name: 'DryRunCount', Type: 'Output', Value: pipelineSend.DryRunCount ?? 0 });
    params.Params.push({ Name: 'QueuedCount', Type: 'Output', Value: pipelineSend.QueuedCount });
    if (pipelineSend.CommunicationRunID) {
      params.Params.push({ Name: 'CommunicationRunID', Type: 'Output', Value: pipelineSend.CommunicationRunID });
    }
    if (!pipelineSend.Success) {
      return this.pipelineFailure(pipelineSend);
    }
    const isDryRun = (pipelineSend.DryRunCount ?? 0) > 0 && pipelineSend.QueuedCount === 0;
    const summary = isDryRun
      ? `Dry-run simulated ${pipelineSend.DryRunCount} recipient(s), ${pipelineSend.BlockedCount} blocked, ${result.SkippedCount} skipped`
      : `Dispatched ${pipelineSend.QueuedCount} recipient(s), ${pipelineSend.BlockedCount} blocked, ${pipelineSend.DeferredCount} deferred, ${failed} failed, ${result.SkippedCount} skipped`;
    return {
      Success: failed === 0,
      ResultCode: failed === 0 ? 'SUCCESS' : 'PARTIAL_SUCCESS',
      Message: summary,
    };
  }

  private pipelineFailure(pipelineSend: CommunicationSendResult): ActionResultSimple {
    if (pipelineSend.ErrorMessage === SENDER_NOT_FOUND_ERROR) {
      return this.invalid(
        'SenderID',
        'A Sender is required: pass the SenderID of an active Communication Sender, or mark one as the default',
      );
    }
    return {
      Success: false,
      ResultCode: 'UNEXPECTED_ERROR',
      Message: pipelineSend.ErrorMessage ?? 'Compliance pipeline dispatch failed',
    };
  }

  private formatDirectResult(result: SendToAudienceResult, failed: number): ActionResultSimple {
    const sent = result.Results.length - failed;
    return {
      Success: failed === 0,
      ResultCode: failed === 0 ? (result.PreviewOnly ? 'PREVIEW' : 'SUCCESS') : 'PARTIAL_SUCCESS',
      Message: result.PreviewOnly
        ? `Preview: ${result.WillReceiveCount} of ${result.TotalAudienceSize} would receive (${result.ExcludedCount ?? 0} excluded, ${result.SkippedCount} skipped)`
        : `Sent ${sent} message(s), ${failed} failed, ${result.SkippedCount} skipped`,
    };
  }

  private redactPreviewRecipient(recipient: SendToAudiencePreviewRecipient): SendToAudiencePreviewRecipient {
    return {
      RecordID: recipient.RecordID,
      To: maskRecipientAddress(recipient.To),
      ...(recipient.FullName ? { FullName: recipient.FullName } : {}),
    };
  }

  // ---------------------------------------------------------------------------
  // Parameter helpers
  // ---------------------------------------------------------------------------

  private getStr(params: RunActionParams, name: string): string | undefined {
    const p = params.Params.find((x) => x.Name.toLowerCase() === name.toLowerCase() && x.Type === 'Input');
    if (p?.Value == null) return undefined;
    const str = String(p.Value).trim();
    return str.length > 0 ? str : undefined;
  }

  private parseJson<T>(raw: string): T | undefined {
    try {
      return JSON.parse(raw) as T;
    } catch {
      return undefined;
    }
  }

  private getBool(params: RunActionParams, name: string, dflt: boolean): boolean {
    const parsed = this.getOptionalBool(params, name);
    return parsed === undefined ? dflt : parsed;
  }

  private getOptionalBool(params: RunActionParams, name: string): boolean | undefined {
    const v = this.getStr(params, name);
    if (v == null || v.trim() === '') return undefined;
    const lc = v.trim().toLowerCase();
    if (lc === 'true' || lc === '1' || lc === 'yes') return true;
    if (lc === 'false' || lc === '0' || lc === 'no') return false;
    // A mistyped flag must not quietly become its default: `IsDryRun: 'ture'` would send for real.
    throw new ActionInputError(this.invalid(name, `'${name}' must be true or false`));
  }

  private missing(name: string): ActionResultSimple {
    return { Success: false, ResultCode: 'MISSING_PARAMETER', Message: `'${name}' is required` };
  }

  private invalid(name: string, message: string): ActionResultSimple {
    return { Success: false, ResultCode: 'INVALID_PARAMETER', Message: message || `'${name}' is invalid` };
  }
}

function isAudienceSource(value: unknown): value is AudienceSource {
  return value !== null && typeof value === 'object' && 'kind' in value;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/** Masks the local part of an email address or leading digits of a phone number for safe action logs. */
function maskRecipientAddress(address: string): string {
  const trimmed = address.trim();
  const atIndex = trimmed.indexOf('@');
  if (atIndex > 0) {
    const local = trimmed.slice(0, atIndex);
    const domain = trimmed.slice(atIndex);
    const visible = local.length > 2 ? `${local[0]}***${local[local.length - 1]}` : `${local[0]}***`;
    return `${visible}${domain}`;
  }
  if (trimmed.length > 4) {
    return `***${trimmed.slice(-4)}`;
  }
  return '***';
}
