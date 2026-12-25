import { ReanchorTextQuote, type TextQuoteAnchor } from '../crypto/inbox-crypto.js';

/**
 * Severity level for Pre-Flight promotion governance checks.
 */
export type PreflightSeverity = 'Blocking' | 'Warning';

/**
 * Finding produced before promoting an Inbox message to a team-visible `Shared Snapshot`.
 */
export interface PreflightWarning {
  Code: string;
  Severity: PreflightSeverity;
  Message: string;
  MatchedSample?: string;
}

/**
 * Click-to-redact span applied deterministically before writing a `Shared Snapshot`.
 */
export interface RedactionSpan {
  StartOffset?: number;
  EndOffset?: number;
  Anchor?: TextQuoteAnchor;
  ReplacementLabel?: string;
}

/**
 * Output of {@link ApplyRedactions}.
 */
export interface RedactionResult {
  RedactedText: string;
  AppliedRedactions: Array<{
    StartOffset: number;
    EndOffset: number;
    ReplacementLabel: string;
  }>;
}

const DEFAULT_REDACTION_LABEL = '[REDACTED]';

const PREFLIGHT_PATTERNS: ReadonlyArray<{
  code: string;
  severity: PreflightSeverity;
  message: string;
  regex: RegExp;
}> = [
  {
    code: 'SSN_PATTERN',
    severity: 'Blocking',
    message: 'Potential Social Security Number detected; redact before sharing snapshot.',
    regex: /\b\d{3}-\d{2}-\d{4}\b/,
  },
  {
    code: 'SECRET_TOKEN',
    severity: 'Blocking',
    message: 'Potential API key or bearer secret detected; redact before sharing snapshot.',
    regex: /\b(?:sk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16})\b/,
  },
  {
    code: 'PRIVILEGED_NOTICE',
    severity: 'Warning',
    message: 'Message references confidential or privileged material.',
    regex: /\b(?:attorney-client privileged|strictly confidential|do not distribute|legal hold)\b/i,
  },
  {
    code: 'PAYMENT_CARD_LIKE',
    severity: 'Blocking',
    message: 'Potential payment card sequence detected; redact before sharing snapshot.',
    regex: /\b(?:\d{4}[-\s]?){3}\d{4}\b/,
  },
];

/**
 * Run deterministic pre-flight governance checks on text prior to creating a
 * team-visible `Shared Snapshot`.
 */
export function RunPromotionPreflight(
  text: string,
  isExternalAudience: boolean,
): PreflightWarning[] {
  const warnings: PreflightWarning[] = [];

  for (const rule of PREFLIGHT_PATTERNS) {
    const match = rule.regex.exec(text);
    if (match) {
      warnings.push({
        Code: rule.code,
        Severity: rule.severity,
        Message: rule.message,
        MatchedSample: maskSample(match[0]),
      });
    }
  }

  if (isExternalAudience) {
    warnings.push({
      Code: 'EXTERNAL_AUDIENCE',
      Severity: 'Warning',
      Message: 'Thread includes external participants; verify recipient consent and redactions before sharing.',
    });
  }

  return warnings;
}

function maskSample(sample: string): string {
  if (sample.length <= 4) {
    return '***';
  }
  return `${sample.slice(0, 2)}***${sample.slice(-2)}`;
}

/**
 * Apply click-to-redact offsets or {@link TextQuoteAnchor} spans deterministically.
 * Resolves anchors via {@link ReanchorTextQuote} so redactions survive minor edits.
 */
export function ApplyRedactions(
  sourceText: string,
  spans: ReadonlyArray<RedactionSpan>,
  secret: string,
): RedactionResult {
  const resolved: Array<{ start: number; end: number; label: string }> = [];

  for (const span of spans) {
    const label = span.ReplacementLabel?.trim() || DEFAULT_REDACTION_LABEL;
    if (span.Anchor) {
      const match = ReanchorTextQuote(span.Anchor, sourceText, secret);
      if (match.Matched && match.EndOffset > match.StartOffset) {
        resolved.push({ start: match.StartOffset, end: match.EndOffset, label });
        continue;
      }
    }
    if (typeof span.StartOffset === 'number' && typeof span.EndOffset === 'number') {
      const start = Math.max(0, Math.min(span.StartOffset, sourceText.length));
      const end = Math.max(start, Math.min(span.EndOffset, sourceText.length));
      if (end > start) {
        resolved.push({ start, end, label });
      }
    }
  }

  // Merge overlapping spans and replace from back to front so earlier offsets stay valid.
  resolved.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: Array<{ start: number; end: number; label: string }> = [];
  for (const span of resolved) {
    const prev = merged[merged.length - 1];
    if (prev && span.start <= prev.end) {
      prev.end = Math.max(prev.end, span.end);
    } else {
      merged.push({ ...span });
    }
  }

  let output = sourceText;
  for (let i = merged.length - 1; i >= 0; i--) {
    const s = merged[i];
    output = output.slice(0, s.start) + s.label + output.slice(s.end);
  }

  return {
    RedactedText: output,
    AppliedRedactions: merged.map((s) => ({
      StartOffset: s.start,
      EndOffset: s.end,
      ReplacementLabel: s.label,
    })),
  };
}
