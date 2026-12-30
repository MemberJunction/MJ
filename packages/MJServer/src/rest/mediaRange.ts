/**
 * @fileoverview Pure HTTP `Range` header parsing for the `/media/:fileId` stream route.
 *
 * Split out of {@link module:@memberjunction/server/rest/MediaStreamHandler} (which pulls in
 * auth/config/storage at module load) so this load-bearing parsing logic is unit-testable in
 * isolation — same pattern as `peaksSidecar.ts`. These functions decide whether a request gets
 * a 206 partial body (and over which byte window) vs. a full 200 / a 416.
 *
 * Both helpers are deliberately strict single-range parsers: anything malformed, multi-range,
 * or suffix-only (`bytes=-N`) yields `undefined`, letting the caller fall back to a full read
 * (streaming path) or a 416 (buffer path).
 *
 * @module @memberjunction/server/rest/mediaRange
 */

/** A parsed, validated `Range` request against a known total size. */
export interface ParsedRange {
  start: number;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
  end: number;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
}

/**
 * A parsed `Range` request WITHOUT a known total (streaming path). `end` is undefined
 * for an open-ended `bytes=start-` request, matching `ByteRange`'s "omit End = EOF".
 */
export interface ParsedOpenRange {
  start: number;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
  end?: number;  // case-violation-ok-legacy-back-compat: optional, and the old name is also read off a value the checker cannot type; renaming it stays assignable and silently yields undefined
}

/**
 * Parses a single-range `bytes=start-end` header WITHOUT a known total (streaming path).
 * Returns the inclusive offsets, or undefined when the header is malformed/multi-range/
 * suffix-only (those we leave to the driver as a full read). `end` is left undefined when
 * open-ended (`bytes=start-`) so the driver streams to EOF.
 */
export function ParseRangeHeaderLoose(rangeHeader: string): ParsedOpenRange | undefined {
  const match = /^bytes=(\d+)-(\d*)$/.exec(rangeHeader.trim());
  if (!match) {
    return undefined;
  }
  const start = Number(match[1]);
  if (!Number.isFinite(start)) {
    return undefined;
  }
  if (match[2] === '') {
    return { start };
  }
  const end = Number(match[2]);
  if (!Number.isFinite(end) || end < start) {
    return undefined;
  }
  return { start, end };
}

/** @deprecated Use {@link ParseRangeHeaderLoose}. */
export function parseRangeHeaderLoose(rangeHeader: string): ParsedOpenRange | undefined {
  return ParseRangeHeaderLoose(rangeHeader);
}

/**
 * Parses a single-range `bytes=start-end` header against a known total (buffer path),
 * clamping `end` to the last byte. Returns undefined when unsatisfiable (→ 416) or
 * malformed/multi-range.
 */
export function ParseRange(rangeHeader: string, total: number): ParsedRange | undefined {
  const match = /^bytes=(\d+)-(\d*)$/.exec(rangeHeader.trim());
  if (!match) {
    return undefined;
  }
  const start = Number(match[1]);
  if (!Number.isFinite(start) || start >= total) {
    return undefined; // start past EOF → unsatisfiable
  }
  const requestedEnd = match[2] === '' ? total - 1 : Number(match[2]);
  const end = Math.min(requestedEnd, total - 1);
  if (end < start) {
    return undefined;
  }
  return { start, end };
}

/** @deprecated Use {@link ParseRange}. */
export function parseRange(rangeHeader: string, total: number): ParsedRange | undefined {
  return ParseRange(rangeHeader, total);
}

/**
 * Clamps a closed, total-bounded byte range so a single HTTP Range response never exceeds
 * `maxChunkBytes`. Keeps `start` intact and pulls `end` down to `start + maxChunkBytes - 1`
 * whenever the requested window is larger than the ceiling.
 */
