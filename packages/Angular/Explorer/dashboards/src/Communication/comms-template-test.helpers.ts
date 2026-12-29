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
  PreviewEntityID?: string | null;
  PreviewRecordID?: string | null;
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
 * Strips script/style/HTML tags in linear O(n) time and replaces `{{Token}}` placeholders
 * with sample values so template previews are safe to display as plain text.
 */
export function RenderSafeSamplePreview(templateText: string): string {
  const plain = stripHtmlToPlainText(templateText);
  return plain.replace(MERGE_TOKEN_REGEX, (_full, token: string) => {
    const sample = SAMPLE_MERGE_VALUES[token.toLowerCase()];
    return sample ?? `[${token}]`;
  });
}

function stripHtmlToPlainText(input: string): string {
  const lower = input.toLowerCase();
  const len = input.length;
  const parts: string[] = [];
  let i = 0;

  while (i < len) {
    const lt = input.indexOf('<', i);
    if (lt === -1) {
      parts.push(input.slice(i));
      break;
    }
    if (lt > i) {
      parts.push(input.slice(i, lt));
    }

    const rawBlockEnd = findRawTextBlockEnd(lower, lt);
    if (rawBlockEnd !== -1) {
      parts.push(' ');
      i = rawBlockEnd;
      continue;
    }

    const gt = input.indexOf('>', lt + 1);
    if (gt === -1) {
      parts.push(input.slice(lt));
      break;
    }

    const tagInner = lower.slice(lt + 1, gt).trim();
    if (tagInner === 'br' || tagInner === 'br/' || tagInner.startsWith('br ') || tagInner.startsWith('br/')) {
      parts.push('\n');
    } else if (tagInner === '/p' || tagInner.startsWith('/p ')) {
      parts.push('\n\n');
    }
    i = gt + 1;
  }

  return parts.join('').replace(/\n{3,}/g, '\n\n').trim();
}

function findRawTextBlockEnd(lower: string, start: number): number {
  let tagName: 'style' | 'script' | null = null;
  if (startsWithTagName(lower, start + 1, 'style')) {
    tagName = 'style';
  } else if (startsWithTagName(lower, start + 1, 'script')) {
    tagName = 'script';
  }
  if (!tagName) {
    return -1;
  }

  const openGt = lower.indexOf('>', start + 1 + tagName.length);
  if (openGt === -1) {
    return lower.length;
  }

  const closeToken = `</${tagName}`;
  let searchFrom = openGt + 1;
  while (searchFrom < lower.length) {
    const closeIdx = lower.indexOf(closeToken, searchFrom);
    if (closeIdx === -1) {
      return lower.length;
    }
    const afterName = closeIdx + closeToken.length;
    if (afterName >= lower.length) {
      return lower.length;
    }
    const ch = lower.charCodeAt(afterName);
    if (ch === 62 /* '>' */) {
      return afterName + 1;
    }
    if (isHtmlWhitespace(ch)) {
      const closeGt = lower.indexOf('>', afterName);
      return closeGt === -1 ? lower.length : closeGt + 1;
    }
    searchFrom = afterName;
  }
  return lower.length;
}

function startsWithTagName(lower: string, offset: number, name: string): boolean {
  if (!lower.startsWith(name, offset)) {
    return false;
  }
  const nextPos = offset + name.length;
  if (nextPos >= lower.length) {
    return true;
  }
  const ch = lower.charCodeAt(nextPos);
  return ch === 62 /* '>' */ || ch === 47 /* '/' */ || ch === 60 /* '<' */ || isHtmlWhitespace(ch);
}

function isHtmlWhitespace(charCode: number): boolean {
  return charCode === 32 || charCode === 9 || charCode === 10 || charCode === 13 || charCode === 12;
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

  if (params.PreviewEntityID?.trim() && params.PreviewRecordID?.trim()) {
    input.PreviewEntityID = params.PreviewEntityID.trim();
    input.PreviewRecordID = params.PreviewRecordID.trim();
  }

  return input;
}

/** Returns `raw` trimmed when it is an http/https or same-origin root-relative URL safe for `href`, else empty string. */
export function SanitizePreviewLinkUrl(raw: string | null | undefined): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? trimmed : '';
  } catch {
    return '';
  }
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
