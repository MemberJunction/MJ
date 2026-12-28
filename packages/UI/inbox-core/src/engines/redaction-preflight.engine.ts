/**
 * Pure L0 TextQuoteAnchor click-to-redact and Pre-Flight governance warning engine.
 * Mirrors server-side pre-flight patterns so users see instant click-to-redact feedback.
 */

import type {
  InboxPreflightWarningModel,
  InboxRedactionSpanModel,
  InboxTextQuoteAnchor,
} from '../types/inbox-models.js';

/** Context characters captured before/after an anchored redaction quote. */
const ANCHOR_CONTEXT_LENGTH = 24; // preserves durable W3C TextQuoteAnchor context without leaking whole paragraphs

/** Default replacement token injected when redacting sensitive text. */
export const DEFAULT_REDACTION_LABEL = '[REDACTED]';

/** Candidate sensitive span highlighted for one-click redaction. */
export interface InboxRedactableCandidate {
  ID: string;
  Code: string;
  Severity: 'Blocking' | 'Warning';
  StartOffset: number;
  EndOffset: number;
  Exact: string;
  Anchor: InboxTextQuoteAnchor;
  ReplacementLabel: string;
}

const PREFLIGHT_RULES: ReadonlyArray<{
  Code: string;
  Severity: 'Blocking' | 'Warning';
  Message: string;
  Label: string;
  Regex: RegExp;
}> = [
  {
    Code: 'SSN_PATTERN',
    Severity: 'Blocking',
    Message: 'Potential Social Security Number detected; redact before sharing snapshot.',
    Label: '[REDACTED: SSN]',
    Regex: /\b\d{3}-\d{2}-\d{4}\b/g,
  },
  {
    Code: 'SECRET_TOKEN',
    Severity: 'Blocking',
    Message: 'Potential API key or bearer secret detected; redact before sharing snapshot.',
    Label: '[REDACTED: SECRET]',
    Regex: /\b(?:sk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16})\b/g,
  },
  {
    Code: 'PAYMENT_CARD_LIKE',
    Severity: 'Blocking',
    Message: 'Potential payment card sequence detected; redact before sharing snapshot.',
    Label: '[REDACTED: CARD]',
    Regex: /\b(?:\d{4}[-\s]?){3}\d{4}\b/g,
  },
  {
    Code: 'PRIVILEGED_NOTICE',
    Severity: 'Warning',
    Message: 'Message references confidential or privileged material.',
    Label: '[REDACTED: PRIVILEGED]',
    Regex: /\b(?:attorney-client privileged|strictly confidential|do not distribute|legal hold)\b/gi,
  },
  {
    Code: 'CURRENCY_AMOUNT',
    Severity: 'Warning',
    Message: 'Dollar amount detected; optionally redact pricing details before sharing.',
    Label: '[REDACTED: AMOUNT]',
    Regex: /\$\d{1,3}(?:,\d{3})*(?:\.\d{2})?\b/g,
  },
];

