/**
 * Unit tests for image-size.ts — the pixel size of an image, read from its file header.
 */
import { describe, it, expect } from 'vitest';
import { ReadImageSize } from '../base/image-size.js';

/** The header of a PNG file: the signature and the IHDR chunk with the width and height. */
function pngHeader(width: number, height: number): Buffer {
    const bytes = Buffer.alloc(33);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0);
    bytes.writeUInt32BE(13, 8);
    bytes.write('IHDR', 12, 'ascii');
    bytes.writeUInt32BE(width, 16);
    bytes.writeUInt32BE(height, 20);
    return bytes;
}

/** The header of a GIF file: the signature and the logical screen size. */
function gifHeader(width: number, height: number): Buffer {
    const bytes = Buffer.alloc(13);
    bytes.write('GIF89a', 0, 'ascii');
    bytes.writeUInt16LE(width, 6);
    bytes.writeUInt16LE(height, 8);
    return bytes;
}

/** The start of a JPEG file: an APP0 segment, then a baseline SOF0 frame with the size. */
function jpegHeader(width: number, height: number): Buffer {
    const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x10, ...Buffer.from('JFIF\0'), 1, 1, 0, 0, 1, 0, 1, 0, 0]);
    const sof0 = Buffer.alloc(19);
    sof0.writeUInt16BE(0xffc0, 0);
    sof0.writeUInt16BE(17, 2);
    sof0.writeUInt8(8, 4);
    sof0.writeUInt16BE(height, 5);
    sof0.writeUInt16BE(width, 7);
    return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof0]);
}

describe('ReadImageSize', () => {
    it('reads the size of a PNG image', () => {
        expect(ReadImageSize(pngHeader(1200, 800), 'image/png')).toEqual({ Width: 1200, Height: 800 });
    });

    it('reads the size of a GIF image', () => {
        expect(ReadImageSize(gifHeader(320, 200), 'image/gif')).toEqual({ Width: 320, Height: 200 });
    });

    it('reads the size of a JPEG image from its frame header, after other segments', () => {
        expect(ReadImageSize(jpegHeader(640, 480), 'image/jpeg')).toEqual({ Width: 640, Height: 480 });
        expect(ReadImageSize(jpegHeader(640, 480), 'IMAGE/JPG')).toEqual({ Width: 640, Height: 480 });
    });

    it('returns null when the bytes are not the file type the MIME type names', () => {
        expect(ReadImageSize(gifHeader(320, 200), 'image/png')).toBeNull();
        expect(ReadImageSize(pngHeader(320, 200), 'image/jpeg')).toBeNull();
    });

    it('returns null for a cut-off header and for other image types', () => {
        expect(ReadImageSize(pngHeader(320, 200).subarray(0, 20), 'image/png')).toBeNull();
        expect(ReadImageSize(jpegHeader(640, 480).subarray(0, 24), 'image/jpeg')).toBeNull();
        expect(ReadImageSize(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'image/svg+xml')).toBeNull();
    });
});
