/**
 * Offset-preserving text normalization for PII detection.
 *
 * Normalizes MIME CRLF (`\r\n`) and CR (`\r`) to `\n`, non-breaking/figure/narrow no-break spaces
 * (`\u00A0`, `\u2007`, `\u202F`) to ASCII space, full-width ASCII digits (`\uFF10-\uFF19`) to ASCII `0-9`,
 * Unicode dash variants (`\u2010-\u2015`, `\u2212`, `\uFF0D`) to ASCII `-`, and strips zero-width / BOM /
 * soft-hyphen obfuscation characters (`\u200B-\u200D`, `\uFEFF`, `\u00AD`) while retaining an exact UTF-16
 * offset mapping back to the original string.
 */

/** Inclusive-start, exclusive-end UTF-16 offset range. */
export interface TextOffsetRange {
    Start: number;
    End: number;
}

/** Result of normalizing a string with an exact UTF-16 back-mapping. */
export interface NormalizedTextMapping {
    OriginalText: string;
    NormalizedText: string;
    /** True when the fast path ran with zero allocations and identity offsets. */
    IsIdentity: boolean;
    /**
     * Length `NormalizedText.length + 1` on the normalized path (null on fast path).
     * `OriginalIndexMap[i]` holds the inclusive UTF-16 start offset in `OriginalText`
     * for character `NormalizedText[i]`, and `OriginalIndexMap[NormalizedText.length] = OriginalText.length`.
     */
    OriginalIndexMap: Uint32Array | null;
    /**
     * Length `NormalizedText.length` on the normalized path (`null` on fast path).
     * `OriginalCharEndMap[i]` holds the exclusive UTF-16 end offset in `OriginalText`
     * for character `NormalizedText[i]`, enabling zero-allocation boundary checks.
     */
    OriginalCharEndMap?: Uint32Array | null;
    /** Maps a `[normStart, normEnd)` range in `NormalizedText` back to exact `[origStart, origEnd)` in `OriginalText`. */
    MapRangeToOriginal(normStart: number, normEnd: number): TextOffsetRange;
}

const CHAR_CR = 0x0d; // Carriage return (\r)
const CHAR_LF = 0x0a; // Line feed (\n)
const CHAR_NBSP = 0x00a0; // Non-breaking space (U+00A0)
const CHAR_SOFT_HYPHEN = 0x00ad; // Unicode soft hyphen (U+00AD)
const CHAR_FIGURE_SPACE = 0x2007; // Figure space (U+2007)
const CHAR_ZWSP_START = 0x200b; // Zero-width space (U+200B)
const CHAR_ZWJ_END = 0x200d; // Zero-width joiner (U+200D)
const CHAR_UNICODE_DASH_START = 0x2010; // Hyphen (U+2010)
const CHAR_UNICODE_DASH_END = 0x2015; // Horizontal bar (U+2015)
const CHAR_NNBSP = 0x202f; // Narrow no-break space (U+202F)
const CHAR_MINUS_SIGN = 0x2212; // Unicode minus sign (U+2212)
const CHAR_BOM = 0xfeff; // Byte-order mark / ZWNBSP (U+FEFF)
const CHAR_FULLWIDTH_HYPHEN = 0xff0d; // Full-width hyphen-minus (U+FF0D)
const CHAR_FULLWIDTH_ZERO = 0xff10; // Full-width digit 0 (U+FF10)
const CHAR_FULLWIDTH_NINE = 0xff19; // Full-width digit 9 (U+FF19)
const CHAR_ASCII_ZERO = 0x30; // ASCII digit 0

/** Returns true if a UTF-16 code unit requires normalization or stripping. */
function isNormalizableCodeUnit(code: number): boolean {
    if (
        code === CHAR_CR ||
        code === CHAR_NBSP ||
        code === CHAR_SOFT_HYPHEN ||
        code === CHAR_FIGURE_SPACE ||
        code === CHAR_NNBSP ||
        code === CHAR_MINUS_SIGN ||
        code === CHAR_BOM ||
        code === CHAR_FULLWIDTH_HYPHEN
    ) {
        return true;
    }
    if (code >= CHAR_ZWSP_START && code <= CHAR_ZWJ_END) {
        return true;
    }
    if (code >= CHAR_UNICODE_DASH_START && code <= CHAR_UNICODE_DASH_END) {
        return true;
    }
    return code >= CHAR_FULLWIDTH_ZERO && code <= CHAR_FULLWIDTH_NINE;
}

/** Returns true if a UTF-16 code unit should be omitted from normalized text. */
function isStrippedCodeUnit(code: number): boolean {
    return (
        code === CHAR_SOFT_HYPHEN ||
        code === CHAR_BOM ||
        (code >= CHAR_ZWSP_START && code <= CHAR_ZWJ_END)
    );
}

/** Checks in a single linear scan whether the input contains any character needing normalization. */
function needsNormalization(input: string): boolean {
    for (let i = 0; i < input.length; i++) {
        if (isNormalizableCodeUnit(input.charCodeAt(i))) {
            return true;
        }
    }
    return false;
}

