/**
 * Security fix: the Files form only accepts http(s) media URLs.
 */
import { describe, it, expect } from 'vitest';
import { IsEmbeddableMediaUrl } from '../lib/custom/Files/file-form.logic';

describe('IsEmbeddableMediaUrl (security fix: Files form media URL screening)', () => {
  const origin = 'https://explorer.example.com';

  it('accepts absolute http/https URLs and same-origin relative media streaming paths', () => {
    expect(IsEmbeddableMediaUrl('https://cdn.example.com/files/report.pdf', origin)).toBe(true);
    expect(IsEmbeddableMediaUrl('http://localhost:4000/media/123?token=abc', origin)).toBe(true);
    expect(IsEmbeddableMediaUrl('/media/file-123?token=signed-jwt', origin)).toBe(true);
    expect(IsEmbeddableMediaUrl('  https://cdn.example.com/image.png  ', origin)).toBe(true);
  });

  it('refuses non-http(s) schemes, scheme-relative URLs, and empty inputs', () => {
    expect(IsEmbeddableMediaUrl('javascript:void(0)', origin)).toBe(false);
    expect(IsEmbeddableMediaUrl('  JAVASCRIPT:void(0)', origin)).toBe(false);
    expect(IsEmbeddableMediaUrl('data:text/plain,hello', origin)).toBe(false);
    expect(IsEmbeddableMediaUrl('blob:https://explorer.example.com/550e8400', origin)).toBe(false);
    expect(IsEmbeddableMediaUrl('vbscript:x', origin)).toBe(false);
    expect(IsEmbeddableMediaUrl('file:///tmp/x', origin)).toBe(false);
    expect(IsEmbeddableMediaUrl('//other.example.com/file.pdf', origin)).toBe(false);
    expect(IsEmbeddableMediaUrl('', origin)).toBe(false);
    expect(IsEmbeddableMediaUrl('   ', origin)).toBe(false);
    expect(IsEmbeddableMediaUrl(null, origin)).toBe(false);
    expect(IsEmbeddableMediaUrl(undefined, origin)).toBe(false);
  });
});
