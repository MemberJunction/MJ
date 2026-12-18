import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { LogError, Metadata, RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { EscapeSQLString, RegisterClass } from '@memberjunction/global';
import {
  SendToAudience,
  type SendToAudiencePreviewRecipient,
  type SendToAudienceResult,
} from '@memberjunction/communication-engine';
import type { AudienceSource } from '@memberjunction/lists-base';
import type {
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

interface ParsedSendInputs {
  Source: AudienceSource;
  ExcludeSources?: AudienceSource[];
  RecipientField: string;
  FullNameField?: string;
  AdditionalFields?: string[];
  ProviderName?: string;
  ProviderMessageTypeName?: string;
  ProviderID?: string;
  From?: string;
  Subject?: string;
  Body?: string;
  HTMLBody?: string;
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
  PreviewOnly: boolean;
  Credentials?: ProviderCredentialsBase;
  UseComplianceEnvelope: boolean;
}

interface TemplateContentRow {
  ID: string;
  TemplateText: string | null;
  Type: string | null;
  IsActive?: boolean | number | null;
}

/**
 * Send a single message or template to every record resolved from an
 * `AudienceSource` (List / View / ad-hoc filter), optionally excluding
 * holdout sources (`ExcludeSources`).
 *
 * Supports both:
 *   - **Compliance Pipeline** (`SenderID`, `PreferenceID`, `MessageClass`,
 *     `ChannelID`, `TemplateID`, `ScheduledAt`, `IsDryRun`, `DeliveryGuarantee`),
 *     constructing `SendingEnvelope` + `MessagePayload`.
 *   - **Direct Provider Path** (`ProviderName`, `ProviderMessageTypeName`, `From`,
 *     `Subject`, `Body`) for backward compatibility.
 */
@RegisterClass(BaseAction, 'Send To Audience')
export class SendToAudienceAction extends BaseAction {
  protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    const parsed = this.parseAndValidateInputs(params);
    if ('Error' in parsed) {
      return parsed.Error;
    }

    const inputs = parsed.Inputs;
    try {
      const result = inputs.UseComplianceEnvelope
        ? await this.executeEnvelopeSend(inputs, params)
        : await this.executeDirectProviderSend(inputs, params);

      if ('Error' in result) {
        return result.Error;
      }

      return this.formatResult(result.Data, params);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      return { Success: false, ResultCode: 'UNEXPECTED_ERROR', Message: message };
    }
  }

  private parseAndValidateInputs(
    params: RunActionParams,
  ): { Inputs: ParsedSendInputs } | { Error: ActionResultSimple } {
    const sourceRaw = this.getStr(params, 'Source');
    if (!sourceRaw) {
      return { Error: this.missing('Source') };
    }
    const source = this.parseJson<AudienceSource>(sourceRaw);
    if (!source || typeof source !== 'object' || !('kind' in source)) {
      return {
        Error: this.invalid('Source', "'Source' must be JSON-stringified AudienceSource"),
      };
    }

    const excludeRaw = this.getStr(params, 'ExcludeSources');
    let excludeSources: AudienceSource[] | undefined;
    if (excludeRaw) {
      const parsedExclude = this.parseJson<unknown[]>(excludeRaw);
      if (
        !Array.isArray(parsedExclude) ||
        !parsedExclude.every((el) => el !== null && typeof el === 'object' && 'kind' in el)
      ) {
        return {
          Error: this.invalid('ExcludeSources', "'ExcludeSources' must be a JSON array of AudienceSource objects"),
        };
      }
      excludeSources = parsedExclude as AudienceSource[];
    }

    const additionalFieldsRaw = this.getStr(params, 'AdditionalFields');
    let additionalFields: string[] | undefined;
    if (additionalFieldsRaw) {
      const parsedFields = this.parseJson<unknown[]>(additionalFieldsRaw);
      if (
        !Array.isArray(parsedFields) ||
        !parsedFields.every((el) => typeof el === 'string' && el.trim().length > 0)
      ) {
        return {
          Error: this.invalid('AdditionalFields', "'AdditionalFields' must be a JSON array of non-empty field names"),
        };
      }
      additionalFields = parsedFields as string[];
    }

    const recipientField = this.getStr(params, 'RecipientField');
    if (!recipientField) {
      return { Error: this.missing('RecipientField') };
    }

    const messageClassRaw = this.getStr(params, 'MessageClass');
    let messageClass: MessageClass | undefined;
    if (messageClassRaw) {
      if (!VALID_MESSAGE_CLASSES.has(messageClassRaw as MessageClass)) {
        return {
          Error: this.invalid('MessageClass', "'MessageClass' must be 'Marketing', 'Operational', or 'Transactional'"),
        };
      }
      messageClass = messageClassRaw as MessageClass;
    }

    const guaranteeRaw = this.getStr(params, 'DeliveryGuarantee');
    let deliveryGuarantee: DeliveryGuarantee | undefined;
    if (guaranteeRaw) {
      if (!VALID_DELIVERY_GUARANTEES.has(guaranteeRaw as DeliveryGuarantee)) {
        return {
          Error: this.invalid('DeliveryGuarantee', "'DeliveryGuarantee' must be 'At Least Once' or 'At Most Once'"),
        };
      }
      deliveryGuarantee = guaranteeRaw as DeliveryGuarantee;
    }

    const scheduledAtRaw = this.getStr(params, 'ScheduledAt');
    let scheduledAt: Date | undefined;
    if (scheduledAtRaw) {
      const parsedDate = new Date(scheduledAtRaw);
      if (Number.isNaN(parsedDate.getTime())) {
        return {
          Error: this.invalid('ScheduledAt', "'ScheduledAt' must be a valid ISO-8601 date string"),
        };
      }
      scheduledAt = parsedDate;
    }

    const senderId = this.getStr(params, 'SenderID');
    const preferenceId = this.getStr(params, 'PreferenceID');
    const channelId = this.getStr(params, 'ChannelID');
    const templateId = this.getStr(params, 'TemplateID');
    const isDryRun = this.getBool(params, 'IsDryRun', false);
    const useComplianceEnvelope = Boolean(
      senderId || preferenceId || messageClass || channelId || templateId || scheduledAt || isDryRun || deliveryGuarantee,
    );

    const providerName = this.getStr(params, 'ProviderName');
    const providerMessageTypeName = this.getStr(params, 'ProviderMessageTypeName');
    const from = this.getStr(params, 'From');

    if (!useComplianceEnvelope) {
      if (!providerName) return { Error: this.missing('ProviderName') };
      if (!providerMessageTypeName) return { Error: this.missing('ProviderMessageTypeName') };
      if (!from) return { Error: this.missing('From') };
    }

    const credentialsRaw = this.getStr(params, 'Credentials');
    let credentials: ProviderCredentialsBase | undefined;
    if (credentialsRaw) {
      const parsedCredentials = this.parseJson<unknown>(credentialsRaw);
      if (!parsedCredentials || typeof parsedCredentials !== 'object' || Array.isArray(parsedCredentials)) {
        return {
          Error: this.invalid('Credentials', "'Credentials' must be a valid JSON object"),
        };
      }
      credentials = parsedCredentials as ProviderCredentialsBase;
    }

    return {
      Inputs: {
        Source: source,
        ExcludeSources: excludeSources,
        RecipientField: recipientField,
        FullNameField: this.getStr(params, 'FullNameField'),
        AdditionalFields: additionalFields,
        ProviderName: providerName,
        ProviderMessageTypeName: providerMessageTypeName,
        ProviderID: this.getStr(params, 'ProviderID'),
        From: from,
        Subject: this.getStr(params, 'Subject'),
        Body: this.getStr(params, 'Body'),
        HTMLBody: this.getStr(params, 'HTMLBody'),
        SenderID: senderId,
        PreferenceID: preferenceId,
        MessageClass: messageClass,
        ChannelID: channelId,
        TemplateID: templateId,
        ScheduledAt: scheduledAt,
        IsDryRun: isDryRun,
        DeliveryGuarantee: deliveryGuarantee,
        TrackOpens: this.getOptionalBool(params, 'TrackOpens'),
        TrackClicks: this.getOptionalBool(params, 'TrackClicks'),
        PreviewOnly: this.getBool(params, 'PreviewOnly', false),
        Credentials: credentials,
        UseComplianceEnvelope: useComplianceEnvelope,
      },
    };
  }

  private async executeDirectProviderSend(
    inputs: ParsedSendInputs,
    params: RunActionParams,
  ): Promise<{ Data: SendToAudienceResult }> {
    // Partial<Message> stub completed by the engine per recipient.
    const messageStub: Partial<Message> = {
      From: inputs.From,
      To: '',
      Subject: inputs.Subject,
      Body: inputs.Body,
    };

    const data = await SendToAudience({
      Source: inputs.Source,
      ExcludeSources: inputs.ExcludeSources,
      RecipientField: inputs.RecipientField,
      FullNameField: inputs.FullNameField,
      AdditionalFields: inputs.AdditionalFields,
      ProviderName: inputs.ProviderName,
      ProviderMessageTypeName: inputs.ProviderMessageTypeName,
      Message: messageStub as Message,
      Credentials: inputs.Credentials,
      PreviewOnly: inputs.PreviewOnly,
      ContextUser: params.ContextUser,
      Provider: params.Provider,
    });
    return { Data: data };
  }

  private async executeEnvelopeSend(
    inputs: ParsedSendInputs,
    params: RunActionParams,
  ): Promise<{ Data: SendToAudienceResult } | { Error: ActionResultSimple }> {
    const channelId = await this.resolveChannelId(inputs, params.Provider, params.ContextUser);
    if (!channelId && !inputs.PreviewOnly) {
      return { Error: this.missing('ChannelID') };
    }

    const payloadRes = await this.buildEnvelopePayload(inputs, params.Provider, params.ContextUser);
    if ('Error' in payloadRes) {
      return payloadRes;
    }
    const payload = payloadRes.Payload;
    const envelope: SendingEnvelope = {
      ...(inputs.SenderID ? { SenderID: inputs.SenderID } : {}),
      ...(inputs.PreferenceID ? { PreferenceID: inputs.PreferenceID } : {}),
      MessageClass: inputs.MessageClass ?? 'Marketing',
      ChannelID: channelId ?? '',
      ...(inputs.ProviderID ? { ProviderID: inputs.ProviderID } : {}),
      ...(inputs.DeliveryGuarantee ? { DeliveryGuarantee: inputs.DeliveryGuarantee } : {}),
      ...(inputs.ScheduledAt ? { ScheduledAt: inputs.ScheduledAt } : {}),
      ...(inputs.TrackOpens !== undefined ? { TrackOpens: inputs.TrackOpens } : {}),
      ...(inputs.TrackClicks !== undefined ? { TrackClicks: inputs.TrackClicks } : {}),
      ...(inputs.IsDryRun ? { DryRun: true } : {}),
    };

    const data = await SendToAudience({
      Source: inputs.Source,
      ExcludeSources: inputs.ExcludeSources,
      RecipientField: inputs.RecipientField,
      FullNameField: inputs.FullNameField,
      AdditionalFields: inputs.AdditionalFields,
      Envelope: envelope,
      Payload: payload,
      Credentials: inputs.Credentials,
      PreviewOnly: inputs.PreviewOnly,
      ContextUser: params.ContextUser,
      Provider: params.Provider,
    });
    return { Data: data };
  }

  private async resolveChannelId(
    inputs: ParsedSendInputs,
    provider: IMetadataProvider | undefined,
    contextUser: UserInfo,
  ): Promise<string | undefined> {
    if (inputs.ChannelID) {
      return inputs.ChannelID;
    }
    const mdProvider = provider ?? Metadata.Provider;
    if (!mdProvider) {
      return undefined;
    }
    const rv = RunView.FromMetadataProvider(mdProvider);
    if (inputs.ProviderMessageTypeName) {
      const pmtRes = await rv.RunView<{ CommunicationBaseMessageTypeID: string }>(
        {
          EntityName: 'MJ: Communication Provider Message Types',
          ExtraFilter: `Name='${EscapeSQLString(inputs.ProviderMessageTypeName)}'`,
          Fields: ['CommunicationBaseMessageTypeID'],
          MaxRows: 1,
          ResultType: 'simple',
        },
        contextUser,
      );
      if (!pmtRes.Success) {
        LogError(`[SendToAudienceAction] Failed resolving ProviderMessageType '${inputs.ProviderMessageTypeName}': ${pmtRes.ErrorMessage ?? 'unknown error'}`);
      } else if (pmtRes.Results.length > 0 && pmtRes.Results[0].CommunicationBaseMessageTypeID) {
        return pmtRes.Results[0].CommunicationBaseMessageTypeID;
      }
    }
    const baseRes = await rv.RunView<{ ID: string }>(
      {
        EntityName: 'MJ: Communication Base Message Types',
        ExtraFilter: `Type='Email'`,
        Fields: ['ID'],
        MaxRows: 1,
        ResultType: 'simple',
      },
      contextUser,
    );
    if (!baseRes.Success) {
      LogError(`[SendToAudienceAction] Failed resolving default Email channel: ${baseRes.ErrorMessage ?? 'unknown error'}`);
      return undefined;
    }
    return baseRes.Results.length > 0 ? baseRes.Results[0].ID : undefined;
  }

  private async buildEnvelopePayload(
    inputs: ParsedSendInputs,
    provider: IMetadataProvider | undefined,
    contextUser: UserInfo,
  ): Promise<{ Payload: MessagePayload } | { Error: ActionResultSimple }> {
    let body = inputs.Body;
    let htmlBody = inputs.HTMLBody;

    if (inputs.TemplateID && body === undefined && htmlBody === undefined) {
      const mdProvider = provider ?? Metadata.Provider;
      if (!mdProvider) {
        return { Error: this.invalid('TemplateID', 'Cannot load template content: no metadata provider available') };
      }
      const rv = RunView.FromMetadataProvider(mdProvider);
      const contentRes = await rv.RunView<TemplateContentRow>(
        {
          EntityName: 'MJ: Template Contents',
          ExtraFilter: `TemplateID='${EscapeSQLString(inputs.TemplateID)}'`,
          OrderBy: 'Priority ASC',
          Fields: ['ID', 'TemplateText', 'Type', 'IsActive'],
          ResultType: 'simple',
        },
        contextUser,
      );
      if (!contentRes.Success) {
        return {
          Error: {
            Success: false,
            ResultCode: 'UNEXPECTED_ERROR',
            Message: `Failed loading template '${inputs.TemplateID}': ${contentRes.ErrorMessage ?? 'unknown error'}`,
          },
        };
      }
      const activeRows = (contentRes.Results ?? []).filter(
        (row) => row.IsActive !== false && row.IsActive !== 0 && Boolean(row.TemplateText),
      );
      if (activeRows.length === 0) {
        return {
          Error: this.invalid('TemplateID', `Template '${inputs.TemplateID}' has no active content`),
        };
      }
      for (const row of activeRows) {
        const typeName = (row.Type ?? '').toLowerCase();
        if (typeName.includes('html') && htmlBody === undefined) {
          htmlBody = row.TemplateText ?? undefined;
        } else if (body === undefined) {
          body = row.TemplateText ?? undefined;
        }
      }
      if (body === undefined && htmlBody === undefined) {
        body = activeRows[0].TemplateText ?? undefined;
      }
    }

    return {
      Payload: {
        ...(inputs.Subject !== undefined ? { Subject: inputs.Subject } : {}),
        ...(body !== undefined ? { Body: body } : {}),
        ...(htmlBody !== undefined ? { HTMLBody: htmlBody } : {}),
      },
    };
  }

  private formatResult(result: SendToAudienceResult, params: RunActionParams): ActionResultSimple {
    const pipelineSend = result.SendResult;
    const failed = pipelineSend
      ? (pipelineSend.Outcomes?.filter((o) => o.Status === 'Failed').length ?? (pipelineSend.Success ? 0 : result.WillReceiveCount))
      : result.Results.filter((r) => !r.Success).length;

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

    if (pipelineSend) {
      params.Params.push({ Name: 'BlockedCount', Type: 'Output', Value: pipelineSend.BlockedCount });
      params.Params.push({ Name: 'DeferredCount', Type: 'Output', Value: pipelineSend.DeferredCount });
      params.Params.push({ Name: 'DryRunCount', Type: 'Output', Value: pipelineSend.DryRunCount ?? 0 });
      params.Params.push({ Name: 'QueuedCount', Type: 'Output', Value: pipelineSend.QueuedCount });
      if (pipelineSend.CommunicationRunID) {
        params.Params.push({ Name: 'CommunicationRunID', Type: 'Output', Value: pipelineSend.CommunicationRunID });
      }
      if (!pipelineSend.Success) {
        return {
          Success: false,
          ResultCode: 'UNEXPECTED_ERROR',
          Message: pipelineSend.ErrorMessage ?? 'Compliance pipeline dispatch failed',
        };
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
    if (v == null) return undefined;
    const lc = v.toLowerCase();
    if (lc === 'true' || lc === '1' || lc === 'yes') return true;
    if (lc === 'false' || lc === '0' || lc === 'no') return false;
    return undefined;
  }

  private missing(name: string): ActionResultSimple {
    return { Success: false, ResultCode: 'MISSING_PARAMETER', Message: `'${name}' is required` };
  }

  private invalid(name: string, message: string): ActionResultSimple {
    return { Success: false, ResultCode: 'INVALID_PARAMETER', Message: message || `'${name}' is invalid` };
  }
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