/** Maps a single non-stripped normalizable code unit to its replacement char (`null` if unchanged). */
function mapNormalizedChar(code: number): string | null {
    if (code === CHAR_CR) {
        return '\n';
    }
    if (code === CHAR_NBSP || code === CHAR_FIGURE_SPACE || code === CHAR_NNBSP) {
        return ' ';
    }
    if (code >= CHAR_FULLWIDTH_ZERO && code <= CHAR_FULLWIDTH_NINE) {
        return String.fromCharCode(CHAR_ASCII_ZERO + (code - CHAR_FULLWIDTH_ZERO));
    }
    if (
        (code >= CHAR_UNICODE_DASH_START && code <= CHAR_UNICODE_DASH_END) ||
        code === CHAR_MINUS_SIGN ||
        code === CHAR_FULLWIDTH_HYPHEN
    ) {
        return '-';
    }
    return null;
}

/**
 * Normalizes `input` in `O(n)` time while preserving exact UTF-16 offset back-mapping.
 * Takes an `O(1)` extra-memory fast path when no normalizable characters exist.
 */
export function NormalizeWithOffsetMap(input: string): NormalizedTextMapping {
    if (input.length === 0 || !needsNormalization(input)) {
        return {
            OriginalText: input,
            NormalizedText: input,
            IsIdentity: true,
            OriginalIndexMap: null,
            OriginalCharEndMap: null,
            MapRangeToOriginal(normStart: number, normEnd: number): TextOffsetRange {
                const clampedStart = Math.max(0, Math.min(normStart, input.length));
                const clampedEnd = Math.max(clampedStart, Math.min(normEnd, input.length));
                return { Start: clampedStart, End: clampedEnd };
            },
        };
    }

    const inputLen = input.length;
    const rawStarts = new Uint32Array(inputLen + 1);
    const rawEnds = new Uint32Array(inputLen);
    const chunks: string[] = [];

    let outLen = 0;
    let copyRunStart = 0;
    let i = 0;
    while (i < inputLen) {
        const code = input.charCodeAt(i);
        if (isStrippedCodeUnit(code)) {
            if (i > copyRunStart) {
                chunks.push(input.slice(copyRunStart, i));
            }
            i++;
            copyRunStart = i;
            continue;
        }
        const replacement = mapNormalizedChar(code);
        if (replacement !== null) {
            if (i > copyRunStart) {
                chunks.push(input.slice(copyRunStart, i));
            }
            const consumed = code === CHAR_CR && i + 1 < inputLen && input.charCodeAt(i + 1) === CHAR_LF ? 2 : 1;
            chunks.push(replacement);
            rawStarts[outLen] = i;
            rawEnds[outLen] = i + consumed;
            outLen++;
            i += consumed;
            copyRunStart = i;
            continue;
        }
        rawStarts[outLen] = i;
        rawEnds[outLen] = i + 1;
        outLen++;
        i++;
    }
    if (copyRunStart < inputLen) {
        chunks.push(input.slice(copyRunStart, inputLen));
    }

    const normalizedText = chunks.length === 1 ? chunks[0] : chunks.join('');
    const normLen = outLen;
    rawStarts[normLen] = inputLen;
    const originalIndexMap = rawStarts.subarray(0, normLen + 1);
    const originalCharEndMap = rawEnds.subarray(0, normLen);

    return {
        OriginalText: input,
        NormalizedText: normalizedText,
        IsIdentity: false,
        OriginalIndexMap: originalIndexMap,
        OriginalCharEndMap: originalCharEndMap,
        MapRangeToOriginal(normStart: number, normEnd: number): TextOffsetRange {
            const clampedStart = Math.max(0, Math.min(normStart, normLen));
            const clampedEnd = Math.max(clampedStart, Math.min(normEnd, normLen));
            if (clampedStart >= clampedEnd) {
                const pos = originalIndexMap[clampedStart];
                return { Start: pos, End: pos };
            }
            return {
                Start: originalIndexMap[clampedStart],
                End: originalCharEndMap[clampedEnd - 1],
            };
        },
    };
}

/** Returns true if a UTF-16 code unit is a Unicode dash normalized to ASCII `-`. */
export function IsUnicodeDashCodeUnit(code: number): boolean {
    return (
        (code >= CHAR_UNICODE_DASH_START && code <= CHAR_UNICODE_DASH_END) ||
        code === CHAR_MINUS_SIGN ||
        code === CHAR_FULLWIDTH_HYPHEN
    );
}

/** Result of case-folding text while preserving exact UTF-16 back-mapping (safe for length-changing chars like `İ`). */
export interface CaseFoldedTextMapping {
    OriginalText: string;
    FoldedText: string;
    /** True when `FoldedText[i]` maps 1:1 to `OriginalText[i]` (pure-ASCII fast path). */
    IsOneToOne: boolean;
    /** Inclusive original UTF-16 start index for each code unit in `FoldedText` (null when `IsOneToOne`). */
    OrigStartMap: Uint32Array | null;
    /** Exclusive original UTF-16 end index for each code unit in `FoldedText` (null when `IsOneToOne`). */
    OrigEndMap: Uint32Array | null;
    /** Returns true when `[foldedStart, foldedEnd)` does not split a multi-unit folded code point. */
    IsAlignedRange(foldedStart: number, foldedEnd: number): boolean;
    /** Maps a `[foldedStart, foldedEnd)` range in `FoldedText` back to exact `[Start, End)` in `OriginalText`. */
    MapRangeToOriginal(foldedStart: number, foldedEnd: number): TextOffsetRange;
}

