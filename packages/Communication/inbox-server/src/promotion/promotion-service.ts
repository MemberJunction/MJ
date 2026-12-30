import { NormalizeCanonicalText, ReanchorTextQuote, type TextQuoteAnchor } from '../crypto/inbox-crypto.js';

/**
 * Error thrown when a requested redaction span cannot be resolved against the normalized
 * source text. Fails closed so sensitive text is never shared unredacted.
 */
export class UnresolvedRedactionError extends Error {
  public readonly SpanIndex: number;

  constructor(spanIndex: number, message: string) {
    super(message);
    this.name = 'UnresolvedRedactionError';
    this.SpanIndex = spanIndex;
  }
}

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
  /** Required when redacting by numeric offsets without an Anchor; fails closed on mismatch. */
  ExpectedText?: string;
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
 * Convert an offset measured in a raw CRLF string into the corresponding offset
 * in its LF-normalized form so spans never drift by line-ending count.
 */
function rawOffsetToNormalizedOffset(rawText: string, rawOffset: number): number {
  const clamped = Math.max(0, Math.min(rawOffset, rawText.length));
  let crlfCount = 0;
  for (let i = 0; i < clamped; i++) {
    if (rawText[i] === '\r' && rawText[i + 1] === '\n') {
      crlfCount++;
      i++;
    }
  }
  return clamped - crlfCount;
}

/**
 * Apply click-to-redact offsets or {@link TextQuoteAnchor} spans deterministically.
 * Normalizes `sourceText` once and applies EVERY offset against that same normalized
 * string so CRLF/LF differences can never leak trailing characters.
 * Fails closed by throwing {@link UnresolvedRedactionError} whenever any requested
 * span cannot be resolved.
 */
export function ApplyRedactions(
  sourceText: string,
  spans: ReadonlyArray<RedactionSpan>,
  secret: string,
  options?: { OffsetsAreNormalized?: boolean },
): RedactionResult {
  const normalized = NormalizeCanonicalText(sourceText);
  // Default to raw-offset semantics so CRLF bodies can never drift or leak trailing characters.
  const offsetsNormalized = options?.OffsetsAreNormalized === true;
  const resolved: Array<{ start: number; end: number; label: string }> = [];

  for (let i = 0; i < spans.length; i++) {
    const span = spans[i];
    const label = span.ReplacementLabel?.trim() || DEFAULT_REDACTION_LABEL;
    let matched = false;

    if (span.Anchor) {
      const match = ReanchorTextQuote(span.Anchor, normalized, secret);
      if (match.Matched && match.EndOffset > match.StartOffset) {
        resolved.push({ start: match.StartOffset, end: match.EndOffset, label });
        matched = true;
      } else {
        throw new UnresolvedRedactionError(
          i,
          `Redaction span ${i} anchor '${span.Anchor.Exact.slice(0, 24)}' could not be resolved against the current message text.`,
        );
      }
    }

    if (!matched) {
      if (typeof span.StartOffset === 'number' && typeof span.EndOffset === 'number') {
        const rawStart = offsetsNormalized
          ? span.StartOffset
          : rawOffsetToNormalizedOffset(sourceText, span.StartOffset);
        const rawEnd = offsetsNormalized
          ? span.EndOffset
          : rawOffsetToNormalizedOffset(sourceText, span.EndOffset);
        const start = Math.max(0, Math.min(rawStart, normalized.length));
        const end = Math.max(start, Math.min(rawEnd, normalized.length));
        if (end <= start) {
          throw new UnresolvedRedactionError(
            i,
            `Redaction span ${i} offsets [${span.StartOffset}, ${span.EndOffset}] are empty or out of bounds.`,
          );
        }
        if (typeof span.ExpectedText !== 'string' || span.ExpectedText.length === 0) {
          throw new UnresolvedRedactionError(
            i,
            `Redaction span ${i} uses numeric offsets without an Anchor or ExpectedText confirmation.`,
          );
        }
        const expected = NormalizeCanonicalText(span.ExpectedText);
        const actual = normalized.slice(start, end);
        if (actual !== expected) {
          throw new UnresolvedRedactionError(
            i,
            `Redaction span ${i} text mismatch at [${span.StartOffset}, ${span.EndOffset}]: expected '${expected.slice(0, 24)}' but found '${actual.slice(0, 24)}'.`,
          );
        }
        resolved.push({ start, end, label });
      } else {
        throw new UnresolvedRedactionError(
          i,
          `Redaction span ${i} specifies neither a resolvable Anchor nor numeric StartOffset/EndOffset.`,
        );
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

  let output = normalized;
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
