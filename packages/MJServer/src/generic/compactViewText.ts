/** A compact fallback for two competing large replies. Neither the buffer
 * nor the weak decoded value crosses the serializer boundary. */
export class CompactViewText {
    // Include the Buffer, the holder and the weak reference. The unpooled
    // allocation owns exactly its byteLength, including for small strings.
    private static readonly overhead = 512;
    readonly #bytes: Buffer;
    readonly #length: number;
    #decoded: WeakRef<{ Value: string }>;

    private constructor(bytes: Buffer, value: string) {
        this.#bytes = bytes;
        this.#length = value.length;
        this.#decoded = new WeakRef({ Value: value });
    }

    public Read(): string {
        const decoded = this.#decoded.deref();
        if (decoded) return decoded.Value;
        const value = this.#bytes.toString();
        this.#decoded = new WeakRef({ Value: value });
        return value;
    }

    /** An unrelated response should not decode a previous large body. Length
     * can only reject a match. Always compare the complete string on a hit. */
    public static Matches(stored: StoredText, value: unknown): boolean {
        if (typeof stored === 'string') return stored === value;
        return typeof value === 'string' && stored.#length === value.length && stored.Read() === value;
    }

    public static Value(text: StoredText): string {
        return typeof text === 'string' ? text : text.Read();
    }

    /** Only compact the incoming view. Leave an existing hot reply alone.
     * Validate both sizes before allocating and both round trips before
     * replacing either string. UTF-8 can be larger than UTF-16. A shared
     * tuple stays as-is so the first reply never pays to decode its rows. */
    public static TryFit(tuple: StoredText, reply: string, spare: number, shared = false) {
        const plain = !shared && typeof tuple === 'string';
        const previous = plain ? 2 * tuple.length : 0;
        const available = spare + previous;
        const overhead = this.overhead;
        if (overhead + reply.length + (plain ? overhead + tuple.length : 0) > available) return;
        const tupleCost = plain ? overhead + Buffer.byteLength(tuple) : 0;
        const replyCost = overhead + Buffer.byteLength(reply);
        if (tupleCost > previous || replyCost >= 2 * reply.length || tupleCost + replyCost > available) return;

        const rows = plain ? this.pack(tuple, tupleCost) : tuple;
        const text = this.pack(reply, replyCost);
        if (!rows || !text) return;
        return { Rows: rows, Text: text, Saved: previous - tupleCost, ReplyCost: replyCost };
    }

    private static pack(value: string, charge: number): CompactViewText | undefined {
        const bytes = Buffer.alloc(charge - this.overhead);
        bytes.write(value);
        // A lone surrogate would otherwise turn into a replacement character.
        return bytes.toString() === value ? new CompactViewText(bytes, value) : undefined;
    }
}

export type StoredText = string | CompactViewText;
