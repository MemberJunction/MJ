import type { GLiNERPrediction } from './WorkerProtocol.js';

// These are the GLiNER small v2.1 span checkpoint's gliner_config.json dimensions.
const SPAN_WIDTH = 12;
// The word-level span head was trained on at most 384 words per sequence.
const WORD_LIMIT = 384;
// The checkpoint supports up to 25 entity types per label prompt.
const LABEL_LIMIT = 25;
// DeBERTa's context budget includes label prompts and both special tokens.
const TOKEN_LIMIT = 512;

interface Word {
    Start: number;
    End: number;
    Tokens: number[];
}

/** An unpadded, single-document GLiNER span model input. */
export interface GLiNERInput {
    InputIDs: number[];
    WordsMask: number[];
    SpanIndices: number[];
    SpanMask: Uint8Array;
    Words: readonly Word[];
    Labels: readonly string[];
}

/** Split punctuation as well as whitespace, preserving the original JS offsets of every word. */
function tokenizeWords(text: string, encode: (word: string) => number[]): Word[] {
    const words: Word[] = [];
    for (const match of text.matchAll(/[\p{L}\p{N}\p{M}_]+(?:[-_][\p{L}\p{N}\p{M}_]+)*|[^\s]/gu)) {
        const tokens = encode(match[0]);
        if (!tokens.length) throw new Error('GLiNER tokenization failed');
        words.push({ Start: match.index, End: match.index + match[0].length, Tokens: tokens });
    }
    return words;
}

function spanTable(count: number): Pick<GLiNERInput, 'SpanIndices' | 'SpanMask'> {
    const spanIndices: number[] = [];
    const spanMask = new Uint8Array(count * SPAN_WIDTH);
    for (let start = 0; start < count; start++) {
        for (let width = 0; width < SPAN_WIDTH; width++) {
            const valid = start + width < count;
            spanIndices.push(valid ? start : 0, valid ? start + width : 0);
            spanMask[start * SPAN_WIDTH + width] = Number(valid);
        }
    }
    return { SpanIndices: spanIndices, SpanMask: spanMask };
}

/** Enforce both the splitter and backbone limits. Never truncate the tail of a chunk. */
function* wordWindows(words: Word[], prompt: number[], separator: number, labels: string[]): Generator<GLiNERInput> {
    let start = 0;
    while (start < words.length) {
        const ids = [...prompt];
        const mask = prompt.map(() => 0);
        let end = start;
        while (end < words.length && end - start < WORD_LIMIT) {
            const tokens = words[end].Tokens;
            if (ids.length + tokens.length + 1 > TOKEN_LIMIT) break;
            ids.push(...tokens);
            // First-subtoken pooling. Word positions are one-based. Prompt and continuations use zero.
            mask.push(end - start + 1, ...tokens.slice(1).map(() => 0));
            end++;
        }
        if (end === start) throw new Error('GLiNER word or label prompt exceeds the encoder context');
        ids.push(separator);
        mask.push(0);
        yield {
            InputIDs: ids, WordsMask: mask, Words: words.slice(start, end), Labels: labels,
            ...spanTable(end - start),
        };
        if (end === words.length) return;
        start = Math.max(start + 1, end - (SPAN_WIDTH - 1));
    }
}

/** Create all windows for the requested labels, even when a chunk is dense with punctuation. */
export function* GLiNERInputs(
    text: string,
    labels: readonly string[],
    encode: (value: string) => number[],
    tokenID: (specialToken: string) => number
): Generator<GLiNERInput> {
    const words = tokenizeWords(text, encode);
    const [cls, ent, sep, eos] = ['[CLS]', '<<ENT>>', '<<SEP>>', '[SEP]'].map(tokenID);
    if (![cls, ent, sep, eos].every(Number.isInteger)) throw new Error('Unsupported GLiNER tokenizer');
    for (let i = 0; i < labels.length; i += LABEL_LIMIT) {
        const group = labels.slice(i, i + LABEL_LIMIT);
        const prompt = [cls];
        for (const label of group) prompt.push(ent, ...encode(label));
        prompt.push(sep);
        yield* wordWindows(words, prompt, eos, group);
    }
}

/** Decode [1, words, width, labels] logits into half-open original chunk offsets. */
export function DecodeGLiNERLogits(
    input: GLiNERInput,
    dims: readonly number[],
    logits: Float32Array,
    threshold: number
): GLiNERPrediction[] {
    const { Words: words, Labels: labels } = input;
    if (dims.length !== 4 || dims[0] !== 1 || dims[1] !== words.length ||
        dims[2] !== SPAN_WIDTH || dims[3] !== labels.length || logits.length !== input.SpanMask.length * labels.length) {
        throw new Error('Incompatible GLiNER logits shape');
    }
    const predictions: GLiNERPrediction[] = [];
    for (let span = 0; span < input.SpanMask.length; span++) {
        if (!input.SpanMask[span]) continue;
        for (let label = 0; label < labels.length; label++) {
            const logit = logits[span * labels.length + label];
            if (!Number.isFinite(logit)) throw new Error('Non-finite GLiNER score');
            const score = 1 / (1 + Math.exp(-logit));
            if (score < threshold) continue;
            predictions.push({
                Start: words[input.SpanIndices[span * 2]].Start,
                End: words[input.SpanIndices[span * 2 + 1]].End,
                Label: labels[label], Score: score,
            });
        }
    }
    return predictions;
}
