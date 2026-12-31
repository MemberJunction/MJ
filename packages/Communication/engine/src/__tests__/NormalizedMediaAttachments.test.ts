import { describe, expect, it } from 'vitest';
import { ExtractNormalizedMediaAttachments } from '../index';

describe('ExtractNormalizedMediaAttachments (BYO-carrier MMS: Telnyx, SignalWire, …)', () => {
    it('reads RawData.Media { Url, ContentType } items', () => {
        expect(
            ExtractNormalizedMediaAttachments({
                Media: [
                    { Url: 'https://media.telnyx.example/1.jpg', ContentType: 'image/jpeg', SizeBytes: 10 },
                    { Url: ' https://files.signalwire.example/2.gif ', ContentType: null },
                ],
            }),
        ).toEqual([
            { Url: 'https://media.telnyx.example/1.jpg', ContentType: 'image/jpeg' },
            { Url: 'https://files.signalwire.example/2.gif', ContentType: 'application/octet-stream' },
        ]);
    });

    it('skips non-http(s) URLs and malformed items, and tolerates missing data', () => {
        expect(ExtractNormalizedMediaAttachments({ Media: [{ Url: 'javascript:alert(1)' }, null, 'x', { ContentType: 'image/png' }] })).toEqual([]);
        expect(ExtractNormalizedMediaAttachments({ Media: 'nope' })).toEqual([]);
        expect(ExtractNormalizedMediaAttachments(undefined)).toEqual([]);
    });

    it('caps the list at a real MMS size', () => {
        const media = Array.from({ length: 25 }, (_, i) => ({ Url: `https://m.example/${i}`, ContentType: 'image/png' }));
        expect(ExtractNormalizedMediaAttachments({ Media: media })).toHaveLength(10);
    });
});
