/**
 * A stored file is shown `inline` from `/media` only when its content type cannot run script. A
 * file whose declared type is HTML or SVG would otherwise execute as a document on the API origin.
 */
import { describe, it, expect } from 'vitest';

import { ContentDispositionFor } from '../rest/mediaContentDisposition.js';

describe('ContentDispositionFor', () => {
    it.each([
        ['image/png'],
        ['image/jpeg'],
        ['IMAGE/WEBP'],
        ['video/mp4'],
        ['audio/mpeg'],
        ['application/pdf'],
        ['text/plain'],
        ['text/plain; charset=utf-8'],
    ])('shows %s inline', (contentType) => {
        expect(ContentDispositionFor(contentType, 'file.bin')).toBe('inline; filename="file.bin"');
    });

    it.each([
        ['text/html'],
        ['text/html; charset=utf-8'],
        ['image/svg+xml'],
        ['IMAGE/SVG+XML'],
        ['application/xhtml+xml'],
        ['text/xml'],
        ['application/javascript'],
        ['application/octet-stream'],
        ['application/pdf+html'],
        ['text/plainly'],
        [' image/png'],
        [''],
    ])('sends %j as a download', (contentType) => {
        expect(ContentDispositionFor(contentType, 'file.bin')).toBe('attachment; filename="file.bin"');
    });

    it('percent-encodes the file name, so a quote in it cannot end the header value', () => {
        expect(ContentDispositionFor('text/html', 'a"; x=".html')).toBe('attachment; filename="a%22%3B%20x%3D%22.html"');
    });
});