export function ClampRangeToMaxBytes(range: ParsedRange, maxChunkBytes: number): ParsedRange {
  if (!Number.isFinite(maxChunkBytes) || maxChunkBytes <= 0) {
    return range;
  }
  const cap = Math.max(1, Math.floor(maxChunkBytes));
  const maxEnd = range.start + cap - 1;
  return {
    start: range.start,
    end: Math.min(range.end, maxEnd),
  };
}

/**
 * Clamps a streaming-path byte range (which may be open-ended `bytes=start-`) to at most
 * `maxChunkBytes` bytes, returning a closed inclusive range `{ start, end }` so browsers
 * request media in bounded chunks and re-hit permission checks between chunks.
 */
export function ClampOpenRangeToMaxBytes(range: ParsedOpenRange, maxChunkBytes: number): ParsedRange {
  const cap = Math.max(1, Number.isFinite(maxChunkBytes) && maxChunkBytes > 0 ? Math.floor(maxChunkBytes) : 1);
  const maxEnd = range.start + cap - 1;
  const end = range.end === undefined ? maxEnd : Math.min(range.end, maxEnd);
  return {
    start: range.start,
    end: Math.max(range.start, end),
  };
}

/** Classified HTTP `Range` header for bounded media streaming. */
export type ClassifiedMediaRange =
  | { Kind: 'single'; Start: number; End?: number }
  | { Kind: 'suffix'; SuffixLength: number }
  | { Kind: 'multi' }
  | { Kind: 'invalid' };

/**
 * Classifies an HTTP `Range` header into a single byte range (`bytes=start-end` / `bytes=start-`),
 * a suffix byte range (`bytes=-N`), an unsupported multi-range header (`bytes=a-b,c-d`), or
 * `invalid` so streaming and buffered handlers never fall through to an unbounded 200 on
 * suffix/multi/malformed `Range` headers.
 */
export function ClassifyMediaRangeHeader(rangeHeader: string): ClassifiedMediaRange {
  const trimmed = rangeHeader.trim();
  if (!trimmed.toLowerCase().startsWith('bytes=')) {
    return { Kind: 'invalid' };
  }
  const spec = trimmed.slice('bytes='.length).trim();
  if (!spec) {
    return { Kind: 'invalid' };
  }
  if (spec.includes(',')) {
    return { Kind: 'multi' };
  }
  const suffixMatch = /^-(\d+)$/.exec(spec);
  if (suffixMatch) {
    const suffixLength = Number(suffixMatch[1]);
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) {
      return { Kind: 'invalid' };
    }
    return { Kind: 'suffix', SuffixLength: suffixLength };
  }
  const singleMatch = /^(\d+)-(\d*)$/.exec(spec);
  if (!singleMatch) {
    return { Kind: 'invalid' };
  }
  const start = Number(singleMatch[1]);
  if (!Number.isSafeInteger(start)) {
    return { Kind: 'invalid' };
  }
  if (singleMatch[2] === '') {
    return { Kind: 'single', Start: start };
  }
  const end = Number(singleMatch[2]);
  if (!Number.isSafeInteger(end) || end < start) {
    return { Kind: 'invalid' };
  }
  return { Kind: 'single', Start: start, End: end };
}

/**
 * Resolves an HTTP suffix byte range (`bytes=-N`) against a known object size (`totalBytes`)
 * and clamps the resulting byte window to at most `maxChunkBytes`. Returns `undefined` when
 * the suffix range is unsatisfiable (empty object or non-positive suffix length).
 */
export function ResolveSuffixRange(
  suffixLength: number,
  totalBytes: number,
  maxChunkBytes: number
): ParsedRange | undefined {
  if (
    !Number.isFinite(suffixLength) ||
    suffixLength <= 0 ||
    !Number.isFinite(totalBytes) ||
    totalBytes <= 0
  ) {
    return undefined;
  }
  const total = Math.floor(totalBytes);
  const effectiveLength = Math.min(Math.floor(suffixLength), total);
  const start = total - effectiveLength;
  const end = total - 1;
  return ClampRangeToMaxBytes({ start, end }, maxChunkBytes);
}