/** Normalize line endings to LF so client offsets match canonical server normalization. */
export function NormalizeRedactionText(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

/** Build a durable W3C-style {@link InboxTextQuoteAnchor} for an offset range. */
export function CreateTextQuoteAnchor(
  text: string,
  startOffset: number,
  endOffset: number,
): InboxTextQuoteAnchor {
  const normalized = NormalizeRedactionText(text);
  const clampedStart = Math.max(0, Math.min(startOffset, normalized.length));
  const clampedEnd = Math.max(clampedStart, Math.min(endOffset, normalized.length));
  return {
    Exact: normalized.slice(clampedStart, clampedEnd),
    Prefix: normalized.slice(Math.max(0, clampedStart - ANCHOR_CONTEXT_LENGTH), clampedStart),
    Suffix: normalized.slice(clampedEnd, Math.min(normalized.length, clampedEnd + ANCHOR_CONTEXT_LENGTH)),
    StartOffset: clampedStart,
    EndOffset: clampedEnd,
  };
}

/** Detect sensitive spans suitable for one-click redaction in the Attach-to-Record preview. */
export function DetectRedactableCandidates(text: string): InboxRedactableCandidate[] {
  const normalized = NormalizeRedactionText(text);
  const candidates: InboxRedactableCandidate[] = [];

  for (const rule of PREFLIGHT_RULES) {
    const regex = new RegExp(rule.Regex.source, rule.Regex.flags);
    let match = regex.exec(normalized);
    while (match !== null) {
      const start = match.index;
      const end = start + match[0].length;
      candidates.push({
        ID: `${rule.Code}:${start}:${end}`,
        Code: rule.Code,
        Severity: rule.Severity,
        StartOffset: start,
        EndOffset: end,
        Exact: match[0],
        Anchor: CreateTextQuoteAnchor(normalized, start, end),
        ReplacementLabel: rule.Label,
      });
      match = regex.exec(normalized);
    }
  }

  return candidates.sort((a, b) => a.StartOffset - b.StartOffset);
}

/** Toggle a redactable candidate on or off in the active redaction span list. */
export function ToggleRedactionCandidate(
  existing: ReadonlyArray<InboxRedactionSpanModel>,
  candidate: InboxRedactableCandidate,
): InboxRedactionSpanModel[] {
  const existsIndex = existing.findIndex(
    (s) => s.StartOffset === candidate.StartOffset && s.EndOffset === candidate.EndOffset,
  );
  if (existsIndex >= 0) {
    return existing.filter((_, idx) => idx !== existsIndex);
  }
  return [
    ...existing,
    {
      StartOffset: candidate.StartOffset,
      EndOffset: candidate.EndOffset,
      ExpectedText: candidate.Exact,
      Anchor: candidate.Anchor,
      ReplacementLabel: candidate.ReplacementLabel,
    },
  ].sort((a, b) => a.StartOffset - b.StartOffset);
}

/** Apply active redaction spans deterministically to produce preview text. */
export function ApplyClientRedactions(
  sourceText: string,
  spans: ReadonlyArray<InboxRedactionSpanModel>,
): string {
  const normalized = NormalizeRedactionText(sourceText);
  if (spans.length === 0) {
    return normalized;
  }
  const ordered = spans.slice().sort((a, b) => b.StartOffset - a.StartOffset);
  let output = normalized;
  for (const span of ordered) {
    const slice = output.slice(span.StartOffset, span.EndOffset);
    if (slice === span.ExpectedText) {
      output =
        output.slice(0, span.StartOffset) +
        (span.ReplacementLabel || DEFAULT_REDACTION_LABEL) +
        output.slice(span.EndOffset);
    }
  }
  return output;
}

/** Run deterministic Pre-Flight warning checks on the redacted preview text. */
export function EvaluatePreflightWarnings(
  redactedText: string,
  isExternalAudience: boolean,
): { Warnings: InboxPreflightWarningModel[]; HasBlockingWarnings: boolean } {
  const normalized = NormalizeRedactionText(redactedText);
  const warnings: InboxPreflightWarningModel[] = [];

  for (const rule of PREFLIGHT_RULES) {
    if (rule.Code === 'CURRENCY_AMOUNT') {
      continue; // optional convenience highlight, not a governance pre-flight warning
    }
    const regex = new RegExp(rule.Regex.source, rule.Regex.flags.replace('g', ''));
    const match = regex.exec(normalized);
    if (match) {
      warnings.push({
        Code: rule.Code,
        Severity: rule.Severity,
        Message: rule.Message,
        MatchedSample: maskSample(match[0]),
      });
    }
  }

  if (isExternalAudience) {
    warnings.push({
      Code: 'EXTERNAL_AUDIENCE',
      Severity: 'Warning',
      Message: 'Thread includes external participants; confirm consent and redactions before sharing.',
    });
  }

  return {
    Warnings: warnings,
    HasBlockingWarnings: warnings.some((w) => w.Severity === 'Blocking'),
  };
}

function maskSample(sample: string): string {
  if (sample.length <= 4) {
    return '***';
  }
  return `${sample.slice(0, 2)}***${sample.slice(-2)}`;
}
