/**
 * Strict `https:` meeting join URL validator.
 * Zero DOM, zero Angular/React, zero MJ runtime deps (Hermes/Mobile safe).
 */

const MAX_JOIN_URL_LENGTH = 2048; // RFC-safe upper bound for meeting join URLs

function stripTrailingUrlPunctuation(raw: string): string {
  let end = raw.length;
  while (end > 0) {
    const ch = raw[end - 1];
    if (ch === '.' || ch === ',' || ch === ';' || ch === '!' || ch === '>' || ch === '"' || ch === "'") {
      end--;
      continue;
    }
    if (ch === ')') {
      const slice = raw.slice(0, end);
      const opens = (slice.match(/\(/g) ?? []).length;
      const closes = (slice.match(/\)/g) ?? []).length;
      if (closes > opens) {
        end--;
        continue;
      }
    }
    break;
  }
  return raw.slice(0, end);
}

/**
 * Strictly validate a meeting join URL, permitting ONLY well-formed `https:` URLs
 * with no embedded credentials or control characters. Rejects `javascript:`, `data:`,
 * `http:`, `vbscript:`, and malformed strings.
 */
export function ValidateSafeMeetingJoinUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = stripTrailingUrlPunctuation(raw.trim());
  if (!trimmed || trimmed.length > MAX_JOIN_URL_LENGTH) return undefined;
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return undefined;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return undefined;
    if (!parsed.hostname || parsed.username || parsed.password) return undefined;
    return parsed.toString();
  } catch {
    return undefined;
  }
}
