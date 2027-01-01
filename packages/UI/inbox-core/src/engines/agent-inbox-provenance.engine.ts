import type { InboxAccountModel, InboxMessageModel } from '../types/inbox-models.js';

/**
 * Pure L0 provenance view model surfaced on Agent Inbox message cards.
 * Keeps agent handling (`AgentHandledAt`), rule evaluation, trust state, and sanitizer findings
 * visually distinct from human read/unread state (`IsRead`).
 */
export interface InboxMessageProvenanceViewModel {
  IsQuarantined: boolean;
  QuarantineTitle: string | null;
  QuarantineDetail: string | null;
  ShowProvenanceStrip: boolean;
  HandledSummary: string | null;
  RuleLabel: string | null;
  TrustBadge: { Tone: 'ok' | 'warn' | 'danger'; Label: string } | null;
  SanitizerNotes: string[];
}

function safeParseRecord(raw: string | null | undefined): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || !trimmed.startsWith('{')) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    return null;
  }
  return null;
}

function asTrimmedString(val: unknown): string {
  return typeof val === 'string' ? val.trim() : '';
}

function asPositiveInt(val: unknown): number {
  return typeof val === 'number' && Number.isFinite(val) && val > 0 ? Math.floor(val) : 0;
}

function asArrayCount(val: unknown): number {
  return Array.isArray(val) ? val.length : 0;
}

function formatHandledTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  try {
    return date.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

/** Returns true when an Inbox account is owned by an AI Agent (`AgentID` populated). */
export function IsAgentOwnedAccount(account: InboxAccountModel | null | undefined): boolean {
  return Boolean(account?.AgentID && account.AgentID.trim().length > 0);
}

/** Filters accounts to Agent-owned inboxes in stable display order. */
export function GetAgentOwnedAccounts(
  accounts: ReadonlyArray<InboxAccountModel>,
): InboxAccountModel[] {
  return accounts.filter((a) => IsAgentOwnedAccount(a));
}

/**
 * Derives structured quarantine & provenance banners for a message card without exposing raw JSON
 * or unsanitized prompt prose. All field reads are type-guarded so malformed JSON never throws.
 */
export function BuildInboxMessageProvenance(
  message: InboxMessageModel,
  agentName?: string | null,
): InboxMessageProvenanceViewModel {
  const sanitizer = safeParseRecord(message.SanitizerSummaryJSON);
  const ruleEval = safeParseRecord(message.RuleEvaluationJSON);
  const isAgentContext = Boolean(
    asTrimmedString(agentName) ||
      asTrimmedString(message.AgentHandledAt) ||
      asTrimmedString(message.RuleEvaluationJSON) ||
      asTrimmedString(message.SanitizerSummaryJSON),
  );

  const sanitizerNotes: string[] = [];
  if (sanitizer) {
    const hiddenHtmlCount = asPositiveInt(sanitizer['HiddenHtmlStrippedCount']);
    const htmlCommentCount = asPositiveInt(sanitizer['HtmlCommentStrippedCount']);
    const bidiCount = asPositiveInt(sanitizer['UnicodeBidiStrippedCount']);
    const zeroWidthCount = asPositiveInt(sanitizer['ZeroWidthStrippedCount']);
    const tagSmugglingCount = asPositiveInt(sanitizer['UnicodeTagSmugglingCount']);
    const fakeBoundaryCount = asPositiveInt(sanitizer['FakeBoundaryMarkerCount']);

    const hiddenRemoved =
      hiddenHtmlCount > 0 ||
      htmlCommentCount > 0 ||
      zeroWidthCount > 0 ||
      sanitizer['HiddenTextRemoved'] === true ||
      asPositiveInt(sanitizer['HiddenTextCount']) > 0 ||
      asPositiveInt(sanitizer['HiddenTextSpans']) > 0 ||
      asArrayCount(sanitizer['HiddenTextSpans']) > 0;
    if (hiddenRemoved) {
      sanitizerNotes.push('Hidden text stripped');
    }

    const injectionFlagged =
      fakeBoundaryCount > 0 ||
      tagSmugglingCount > 0 ||
      bidiCount > 0 ||
      sanitizer['InjectionMarkersDetected'] === true ||
      asPositiveInt(sanitizer['InjectionMarkerCount']) > 0 ||
      asArrayCount(sanitizer['InjectionPatterns']) > 0 ||
      asArrayCount(sanitizer['Flags']) > 0;
    if (injectionFlagged) {
      sanitizerNotes.push('Prompt-injection markers flagged');
    }

    const strippedCount =
      asPositiveInt(sanitizer['StrippedElements']) ||
      asArrayCount(sanitizer['StrippedTags']) ||
      asPositiveInt(sanitizer['StrippedTags']);
    if (strippedCount > 0) {
      sanitizerNotes.push(`${strippedCount} active HTML element(s) removed`);
    }

    const blockedAttachments =
      asPositiveInt(sanitizer['BlockedAttachments']) || asArrayCount(sanitizer['BlockedAttachments']);
    if (blockedAttachments > 0) {
      sanitizerNotes.push(`${blockedAttachments} unsafe attachment(s) blocked`);
    }

    const blockedImages =
      asPositiveInt(sanitizer['ExternalImagesBlocked']) || asArrayCount(sanitizer['BlockedUrls']);
    if (blockedImages > 0) {
      sanitizerNotes.push(`${blockedImages} remote resource(s) blocked`);
    }

    if (Array.isArray(sanitizer['Findings'])) {
      for (const finding of sanitizer['Findings']) {
        const cleanFinding = asTrimmedString(finding);
        if (cleanFinding && !sanitizerNotes.includes(cleanFinding) && sanitizerNotes.length < 6) {
          sanitizerNotes.push(cleanFinding);
        }
      }
    }
  }

  const normalizedDecision = (
    asTrimmedString(ruleEval?.['Decision']) || asTrimmedString(ruleEval?.['Action'])
  ).toLowerCase();
  const heldForApproval = ruleEval?.['HeldForApproval'] === true;
  const isRunTainted = ruleEval?.['IsRunTainted'] === true;

  const isQuarantined =
    message.TrustState === 'Quarantined' ||
    message.SanitizerStatus === 'Held' ||
    normalizedDecision === 'quarantine' ||
    normalizedDecision === 'hold';

  let quarantineTitle: string | null = null;
  let quarantineDetail: string | null = null;
  if (isQuarantined) {
    quarantineTitle =
      normalizedDecision === 'hold' || heldForApproval || message.SanitizerStatus === 'Held'
        ? 'Held for owner review'
        : 'Quarantined — agent actions blocked';
    const sanReason = asTrimmedString(sanitizer?.['Reason']);
    const sanSummary = asTrimmedString(sanitizer?.['Summary']);
    const ruleReason = asTrimmedString(ruleEval?.['Reason']);
    if (sanReason) {
      quarantineDetail = sanReason;
    } else if (sanSummary) {
      quarantineDetail = sanSummary;
    } else if (ruleReason) {
      quarantineDetail = ruleReason;
    } else if (sanitizerNotes.length > 0) {
      quarantineDetail = sanitizerNotes.join(' · ');
    } else {
      quarantineDetail =
        'This message was quarantined before agent processing. Review the sanitized content before acting.';
    }
  }

  let handledSummary: string | null = null;
  const handledAt = asTrimmedString(message.AgentHandledAt);
  if (handledAt) {
    const cleanAgent = asTrimmedString(agentName);
    const label = cleanAgent ? `Handled by ${cleanAgent}` : 'Handled by agent';
    const ts = formatHandledTimestamp(handledAt);
    handledSummary = ts ? `${label} · ${ts}` : label;
  }

  const rawRuleName =
    asTrimmedString(ruleEval?.['MatchedRuleName']) || asTrimmedString(ruleEval?.['RuleName']);
  const capMode = asTrimmedString(ruleEval?.['CapabilityMode']);
  const ruleLabel = rawRuleName ? `Rule: ${rawRuleName}` : capMode ? `Policy: ${capMode}` : null;

  let trustBadge: InboxMessageProvenanceViewModel['TrustBadge'] = null;
  if (message.TrustState === 'Quarantined' || message.SanitizerStatus === 'Held') {
    trustBadge = { Tone: 'danger', Label: message.SanitizerStatus === 'Held' ? 'Held' : 'Quarantined' };
  } else if (message.SanitizerStatus === 'Flagged') {
    trustBadge = { Tone: 'warn', Label: 'Flagged by sanitizer' };
  } else if (message.TrustState === 'Untrusted' || isRunTainted) {
    trustBadge = { Tone: 'warn', Label: isRunTainted ? 'Read-only (tainted)' : 'Untrusted sender' };
  } else if (message.SanitizerStatus === 'Sanitized') {
    trustBadge = { Tone: 'warn', Label: 'Content sanitized' };
  } else if (message.TrustState === 'Trusted' && isAgentContext) {
    // Only display the Trusted badge on Agent Inbox messages so ordinary personal mail stays serene.
    trustBadge = { Tone: 'ok', Label: 'Trusted sender' };
  }

  const showProvenanceStrip = Boolean(
    handledSummary || ruleLabel || trustBadge || sanitizerNotes.length > 0,
  );

  return {
    IsQuarantined: isQuarantined,
    QuarantineTitle: quarantineTitle,
    QuarantineDetail: quarantineDetail,
    ShowProvenanceStrip: showProvenanceStrip,
    HandledSummary: handledSummary,
    RuleLabel: ruleLabel,
    TrustBadge: trustBadge,
    SanitizerNotes: sanitizerNotes,
  };
}
