/**
 * @module @memberjunction/messaging-adapters
 * @description Reads the pixel size of a PNG, JPEG or GIF image from its file header.
 */

/** The width and height of an image, in pixels. */
export interface ImageSize {
    Width: number;
    Height: number;
}

/** The 8 bytes every PNG file starts with. */
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Bytes before the end of the PNG IHDR height field: signature (8), chunk length and type (8), width (4), height (4). */
const PNG_HEADER_BYTES = 24;

/** Bytes before the end of the GIF logical screen height: signature (6), width (2), height (2). */
const GIF_HEADER_BYTES = 10;

/** JPEG start-of-frame markers, which hold the image size. C4 (DHT), C8 (JPG) and CC (DAC) are not frames. */
const JPEG_FRAME_MARKERS = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

/** Bytes from a JPEG frame marker to the end of its width field: marker (2), length (2), precision (1), height (2), width (2). */
const JPEG_FRAME_HEADER_BYTES = 9;

/**
 * Reads the pixel size of an image from its header. Only the format that `mimeType` names is read.
 *
 * @param bytes - The image file.
 * @param mimeType - `image/png`, `image/jpeg` (or `image/jpg`) or `image/gif`, in any case.
 * @returns The size, or `null` for another type or when the header cannot be read.
 */
export function ReadImageSize(bytes: Buffer, mimeType: string): ImageSize | null {
    switch (mimeType.toLowerCase()) {
        case 'image/png':
            return readPngSize(bytes);
        case 'image/jpeg':
        case 'image/jpg':
            return readJpegSize(bytes);
        case 'image/gif':
            return readGifSize(bytes);
        default:
            return null;
    }
}

function readPngSize(bytes: Buffer): ImageSize | null {
    if (bytes.length < PNG_HEADER_BYTES || !bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)
        || bytes.toString('ascii', 12, 16) !== 'IHDR') {
        return null;
    }
    return { Width: bytes.readUInt32BE(16), Height: bytes.readUInt32BE(20) };
}

function readGifSize(bytes: Buffer): ImageSize | null {
    const signature = bytes.toString('ascii', 0, 6);
    if (bytes.length < GIF_HEADER_BYTES || (signature !== 'GIF87a' && signature !== 'GIF89a')) {
        return null;
    }
    return { Width: bytes.readUInt16LE(6), Height: bytes.readUInt16LE(8) };
}

/** Walks the JPEG segments to the first start-of-frame segment. */
function readJpegSize(bytes: Buffer): ImageSize | null {
    if (bytes.length < 2 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
        return null;
    }
    let offset = 2;
    while (offset + 4 <= bytes.length) {
        if (bytes[offset] !== 0xff) {
            return null;
        }
        const marker = bytes[offset + 1];
        if (marker === 0xff) {
            offset++;
            continue;
        }
        if (JPEG_FRAME_MARKERS.has(marker)) {
            return offset + JPEG_FRAME_HEADER_BYTES <= bytes.length
                ? { Width: bytes.readUInt16BE(offset + 7), Height: bytes.readUInt16BE(offset + 5) }
                : null;
        }
        offset += 2 + bytes.readUInt16BE(offset + 2);
    }
    return null;
}
