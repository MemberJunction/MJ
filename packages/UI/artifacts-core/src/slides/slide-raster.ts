import { ComputeZipCrc32 } from '../office/office-zip-util.js';

/** Validate bounded image structure without allocating a decompressed pixel buffer. */
export function ReadSlideRaster(bytes: Uint8Array) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes.length < 12) return;
    if (HasSlidePngSignature(bytes)) return png(bytes, view);
    if (view.getUint16(0) === 0xffd8) return jpeg(bytes, view);
    const tag = fourCC(bytes, 0);
    if (tag === 'GIF8') return gif(bytes, view);
    if (tag === 'RIFF' && fourCC(bytes, 8) === 'WEBP') return webp(bytes, view);
}

function fourCC(bytes: Uint8Array, offset: number): string {
    return String.fromCharCode(...bytes.subarray(offset, offset + 4));
}

/** Both the native writer and remote asset reader require all eight PNG signature bytes. */
export function HasSlidePngSignature(bytes: Uint8Array): boolean {
    return [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value);
}

function png(bytes: Uint8Array, view: DataView) {
    // IHDR must be the first chunk. The color type determines the supported bit depths.
    if (bytes.length < 33 || view.getUint32(8) !== 13 || fourCC(bytes, 12) !== 'IHDR') return;
    const width = view.getInt32(16), height = view.getInt32(20);
    const depths = [[1, 2, 4, 8, 16], [], [8, 16], [1, 2, 4, 8], [8, 16], [], [8, 16]];
    if (width <= 0 || height <= 0 || !depths[bytes[25]]?.includes(bytes[24]) ||
        bytes[26] !== 0 || bytes[27] !== 0 || bytes[28] > 1) return;
    let imageBytes = 0;
    for (let offset = 8; offset + 12 <= bytes.length;) {
        const length = view.getUint32(offset);
        const type = fourCC(bytes, offset + 4);
        const crcOffset = offset + 8 + length;
        if (crcOffset + 4 > bytes.length || (offset > 8 && type === 'IHDR')) return;
        if (ComputeZipCrc32(bytes.subarray(offset + 4, crcOffset)) !== view.getUint32(crcOffset)) return;
        offset = crcOffset + 4;
        if (type === 'IDAT') imageBytes += length;
        // A zlib stream includes a two-byte header and four-byte checksum in addition to the data.
        if (type === 'IEND') return length === 0 && offset === bytes.length && imageBytes > 6
            ? { Format: 'png', Aspect: width / height } : undefined;
    }
}

function jpeg(bytes: Uint8Array, view: DataView) {
    // Walk length-prefixed segments until the first compressed scan. Exclude Huffman, JPG and DAC.
    let aspect = 0;
    for (let i = 2; i + 4 <= bytes.length && bytes[i] === 0xff;) {
        if (bytes[i + 1] === 0xff) { i++; continue; }
        const marker = bytes[i + 1];
        const size = view.getUint16(i + 2);
        if (size < 2 || i + 2 + size > bytes.length) return;
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
            if (size < 11 || size !== 8 + bytes[i + 9] * 3) return;
            const height = view.getUint16(i + 5), width = view.getUint16(i + 7);
            if (!width || !height) return;
            aspect = width / height;
        }
        i += size + 2;
        if (marker === 0xda) return aspect && size >= 8 && i + 2 < bytes.length &&
            view.getUint16(bytes.length - 2) === 0xffd9 ? { Format: 'jpeg', Aspect: aspect } : undefined;
    }
}

function gif(bytes: Uint8Array, view: DataView) {
    if (![0x3761, 0x3961].includes(view.getUint16(4)) || bytes.at(-1) !== 0x3b) return;
    const width = view.getUint16(6, true), height = view.getUint16(8, true);
    if (!width || !height) return;
    // Each color table contains 2^(N+1) RGB triples. Skip extensions using their sub-block sizes.
    const palette = (flags: number) => flags & 0x80 ? 3 << ((flags & 7) + 1) : 0;
    let offset = 13 + palette(bytes[10]);
    while (bytes[offset] === 0x21) {
        offset += 2;
        while (bytes[offset]) offset += 1 + bytes[offset];
        offset++;
    }
    if (bytes[offset] !== 0x2c || offset + 10 >= bytes.length ||
        !view.getUint16(offset + 5, true) || !view.getUint16(offset + 7, true)) return;
    offset += 10 + palette(bytes[offset + 9]);
    if (bytes[offset] < 2 || bytes[offset] > 8 || !bytes[++offset]) return;
    while (bytes[offset]) offset += 1 + bytes[offset];
    if (bytes[offset] === 0) return { Format: 'gif', Aspect: width / height };
}

function webp(bytes: Uint8Array, view: DataView) {
    if (view.getUint32(4, true) + 8 !== bytes.length) return;
    for (let i = 12; i + 8 <= bytes.length;) {
        const tag = fourCC(bytes, i);
        const size = view.getUint32(i + 4, true);
        const data = i + 8;
        i = data + size + (size & 1);
        if (i > bytes.length) return;
        if (tag === 'VP8 ' && size > 10 && (view.getUint32(data + 2) & 0xffffff) === 0x9d012a) {
            const width = view.getUint16(data + 6, true) & 0x3fff;
            const height = view.getUint16(data + 8, true) & 0x3fff;
            if (width && height) return { Format: 'webp', Aspect: width / height };
        }
        if (tag === 'VP8L' && size > 5 && bytes[data] === 0x2f) {
            const packed = view.getUint32(data + 1, true);
            const width = (packed & 0x3fff) + 1, height = ((packed >>> 14) & 0x3fff) + 1;
            if ((packed >>> 29) === 0) return { Format: 'webp', Aspect: width / height };
        }
    }
}
