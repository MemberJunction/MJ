import type {
  AgentRequestFormModel,
  AgentRequestFormQuestion,
  AgentRequestQuestionKind,
  AgentRequestQuestionOption,
} from './types.js';

/** Raw input fields needed to construct a pure L0 {@link AgentRequestFormModel}. */
export interface BuildAgentRequestFormInput {
  RequestID: string;
  AgentName?: string | null;
  RequestText?: string | null;
  Status?: string | null;
  ResponseSchema?: string | null;
  Response?: string | null;
  ResponseData?: string | null;
  ExpiresAt?: string | Date | null;
  ResponseByName?: string | null;
  RespondedAt?: string | Date | null;
  ConversationID?: string | null;
  AllowReassign?: boolean;
}

/** Validation result for L0 Agent Request form submission values. */
export interface AgentRequestFormValidationResult {
  Valid: boolean;
  Errors: Record<string, string>;
}

/** Structured submission payload ready for saving back onto `MJ: AI Agent Requests`. */
export interface AgentRequestFormSubmission {
  Status: 'Approved' | 'Rejected' | 'Responded';
  Response: string;
  ResponseData: Record<string, unknown>;
}

const VALID_STATUSES: ReadonlySet<AgentRequestFormModel['Status']> = new Set([
  'Requested',
  'Approved',
  'Rejected',
  'Responded',
  'Canceled',
  'Expired',
]);

function normalizeStatus(raw: string | null | undefined, expiresAt: string | null): AgentRequestFormModel['Status'] {
  const trimmed = (raw ?? '').trim() as AgentRequestFormModel['Status'];
  const base: AgentRequestFormModel['Status'] = VALID_STATUSES.has(trimmed) ? trimmed : 'Requested';
  if (base === 'Requested' && expiresAt) {
    const expMs = Date.parse(expiresAt);
    if (Number.isFinite(expMs) && expMs < Date.now()) {
      return 'Expired';
    }
  }
  return base;
}

function toIsoStringOrNull(value: string | Date | null | undefined): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  return value.trim().length > 0 ? value.trim() : null;
}

function mapQuestionType(rawType: unknown): AgentRequestQuestionKind {
  if (typeof rawType === 'string') {
    switch (rawType.trim().toLowerCase()) {
      case 'textarea':
      case 'longtext':
      case 'multiline':
        return 'textarea';
      case 'number':
      case 'integer':
      case 'currency':
      case 'slider':
        return 'number';
      case 'boolean':
      case 'checkbox':
      case 'toggle':
        return 'boolean';
      case 'multiselect':
      case 'checkboxgroup':
      case 'tags':
        return 'multiselect';
      case 'buttongroup':
      case 'radio':
      case 'choice':
        return 'choice';
      case 'dropdown':
      case 'select':
        return 'select';
      case 'date':
      case 'datetime':
        return 'date';
      default:
        return 'text';
    }
  }
  if (rawType && typeof rawType === 'object' && !Array.isArray(rawType)) {
    const obj = rawType as Record<string, unknown>;
    return mapQuestionType(obj['type']);
  }
  return 'text';
}

function parseQuestionOptions(rawType: unknown, rawQuestion: Record<string, unknown>): AgentRequestQuestionOption[] | undefined {
  const candidates =
    (rawType && typeof rawType === 'object' && !Array.isArray(rawType)
      ? (rawType as Record<string, unknown>)['options']
      : undefined) ?? rawQuestion['options'];
  if (!Array.isArray(candidates)) {
    return undefined;
  }
  const options: AgentRequestQuestionOption[] = [];
  for (const item of candidates) {
    if (typeof item === 'string') {
      options.push({ Value: item, Label: item });
    } else if (item && typeof item === 'object' && !Array.isArray(item)) {
      const rec = item as Record<string, unknown>;
      const val = rec['value'] !== undefined ? String(rec['value']) : rec['Value'] !== undefined ? String(rec['Value']) : '';
      const label =
        (typeof rec['label'] === 'string' && rec['label']) ||
        (typeof rec['Label'] === 'string' && rec['Label']) ||
        val;
      if (val) {
        options.push({ Value: val, Label: label });
      }
    }
  }
  return options.length > 0 ? options : undefined;
}

