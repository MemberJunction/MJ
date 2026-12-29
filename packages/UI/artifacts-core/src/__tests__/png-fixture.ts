import { crc32 } from 'node:zlib';

/** Insert a private ancillary chunk before IEND so archive-size tests can use valid pixel data. */
export function PaddedPngDataUri(payload: Uint8Array): string {
    const sample = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
    const chunk = Buffer.alloc(payload.length + 12);
    chunk.writeUInt32BE(payload.length, 0);
    chunk.write('mjTd', 4);
    chunk.set(payload, 8);
    chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
    const logo = Buffer.concat([sample.subarray(0, -12), chunk, sample.subarray(-12)]);
    return 'data:image/png;base64,' + logo.toString('base64');
}
