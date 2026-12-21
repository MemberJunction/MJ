import { type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type {
  ComplianceObligations,
  MessagePayload,
  SendableRecipient,
} from '@memberjunction/communication-types';
import type { MJTemplateContentEntity, MJTemplateEntityExtended } from '@memberjunction/core-entities';
import { TemplateEngineServer } from '@memberjunction/templates';

/** `SendRecipientOutcome.Reason` for a recipient whose `MessagePayload.TemplateID` could not be rendered. */
export const TEMPLATE_RENDER_FAILED_REASON = 'TemplateRenderFailed';

/** The two template content types a message body is built from. */
export type MessageTemplateContentType = 'Text' | 'HTML';

/** What a payload template is rendered against, beyond the payload's own `TemplateData`. */
export interface PayloadTemplateRenderContext {
  /** The gated recipient: supplies `Sender`, `Recipient` and the endpoint address. */
  Recipient: SendableRecipient;
  /** The recipient's obligations as enriched for dispatch, so `UnsubscribeUrl` is the live link. */
  Obligations: ComplianceObligations;
}

/**
 * The template's highest-priority active content of one type, or `undefined` when it has none.
 * A lower `Priority` number wins, as in `MJTemplateEntityExtended.GetHighestPriorityContent`;
 * unlike that method this skips inactive content and tolerates content with no type.
 */
export function FindActiveTemplateContent(
  template: MJTemplateEntityExtended,
  type: MessageTemplateContentType,
): MJTemplateContentEntity | undefined {
  const wanted = type.toLowerCase();
  return template.Content
    .filter((c) => c.IsActive && hasText(c.TemplateText) && c.Type?.trim().toLowerCase() === wanted)
    .sort((a, b) => a.Priority - b.Priority)[0];
}

/** True for a string with something other than whitespace in it. */
function hasText(value: string | null | undefined): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Loads a message template from the template engine's cache and checks that it can produce a
 * body. Throws with a caller-facing message when the template does not exist, is inactive, or has
 * no active `Text` or `HTML` content.
 */
export async function ResolveMessageTemplate(
  templateID: string,
  contextUser: UserInfo,
  provider?: IMetadataProvider,
): Promise<MJTemplateEntityExtended> {
  if (!TemplateEngineServer.Instance.Loaded) {
    await TemplateEngineServer.Instance.Config(false, contextUser, provider);
  }
  const template = TemplateEngineServer.Instance.FindTemplateByID(templateID);
  if (!template) {
    throw new Error(`Template '${templateID}' not found`);
  }
  if (!template.IsActive) {
    throw new Error(`Template '${template.Name}' is not active`);
  }
  if (!FindActiveTemplateContent(template, 'Text') && !FindActiveTemplateContent(template, 'HTML')) {
    throw new Error(`Template '${template.Name}' has no active Text or HTML content`);
  }
  return template;
}

/** `{% template "Name" %}`: the embed tag of the template engine's `TemplateEmbed` extension. */
const EMBEDDED_TEMPLATE_TAG = /\{%-?\s*template\s+["']([^"']+)["']/g;

/**
 * The source text of every active content row of the template and of the templates it embeds,
 * however deep. An embed whose name does not resolve is skipped: rendering reports it.
 */
function collectTemplateSourceText(template: MJTemplateEntityExtended, visited: Set<MJTemplateEntityExtended>): string {
  if (visited.has(template)) {
    return '';
  }
  visited.add(template);
  const ownText = template.Content
    .filter((c) => c.IsActive && hasText(c.TemplateText))
    .map((c) => c.TemplateText)
    .join('\n');
  const embeddedText = [...ownText.matchAll(EMBEDDED_TEMPLATE_TAG)].map((match) => {
    const embedded = TemplateEngineServer.Instance.FindTemplate(match[1]);
    return embedded ? collectTemplateSourceText(embedded, visited) : '';
  });
  return [ownText, ...embeddedText].join('\n');
}

/**
 * The subset of `candidateNames` (a record's field names) that the template mentions, in its own
 * active content or in a template it embeds. A templated send loads and carries only these fields
 * of each recipient's record, so a column the message never shows is neither read nor stored with
 * a deferred message. A name is matched as a whole identifier, which covers `{{ FirstName }}`,
 * `{{ Recipient.FirstName }}` and `{% if FirstName %}`; a field reached only through a computed
 * key is not found and renders empty.
 */
export function FindTemplateReferencedNames(
  template: MJTemplateEntityExtended,
  candidateNames: ReadonlyArray<string>,
): string[] {
  const source = collectTemplateSourceText(template, new Set());
  const identifiers = new Set(source.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []);
  return candidateNames.filter((name) => identifiers.has(name));
}

/**
 * Turns a payload that names a template into one that carries rendered content for a single
 * recipient. A payload with no `TemplateID` is returned unchanged. `TemplateID` and
 * `TemplateData` are removed from the result. Throws when the template cannot be resolved or
 * rendered, so the caller never dispatches template source text.
 */
export async function RenderPayloadTemplate(
  payload: MessagePayload,
  context: PayloadTemplateRenderContext,
  contextUser: UserInfo,
  provider?: IMetadataProvider,
): Promise<MessagePayload> {
  const { TemplateID: templateID, TemplateData: templateData, ...content } = payload;
  if (!templateID) {
    return payload;
  }
  const template = await ResolveMessageTemplate(templateID, contextUser, provider);
  const data = buildTemplateRenderData(templateData, context);

  // Plain text is not HTML-escaped (`Tom & Co` must stay as written); HTML is.
  // An empty or blank value is "not supplied": it must not suppress the template's own content.
  const body = hasText(content.Body) ? content.Body : await renderContent(template, 'Text', data, contextUser, false);
  const htmlBody = hasText(content.HTMLBody) ? content.HTMLBody : await renderContent(template, 'HTML', data, contextUser, true);
  // The caller's blank Body / HTMLBody are dropped rather than carried through: when the template
  // has no content for that variant, the message must not go out with a whitespace-only part.
  const { Body: _callerBody, HTMLBody: _callerHTMLBody, ...rest } = content;
  return {
    ...rest,
    Subject: hasText(content.Subject) ? content.Subject : template.Name,
    ...(body !== undefined ? { Body: body } : {}),
    ...(htmlBody !== undefined ? { HTMLBody: htmlBody } : {}),
  };
}

/**
 * Builds the data a payload template sees. Mirrors the shape `TemplatedCommunicationService`
 * gives its templates (`Sender`, `Recipient`, `Comms.Obligations`) and adds the recipient's
 * fields at the top level plus the two link shortcuts, so `{{ FirstName }}` and
 * `{{ UnsubscribeUrl }}` both work.
 */
function buildTemplateRenderData(
  templateData: Record<string, unknown> | undefined,
  context: PayloadTemplateRenderContext,
): Record<string, unknown> {
  const { Recipient: recipient, Obligations: obligations } = context;
  return {
    ...(templateData ?? {}),
    Sender: recipient.SenderTemplateContext ?? {},
    Recipient: {
      ...(recipient.Principal?.RecordData ?? {}),
      ...(templateData ?? {}),
      ...(recipient.PrincipalAttributes ?? {}),
      Endpoint: {
        CommunicationEndpointID: recipient.Endpoint.CommunicationEndpointID,
        Address: recipient.Endpoint.NormalizedValue,
      },
    },
    Comms: { Obligations: obligations },
    UnsubscribeUrl: obligations.UnsubscribeURL ?? '',
    PreferenceCenterUrl: obligations.PreferenceCenterURL ?? '',
  };
}

/** Renders one content type of the template, or returns `undefined` when the template has none. */
async function renderContent(
  template: MJTemplateEntityExtended,
  type: MessageTemplateContentType,
  data: Record<string, unknown>,
  contextUser: UserInfo,
  autoescape: boolean,
): Promise<string | undefined> {
  const content = FindActiveTemplateContent(template, type);
  if (!content) {
    return undefined;
  }
  // Validation is skipped as in TemplatedCommunicationService: the data is assembled here, not
  // declared against the template's params.
  const result = await TemplateEngineServer.Instance.RenderTemplate(template, content, data, true, true, {
    ContextUser: contextUser,
    autoescape,
  });
  if (!result.Success) {
    throw new Error(`Failed to render ${type} content of template '${template.Name}': ${result.Message}`);
  }
  return result.Output;
}