function parseQuestionsFromSchema(responseSchema: string | null | undefined): {
  Questions: AgentRequestFormQuestion[];
  HasApprovalActions: boolean;
} {
  if (!responseSchema || !responseSchema.trim()) {
    return { Questions: [], HasApprovalActions: true };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(responseSchema);
  } catch {
    return { Questions: [], HasApprovalActions: true };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { Questions: [], HasApprovalActions: true };
  }
  const root = parsed as Record<string, unknown>;
  const rawQuestions = Array.isArray(root['questions']) ? root['questions'] : [];
  const questions: AgentRequestFormQuestion[] = [];
  for (let i = 0; i < rawQuestions.length; i++) {
    const entry = rawQuestions[i];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      continue;
    }
    const q = entry as Record<string, unknown>;
    const id = typeof q['id'] === 'string' && q['id'].trim() ? q['id'].trim() : `q_${i + 1}`;
    const label = typeof q['label'] === 'string' && q['label'].trim() ? q['label'].trim() : id;
    const kind = mapQuestionType(q['type']);
    const options = parseQuestionOptions(q['type'], q);
    questions.push({
      ID: id,
      Label: label,
      HelpText: typeof q['helpText'] === 'string' ? q['helpText'] : undefined,
      Kind: kind,
      Required: Boolean(q['required']),
      Placeholder: typeof q['placeholder'] === 'string' ? q['placeholder'] : undefined,
      DefaultValue:
        typeof q['defaultValue'] === 'string' ||
        typeof q['defaultValue'] === 'number' ||
        typeof q['defaultValue'] === 'boolean' ||
        Array.isArray(q['defaultValue'])
          ? (q['defaultValue'] as string | number | boolean | string[])
          : null,
      Options: options,
    });
  }

  // Show Approve/Reject buttons when there are no custom questions OR the form is approval-oriented
  const mode = typeof root['mode'] === 'string' ? root['mode'].toLowerCase() : '';
  const hasApprovalActions = questions.length === 0 || mode === 'approval' || root['allowApproval'] === true;
  return { Questions: questions, HasApprovalActions: hasApprovalActions };
}

/** Translates an `MJ: AI Agent Requests` record into a pure L0 {@link AgentRequestFormModel}. */
export function BuildAgentRequestFormModel(input: BuildAgentRequestFormInput): AgentRequestFormModel {
  const expiresAt = toIsoStringOrNull(input.ExpiresAt);
  const status = normalizeStatus(input.Status, expiresAt);
  const { Questions, HasApprovalActions } = parseQuestionsFromSchema(input.ResponseSchema);

  return {
    RequestID: input.RequestID,
    AgentName: input.AgentName?.trim() || 'AI Agent',
    RequestText: input.RequestText?.trim() || 'An agent is waiting for your input.',
    Status: status,
    IsOpen: status === 'Requested',
    ExpiresAt: expiresAt,
    ResponseByName: input.ResponseByName?.trim() || null,
    RespondedAt: toIsoStringOrNull(input.RespondedAt),
    ResponseSummary: input.Response?.trim() || null,
    HasApprovalActions,
    AllowReassign: input.AllowReassign !== false && status === 'Requested',
    Questions,
    FallbackConversationID: input.ConversationID?.trim() || null,
  };
}

/** Validates form values against all required questions in an {@link AgentRequestFormModel}. */
export function ValidateAgentRequestFormValues(
  model: AgentRequestFormModel,
  values: Readonly<Record<string, unknown>>,
): AgentRequestFormValidationResult {
  const errors: Record<string, string> = {};
  for (const q of model.Questions) {
    if (!q.Required) {
      continue;
    }
    const raw = values[q.ID];
    const isEmpty =
      raw === undefined ||
      raw === null ||
      (typeof raw === 'string' && raw.trim().length === 0) ||
      (Array.isArray(raw) && raw.length === 0);
    if (isEmpty) {
      errors[q.ID] = `${q.Label} is required.`;
    }
  }
  return { Valid: Object.keys(errors).length === 0, Errors: errors };
}

/** Builds a clean status/response/responseData payload for saving back to `MJ: AI Agent Requests`. */
export function BuildAgentRequestSubmission(
  decision: 'Approved' | 'Rejected' | 'Responded',
  comment: string,
  values: Readonly<Record<string, unknown>> = {},
): AgentRequestFormSubmission {
  const trimmedComment = comment.trim();
  const responseData: Record<string, unknown> = { ...values };
  const summaryParts: string[] = [];
  if (trimmedComment) {
    summaryParts.push(trimmedComment);
  }
  for (const [k, v] of Object.entries(values)) {
    if (v !== undefined && v !== null && String(v).trim().length > 0) {
      summaryParts.push(`${k}: ${Array.isArray(v) ? v.join(', ') : String(v)}`);
    }
  }
  return {
    Status: decision,
    Response: summaryParts.length > 0 ? summaryParts.join(' | ') : decision,
    ResponseData: responseData,
  };
}
