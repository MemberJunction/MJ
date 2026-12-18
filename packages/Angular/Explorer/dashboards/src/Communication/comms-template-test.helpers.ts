import type {
  CommsSendTestMessageInput,
  CommsSendTestMessageOutput,
} from '@memberjunction/core-entities';

/** Content source mode for single-recipient test sends and composer forms. */
export type TestContentMode = 'template' | 'custom';

/** Active preview pane for rendered test-send output. */
export type TestPreviewTab = 'text' | 'html-rendered' | 'html-source';

/** Ordered list of message classes supported by test-send flows. */
export const TEST_MESSAGE_CLASS_OPTIONS: ReadonlyArray<NonNullable<CommsSendTestMessageInput['MessageClass']>> = [
  'Transactional',
  'Operational',
  'Marketing',
];

/** Default sample values substituted into `{{Token}}` placeholders for safe text previews. */
export const SAMPLE_MERGE_VALUES: Readonly<Record<string, string>> = {
  firstname: 'Alex',
  lastname: 'Rivera',
  fullname: 'Alex Rivera',
  name: 'Alex Rivera',
  email: 'alex.rivera@example.com',
  company: 'Acme Corp',
  unsubscribeurl: 'https://preferences.example.com/unsubscribe/sample',
  preferencecenterurl: 'https://preferences.example.com/manage/sample',
};

/** Input parameters collected from a test-send form to construct a `CommsSendTestMessageInput`. */
export interface SendTestFormPayloadInput {
  Mode: CommsSendTestMessageInput['Mode'];
  ToAddress: string;
  FromAddress?: string;
  MessageClass: NonNullable<CommsSendTestMessageInput['MessageClass']>;
  CheckComplianceGate: boolean;
  SenderID?: string | null;
  ProviderID?: string | null;
  ProviderMessageTypeID?: string | null;
  CredentialID?: string | null;
  ContentMode: TestContentMode;
  TemplateID?: string | null;
  TemplateDataJSON?: string;
  Subject: string;
  Body: string;
  HTMLBody: string;
}

const MERGE_TOKEN_REGEX = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;

/**
 * Extracts unique, sorted merge variable names from one or more template text snippets.
 */
export function ExtractMergeVariables(texts: string | ReadonlyArray<string | null | undefined>): string[] {
  const list = typeof texts === 'string' ? [texts] : texts;
  const found = new Set<string>();
  for (const raw of list) {
    const text = raw ?? '';
    MERGE_TOKEN_REGEX.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = MERGE_TOKEN_REGEX.exec(text)) !== null) {
      found.add(match[1]);
    }
  }
  return Array.from(found).sort();
}

/**
 * Strips script/style/HTML tags and replaces `{{Token}}` placeholders with sample values
 * so template previews are safe to display as plain text.
 */
export function RenderSafeSamplePreview(templateText: string): string {
  const plain = templateText
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<[^>]+>/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return plain.replace(MERGE_TOKEN_REGEX, (_full, token: string) => {
    const sample = SAMPLE_MERGE_VALUES[token.toLowerCase()];
    return sample ?? `[${token}]`;
  });
}

/**
 * Builds a formatted JSON sample merge-data payload for the given template merge variables.
 */
export function BuildSampleMergeDataJson(mergeVariables: ReadonlyArray<string>): string {
  const sampleObj: Record<string, string> = {};
  for (const token of mergeVariables) {
    const sample = SAMPLE_MERGE_VALUES[token.toLowerCase()];
    sampleObj[token] = sample ?? `Sample ${token}`;
  }
  if (Object.keys(sampleObj).length === 0) {
    sampleObj['FirstName'] = 'Alex';
  }
  return JSON.stringify(sampleObj, null, 2);
}

/** Returns true when a merge token name is a compliance unsubscribe/preference-center link token. */
export function IsComplianceMergeToken(variable: string): boolean {
  const normalized = variable.toLowerCase();
  return normalized === 'unsubscribeurl' || normalized === 'preferencecenterurl';
}

/** Wraps a merge token name in double curly braces (`{{Token}}`). */
export function FormatMergeToken(name: string): string {
  return `{{${name}}}`;
}

/**
 * Builds a normalized `CommsSendTestMessageInput` payload from form state.
 */
export function BuildSendTestMessageInput(params: SendTestFormPayloadInput): CommsSendTestMessageInput {
  const trimmedFrom = (params.FromAddress ?? '').trim();
  const input: CommsSendTestMessageInput = {
    Mode: params.Mode,
    ToAddress: params.ToAddress.trim(),
    MessageClass: params.MessageClass,
    CheckComplianceGate: params.CheckComplianceGate,
    ...(trimmedFrom ? { FromAddress: trimmedFrom } : {}),
    ...(params.SenderID ? { SenderID: params.SenderID } : {}),
    ...(params.ProviderID ? { ProviderID: params.ProviderID } : {}),
    ...(params.ProviderMessageTypeID ? { ProviderMessageTypeID: params.ProviderMessageTypeID } : {}),
    ...(params.CredentialID ? { CredentialID: params.CredentialID } : {}),
  };

  if (params.ContentMode === 'template' && params.TemplateID) {
    input.TemplateID = params.TemplateID;
    if (params.Subject.trim()) {
      input.Subject = params.Subject.trim();
    }
    if ((params.TemplateDataJSON ?? '').trim()) {
      input.TemplateDataJSON = (params.TemplateDataJSON ?? '').trim();
    }
  } else {
    input.Subject = params.Subject;
    input.Body = params.Body;
    if (params.HTMLBody.trim()) {
      input.HTMLBody = params.HTMLBody;
    }
  }

  return input;
}

/**
 * Returns the user-facing headline summarizing a `Communications.SendTestMessage` result.
 */
export function FormatSendTestResultHeadline(
  result: CommsSendTestMessageOutput | null,
  fallbackToAddress = '',
): string {
  if (!result) {
    return '';
  }
  if (!result.Success) {
    return result.ComplianceBlocked ? 'Blocked by Compliance Gate' : 'Test Message Failed';
  }
  switch (result.Mode) {
    case 'Preview':
      return 'Rendered Preview Ready';
    case 'DryRun':
      return 'Dry-Run Completed (No External Delivery)';
    case 'Send':
      return `Test Message Sent to ${result.ToAddress ?? fallbackToAddress}`;
  }
}

/** Selects the initial preview tab for a test-message response. */
export function ResolveDefaultTestPreviewTab(output: CommsSendTestMessageOutput): TestPreviewTab {
  return output.RenderedHTMLBody ? 'html-rendered' : 'text';
}
