import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as Core from '@memberjunction/public-pages-core';
import {
  BuildLoginScreenURL,
  BuildLowercaseSlugPath,
  BuildSignInURL,
  IsPublicPagePath,
  IsValidPublicPageSlug,
  ParsePublicPagePath,
  PUBLIC_PAGE_PATH_PREFIX,
  ResolvePublicMJAPIURL,
} from '../lib/public-pages';

const PATHS = ['/p/', '/p/docs', '/p/Docs/Guides/', '/p/%E0%A4%A', '/p/Not%20Slug/x', '/app/home', '/p/a--b', '/P/upper', ''];
const ENVIRONMENTS = [
  { GRAPHQL_URI: 'http://localhost:4000/' },
  { GRAPHQL_URI: 'https://api.example.org/graphql', MJAPI_URI: 'https://mj.example.org/api///' },
  { GRAPHQL_URI: 'https://api.example.org:8443/x', MJAPI_URI: '   ' },
];

describe('ng-public-host reuses @memberjunction/public-pages-core (no duplicated path logic)', () => {
  it('exposes the shared prefix', () => {
    expect(PUBLIC_PAGE_PATH_PREFIX).toBe(Core.PUBLIC_PAGE_PATH_PREFIX);
  });

  it.each(PATHS)('matches the core path helpers for %j', (path) => {
    expect(IsPublicPagePath(path)).toBe(Core.IsPublicPagePath(path));
    expect(ParsePublicPagePath(path)).toEqual(Core.ParsePublicPagePath(path));
    expect(BuildLowercaseSlugPath(path)).toBe(Core.BuildLowercaseSlugPath(path));
  });

  it.each(ENVIRONMENTS)('matches the core URL helpers for %j', (environment) => {
    expect(ResolvePublicMJAPIURL(environment)).toBe(Core.ResolvePublicMJAPIURL(environment));
    expect(BuildLoginScreenURL(environment)).toBe(Core.BuildLoginScreenURL(environment));
  });

  it('matches the core slug validator and sign-in URL', () => {
    for (const slug of ['pricing', 'spring-gala-2027', 'Bad', 'a--b', '', null]) {
      expect(IsValidPublicPageSlug(slug)).toBe(Core.IsValidPageSlug(slug));
    }
    expect(BuildSignInURL()).toBe(Core.BuildSignInURL());
  });

  it('keeps no private copy of the slug regex or URI decoding', () => {
    const source = readFileSync(resolve(__dirname, '../lib/public-pages.ts'), 'utf8');
    expect(source).toContain("from '@memberjunction/public-pages-core'");
    expect(source).not.toMatch(/SLUG_PATTERN|decodeURIComponent|new URL\(/);
  });

  it('declares the shared core as a runtime dependency', () => {
    const pkg: { version: string; dependencies: Record<string, string> } = JSON.parse(readFileSync(resolve(__dirname, '../../package.json'), 'utf8'));
    expect(pkg.dependencies['@memberjunction/public-pages-core']).toBe(pkg.version);
  });
});

describe('shared spec + CSS behavior available to public pages', () => {
  it('validates and renders a public page spec through the shared core', () => {
    const spec = { SchemaVersion: 1, Blocks: [{ ID: 'hero', Type: 'HeroBanner', Props: { Headline: 'Welcome', CtaLabel: 'Go', CtaHref: 'javascript:alert(1)' } }] };
    expect(Core.ValidatePageSpec(spec).Errors.map((e) => e.Code)).toEqual(['UNSAFE_URL']);
    const doc = Core.RenderPageDocument({ Spec: spec, Title: 'Welcome' });
    expect(doc.Html).toContain('<h1 class="mjp-hero-title">Welcome</h1>');
    expect(doc.Html).not.toContain('javascript:');
    expect(doc.ContentSecurityPolicy).toContain(`'nonce-${doc.Nonce}'`);
  });

  it('compiles BrandKit CSS variables with accessible on-colors', () => {
    const css = Core.CompileBrandKitCssVariables({ Style: { Palette: [{ Name: 'Primary', Value: '#FFE066' }] } });
    expect(css.Variables['--mj-page-on-primary']).toBe('#111111');
    expect(css.CssText).toMatch(/^:root \{ --mj-page-primary: #ffe066;/);
  });
});