function isPureAscii(input: string): boolean {
    for (let i = 0; i < input.length; i++) {
        if (input.charCodeAt(i) >= 0x80) {
            return false;
        }
    }
    return true;
}

/**
 * Case-folds `input` (`toLowerCase()`) in `O(n)` time while preserving exact UTF-16 offsets back to
 * `input`, avoiding offset drift from length-expanding characters such as Turkish dotted `İ` (`U+0130`).
 */
export function FoldCaseWithOffsetMap(input: string): CaseFoldedTextMapping {
    if (input.length === 0 || isPureAscii(input)) {
        const folded = input.toLowerCase();
        return {
            OriginalText: input,
            FoldedText: folded,
            IsOneToOne: true,
            OrigStartMap: null,
            OrigEndMap: null,
            IsAlignedRange(): boolean {
                return true;
            },
            MapRangeToOriginal(foldedStart: number, foldedEnd: number): TextOffsetRange {
                const start = Math.max(0, Math.min(foldedStart, input.length));
                const end = Math.max(start, Math.min(foldedEnd, input.length));
                return { Start: start, End: end };
            },
        };
    }

    const parts: string[] = [];
    const origStarts: number[] = [];
    const origEnds: number[] = [];
    let isOneToOne = true;

    let i = 0;
    while (i < input.length) {
        const code = input.charCodeAt(i);
        const isHighSurrogate = code >= 0xd800 && code <= 0xdbff && i + 1 < input.length;
        const nextCode = isHighSurrogate ? input.charCodeAt(i + 1) : 0;
        const step = isHighSurrogate && nextCode >= 0xdc00 && nextCode <= 0xdfff ? 2 : 1;
        const slice = step === 1 ? input[i] : input.slice(i, i + 2);
        const foldedSlice = slice.toLowerCase();
        parts.push(foldedSlice);

        if (foldedSlice.length !== step) {
            isOneToOne = false;
        }
        for (let k = 0; k < foldedSlice.length; k++) {
            origStarts.push(i);
            origEnds.push(i + step);
        }
        i += step;
    }

    const foldedText = parts.join('');
    if (isOneToOne && foldedText.length === input.length) {
        return {
            OriginalText: input,
            FoldedText: foldedText,
            IsOneToOne: true,
            OrigStartMap: null,
            OrigEndMap: null,
            IsAlignedRange(): boolean {
                return true;
            },
            MapRangeToOriginal(foldedStart: number, foldedEnd: number): TextOffsetRange {
                const start = Math.max(0, Math.min(foldedStart, input.length));
                const end = Math.max(start, Math.min(foldedEnd, input.length));
                return { Start: start, End: end };
            },
        };
    }

    const foldedLen = foldedText.length;
    const origStartMap = new Uint32Array(foldedLen);
    const origEndMap = new Uint32Array(foldedLen);
    for (let k = 0; k < foldedLen; k++) {
        origStartMap[k] = origStarts[k];
        origEndMap[k] = origEnds[k];
    }

    return {
        OriginalText: input,
        FoldedText: foldedText,
        IsOneToOne: false,
        OrigStartMap: origStartMap,
        OrigEndMap: origEndMap,
        IsAlignedRange(foldedStart: number, foldedEnd: number): boolean {
            if (foldedStart < 0 || foldedEnd > foldedLen || foldedStart >= foldedEnd) {
                return false;
            }
            const leftClean = foldedStart === 0 || origStartMap[foldedStart] !== origStartMap[foldedStart - 1];
            const rightClean = foldedEnd === foldedLen || origStartMap[foldedEnd] !== origStartMap[foldedEnd - 1];
            return leftClean && rightClean;
        },
        MapRangeToOriginal(foldedStart: number, foldedEnd: number): TextOffsetRange {
            const clampedStart = Math.max(0, Math.min(foldedStart, foldedLen));
            const clampedEnd = Math.max(clampedStart, Math.min(foldedEnd, foldedLen));
            if (clampedStart >= clampedEnd) {
                const pos = clampedStart < foldedLen ? origStartMap[clampedStart] : input.length;
                return { Start: pos, End: pos };
            }
            return {
                Start: origStartMap[clampedStart],
                End: origEndMap[clampedEnd - 1],
            };
        },
    };
}

/** Stateful wrapper class over `NormalizeWithOffsetMap` for object-oriented consumers. */
export class OffsetMappedNormalizer {
    /** Normalizes text and returns an offset-mapped descriptor. */
    public Normalize(input: string): NormalizedTextMapping {
        return NormalizeWithOffsetMap(input);
    }
}
